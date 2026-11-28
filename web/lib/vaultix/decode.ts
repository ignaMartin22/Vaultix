/**
 * Borsh decoder for the `Order` account (state.rs / IDL field order), so the
 * server can read orders with plain `getAccountInfo` and no Anchor runtime.
 */
import { PublicKey } from "@solana/web3.js";

import idl from "./idl.json";
import { ORDER_STATUSES, type ConfigAccount, type OrderAccount } from "./contract";

function discriminator(name: string): Uint8Array {
  return Uint8Array.from(idl.accounts.find((a) => a.name === name)!.discriminator);
}

export const ORDER_DISCRIMINATOR = discriminator("Order");
export const CONFIG_DISCRIMINATOR = discriminator("Config");

/** Byte offsets for `getProgramAccounts` memcmp filters on `Order`. */
export const ORDER_OFFSETS = { status: 8, seller: 9, buyerTag: 41 } as const;

/** Account sizes, discriminator included (8 + `InitSpace` of state.rs). */
export const ORDER_ACCOUNT_SIZE = 288;
export const CONFIG_ACCOUNT_SIZE = 205;
/**
 * Sizes before P-11/P-12. Devnet keeps these accounts until the X-06
 * migration (07 §3.6), so the decoders read both layouts: an old account has
 * no delivery fields, which then read as 0 / the default key (never reported,
 * no oracle), exactly what the old program behaves like.
 */
export const LEGACY_ORDER_ACCOUNT_SIZE = 272;
export const LEGACY_CONFIG_ACCOUNT_SIZE = 165;

class Reader {
  private offset = 0;
  constructor(private readonly view: DataView, private readonly bytes: Uint8Array) {}

  u8(): number {
    return this.view.getUint8(this.take(1));
  }
  u16(): number {
    return this.view.getUint16(this.take(2), true);
  }
  u64(): bigint {
    return this.view.getBigUint64(this.take(8), true);
  }
  i64(): bigint {
    return this.view.getBigInt64(this.take(8), true);
  }
  bytes32(): Uint8Array {
    const at = this.take(32);
    // Copy into a plain Uint8Array: RPC data comes as a Node/browser Buffer.
    return new Uint8Array(this.bytes.subarray(at, at + 32));
  }
  pubkey(): PublicKey {
    return new PublicKey(this.bytes32());
  }
  option<T>(read: () => T): T | null {
    const tag = this.u8();
    if (tag === 0) return null;
    if (tag === 1) return read();
    throw new Error(`Invalid Option tag ${tag}`);
  }
  private take(n: number): number {
    const at = this.offset;
    if (at + n > this.bytes.length) throw new Error("Order account data is truncated");
    this.offset += n;
    return at;
  }
}

/** Decodes raw account data (discriminator included). Throws if it isn't an `Order`. */
function reader(data: Uint8Array, expected: Uint8Array, name: string): Reader {
  if (data.length < 8 || !expected.every((b, i) => data[i] === b)) {
    throw new Error(`Not a Vaultix ${name} account`);
  }
  const r = new Reader(new DataView(data.buffer, data.byteOffset, data.byteLength), data);
  // Skip the discriminator; fields are read in declaration order.
  for (let i = 0; i < 8; i++) r.u8();
  return r;
}

export function decodeConfigAccount(data: Uint8Array): ConfigAccount {
  const r = reader(data, CONFIG_DISCRIMINATOR, "Config");
  const legacy = data.length === LEGACY_CONFIG_ACCOUNT_SIZE;
  return {
    admin: r.pubkey(),
    arbiter: r.pubkey(),
    treasury: r.pubkey(),
    allowedMint: r.pubkey(),
    feeBps: r.u16(),
    disputeDepositBps: r.u16(),
    shipDeadlineSecs: r.i64(),
    claimWindowSecs: r.i64(),
    maxOrderAmount: r.u64(),
    bump: r.u8(),
    // Appended by the Config v2 migration (07 §3.5): last, in this order.
    deliveryOracle: legacy ? PublicKey.default : r.pubkey(),
    deliveryWindowSecs: legacy ? 0n : r.i64(),
  };
}

export function decodeOrderAccount(data: Uint8Array): OrderAccount {
  const r = reader(data, ORDER_DISCRIMINATOR, "Order");
  const legacy = data.length === LEGACY_ORDER_ACCOUNT_SIZE;

  const statusIndex = r.u8();
  const status = ORDER_STATUSES[statusIndex];
  if (!status) throw new Error(`Unknown order status ${statusIndex}`);

  return {
    status,
    seller: r.pubkey(),
    buyer: r.option(() => r.pubkey()),
    orderId: r.u64(),
    mint: r.pubkey(),
    amount: r.u64(),
    feeBps: r.u16(),
    disputeDepositBps: r.u16(),
    shipDeadlineSecs: r.i64(),
    claimWindowSecs: r.i64(),
    deliveryWindowSecs: legacy ? 0n : r.i64(),
    listingHash: r.bytes32(),
    trackingHash: r.option(() => r.bytes32()),
    disputeDeposit: r.u64(),
    createdAt: r.i64(),
    paidAt: r.i64(),
    shippedAt: r.i64(),
    deliveredAt: legacy ? 0n : r.i64(),
    rentPayer: r.pubkey(),
    bump: r.u8(),
  };
}
