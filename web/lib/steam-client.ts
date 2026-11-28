/**
 * Browser side of the Steam routes (B-13, B-14): the user's linked SteamID,
 * linking one, and reading their CS2 inventory. In mock mode it answers
 * locally with the same shapes as Dev 2's routes
 * (docs/devpack/dev-2-steam-y-listings.md), like `listings-client.ts`.
 */
import { apiFetch, ApiClientError, type GetAccessToken } from "./api";
import {
  CS2_SELL_PATH,
  steamLoginPath,
  type Cs2InventoryItem,
  type DemoInventory,
  type InventoryResult,
} from "./cs2-sell";
import { USE_MOCK } from "./vaultix/mode";

/** `GET /api/me` (it also returns `privyUserId`, `pubkey` and `email`). */
interface MeResponse {
  steamId64: string | null;
}

/** The SteamID64 linked to the signed-in profile, or null. */
export async function getLinkedSteamId(getAccessToken: GetAccessToken): Promise<string | null> {
  if (USE_MOCK) return mockSteamId();
  const me = await apiFetch<MeResponse>("/api/me", { getAccessToken });
  return me.steamId64 ?? null;
}

/** `/api/steam/login` answers JSON instead of redirecting, so the token never rides the Steam redirect. */
const acceptJson: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("accept", "application/json");
  return fetch(input, { ...init, headers });
};

/**
 * Where to send the browser to link Steam (B-13): Steam's OpenID page, which
 * comes back to `returnTo` with `?steam=linked|taken|error`. In mock mode it
 * links a test SteamID and returns `returnTo` itself, already linked.
 */
export async function steamLinkUrl(returnTo: string, getAccessToken: GetAccessToken): Promise<string> {
  if (USE_MOCK) {
    setMockSteamId(MOCK_STEAM_ID64);
    const url = new URL(returnTo, "https://vaultix.invalid");
    url.searchParams.set("steam", "linked");
    return url.pathname + url.search;
  }
  const { redirectUrl } = await apiFetch<{ redirectUrl: string }>(steamLoginPath(returnTo), {
    getAccessToken,
    fetchImpl: acceptJson,
  });
  return redirectUrl;
}

/**
 * The seller's tradable items (B-14). While that route isn't deployed, the
 * sample inventory of the demo route, when this environment serves it.
 * Steam being private, down or rate limiting comes back as a result, so the
 * screen can say "hacelo público" or "probá en unos minutos".
 */
export async function getSellerInventory(
  getAccessToken: GetAccessToken,
  mockScenario: MockInventoryScenario = "ok",
): Promise<InventoryResult | DemoInventory> {
  if (USE_MOCK) return mockInventory(mockScenario);
  const real = await readInventoryRoute(getAccessToken);
  if (real !== "missing") return real;
  try {
    return await apiFetch<DemoInventory>("/api/steam/inventory/demo");
  } catch (err) {
    // The demo route answers 404 outside devnet previews: no inventory to show.
    if (err instanceof ApiClientError && err.status === 404) return { status: "error", reason: "unavailable" };
    return steamDown(err);
  }
}

const RESULT_REASONS: readonly string[] = ["rate_limited", "unavailable"];

function isInventoryResult(body: unknown): body is InventoryResult {
  if (typeof body !== "object" || body === null || !("status" in body)) return false;
  const { status } = body as { status: unknown; reason?: unknown; items?: unknown };
  if (status === "private") return true;
  if (status === "error") return RESULT_REASONS.includes(String((body as { reason?: unknown }).reason));
  return status === "ok" && Array.isArray((body as { items?: unknown }).items);
}

/**
 * `GET /api/steam/inventory`, or "missing" when the route doesn't exist yet.
 * B-14's contract gives the body (`InventoryResult`) but not the HTTP status,
 * so a non-2xx answer is read this way (assumptions):
 * - a body that is an `InventoryResult` (e.g. `{ status: "private" }` sent
 *   with Steam's 403) is the result;
 * - any other 403 from this route means the inventory is private, as Steam
 *   says it (the user is signed in and linked before we ask);
 * - 404 is "missing" only when it isn't JSON: Next answers a route that
 *   doesn't exist with its HTML page, and our routes always answer JSON, so
 *   a JSON `not_found` is an API error, never a reason to show the demo.
 */
async function readInventoryRoute(getAccessToken: GetAccessToken): Promise<InventoryResult | "missing"> {
  const seen: { status?: number; json?: boolean; body?: unknown } = {};
  const capture: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    seen.status = res.status;
    seen.json = (res.headers.get("content-type") ?? "").includes("application/json");
    seen.body = seen.json ? await res.clone().json().catch(() => null) : null;
    return res;
  };
  try {
    return await apiFetch<InventoryResult>("/api/steam/inventory", { getAccessToken, fetchImpl: capture });
  } catch (err) {
    if (!(err instanceof ApiClientError) || seen.status === undefined) return steamDown(err);
    if (isInventoryResult(seen.body)) return seen.body;
    if (seen.status === 403) return { status: "private" };
    if (seen.status === 404 && !seen.json) return "missing";
    return steamDown(err);
  }
}

function steamDown(err: unknown): InventoryResult {
  if (err instanceof ApiClientError && err.status === 429) return { status: "error", reason: "rate_limited" };
  if (err instanceof ApiClientError && (err.status === 0 || err.status >= 500)) {
    return { status: "error", reason: "unavailable" };
  }
  throw err;
}

/**
 * Where linking Steam comes back to. In mock mode it keeps `?mock-inventory=`,
 * so the inventory state picked for a review survives the link.
 */
export function steamReturnTo(mockInventory: string | null | undefined): string {
  const scenario = MOCK_INVENTORY_SCENARIOS.find((s) => s === mockInventory);
  if (!USE_MOCK || !scenario) return CS2_SELL_PATH;
  const url = new URL(CS2_SELL_PATH, "https://vaultix.invalid");
  url.searchParams.set("mock-inventory", scenario);
  return url.pathname + url.search;
}

// ---------------------------------------------------------------------------
// Mock mode
// ---------------------------------------------------------------------------

/** A synthetic SteamID64 for the test account. */
export const MOCK_STEAM_ID64 = "76561197960265730";
const MOCK_STEAM_KEY = "vaultix:mock-steam-id64";
let mockLinked: string | null = null;

function mockSteamId(): string | null {
  if (mockLinked) return mockLinked;
  try {
    return window.sessionStorage.getItem(MOCK_STEAM_KEY);
  } catch {
    return null;
  }
}

/** Mock only: links (or with null, unlinks) the test SteamID for this tab. */
export function setMockSteamId(steamId64: string | null): void {
  mockLinked = steamId64;
  try {
    if (steamId64) window.sessionStorage.setItem(MOCK_STEAM_KEY, steamId64);
    else window.sessionStorage.removeItem(MOCK_STEAM_KEY);
  } catch {
    // No storage (tests, private mode): the in-memory value is enough.
  }
}

/** Mock only: every inventory state, picked with `?mock-inventory=` on `/sell?category=cs2`. */
export const MOCK_INVENTORY_SCENARIOS = ["ok", "empty", "private", "rate_limited", "unavailable", "demo"] as const;
export type MockInventoryScenario = (typeof MOCK_INVENTORY_SCENARIOS)[number];

export function parseMockInventoryScenario(value: string | null | undefined): MockInventoryScenario {
  return MOCK_INVENTORY_SCENARIOS.find((s) => s === value) ?? "ok";
}

function mockItem(
  assetId: string,
  marketHashName: string,
  stickers: string[] = [],
  nameTag: string | null = null,
  tradable = true,
): Cs2InventoryItem {
  return {
    assetId,
    classId: `mock-class-${assetId}`,
    instanceId: "0",
    marketHashName,
    // No Steam CDN in mock mode: the grid draws its placeholder.
    iconUrl: "",
    inspectLink: null,
    stickers,
    nameTag,
    tradable,
  };
}

export const MOCK_INVENTORY_ITEMS: readonly Cs2InventoryItem[] = [
  mockItem("40000000001", "AK-47 | Redline (Field-Tested)", ["Crown (Foil)"]),
  mockItem("40000000002", "AWP | Asiimov (Battle-Scarred)", [], "La del domingo"),
  mockItem("40000000003", "USP-S | Kill Confirmed (Minimal Wear)", ["Howling Dawn", "Bish (Holo)", "Flammable (Foil)"]),
  mockItem("40000000004", "M4A1-S | Printstream (Field-Tested)"),
  mockItem("40000000005", "Glock-18 | Water Elemental (Factory New)"),
  mockItem("40000000006", "★ Karambit | Doppler (Factory New)"),
  mockItem("40000000007", "Desert Eagle | Blaze (Factory New)", ["Lambda"]),
  mockItem("40000000008", "StatTrak™ AK-47 | Slate (Minimal Wear)"),
  // Bought a few days ago: Steam won't trade it yet, so it never reaches the grid.
  mockItem("40000000009", "MP9 | Starlight Protector (Factory New)", [], null, false),
];

/** Same shape as `GET /api/steam/inventory/demo` (`web/lib/server/steam-demo.ts`). */
const MOCK_DEMO: DemoInventory = {
  source: "demo",
  publishable: false,
  items: [
    { assetId: "demo-amber-carbine", marketHashName: "Carabina | Ámbar", iconUrl: null, stickers: ["Cometa", "Órbita"], nameTag: "Atardecer" },
    { assetId: "demo-polar-pistol", marketHashName: "Pistola | Polar", iconUrl: null, stickers: [], nameTag: null },
    { assetId: "demo-copper-smg", marketHashName: "Subfusil | Cobre", iconUrl: null, stickers: ["Satélite"], nameTag: null },
  ],
};

function mockInventory(scenario: MockInventoryScenario): InventoryResult | DemoInventory {
  switch (scenario) {
    case "ok":
      return { status: "ok", items: MOCK_INVENTORY_ITEMS.filter((i) => i.tradable), rawHash: "mock" };
    case "empty":
      return { status: "ok", items: [], rawHash: "mock-empty" };
    case "private":
      return { status: "private" };
    case "rate_limited":
    case "unavailable":
      return { status: "error", reason: scenario };
    case "demo":
      return MOCK_DEMO;
  }
}
