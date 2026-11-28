import { describe, expect, it, vi } from "vitest";

import {
  deliveredFixture,
  inTransitFixture,
  noInfoYetFixture,
  notFoundFixture,
  notRegisteredFixture,
  registerAcceptedFixture,
} from "./fixtures";
import {
  createTrack17Client,
  extractDeliveredAtSecs,
  TRACK17_CARRIER_CODES,
  track17Key,
} from "./track17";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("track17 client", () => {
  it("maps the three Argentine carriers to the verified 17TRACK codes and omits otro", () => {
    expect(TRACK17_CARRIER_CODES).toEqual({
      andreani: 100497,
      oca: 100199,
      correo_argentino: 1121,
    });
    expect(TRACK17_CARRIER_CODES.otro).toBeUndefined();
  });

  it("detects Delivered status and extracts delivery timestamp", async () => {
    const deliveredIso = "2026-11-27T15:30:00Z";
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(deliveredFixture("XX000000001AR", deliveredIso, 1121)),
    );
    const client = createTrack17Client({ apiKey: "test-key", fetchImpl: fetchMock });

    const res = await client.checkShipments([{ carrier: "correo_argentino", number: "xx 000000001 ar" }]);

    expect(res.get(track17Key("correo_argentino", "XX000000001AR"))).toEqual({
      status: "delivered",
      deliveredAtSecs: BigInt(Date.parse(deliveredIso) / 1000),
    });

    // Privacy check: only number and numeric carrier code are transmitted.
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual([{ number: "XX000000001AR", carrier: 1121 }]);
    expect((init?.headers as Record<string, string>)["17token"]).toBe("test-key");
  });

  it("reports in_transit for packages still on the way and NotFound responses", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(inTransitFixture("360000000001", 100497)))
      .mockResolvedValueOnce(jsonResponse(notFoundFixture("XX000000002AR", 1121)));

    const client = createTrack17Client({ apiKey: "test-key", fetchImpl: fetchMock });
    const r1 = await client.checkShipments([{ carrier: "andreani", number: "360000000001" }]);
    const r2 = await client.checkShipments([{ carrier: "correo_argentino", number: "XX000000002AR" }]);

    expect(r1.get(track17Key("andreani", "360000000001"))).toEqual({
      status: "in_transit",
      rawStatus: "InTransit",
    });
    expect(r2.get(track17Key("correo_argentino", "XX000000002AR"))).toEqual({
      status: "in_transit",
      rawStatus: "NotFound",
    });
  });

  it("auto-registers unregistered tracking numbers (-18019902) once", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(notRegisteredFixture("1234567890123456789")))
      .mockResolvedValueOnce(jsonResponse(registerAcceptedFixture("1234567890123456789", 100199)));

    const client = createTrack17Client({ apiKey: "test-key", fetchImpl: fetchMock });
    const res = await client.checkShipments([{ carrier: "oca", number: "1234567890123456789" }]);

    expect(res.get(track17Key("oca", "1234567890123456789"))).toEqual({ status: "registered" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![0]).toMatch(/\/register$/);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual([
      { number: "1234567890123456789", carrier: 100199 },
    ]);
  });

  it("treats -18019909 (no tracking info yet) as pending", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(noInfoYetFixture("XX000000003AR")));
    const client = createTrack17Client({ apiKey: "test-key", fetchImpl: fetchMock });

    const res = await client.checkShipments([{ carrier: "correo_argentino", number: "XX000000003AR" }]);
    expect(res.get(track17Key("correo_argentino", "XX000000003AR"))).toEqual({ status: "pending" });
  });

  it("returns error instead of throwing on HTTP 429 or network failure", async () => {
    const fetch429 = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("rate limited", { status: 429 }));
    const c1 = createTrack17Client({ apiKey: "test-key", fetchImpl: fetch429 });
    const r1 = await c1.checkShipments([{ carrier: "andreani", number: "AND-429" }]);
    expect(r1.get(track17Key("andreani", "AND-429"))).toEqual({
      status: "error",
      error: "17TRACK /gettrackinfo HTTP 429",
    });

    const fetchDown = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("ECONNRESET"));
    const c2 = createTrack17Client({ apiKey: "test-key", fetchImpl: fetchDown });
    const r2 = await c2.checkShipments([{ carrier: "oca", number: "OCA-DOWN" }]);
    expect(r2.get(track17Key("oca", "OCA-DOWN"))).toEqual({
      status: "error",
      error: "ECONNRESET",
    });
  });

  it("marks otro as unsupported without calling fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createTrack17Client({ apiKey: "test-key", fetchImpl: fetchMock });

    const res = await client.checkShipments([{ carrier: "otro", number: "LOCAL-123" }]);
    expect(res.get(track17Key("otro", "LOCAL-123"))).toEqual({ status: "unsupported" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses Delivered without a parseable timestamp", () => {
    expect(
      extractDeliveredAtSecs({
        latest_status: { status: "Delivered" },
        latest_event: null,
        milestone: [],
        tracking: { providers: [] },
      }),
    ).toBeNull();
  });

  it("prefers time_utc over time_iso when both are present", () => {
    const utcIso = "2026-11-27T18:30:00Z";
    const localNoOffset = "2026-11-27T15:30:00";
    expect(
      extractDeliveredAtSecs({
        latest_status: { status: "Delivered" },
        latest_event: { time_utc: utcIso, time_iso: localNoOffset },
      }),
    ).toBe(BigInt(Date.parse(utcIso) / 1000));
  });

  it("aborts stalled requests after timeout and records error for the order", async () => {
    let receivedSignal: AbortSignal | null | undefined;
    const stalledFetch = vi.fn<typeof fetch>((_input, init) => {
      receivedSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        });
      });
    });

    const client = createTrack17Client({
      apiKey: "test-key",
      fetchImpl: stalledFetch,
      timeoutMs: 25,
    });

    const res = await client.checkShipments([{ carrier: "andreani", number: "AND-TIMEOUT" }]);
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    const outcome = res.get(track17Key("andreani", "AND-TIMEOUT"));
    expect(outcome?.status).toBe("error");
    if (outcome?.status === "error") {
      expect(outcome.error.length).toBeGreaterThan(0);
    }
  });
});
