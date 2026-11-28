/**
 * The CS2 sell clients against the real routes (not mock mode), with `fetch`
 * stubbed: how B-14's answers and a missing route reach the screen, and that
 * B-15's deadlines only matter when the order takes them.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CS2_DEADLINES } from "./cs2";
import { createOrderDeadlines, cs2DeadlinePlan, type InventoryEntry } from "./cs2-sell";
import { demoInventory } from "./server/steam-demo";

type Routes = Record<string, () => Response>;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const html404 = () =>
  new Response("<!DOCTYPE html><title>404</title>", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
const apiError = (code: string, status: number) => json({ error: { code, message: "API message" } }, status);

let calls: string[] = [];

async function realClients(routes: Routes) {
  calls = [];
  vi.stubEnv("NEXT_PUBLIC_USE_MOCK", "false");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const path = String(input);
    calls.push(path);
    const route = routes[path];
    return route ? route() : html404();
  });
  vi.resetModules();
  return {
    steam: await import("./steam-client"),
    listings: await import("./cs2-listings-client"),
  };
}

const token = async () => "token";

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("getSellerInventory (real routes)", () => {
  const ok = { status: "ok", rawHash: "h", items: [] };

  it("returns B-14's result", async () => {
    const { steam } = await realClients({ "/api/steam/inventory": () => json(ok) });
    expect(await steam.getSellerInventory(token)).toEqual(ok);
    expect(calls).toEqual(["/api/steam/inventory"]);
  });

  it("shows the demo only while the route doesn't exist (Next's HTML 404)", async () => {
    const { steam } = await realClients({ "/api/steam/inventory/demo": () => json(demoInventory) });
    expect(await steam.getSellerInventory(token)).toEqual(demoInventory);
    expect(calls).toEqual(["/api/steam/inventory", "/api/steam/inventory/demo"]);
  });

  it("says Steam is unavailable when neither route exists", async () => {
    const { steam } = await realClients({});
    expect(await steam.getSellerInventory(token)).toEqual({ status: "error", reason: "unavailable" });
  });

  it("never falls back to the demo on a JSON 404 from the API", async () => {
    const { steam } = await realClients({
      "/api/steam/inventory": () => apiError("not_found", 404),
      "/api/steam/inventory/demo": () => json(demoInventory),
    });
    await expect(steam.getSellerInventory(token)).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(calls).toEqual(["/api/steam/inventory"]);
  });

  it("keeps a private inventory sent as 403, with or without its result", async () => {
    const asResult = await realClients({ "/api/steam/inventory": () => json({ status: "private" }, 403) });
    expect(await asResult.steam.getSellerInventory(token)).toEqual({ status: "private" });

    const asError = await realClients({ "/api/steam/inventory": () => apiError("forbidden", 403) });
    expect(await asError.steam.getSellerInventory(token)).toEqual({ status: "private" });
  });

  it("reads a result sent with another error status", async () => {
    const { steam } = await realClients({
      "/api/steam/inventory": () => json({ status: "error", reason: "rate_limited" }, 429),
    });
    expect(await steam.getSellerInventory(token)).toEqual({ status: "error", reason: "rate_limited" });
  });

  it("maps 429 and 5xx without a result to Steam being down", async () => {
    const limited = await realClients({ "/api/steam/inventory": () => apiError("rate_limited", 429) });
    expect(await limited.steam.getSellerInventory(token)).toEqual({ status: "error", reason: "rate_limited" });

    const down = await realClients({ "/api/steam/inventory": () => apiError("internal", 503) });
    expect(await down.steam.getSellerInventory(token)).toEqual({ status: "error", reason: "unavailable" });
  });

  it("lets other API errors through, with their message", async () => {
    const { steam } = await realClients({ "/api/steam/inventory": () => apiError("unauthorized", 401) });
    await expect(steam.getSellerInventory(token)).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("returns to the plain CS2 form after linking, whatever the URL had", async () => {
    const { steam } = await realClients({});
    expect(steam.steamReturnTo("private")).toBe("/sell?category=cs2");
  });
});

describe("createCs2Draft (real route)", () => {
  const item: InventoryEntry = {
    assetId: "40000000001",
    marketHashName: "AK-47 | Redline (Field-Tested)",
    iconUrl: null,
    inspectLink: null,
    stickers: [],
    nameTag: null,
  };
  const seller = Keypair.generate().publicKey;
  const draftResponse = (extra: Record<string, unknown>) => () =>
    json(
      {
        id: "11111111-1111-4111-8111-111111111111",
        orderId: "42",
        orderPda: Keypair.generate().publicKey.toBase58(),
        listingHash: "ab".repeat(32),
        uploads: [],
        ...extra,
      },
      201,
    );
  const config = { shipDeadlineSecs: 432_000n, claimWindowSecs: 604_800n };

  it("passes B-15's deadlines through untouched", async () => {
    const wire = { shipDeadlineSecs: "172800", claimWindowSecs: "864000", deliveryWindowSecs: "691200" };
    const { listings } = await realClients({ "/api/listings": draftResponse({ deadlines: wire }) });
    const draft = await listings.createCs2Draft({ item, amount: 45_000_000n, description: "" }, seller, token);
    expect(draft.deadlines).toEqual(wire);
    const plan = cs2DeadlinePlan({ ...config, deliveryOracle: Keypair.generate().publicKey });
    expect(createOrderDeadlines(plan, draft.deadlines)).toEqual({ ...CS2_DEADLINES });
  });

  it("doesn't break a devnet sale when the deadlines come in another shape", async () => {
    const { listings } = await realClients({ "/api/listings": draftResponse({ plazos: [48, 240] }) });
    const draft = await listings.createCs2Draft({ item, amount: 45_000_000n, description: "" }, seller, token);
    const legacy = cs2DeadlinePlan({ ...config, deliveryOracle: PublicKey.default });
    expect(createOrderDeadlines(legacy, draft.deadlines)).toEqual({
      shipDeadlineSecs: null,
      claimWindowSecs: null,
      deliveryWindowSecs: null,
    });
  });
});
