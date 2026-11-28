/**
 * `POST /api/listings` for a CS2 item (B-15): the draft of the listing plus
 * the deadlines the client passes to `create_order`. In mock mode the draft
 * is computed locally with the same rules, like `createDraft` for products.
 */
import { PublicKey } from "@solana/web3.js";

import { apiFetch, ApiClientError, type GetAccessToken } from "./api";
import { formatUsdc } from "./amounts";
import { CS2_DEADLINES, CS2_MIN_AMOUNT } from "./cs2";
import type { InventoryEntry, WireDeadlines } from "./cs2-sell";
import { cs2ListingHash } from "./listing-hash";
import type { Draft, UploadTicket } from "./listings-client";
import { USE_MOCK } from "./vaultix/mode";
import { orderPda } from "./vaultix/pdas";

export interface Cs2DraftInput {
  item: InventoryEntry;
  amount: bigint;
  description: string;
}

export interface Cs2Draft extends Draft {
  /** B-15: without a `title`, the API uses the item's `marketHashName`. */
  title: string;
  /**
   * What the API says to pass to `create_order` (`CS2_DEADLINES`), as it came
   * over the wire. `createOrderDeadlines` reads it only when the order takes
   * per-order deadlines.
   */
  deadlines: unknown;
}

interface Cs2DraftResponse {
  id: string;
  orderId: string;
  orderPda: string;
  listingHash: string;
  uploads?: UploadTicket[];
  deadlines?: unknown;
}

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
}

function randomU53(): bigint {
  const [hi, lo] = crypto.getRandomValues(new Uint32Array(2));
  return (BigInt(hi & 0x1f_ffff) << 32n) | BigInt(lo);
}

/** `CS2_DEADLINES` the way B-15 sends them. */
function wireDeadlines(): WireDeadlines {
  return {
    shipDeadlineSecs: CS2_DEADLINES.shipDeadlineSecs.toString(),
    claimWindowSecs: CS2_DEADLINES.claimWindowSecs.toString(),
    deliveryWindowSecs: CS2_DEADLINES.deliveryWindowSecs.toString(),
  };
}

export async function createCs2Draft(
  input: Cs2DraftInput,
  seller: PublicKey,
  getAccessToken: GetAccessToken,
): Promise<Cs2Draft> {
  const title = input.item.marketHashName;

  if (USE_MOCK) {
    if (input.amount < CS2_MIN_AMOUNT) {
      throw new ApiClientError("bad_request", `El mínimo para un skin es ${formatUsdc(CS2_MIN_AMOUNT)}.`, 400);
    }
    const id = crypto.randomUUID();
    const orderId = randomU53();
    return {
      id,
      orderId,
      orderPda: orderPda(seller, orderId),
      listingHash: await cs2ListingHash({
        title,
        description: input.description,
        amount: input.amount,
        item: input.item,
      }),
      uploads: [],
      title,
      deadlines: wireDeadlines(),
    };
  }

  const res = await apiFetch<Cs2DraftResponse>("/api/listings", {
    method: "POST",
    getAccessToken,
    body: {
      category: "cs2",
      assetId: input.item.assetId,
      amount: input.amount.toString(),
      description: input.description,
    },
  });
  return {
    id: res.id,
    orderId: BigInt(res.orderId),
    orderPda: new PublicKey(res.orderPda),
    listingHash: fromHex(res.listingHash),
    uploads: res.uploads ?? [],
    title,
    deadlines: res.deadlines,
  };
}
