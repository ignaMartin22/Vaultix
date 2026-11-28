/**
 * Delivery oracle signer (07 §3.3, §4.3): the only module that will read
 * `DELIVERY_ORACLE_SECRET` and build `mark_delivered`. Task B-21 implements
 * the real flow; for now this stub reports `skipped` so the rest of the
 * backend can code against the result type.
 */
import type { PublicKey } from "@solana/web3.js";

export type MarkDeliveredResult =
  | { status: "marked"; signature: string }
  | { status: "already" } // delivered_at > 0
  | { status: "skipped"; reason: "not_shipped" | "past_fallback" | "mock" };

export function markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult> {
  void orderPda;
  return Promise.resolve({ status: "skipped", reason: "mock" });
}
