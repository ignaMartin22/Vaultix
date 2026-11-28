/**
 * Carrier delivery tracker for physical orders (B-22, specs/07-entrega.md §4.2).
 *
 * Runs inside the daily cron:
 * - Lists `Shipped` orders whose `deliveredAt` is still 0.
 * - Loads each order's `shipments` row (carrier + tracking_number); skips `"otro"`
 *   and orders without a shipment.
 * - Verifies `trackingHash(carrier, tracking_number)` matches `order.trackingHash`
 *   on-chain before querying 17TRACK or marking delivery.
 * - Queries 17TRACK (sending ONLY tracking number + carrier code).
 * - Accepts `"Delivered"` ONLY if `deliveredAtSecs > order.shippedAt` (rejects
 *   reused tracking numbers from old packages).
 * - Calls `markDelivered(orderPda)`. Any failure is isolated per order so the
 *   cron keeps running and the 7-day fallback still applies.
 */
import type { PublicKey } from "@solana/web3.js";

import { toHex } from "../../listing-hash";
import { isCarrier, normalizeTrackingNumber, trackingHash } from "../../tracking";
import type { OrderAccount } from "../../vaultix/contract";
import { readOrdersByStatus } from "../chain";
import { isOracleConfigured, markDelivered, type MarkDeliveredResult } from "../delivery-oracle";
import { serverEnv } from "../env";
import type { Shipment } from "../shipping";
import { supabaseAdmin } from "../supabase";
import {
  createTrack17Client,
  track17CarrierCode,
  track17Key,
  type Track17CheckResult,
  type Track17Query,
} from "./track17";

export interface CarrierTrackingDeps {
  listShippedOrders(): Promise<{ address: PublicKey; account: OrderAccount }[]>;
  getShipment(orderPda: string): Promise<Shipment | null>;
  checkShipments(queries: readonly Track17Query[]): Promise<Map<string, Track17CheckResult>>;
  markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult>;
}

export type CarrierOrderOutcome =
  | { order: string; status: "marked"; signature: string }
  | { order: string; status: "already" }
  | { order: string; status: "registered" }
  | { order: string; status: "pending" | "in_transit" }
  | {
      order: string;
      status: "skipped";
      reason:
        | "already_delivered"
        | "no_tracking_hash"
        | "no_shipment"
        | "unsupported_carrier"
        | "hash_mismatch"
        | "delivered_before_shipped"
        | "not_shipped"
        | "past_fallback"
        | "mock"
        | "not_configured";
    }
  | { order: string; status: "error"; error: string };

export interface CarrierTrackingSummary {
  checked: number;
  marked: number;
  already: number;
  registered: number;
  pending: number;
  skipped: number;
  errors: number;
  results: CarrierOrderOutcome[];
}

export function createCarrierTracker(deps: CarrierTrackingDeps) {
  return async function run(): Promise<CarrierTrackingSummary> {
    const shipped = await deps.listShippedOrders();
    const results: CarrierOrderOutcome[] = [];

    const eligible: {
      address: PublicKey;
      orderPda: string;
      account: OrderAccount;
      shipment: Shipment;
      key: string;
    }[] = [];

    for (const { address, account } of shipped) {
      const orderPda = address.toBase58();
      if (account.deliveredAt > 0n) {
        results.push({ order: orderPda, status: "skipped", reason: "already_delivered" });
        continue;
      }
      if (!account.trackingHash) {
        results.push({ order: orderPda, status: "skipped", reason: "no_tracking_hash" });
        continue;
      }

      let shipment: Shipment | null;
      try {
        shipment = await deps.getShipment(orderPda);
      } catch (err) {
        results.push({
          order: orderPda,
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      if (!shipment) {
        results.push({ order: orderPda, status: "skipped", reason: "no_shipment" });
        continue;
      }
      if (track17CarrierCode(shipment.carrier) === null) {
        results.push({ order: orderPda, status: "skipped", reason: "unsupported_carrier" });
        continue;
      }

      // Anti-fraud check #1: tracking_number + carrier must match on-chain tracking_hash.
      const expectedHash = toHex(await trackingHash(shipment.carrier, shipment.tracking_number));
      if (expectedHash !== toHex(account.trackingHash)) {
        results.push({ order: orderPda, status: "skipped", reason: "hash_mismatch" });
        continue;
      }

      eligible.push({
        address,
        orderPda,
        account,
        shipment,
        key: track17Key(shipment.carrier, normalizeTrackingNumber(shipment.tracking_number)),
      });
    }

    if (eligible.length > 0) {
      const statuses = await deps.checkShipments(
        eligible.map(({ shipment }) => ({
          carrier: shipment.carrier,
          number: shipment.tracking_number,
        })),
      );

      for (const item of eligible) {
        const outcome = statuses.get(item.key);
        if (!outcome || outcome.status === "pending") {
          results.push({ order: item.orderPda, status: "pending" });
          continue;
        }
        if (outcome.status === "in_transit") {
          results.push({ order: item.orderPda, status: "in_transit" });
          continue;
        }
        if (outcome.status === "registered") {
          results.push({ order: item.orderPda, status: "registered" });
          continue;
        }
        if (outcome.status === "unsupported") {
          results.push({ order: item.orderPda, status: "skipped", reason: "unsupported_carrier" });
          continue;
        }
        if (outcome.status === "error") {
          results.push({ order: item.orderPda, status: "error", error: outcome.error });
          continue;
        }

        // Anti-fraud check #2: delivered event must happen strictly after shippedAt.
        if (outcome.deliveredAtSecs <= item.account.shippedAt) {
          results.push({ order: item.orderPda, status: "skipped", reason: "delivered_before_shipped" });
          continue;
        }

        try {
          const marked = await deps.markDelivered(item.address);
          if (marked.status === "marked") {
            results.push({ order: item.orderPda, status: "marked", signature: marked.signature });
          } else if (marked.status === "already") {
            results.push({ order: item.orderPda, status: "already" });
          } else {
            results.push({ order: item.orderPda, status: "skipped", reason: marked.reason });
          }
        } catch (err) {
          results.push({
            order: item.orderPda,
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return {
      checked: eligible.length,
      marked: results.filter((r) => r.status === "marked").length,
      already: results.filter((r) => r.status === "already").length,
      registered: results.filter((r) => r.status === "registered").length,
      pending: results.filter((r) => r.status === "pending" || r.status === "in_transit").length,
      skipped: results.filter((r) => r.status === "skipped").length,
      errors: results.filter((r) => r.status === "error").length,
      results,
    };
  };
}

function defaultDeps(apiKey: string): CarrierTrackingDeps {
  const db = supabaseAdmin();
  const track17 = createTrack17Client({ apiKey });
  return {
    listShippedOrders: () => readOrdersByStatus("Shipped"),
    async getShipment(orderPda) {
      const { data, error } = await db
        .from("shipments")
        .select("carrier, tracking_number")
        .eq("order_pda", orderPda)
        .maybeSingle();
      if (error) throw new Error(`shipments select: ${error.message}`, { cause: error });
      return data && isCarrier(data.carrier)
        ? { carrier: data.carrier, tracking_number: data.tracking_number }
        : null;
    },
    checkShipments: (queries) => track17.checkShipments(queries),
    markDelivered,
  };
}

export type CarrierTrackingRunResult =
  | CarrierTrackingSummary
  | { skipped: true; reason: "missing_api_key" | "oracle_not_configured" };

export interface CarrierRunGuardDeps {
  track17ApiKey?: string;
  isOracleConfigured(): Promise<boolean>;
  run(apiKey: string): Promise<CarrierTrackingSummary>;
}

/**
 * Guards the 17TRACK run so we never spend the free monthly registration quota
 * when either `TRACK17_API_KEY` is missing or the delivery oracle cannot sign
 * (unset secret, mock mode, or legacy unmigrated Config).
 */
export async function runGuardedCarrierTracking(
  deps: CarrierRunGuardDeps,
): Promise<CarrierTrackingRunResult> {
  if (!deps.track17ApiKey) return { skipped: true, reason: "missing_api_key" };
  if (!(await deps.isOracleConfigured())) {
    return { skipped: true, reason: "oracle_not_configured" };
  }
  return deps.run(deps.track17ApiKey);
}

export async function runCarrierTracking(): Promise<CarrierTrackingRunResult> {
  return runGuardedCarrierTracking({
    track17ApiKey: serverEnv().track17ApiKey,
    isOracleConfigured,
    run: (apiKey) => createCarrierTracker(defaultDeps(apiKey))(),
  });
}
