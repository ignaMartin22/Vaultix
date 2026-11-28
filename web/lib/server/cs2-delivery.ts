/**
 * CS2 delivery tracker through Steam inventory snapshots (B-17, specs/06-cs2.md
 * §5.5, specs/07-entrega.md §4.1).
 *
 * Pure tracker with injected dependencies (`createCs2Tracker`), following the
 * same pattern as `crank.ts` and `carriers/index.ts`. Never signs any
 * fund-moving transaction: the only on-chain call is `markDelivered`, which
 * records a timestamp when buyer acceptance is first detected.
 */
import { PublicKey } from "@solana/web3.js";

import type { Cs2Item, InventorySnapshot, SnapshotSide, SnapshotStatus } from "../cs2";
import { claimDeadline } from "../deadlines";
import type { OrderAccount } from "../vaultix/contract";
import type { Json } from "./db-types";
import type { MarkDeliveredResult } from "./delivery-oracle";
import { siteUrl as defaultSiteUrl } from "./mail";
import {
  cs2BuyerPrivateMail,
  cs2PossibleReversalMails,
  deliveryRegisteredMail,
  type Mail,
  type MailContext,
} from "./mail-templates";
import { supabaseAdmin } from "./supabase";

/**
 * Structural mirror of B-14 (`web/lib/server/steam-inventory.ts`) from
 * dev-2-steam-y-listings.md.
 * TODO(B-14): replace these local interfaces with imports from `./steam-inventory`.
 */
export interface Cs2InventoryItem {
  assetId: string;
  classId: string;
  instanceId: string;
  marketHashName: string;
  iconUrl: string;
  inspectLink: string | null;
  stickers: string[];
  nameTag: string | null;
  tradable: boolean;
}

export type InventoryResult =
  | { status: "ok"; items: Cs2InventoryItem[]; rawHash: string }
  | { status: "private" }
  | { status: "error"; reason: "rate_limited" | "unavailable" };

export type MatchItemFn = (
  item: Pick<Cs2Item, "marketHashName" | "stickers" | "nameTag">,
  items: Cs2InventoryItem[],
) => Cs2InventoryItem | null;

export interface ShippedCs2Order {
  orderPda: string;
  item: Cs2Item;
  buyerSteamId64: string;
  sellerSteamId64: string;
  order: OrderAccount;
  /** Optional listing title (defaults to `item.marketHashName`). */
  title?: string | null;
  /** Optional public order URL (defaults to `${siteUrl}/p/${orderPda}`). */
  orderUrl?: string;
}

export interface Cs2DeliveryDeps {
  listShippedCs2Orders(): Promise<ShippedCs2Order[]>;
  readInventory(steamId64: string, opts?: { fresh?: boolean }): Promise<InventoryResult>;
  matchItem: MatchItemFn;
  saveSnapshot(s: InventorySnapshot): Promise<void>;
  lastSnapshots(orderPda: string): Promise<InventorySnapshot[]>;
  markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult>;
  sendMail(m: Mail, orderPda: string): Promise<void>;
  now(): bigint;
  /** Pause between distinct Steam inventory requests to avoid 429s. */
  delayMs?: number;
  sleep?(ms: number): Promise<void>;
  /** Base site URL used to build order links in emails. */
  siteUrl?: string;
}

export type Cs2OrderAction =
  | "marked"
  | "already"
  | "skipped"
  | "private_notified"
  | "reversal_notified"
  | "steam_error"
  | "no_change"
  | "error";

export interface Cs2OrderResult {
  orderPda: string;
  buyerStatus: SnapshotStatus;
  sellerStatus: SnapshotStatus;
  action: Cs2OrderAction;
  markResult?: MarkDeliveredResult;
  mailsSent: number;
  mailsFailed: number;
  error?: string;
}

export interface Cs2TrackerResult {
  ordersChecked: number;
  steamReads: number;
  marked: number;
  already: number;
  skipped: number;
  privateNotified: number;
  reversalsNotified: number;
  steamErrors: number;
  errors: number;
  results: Cs2OrderResult[];
}

export const STEAM_REQUEST_DELAY_MS = 1_500;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function toSnapshot(
  orderPda: string,
  side: SnapshotSide,
  steamId64: string,
  takenAt: string,
  result: InventoryResult,
  item: Cs2Item,
  matchItem: MatchItemFn,
): InventorySnapshot {
  if (result.status === "private") {
    return { orderPda, side, steamId64, takenAt, status: "private", matchedAsset: null, rawHash: null };
  }
  if (result.status === "error") {
    return { orderPda, side, steamId64, takenAt, status: "error", matchedAsset: null, rawHash: null };
  }
  const matched = matchItem(item, result.items);
  return {
    orderPda,
    side,
    steamId64,
    takenAt,
    status: matched ? "present" : "absent",
    matchedAsset: matched ? { ...matched } : null,
    rawHash: result.rawHash,
  };
}

function chronological(snapshots: readonly InventorySnapshot[]): InventorySnapshot[] {
  return [...snapshots].sort((a, b) => a.takenAt.localeCompare(b.takenAt));
}

/**
 * True if the item had previously been seen in the buyer's inventory and has
 * not yet been flagged as returned to the seller in an earlier snapshot.
 */
function isNewReversal(
  ordered: readonly InventorySnapshot[],
  buyerStatus: SnapshotStatus,
  sellerStatus: SnapshotStatus,
): boolean {
  if (buyerStatus !== "absent" || sellerStatus !== "present") return false;
  const firstBuyerPresent = ordered.find((s) => s.side === "buyer" && s.status === "present");
  if (!firstBuyerPresent) return false;
  const alreadyReturned = ordered.some(
    (s) => s.side === "seller" && s.status === "present" && s.takenAt > firstBuyerPresent.takenAt,
  );
  return !alreadyReturned;
}

/** True if the most recent non-error buyer snapshot was already `private`. */
function wasAlreadyPrivate(ordered: readonly InventorySnapshot[]): boolean {
  for (let i = ordered.length - 1; i >= 0; i--) {
    const s = ordered[i]!;
    if (s.side !== "buyer" || s.status === "error") continue;
    return s.status === "private";
  }
  return false;
}

export function createCs2Tracker(deps: Cs2DeliveryDeps): { run(): Promise<Cs2TrackerResult> } {
  const delayMs = deps.delayMs ?? STEAM_REQUEST_DELAY_MS;
  const sleep = deps.sleep ?? defaultSleep;
  const baseUrl = (deps.siteUrl ?? defaultSiteUrl()).replace(/\/$/, "");

  async function run(): Promise<Cs2TrackerResult> {
    const orders = await deps.listShippedCs2Orders();
    // Respect Steam rate limits: at most one inventory fetch per SteamID per run.
    const cache = new Map<string, InventoryResult>();
    let steamReads = 0;

    async function readOnce(steamId64: string): Promise<InventoryResult> {
      const cached = cache.get(steamId64);
      if (cached) return cached;
      if (steamReads > 0 && delayMs > 0) await sleep(delayMs);
      steamReads++;
      let result: InventoryResult;
      try {
        result = await deps.readInventory(steamId64, { fresh: true });
      } catch {
        result = { status: "error", reason: "unavailable" };
      }
      cache.set(steamId64, result);
      return result;
    }

    const results: Cs2OrderResult[] = [];

    for (const entry of orders) {
      const { orderPda, item, buyerSteamId64, sellerSteamId64, order } = entry;
      const now = deps.now();
      const takenAt = new Date(Number(now) * 1000).toISOString();
      const mailCtx: MailContext = {
        product: entry.title ?? item.marketHashName,
        orderUrl: entry.orderUrl ?? `${baseUrl}/p/${orderPda}`,
      };

      let mailsSent = 0;
      let mailsFailed = 0;
      const trySend = async (m: Mail) => {
        try {
          await deps.sendMail(m, orderPda);
          mailsSent++;
        } catch {
          mailsFailed++;
        }
      };

      try {
        const previous = chronological(await deps.lastSnapshots(orderPda));
        const buyerInv = await readOnce(buyerSteamId64);
        const sellerInv = await readOnce(sellerSteamId64);

        const buyerSnap = toSnapshot(orderPda, "buyer", buyerSteamId64, takenAt, buyerInv, item, deps.matchItem);
        const sellerSnap = toSnapshot(orderPda, "seller", sellerSteamId64, takenAt, sellerInv, item, deps.matchItem);

        await deps.saveSnapshot(buyerSnap);
        await deps.saveSnapshot(sellerSnap);

        // Rule (06 §5.5): `error` snapshots (Steam down / 429) never count as evidence.
        if (buyerSnap.status === "error" || sellerSnap.status === "error") {
          results.push({
            orderPda,
            buyerStatus: buyerSnap.status,
            sellerStatus: sellerSnap.status,
            action: "steam_error",
            mailsSent,
            mailsFailed,
          });
          continue;
        }

        // Case 1: buyer's inventory is private → warn the buyer (once per transition to private).
        if (buyerSnap.status === "private") {
          let action: Cs2OrderAction = "no_change";
          if (!wasAlreadyPrivate(previous)) {
            await trySend(cs2BuyerPrivateMail(mailCtx));
            action = "private_notified";
          }
          results.push({
            orderPda,
            buyerStatus: buyerSnap.status,
            sellerStatus: sellerSnap.status,
            action,
            mailsSent,
            mailsFailed,
          });
          continue;
        }

        // Case 2: item returned to seller after being in buyer's inventory → alert both parties.
        if (isNewReversal(previous, buyerSnap.status, sellerSnap.status)) {
          for (const m of cs2PossibleReversalMails(mailCtx)) {
            await trySend(m);
          }
          results.push({
            orderPda,
            buyerStatus: buyerSnap.status,
            sellerStatus: sellerSnap.status,
            action: "reversal_notified",
            mailsSent,
            mailsFailed,
          });
          continue;
        }

        // Case 3: buyer:present and seller:absent → call markDelivered (07 §4.1).
        // `order.deliveredAt` on-chain is the sole source of truth so a prior
        // `skipped / not_configured` or transient failure is retried on future
        // runs; `markDelivered` itself is idempotent and returns `already`.
        if (buyerSnap.status === "present" && sellerSnap.status === "absent") {
          if (order.deliveredAt > 0n) {
            results.push({
              orderPda,
              buyerStatus: buyerSnap.status,
              sellerStatus: sellerSnap.status,
              action: "already",
              mailsSent,
              mailsFailed,
            });
            continue;
          }

          const markResult = await deps.markDelivered(new PublicKey(orderPda));
          if (markResult.status === "marked") {
            const deadline = claimDeadline({ ...order, deliveredAt: now });
            await trySend(deliveryRegisteredMail(mailCtx, deadline));
            results.push({
              orderPda,
              buyerStatus: buyerSnap.status,
              sellerStatus: sellerSnap.status,
              action: "marked",
              markResult,
              mailsSent,
              mailsFailed,
            });
          } else if (markResult.status === "already") {
            results.push({
              orderPda,
              buyerStatus: buyerSnap.status,
              sellerStatus: sellerSnap.status,
              action: "already",
              markResult,
              mailsSent,
              mailsFailed,
            });
          } else {
            // `skipped` (including `not_configured` on unmigrated devnet) is never an error.
            results.push({
              orderPda,
              buyerStatus: buyerSnap.status,
              sellerStatus: sellerSnap.status,
              action: "skipped",
              markResult,
              mailsSent,
              mailsFailed,
            });
          }
          continue;
        }

        results.push({
          orderPda,
          buyerStatus: buyerSnap.status,
          sellerStatus: sellerSnap.status,
          action: "no_change",
          mailsSent,
          mailsFailed,
        });
      } catch (err) {
        results.push({
          orderPda,
          buyerStatus: "error",
          sellerStatus: "error",
          action: "error",
          mailsSent,
          mailsFailed,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      ordersChecked: orders.length,
      steamReads,
      marked: results.filter((r) => r.action === "marked").length,
      already: results.filter((r) => r.action === "already").length,
      skipped: results.filter((r) => r.action === "skipped").length,
      privateNotified: results.filter((r) => r.action === "private_notified").length,
      reversalsNotified: results.filter((r) => r.action === "reversal_notified").length,
      steamErrors: results.filter((r) => r.action === "steam_error").length,
      errors: results.filter((r) => r.action === "error").length,
      results,
    };
  }

  return { run };
}

// ---------------------------------------------------------------------------
// Supabase snapshot persistence (table added in B-12: 0002_cs2.sql).
// Ready to wire into `GET /api/orders/[pda]/cs2` (B-16) and `B-18` (disputes).
// ---------------------------------------------------------------------------

function isSnapshotSide(v: string): v is SnapshotSide {
  return v === "seller" || v === "buyer";
}

function isSnapshotStatus(v: string): v is SnapshotStatus {
  return v === "present" || v === "absent" || v === "private" || v === "error";
}

function rowToSnapshot(row: {
  order_pda: string;
  side: string;
  steam_id64: string;
  taken_at: string;
  status: string;
  matched_asset: Json | null;
  raw_hash: string | null;
}): InventorySnapshot | null {
  if (!isSnapshotSide(row.side) || !isSnapshotStatus(row.status)) return null;
  const matched =
    row.matched_asset && typeof row.matched_asset === "object" && !Array.isArray(row.matched_asset)
      ? (row.matched_asset as Record<string, unknown>)
      : null;
  return {
    orderPda: row.order_pda,
    side: row.side,
    steamId64: row.steam_id64,
    takenAt: row.taken_at,
    status: row.status,
    matchedAsset: matched,
    rawHash: row.raw_hash,
  };
}

export async function saveInventorySnapshot(snapshot: InventorySnapshot): Promise<void> {
  const db = supabaseAdmin();
  const { error } = await db.from("inventory_snapshots").insert({
    order_pda: snapshot.orderPda,
    side: snapshot.side,
    steam_id64: snapshot.steamId64,
    taken_at: snapshot.takenAt,
    status: snapshot.status,
    matched_asset: snapshot.matchedAsset as Json | null,
    raw_hash: snapshot.rawHash,
  });
  if (error) throw new Error(`inventory_snapshots insert: ${error.message}`, { cause: error });
}

export async function listOrderSnapshots(orderPda: string): Promise<InventorySnapshot[]> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("inventory_snapshots")
    .select("order_pda, side, steam_id64, taken_at, status, matched_asset, raw_hash")
    .eq("order_pda", orderPda)
    .order("taken_at", { ascending: true });
  if (error) throw new Error(`inventory_snapshots select: ${error.message}`, { cause: error });
  return (data ?? []).flatMap((row) => {
    const snap = rowToSnapshot(row);
    return snap ? [snap] : [];
  });
}

/** Latest snapshot for each side of a CS2 order (for `GET /api/orders/[pda]/cs2`). */
export function latestSnapshotsBySide(snapshots: readonly InventorySnapshot[]): {
  buyer: InventorySnapshot | null;
  seller: InventorySnapshot | null;
} | null {
  if (snapshots.length === 0) return null;
  const ordered = chronological(snapshots);
  let buyer: InventorySnapshot | null = null;
  let seller: InventorySnapshot | null = null;
  for (const s of ordered) {
    if (s.side === "buyer") buyer = s;
    else seller = s;
  }
  return { buyer, seller };
}

export async function getLastSnapshot(orderPda: string): Promise<{
  buyer: InventorySnapshot | null;
  seller: InventorySnapshot | null;
} | null> {
  return latestSnapshotsBySide(await listOrderSnapshots(orderPda));
}

// TODO(B-16): wire `runCs2DeliveryTracking()` into `web/app/api/cron/crank/route.ts`
// once B-14 (`readInventory`, `matchItem`) and B-16 (`listShippedCs2Orders`) are merged,
// and connect `getLastSnapshot` into `GET /api/orders/[pda]/cs2`.
