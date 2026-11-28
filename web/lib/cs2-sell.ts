/**
 * Pure helpers of the CS2 `/sell` form (06 W-12): the seller's inventory as
 * the grid shows it, search, the price floor and the deadlines the new order
 * will really have. Kept out of the components to test them.
 */
import { PublicKey } from "@solana/web3.js";

import { AmountParseError, formatUsdc, parseAmount } from "./amounts";
import { CS2_DEADLINES, CS2_MIN_AMOUNT } from "./cs2";
import { sellHref, validatePrice } from "./sell";
import type { ConfigAccount, CreateOrderArgs } from "./vaultix/contract";

// ---------------------------------------------------------------------------
// Wire shapes of Dev 2's routes (docs/devpack/dev-2-steam-y-listings.md)
// ---------------------------------------------------------------------------

/** One item of `GET /api/steam/inventory` (B-14): only `tradable` ones come back. */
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

/** `GET /api/steam/inventory` (B-14). */
export type InventoryResult =
  | { status: "ok"; items: Cs2InventoryItem[]; rawHash: string }
  | { status: "private" } // 403 or success:false
  | { status: "error"; reason: "rate_limited" | "unavailable" };

/** `GET /api/steam/inventory/demo`: a sample inventory that can't be published. */
export interface DemoInventory {
  source: "demo";
  publishable: false;
  items: readonly {
    assetId: string;
    marketHashName: string;
    iconUrl: string | null;
    stickers: readonly string[];
    nameTag: string | null;
  }[];
}

// ---------------------------------------------------------------------------
// The inventory as the grid shows it
// ---------------------------------------------------------------------------

/** An item of the grid. */
export interface InventoryEntry {
  assetId: string;
  marketHashName: string;
  /** Ready to use as `src`; null draws the placeholder. */
  iconUrl: string | null;
  inspectLink: string | null;
  stickers: string[];
  nameTag: string | null;
}

export type InventoryView =
  /** `sample`: the demo inventory, labelled «Inventario de ejemplo» and never published. */
  | { kind: "items"; items: InventoryEntry[]; sample: boolean }
  | { kind: "private" }
  | { kind: "unavailable"; reason: "rate_limited" | "unavailable" };

const STEAM_ICON_BASE = "https://community.cloudflare.steamstatic.com/economy/image/";
/** The only hosts a full icon URL may point at: Steam's image CDNs. */
const STEAM_ICON_HOSTS: ReadonlySet<string> = new Set([
  "community.cloudflare.steamstatic.com",
  "steamcommunity-a.akamaihd.net",
]);

function isSteamIconUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && STEAM_ICON_HOSTS.has(url.hostname);
}

/**
 * Steam's `icon_url` is a path under its image CDN; B-14 may hand it over as
 * that path or already as a full https URL on one of Steam's CDN hosts.
 * Anything else gets the placeholder.
 */
export function steamIconSrc(iconUrl: string | null | undefined): string | null {
  const value = iconUrl?.trim();
  if (!value) return null;
  if (isSteamIconUrl(value)) return value;
  if (/^[\w-]+$/.test(value)) return `${STEAM_ICON_BASE}${value}/360fx360f`;
  return null;
}

function isDemo(input: InventoryResult | DemoInventory): input is DemoInventory {
  return "source" in input && input.source === "demo";
}

/** B-14's result or the demo route → what the grid shows. */
export function inventoryView(input: InventoryResult | DemoInventory): InventoryView {
  if (isDemo(input)) {
    return {
      kind: "items",
      sample: true,
      items: input.items.map((item) => ({
        assetId: item.assetId,
        marketHashName: item.marketHashName,
        iconUrl: steamIconSrc(item.iconUrl),
        inspectLink: null,
        stickers: [...item.stickers],
        nameTag: item.nameTag,
      })),
    };
  }
  switch (input.status) {
    case "ok":
      return {
        kind: "items",
        sample: false,
        // The route already filters them; an item Steam won't trade can't be sold.
        items: input.items
          .filter((item) => item.tradable)
          .map((item) => ({
            assetId: item.assetId,
            marketHashName: item.marketHashName,
            iconUrl: steamIconSrc(item.iconUrl),
            inspectLink: item.inspectLink,
            stickers: item.stickers,
            nameTag: item.nameTag,
          })),
      };
    case "private":
      return { kind: "private" };
    case "error":
      return { kind: "unavailable", reason: input.reason === "rate_limited" ? "rate_limited" : "unavailable" };
    default:
      return { kind: "unavailable", reason: "unavailable" };
  }
}

/** "AK-47 | Redline (Field-Tested)" → weapon, skin and wear, to read at a glance. */
export function splitMarketHashName(name: string): { weapon: string; skin: string | null; wear: string | null } {
  const wearMatch = /\s*\(([^()]+)\)\s*$/.exec(name);
  const base = wearMatch ? name.slice(0, wearMatch.index) : name;
  const bar = base.indexOf(" | ");
  if (bar === -1) return { weapon: name.trim(), skin: null, wear: null };
  return {
    weapon: base.slice(0, bar).trim(),
    skin: base.slice(bar + 3).trim() || null,
    wear: wearMatch ? wearMatch[1].trim() : null,
  };
}

/** Lowercase words without accents: "Ámbar" and "ambar" are the same search. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Items whose name, stickers or name tag contain every word of the query, in
 * any order. "ak47" finds "AK-47" too.
 */
export function searchInventory<T extends Pick<InventoryEntry, "marketHashName" | "stickers" | "nameTag">>(
  items: readonly T[],
  query: string,
): T[] {
  const terms = words(query);
  if (terms.length === 0) return [...items];
  return items.filter((item) => {
    const haystack = words([item.marketHashName, item.nameTag ?? "", ...item.stickers].join(" "));
    const spaced = haystack.join(" ");
    const compact = haystack.join("");
    return terms.every((term) => spaced.includes(term) || compact.includes(term));
  });
}

/**
 * The search field sits inside the sale form, and Enter in a text field
 * submits its form: that would validate, or even create the link. Enter (and
 * the "buscar" key of a phone keyboard) only filters. Returns whether it
 * stopped one. Leaves Enter alone while an IME is composing a word.
 */
export function keepSearchEnterInField(event: {
  key: string;
  nativeEvent: { isComposing: boolean };
  preventDefault(): void;
}): boolean {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return false;
  event.preventDefault();
  return true;
}

// ---------------------------------------------------------------------------
// Price
// ---------------------------------------------------------------------------

/** The price text → units, with the CS2 floor (`CS2_MIN_AMOUNT`) on top of `validatePrice`. */
export function validateCs2Price(text: string, maxOrderAmount: bigint): { amount?: bigint; error?: string } {
  let amount: bigint;
  try {
    amount = parseAmount(text);
  } catch (err) {
    if (err instanceof AmountParseError) return validatePrice(text, maxOrderAmount);
    throw err;
  }
  if (amount < CS2_MIN_AMOUNT) return { error: `El mínimo para un skin es ${formatUsdc(CS2_MIN_AMOUNT)}.` };
  return validatePrice(text, maxOrderAmount);
}

// ---------------------------------------------------------------------------
// Deadlines
// ---------------------------------------------------------------------------

const HOUR = 3_600n;
const DAY = 86_400n;

/** "48 horas" under 3 days, "10 días" from there (whole days). */
export function formatDuration(secs: bigint): string {
  if (secs >= 3n * DAY && secs % DAY === 0n) {
    const n = secs / DAY;
    return `${n} días`;
  }
  const hours = secs / HOUR;
  return hours === 1n ? "1 hora" : `${hours} horas`;
}

/** What the seller is shown before creating the link, and what the order will hold. */
export interface Cs2DeadlinePlan {
  /**
   * The order takes the CS2 deadlines. Only with a delivery oracle in the
   * Config (07 §4.3): the vault in devnet still runs the old version, which
   * ignores per-order deadlines and applies the Config ones.
   */
  perOrder: boolean;
  shipDeadlineSecs: bigint;
  /** Backup window from the dispatch. */
  claimWindowSecs: bigint;
  /** From the detected acceptance; 0n when only the window from the dispatch applies. */
  deliveryWindowSecs: bigint;
}

export function cs2DeadlinePlan(
  config: Pick<ConfigAccount, "deliveryOracle" | "shipDeadlineSecs" | "claimWindowSecs">,
): Cs2DeadlinePlan {
  if (!config.deliveryOracle.equals(PublicKey.default)) return { perOrder: true, ...CS2_DEADLINES };
  // No oracle: nobody can report the delivery, so the window from it never starts.
  return {
    perOrder: false,
    shipDeadlineSecs: config.shipDeadlineSecs,
    claimWindowSecs: config.claimWindowSecs,
    deliveryWindowSecs: 0n,
  };
}

export type Cs2Deadlines = Pick<Cs2DeadlinePlan, "shipDeadlineSecs" | "claimWindowSecs" | "deliveryWindowSecs">;
export type CreateOrderDeadlines = Pick<CreateOrderArgs, "shipDeadlineSecs" | "claimWindowSecs" | "deliveryWindowSecs">;

/** The API's deadlines aren't the ones the seller saw: don't create an order on them. */
export class DeadlinesChangedError extends Error {
  readonly userMessage = "Los plazos de la bóveda cambiaron. Actualizá la página y revisalos antes de crear el link.";
  constructor() {
    super("The listing deadlines differ from the ones shown");
    this.name = "DeadlinesChangedError";
  }
}

/**
 * The deadlines as B-15 sends them: seconds as decimal strings (plain
 * integers are accepted too), the shape pinned in
 * docs/devpack/dev-2-steam-y-listings.md.
 */
export type WireDeadlines = Record<keyof Cs2Deadlines, string | number>;

function seconds(value: unknown, name: string): bigint {
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new Error(`The listing response has no valid ${name}`);
}

/** B-15's `deadlines` → bigint seconds; throws if any is missing or malformed. */
export function parseDeadlines(wire: unknown): Cs2Deadlines {
  const raw = (typeof wire === "object" && wire !== null ? wire : {}) as Partial<WireDeadlines>;
  return {
    shipDeadlineSecs: seconds(raw.shipDeadlineSecs, "shipDeadlineSecs"),
    claimWindowSecs: seconds(raw.claimWindowSecs, "claimWindowSecs"),
    deliveryWindowSecs: seconds(raw.deliveryWindowSecs, "deliveryWindowSecs"),
  };
}

/**
 * The deadlines for `create_order`. With per-order deadlines, the ones the API
 * returned (B-15), after checking they're the ones on screen. Without them,
 * null: the Config values, which is what the seller saw and what the vault
 * applies anyway. The API's are only read when they're used, so a shape
 * change there can't break a sale that ignores them.
 */
export function createOrderDeadlines(plan: Cs2DeadlinePlan, fromApi: unknown): CreateOrderDeadlines {
  if (!plan.perOrder) return { shipDeadlineSecs: null, claimWindowSecs: null, deliveryWindowSecs: null };
  const deadlines = parseDeadlines(fromApi);
  if (
    deadlines.shipDeadlineSecs !== plan.shipDeadlineSecs ||
    deadlines.claimWindowSecs !== plan.claimWindowSecs ||
    deadlines.deliveryWindowSecs !== plan.deliveryWindowSecs
  ) {
    throw new DeadlinesChangedError();
  }
  return deadlines;
}

// ---------------------------------------------------------------------------
// Linking Steam (B-13)
// ---------------------------------------------------------------------------

/** Where Steam's callback comes back to, and where the link step starts from. */
export const CS2_SELL_PATH = sellHref("cs2");

/** `GET /api/steam/login`, coming back to `returnTo` (an internal path). */
export function steamLoginPath(returnTo: string = CS2_SELL_PATH): string {
  return `/api/steam/login?returnTo=${encodeURIComponent(returnTo)}`;
}

export type SteamLinkResult = "linked" | "taken" | "error";

/** `?steam=` after `/api/steam/callback`. */
export function parseSteamLinkResult(value: string | null | undefined): SteamLinkResult | null {
  return value === "linked" || value === "taken" || value === "error" ? value : null;
}

/** Steam's own pages the form links to. */
export const STEAM_PRIVACY_URL = "https://steamcommunity.com/my/edit/settings";
/** The Steam Mobile app, where the Steam Guard Mobile Authenticator lives. */
export const STEAM_MOBILE_URL = "https://store.steampowered.com/mobile";

export function steamProfileUrl(steamId64: string): string {
  return `https://steamcommunity.com/profiles/${encodeURIComponent(steamId64)}`;
}
