/**
 * 17TRACK API v2.2 adapter for Argentine carriers (B-22, specs/07-entrega.md §4.2).
 *
 * Privacy invariant: only the normalized tracking number and numeric carrier
 * code are ever sent to 17TRACK — never names, addresses or `shipping_info`.
 *
 * Official carrier list source (verified against apicarrier.all.json):
 * https://res.17track.net/asset/carrier/info/apicarrier.all.json
 */
import { normalizeTrackingNumber, type Carrier } from "../../tracking";

export const TRACK17_BASE_URL = "https://api.17track.net/track/v2.2";
export const TRACK17_MAX_BATCH = 40;
export const TRACK17_TIMEOUT_MS = 10_000;
export const TRACK17_NOT_REGISTERED_CODE = -18019902;
export const TRACK17_NO_INFO_YET_CODE = -18019909;

/**
 * Carrier code mapping verified against the official 17TRACK carrier list:
 * https://res.17track.net/asset/carrier/info/apicarrier.all.json
 * - 100497: Andreani (AR)
 * - 100199: OCA (AR)
 * - 1121:   Correo Argentino (AR)
 * `"otro"` is intentionally omitted so it always falls back to the 7-day window.
 */
export const TRACK17_CARRIER_CODES: Partial<Record<Carrier, number>> = {
  andreani: 100497,
  oca: 100199,
  correo_argentino: 1121,
};

export interface Track17Query {
  number: string;
  carrier: Carrier;
}

export type Track17CheckResult =
  | { status: "delivered"; deliveredAtSecs: bigint }
  | { status: "in_transit"; rawStatus: string }
  | { status: "registered" }
  | { status: "pending" }
  | { status: "unsupported" }
  | { status: "error"; error: string };

interface Track17Event {
  time_utc?: string | null;
  time_iso?: string | null;
  stage?: string | number | null;
}

interface Track17Provider {
  events?: Track17Event[] | null;
}

interface Track17Milestone {
  key_stage?: string | null;
  time_utc?: string | null;
  time_iso?: string | null;
}

export interface Track17TrackInfo {
  latest_status?: {
    status?: string | null;
    sub_status?: string | null;
  } | null;
  latest_event?: Track17Event | null;
  milestone?: Track17Milestone[] | null;
  tracking?: {
    providers?: Track17Provider[] | null;
  } | null;
  providers?: Track17Provider[] | null;
}

interface Track17AcceptedItem {
  number?: string;
  carrier?: number;
  track_info?: Track17TrackInfo | null;
}

interface Track17RejectedItem {
  number?: string;
  error?: {
    code?: number;
    message?: string;
  } | null;
}

interface Track17Response {
  code?: number;
  data?: {
    accepted?: Track17AcceptedItem[];
    rejected?: Track17RejectedItem[];
  };
}

export function track17CarrierCode(carrier: Carrier): number | null {
  return TRACK17_CARRIER_CODES[carrier] ?? null;
}

function parseTimestampSecs(value: string | null | undefined): bigint | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return BigInt(Math.floor(ms / 1000));
}

/**
 * Extracts the delivery timestamp (unix seconds) when 17TRACK reports
 * `latest_status.status === "Delivered"`. Returns `null` if not delivered or
 * if no parseable timestamp is present (so callers refuse to mark without
 * verifying the event occurred after `shippedAt`).
 *
 * Always prefers `time_utc` over `time_iso`: if 17TRACK omits a timezone
 * offset on `time_iso`, `Date.parse` treats it as UTC on Vercel (~3 h off
 * Argentina local time), whereas `time_utc` is unambiguously UTC.
 */
export function extractDeliveredAtSecs(trackInfo: Track17TrackInfo | null | undefined): bigint | null {
  if (trackInfo?.latest_status?.status !== "Delivered") return null;

  const fromLatest =
    parseTimestampSecs(trackInfo.latest_event?.time_utc) ?? parseTimestampSecs(trackInfo.latest_event?.time_iso);
  if (fromLatest !== null) return fromLatest;

  for (const m of trackInfo.milestone ?? []) {
    if (m.key_stage === "Delivered") {
      const ts = parseTimestampSecs(m.time_utc) ?? parseTimestampSecs(m.time_iso);
      if (ts !== null) return ts;
    }
  }

  const providers = trackInfo.tracking?.providers ?? trackInfo.providers ?? [];
  for (const provider of providers) {
    const events = provider.events ?? [];
    for (const event of events) {
      if (event.stage === "Delivered" || event.stage === 4) {
        const ts = parseTimestampSecs(event.time_utc) ?? parseTimestampSecs(event.time_iso);
        if (ts !== null) return ts;
      }
    }
  }
  return null;
}

export function track17Key(carrier: Carrier, number: string): string {
  return `${carrier}:${normalizeTrackingNumber(number)}`;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface Track17ClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function createTrack17Client({
  apiKey,
  baseUrl = TRACK17_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = TRACK17_TIMEOUT_MS,
}: Track17ClientOptions) {
  async function post(path: "/gettrackinfo" | "/register", payload: { number: string; carrier: number }[]) {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "17token": apiKey,
      },
      // Privacy: only tracking number and carrier code are ever transmitted.
      body: JSON.stringify(payload),
      // Bound each request so a stalled 17TRACK endpoint never burns Vercel's cron timeout.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`17TRACK ${path} HTTP ${res.status}`);
    }
    const json = (await res.json()) as Track17Response;
    if (json.code !== 0) {
      throw new Error(`17TRACK ${path} error code ${String(json.code)}`);
    }
    return json.data ?? {};
  }

  /**
   * Queries tracking status for a list of shipments. Never throws on network or
   * rate-limit errors: failed items are returned with `{ status: "error" }` so
   * the daily cron keeps running and retries next run.
   */
  async function checkShipments(queries: readonly Track17Query[]): Promise<Map<string, Track17CheckResult>> {
    const results = new Map<string, Track17CheckResult>();
    const supported: { key: string; number: string; carrierCode: number }[] = [];

    for (const q of queries) {
      const normalized = normalizeTrackingNumber(q.number);
      const key = track17Key(q.carrier, normalized);
      if (results.has(key)) continue;
      const carrierCode = track17CarrierCode(q.carrier);
      if (carrierCode === null) {
        results.set(key, { status: "unsupported" });
        continue;
      }
      supported.push({ key, number: normalized, carrierCode });
    }

    for (const batch of chunk(supported, TRACK17_MAX_BATCH)) {
      const byNumber = new Map(batch.map((item) => [item.number, item]));
      let data: NonNullable<Track17Response["data"]>;
      try {
        data = await post(
          "/gettrackinfo",
          batch.map(({ number, carrierCode }) => ({ number, carrier: carrierCode })),
        );
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        for (const item of batch) results.set(item.key, { status: "error", error });
        continue;
      }

      for (const accepted of data.accepted ?? []) {
        const item = accepted.number ? byNumber.get(normalizeTrackingNumber(accepted.number)) : undefined;
        if (!item) continue;
        const rawStatus = accepted.track_info?.latest_status?.status ?? "Unknown";
        if (rawStatus === "Delivered") {
          const deliveredAtSecs = extractDeliveredAtSecs(accepted.track_info);
          if (deliveredAtSecs !== null) {
            results.set(item.key, { status: "delivered", deliveredAtSecs });
          } else {
            results.set(item.key, { status: "error", error: "Delivered status missing timestamp" });
          }
        } else {
          results.set(item.key, { status: "in_transit", rawStatus });
        }
      }

      const toRegister: typeof batch = [];
      for (const rejected of data.rejected ?? []) {
        const item = rejected.number ? byNumber.get(normalizeTrackingNumber(rejected.number)) : undefined;
        if (!item) continue;
        const code = rejected.error?.code;
        if (code === TRACK17_NOT_REGISTERED_CODE) {
          toRegister.push(item);
        } else if (code === TRACK17_NO_INFO_YET_CODE) {
          results.set(item.key, { status: "pending" });
        } else {
          results.set(item.key, {
            status: "error",
            error: rejected.error?.message ?? `17TRACK rejected (${String(code ?? "unknown")})`,
          });
        }
      }

      if (toRegister.length > 0) {
        try {
          const reg = await post(
            "/register",
            toRegister.map(({ number, carrierCode }) => ({ number, carrier: carrierCode })),
          );
          for (const acc of reg.accepted ?? []) {
            const item = acc.number ? byNumber.get(normalizeTrackingNumber(acc.number)) : undefined;
            if (item) results.set(item.key, { status: "registered" });
          }
          for (const rej of reg.rejected ?? []) {
            const item = rej.number ? byNumber.get(normalizeTrackingNumber(rej.number)) : undefined;
            if (item) {
              results.set(item.key, {
                status: "error",
                error: rej.error?.message ?? `17TRACK register rejected (${String(rej.error?.code ?? "unknown")})`,
              });
            }
          }
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          for (const item of toRegister) results.set(item.key, { status: "error", error });
        }
      }

      // Ensure every queried item gets a deterministic outcome.
      for (const item of batch) {
        if (!results.has(item.key)) {
          results.set(item.key, { status: "pending" });
        }
      }
    }

    return results;
  }

  return { checkShipments };
}
