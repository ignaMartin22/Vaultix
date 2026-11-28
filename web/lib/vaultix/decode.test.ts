import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import {
  ANCHOR_CUSTOM_ERROR_OFFSET,
  VAULTIX_ERROR_NAMES,
  type OrderAccount,
} from "./contract";
import {
  CONFIG_ACCOUNT_SIZE,
  decodeConfigAccount,
  decodeOrderAccount,
  LEGACY_CONFIG_ACCOUNT_SIZE,
  LEGACY_ORDER_ACCOUNT_SIZE,
  ORDER_ACCOUNT_SIZE,
  ORDER_OFFSETS,
} from "./decode";
import idl from "./idl.json";
import { encodeConfig, encodeOrder } from "./test-encode";

const base: OrderAccount = {
  status: "Shipped",
  seller: Keypair.generate().publicKey,
  buyer: Keypair.generate().publicKey,
  orderId: 9_007_199_254_740_991n,
  mint: Keypair.generate().publicKey,
  amount: 45_000_000n,
  feeBps: 150,
  disputeDepositBps: 500,
  shipDeadlineSecs: 432_000n,
  claimWindowSecs: 864_000n,
  deliveryWindowSecs: 259_200n,
  listingHash: new Uint8Array(32).fill(7),
  trackingHash: new Uint8Array(32).fill(9),
  disputeDeposit: 0n,
  createdAt: 1_750_000_000n,
  paidAt: 1_750_000_100n,
  shippedAt: 1_750_000_200n,
  deliveredAt: 1_750_000_300n,
  rentPayer: Keypair.generate().publicKey,
  bump: 254,
};

describe("decodeOrderAccount", () => {
  it("round-trips an order with both options set", () => {
    expect(decodeOrderAccount(encodeOrder(base))).toEqual(base);
  });

  it("handles None options (an unpaid, unshipped order)", () => {
    const created = {
      ...base,
      status: "Created" as const,
      buyer: null,
      trackingHash: null,
      paidAt: 0n,
      shippedAt: 0n,
      deliveredAt: 0n,
    };
    expect(decodeOrderAccount(encodeOrder(created))).toEqual(created);
  });

  it("decodes the config", () => {
    const config = {
      admin: Keypair.generate().publicKey,
      arbiter: Keypair.generate().publicKey,
      treasury: Keypair.generate().publicKey,
      allowedMint: Keypair.generate().publicKey,
      feeBps: 150,
      disputeDepositBps: 500,
      shipDeadlineSecs: 432_000n,
      claimWindowSecs: 864_000n,
      maxOrderAmount: 500_000_000n,
      bump: 253,
      deliveryOracle: Keypair.generate().publicKey,
      deliveryWindowSecs: 259_200n,
    };
    expect(decodeConfigAccount(encodeConfig(config))).toEqual(config);
    expect(() => decodeConfigAccount(encodeOrder(base))).toThrow(/Not a Vaultix Config/);
  });

  it("rejects other accounts and truncated data", () => {
    const data = encodeOrder(base);
    const wrong = data.slice();
    wrong[0] ^= 0xff;
    expect(() => decodeOrderAccount(wrong)).toThrow(/Not a Vaultix Order/);
    expect(() => decodeOrderAccount(data.slice(0, 40))).toThrow(/truncated/);
  });
});

describe("on-chain layout", () => {
  it("keeps the memcmp offsets: new fields were appended, nothing moved", () => {
    expect(ORDER_OFFSETS).toEqual({ status: 8, seller: 9, buyerTag: 41 });
    // The IDL agrees: delivery fields sit after claim_window_secs / shipped_at.
    const order = idl.types.find((t) => t.name === "Order") as { type: { fields: { name: string }[] } };
    const fields = order.type.fields.map((f) => f.name);
    expect(fields.indexOf("delivery_window_secs")).toBe(fields.indexOf("claim_window_secs") + 1);
    expect(fields.indexOf("delivered_at")).toBe(fields.indexOf("shipped_at") + 1);
  });

  it("encodes fixtures at the real account sizes", () => {
    expect(encodeOrder(base)).toHaveLength(ORDER_ACCOUNT_SIZE);
    const config = {
      admin: PublicKey.default,
      arbiter: PublicKey.default,
      treasury: PublicKey.default,
      allowedMint: PublicKey.default,
      feeBps: 150,
      disputeDepositBps: 500,
      shipDeadlineSecs: 1n,
      claimWindowSecs: 1n,
      maxOrderAmount: 1n,
      bump: 255,
      deliveryOracle: PublicKey.default,
      deliveryWindowSecs: 1n,
    };
    expect(encodeConfig(config)).toHaveLength(CONFIG_ACCOUNT_SIZE);
  });

  it("VAULTIX_ERROR_NAMES matches the IDL errors in order and code", () => {
    expect(idl.errors.map((e) => e.name)).toEqual([...VAULTIX_ERROR_NAMES]);
    idl.errors.forEach((e, i) => {
      expect(e.code).toBe(ANCHOR_CUSTOM_ERROR_OFFSET + i);
    });
  });
});

describe("legacy layouts (devnet before the X-06 migration)", () => {
  // Old Order = new layout without delivery_window_secs [142,150) and delivered_at [247,255).
  const legacyOrder = (o: typeof base) => {
    const d = encodeOrder({ ...o, deliveryWindowSecs: 0n, deliveredAt: 0n });
    const out = new Uint8Array(LEGACY_ORDER_ACCOUNT_SIZE);
    out.set(d.subarray(0, 142), 0);
    out.set(d.subarray(150, 247), 142);
    out.set(d.subarray(255), 239);
    return out;
  };

  it("decodes an old 272-byte order with the delivery fields at 0", () => {
    const decoded = decodeOrderAccount(legacyOrder(base));
    expect(decoded).toEqual({ ...base, deliveryWindowSecs: 0n, deliveredAt: 0n });
  });

  it("decodes an old 165-byte config with no oracle", () => {
    const sampleConfig = {
      admin: Keypair.generate().publicKey,
      arbiter: Keypair.generate().publicKey,
      treasury: Keypair.generate().publicKey,
      allowedMint: Keypair.generate().publicKey,
      feeBps: 150,
      disputeDepositBps: 500,
      shipDeadlineSecs: 432_000n,
      claimWindowSecs: 604_800n,
      maxOrderAmount: 500_000_000n,
      bump: 253,
      deliveryOracle: Keypair.generate().publicKey,
      deliveryWindowSecs: 259_200n,
    };
    const config = decodeConfigAccount(encodeConfig(sampleConfig).subarray(0, LEGACY_CONFIG_ACCOUNT_SIZE));
    expect(config).toEqual({ ...sampleConfig, deliveryOracle: PublicKey.default, deliveryWindowSecs: 0n });
  });
});

