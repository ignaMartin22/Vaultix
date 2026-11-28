import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../app/api/steam/orders/demo/route";
import { CS2_DEADLINES } from "../cs2";
import { simulateCs2Order } from "./cs2-demo-order";

vi.mock("next/server", () => ({ connection: vi.fn() }));
afterEach(() => vi.unstubAllEnvs());

describe("CS2 demo order", () => {
  it("moves through payment, shipment, delivery and release in the local mock", async () => {
    const start = 1_750_000_000n;
    const result = await simulateCs2Order(start);
    expect(result).toMatchObject({
      source: "demo",
      publishable: false,
      amountUnits: "10000000",
      item: { assetId: "demo-amber-carbine" },
      trackingHash: "6ed645ef0e1abea1bf1e4e935ff04f9e18d39812387f63cda3415b46240f0405",
    });
    expect(result.stages).toEqual([
      { stage: "created", status: "Created", deliveredAt: null, deadline: null },
      { stage: "paid", status: "Paid", deliveredAt: null, deadline: { kind: "ship", at: (start + 60n + CS2_DEADLINES.shipDeadlineSecs).toString() } },
      { stage: "offered", status: "Shipped", deliveredAt: null, deadline: { kind: "claim", at: (start + 120n + CS2_DEADLINES.claimWindowSecs).toString() } },
      { stage: "protected", status: "Shipped", deliveredAt: (start + 180n).toString(), deadline: { kind: "claim", at: (start + 180n + CS2_DEADLINES.deliveryWindowSecs).toString() } },
      { stage: "released", status: "Released", deliveredAt: (start + 180n).toString(), deadline: null },
    ]);
    expect(result.listingHash).toMatch(/^[a-f0-9]{64}$/);
    expect(await simulateCs2Order(start)).toEqual(result);
  });

  it("serves a read-only scenario without revealing trade URLs or account data", async () => {
    vi.stubEnv("STEAM_INVENTORY_DEMO", "true");
    vi.stubEnv("NEXT_PUBLIC_SOLANA_CLUSTER", "devnet");
    vi.stubEnv("VERCEL_ENV", "preview");

    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.text();
    expect(result).toContain('"stage":"released"');
    expect(result).not.toMatch(/tradeoffer\/new|DemoOnly|steamId64|buyerPubkey|sellerPubkey/);
  });

  it("rejects a production deployment even when demo settings are set", async () => {
    vi.stubEnv("STEAM_INVENTORY_DEMO", "true");
    vi.stubEnv("NEXT_PUBLIC_SOLANA_CLUSTER", "devnet");
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await GET()).status).toBe(404);
  });
});
