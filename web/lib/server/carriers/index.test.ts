import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { trackingHash } from "../../tracking";
import { DEFAULT_PROTOCOL, type OrderAccount } from "../../vaultix/contract";
import { createCarrierTracker, runGuardedCarrierTracking } from "./index";
import { track17Key, type Track17CheckResult } from "./track17";

function shippedOrder(overrides: Partial<OrderAccount> = {}): { address: PublicKey; account: OrderAccount } {
  const seller = Keypair.generate().publicKey;
  const buyer = Keypair.generate().publicKey;
  return {
    address: Keypair.generate().publicKey,
    account: {
      status: "Shipped",
      seller,
      buyer,
      orderId: 1n,
      mint: Keypair.generate().publicKey,
      amount: 50_000_000n,
      feeBps: DEFAULT_PROTOCOL.feeBps,
      disputeDepositBps: DEFAULT_PROTOCOL.disputeDepositBps,
      shipDeadlineSecs: DEFAULT_PROTOCOL.shipDeadlineSecs,
      claimWindowSecs: DEFAULT_PROTOCOL.claimWindowSecs,
      deliveryWindowSecs: DEFAULT_PROTOCOL.deliveryWindowSecs,
      listingHash: new Uint8Array(32),
      trackingHash: new Uint8Array(32),
      disputeDeposit: 0n,
      createdAt: 1_700_000_000n,
      paidAt: 1_700_000_100n,
      shippedAt: 1_700_001_000n,
      deliveredAt: 0n,
      rentPayer: seller,
      bump: 255,
      ...overrides,
    },
  };
}

describe("createCarrierTracker", () => {
  it("marks delivery when trackingHash matches and deliveredAt > shippedAt", async () => {
    const hash = await trackingHash("correo_argentino", "XX000000001AR");
    const order = shippedOrder({ trackingHash: hash, shippedAt: 1_700_001_000n });
    const markDelivered = vi.fn().mockResolvedValue({ status: "marked", signature: "sig-1" });

    const run = createCarrierTracker({
      listShippedOrders: async () => [order],
      getShipment: async () => ({ carrier: "correo_argentino", tracking_number: "XX000000001AR" }),
      checkShipments: async () =>
        new Map<string, Track17CheckResult>([
          [track17Key("correo_argentino", "XX000000001AR"), { status: "delivered", deliveredAtSecs: 1_700_100_000n }],
        ]),
      markDelivered,
    });

    const summary = await run();
    expect(summary.marked).toBe(1);
    expect(summary.errors).toBe(0);
    expect(markDelivered).toHaveBeenCalledWith(order.address);
  });

  it("rejects delivery when trackingHash does not match on-chain hash", async () => {
    const onChainHash = await trackingHash("oca", "REAL-PACKAGE-123");
    const order = shippedOrder({ trackingHash: onChainHash });
    const checkShipments = vi.fn();
    const markDelivered = vi.fn();

    const run = createCarrierTracker({
      listShippedOrders: async () => [order],
      getShipment: async () => ({ carrier: "oca", tracking_number: "FAKE-DELIVERED-999" }),
      checkShipments,
      markDelivered,
    });

    const summary = await run();
    expect(summary.checked).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(summary.results[0]).toEqual({
      order: order.address.toBase58(),
      status: "skipped",
      reason: "hash_mismatch",
    });
    expect(checkShipments).not.toHaveBeenCalled();
    expect(markDelivered).not.toHaveBeenCalled();
  });

  it("rejects Delivered event dated on or before shippedAt (reused old tracking)", async () => {
    const hash = await trackingHash("andreani", "OLD-PKG-001");
    const order = shippedOrder({ trackingHash: hash, shippedAt: 1_700_005_000n });
    const markDelivered = vi.fn();

    const run = createCarrierTracker({
      listShippedOrders: async () => [order],
      getShipment: async () => ({ carrier: "andreani", tracking_number: "OLD-PKG-001" }),
      checkShipments: async () =>
        new Map<string, Track17CheckResult>([
          [track17Key("andreani", "OLD-PKG-001"), { status: "delivered", deliveredAtSecs: 1_700_005_000n }],
        ]),
      markDelivered,
    });

    const summary = await run();
    expect(summary.marked).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(summary.results[0]).toEqual({
      order: order.address.toBase58(),
      status: "skipped",
      reason: "delivered_before_shipped",
    });
    expect(markDelivered).not.toHaveBeenCalled();
  });

  it("skips otro carrier, already-delivered orders, and isolates 17TRACK errors", async () => {
    const otroHash = await trackingHash("otro", "LOCAL-1");
    const errHash = await trackingHash("oca", "OCA-ERR-1");
    const o1 = shippedOrder({ deliveredAt: 1_700_002_000n });
    const o2 = shippedOrder({ trackingHash: otroHash });
    const o3 = shippedOrder({ trackingHash: errHash });

    const shipments = new Map([
      [o2.address.toBase58(), { carrier: "otro" as const, tracking_number: "LOCAL-1" }],
      [o3.address.toBase58(), { carrier: "oca" as const, tracking_number: "OCA-ERR-1" }],
    ]);

    const markDelivered = vi.fn();
    const run = createCarrierTracker({
      listShippedOrders: async () => [o1, o2, o3],
      getShipment: async (pda) => shipments.get(pda) ?? null,
      checkShipments: async () =>
        new Map<string, Track17CheckResult>([
          [track17Key("oca", "OCA-ERR-1"), { status: "error", error: "17TRACK /gettrackinfo HTTP 429" }],
        ]),
      markDelivered,
    });

    const summary = await run();
    expect(summary.checked).toBe(1);
    expect(summary.skipped).toBe(2);
    expect(summary.errors).toBe(1);
    expect(markDelivered).not.toHaveBeenCalled();
  });

  it("treats skipped (mock, not_configured) and already from markDelivered as non-errors", async () => {
    const h1 = await trackingHash("correo_argentino", "STUB-1");
    const h2 = await trackingHash("correo_argentino", "ALREADY-2");
    const h3 = await trackingHash("correo_argentino", "UNCONFIG-3");
    const o1 = shippedOrder({ trackingHash: h1, shippedAt: 1_700_001_000n });
    const o2 = shippedOrder({ trackingHash: h2, shippedAt: 1_700_001_000n });
    const o3 = shippedOrder({ trackingHash: h3, shippedAt: 1_700_001_000n });

    const shipments = new Map([
      [o1.address.toBase58(), { carrier: "correo_argentino" as const, tracking_number: "STUB-1" }],
      [o2.address.toBase58(), { carrier: "correo_argentino" as const, tracking_number: "ALREADY-2" }],
      [o3.address.toBase58(), { carrier: "correo_argentino" as const, tracking_number: "UNCONFIG-3" }],
    ]);

    const markDelivered = vi
      .fn()
      .mockResolvedValueOnce({ status: "skipped", reason: "mock" })
      .mockResolvedValueOnce({ status: "already" })
      .mockResolvedValueOnce({ status: "skipped", reason: "not_configured" });

    const run = createCarrierTracker({
      listShippedOrders: async () => [o1, o2, o3],
      getShipment: async (pda) => shipments.get(pda) ?? null,
      checkShipments: async () =>
        new Map<string, Track17CheckResult>([
          [track17Key("correo_argentino", "STUB-1"), { status: "delivered", deliveredAtSecs: 1_700_050_000n }],
          [track17Key("correo_argentino", "ALREADY-2"), { status: "delivered", deliveredAtSecs: 1_700_050_000n }],
          [track17Key("correo_argentino", "UNCONFIG-3"), { status: "delivered", deliveredAtSecs: 1_700_050_000n }],
        ]),
      markDelivered,
    });

    const summary = await run();
    expect(summary.errors).toBe(0);
    expect(summary.already).toBe(1);
    expect(summary.skipped).toBe(2);
    expect(summary.results).toContainEqual({
      order: o3.address.toBase58(),
      status: "skipped",
      reason: "not_configured",
    });
  });
});

describe("runGuardedCarrierTracking", () => {
  it("skips before checking oracle or calling 17TRACK when TRACK17_API_KEY is missing", async () => {
    const isOracleConfigured = vi.fn();
    const run = vi.fn();
    const res = await runGuardedCarrierTracking({
      track17ApiKey: undefined,
      isOracleConfigured,
      run,
    });
    expect(res).toEqual({ skipped: true, reason: "missing_api_key" });
    expect(isOracleConfigured).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("skips before calling 17TRACK when the delivery oracle is not configured", async () => {
    const run = vi.fn();
    const res = await runGuardedCarrierTracking({
      track17ApiKey: "key-17",
      isOracleConfigured: async () => false,
      run,
    });
    expect(res).toEqual({ skipped: true, reason: "oracle_not_configured" });
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the tracker when API key and delivery oracle are configured", async () => {
    const summary = {
      checked: 0,
      marked: 0,
      already: 0,
      registered: 0,
      pending: 0,
      skipped: 0,
      errors: 0,
      results: [],
    };
    const run = vi.fn().mockResolvedValue(summary);

    const res = await runGuardedCarrierTracking({
      track17ApiKey: "key-17",
      isOracleConfigured: async () => true,
      run,
    });
    expect(res).toEqual(summary);
    expect(run).toHaveBeenCalledWith("key-17");
  });
});
