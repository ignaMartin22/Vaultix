import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import { CS2_DEADLINES, CS2_MIN_AMOUNT } from "./cs2";
import { createCs2Draft } from "./cs2-listings-client";
import {
  CS2_SELL_PATH,
  createOrderDeadlines,
  cs2DeadlinePlan,
  DeadlinesChangedError,
  formatDuration,
  inventoryView,
  keepSearchEnterInField,
  parseDeadlines,
  parseSteamLinkResult,
  searchInventory,
  splitMarketHashName,
  steamIconSrc,
  steamLoginPath,
  validateCs2Price,
  type Cs2InventoryItem,
  type InventoryEntry,
} from "./cs2-sell";
import { cs2ListingHash } from "./listing-hash";
import { demoInventory } from "./server/steam-demo";
import {
  getLinkedSteamId,
  getSellerInventory,
  MOCK_STEAM_ID64,
  parseMockInventoryScenario,
  setMockSteamId,
  steamLinkUrl,
  steamReturnTo,
} from "./steam-client";
import { DEFAULT_PROTOCOL } from "./vaultix/contract";
import { MockVaultixClient } from "./vaultix/mock";
import { orderPda } from "./vaultix/pdas";

const MAX = 500_000_000n;
/** `CS2_DEADLINES` as B-15 sends them (docs/devpack/dev-2-steam-y-listings.md). */
const WIRE = { shipDeadlineSecs: "172800", claimWindowSecs: "864000", deliveryWindowSecs: "691200" };

function item(overrides: Partial<Cs2InventoryItem> = {}): Cs2InventoryItem {
  return {
    assetId: "1",
    classId: "c",
    instanceId: "0",
    marketHashName: "AK-47 | Redline (Field-Tested)",
    iconUrl: "abc-DEF_123",
    inspectLink: null,
    stickers: [],
    nameTag: null,
    tradable: true,
    ...overrides,
  };
}

describe("validateCs2Price", () => {
  it("accepts 10 USDC and up, in units", () => {
    expect(validateCs2Price("10", MAX)).toEqual({ amount: CS2_MIN_AMOUNT });
    expect(validateCs2Price("45,50", MAX)).toEqual({ amount: 45_500_000n });
    expect(validateCs2Price("500", MAX)).toEqual({ amount: MAX });
  });

  it("explains the floor below 10 USDC, zero included", () => {
    const floor = "El mínimo para un skin es USDC 10.00.";
    expect(validateCs2Price("9,999999", MAX)).toEqual({ error: floor });
    expect(validateCs2Price("0", MAX)).toEqual({ error: floor });
    expect(validateCs2Price("1", MAX)).toEqual({ error: floor });
  });

  it("keeps the general rules: max, digits and decimals", () => {
    expect(validateCs2Price("500,01", MAX).error).toBe("El máximo por link es USDC 500.00.");
    expect(validateCs2Price("diez", MAX).error).toMatch(/con números/);
    expect(validateCs2Price("10,1234567", MAX).error).toMatch(/6 decimales/);
    expect(validateCs2Price("", MAX).error).toBe("Poné el precio.");
  });
});

describe("inventoryView", () => {
  it("maps B-14's states to the screen's", () => {
    expect(inventoryView({ status: "private" })).toEqual({ kind: "private" });
    expect(inventoryView({ status: "error", reason: "rate_limited" })).toEqual({
      kind: "unavailable",
      reason: "rate_limited",
    });
    expect(inventoryView({ status: "error", reason: "unavailable" })).toEqual({
      kind: "unavailable",
      reason: "unavailable",
    });
  });

  it("treats an unknown answer as Steam unavailable", () => {
    const weird = { status: "maintenance" } as unknown as Parameters<typeof inventoryView>[0];
    expect(inventoryView(weird)).toEqual({ kind: "unavailable", reason: "unavailable" });
  });

  it("keeps only tradable items, publishable, with their image", () => {
    const view = inventoryView({
      status: "ok",
      rawHash: "h",
      items: [item({ assetId: "1", stickers: ["Crown (Foil)"] }), item({ assetId: "2", tradable: false })],
    });
    expect(view).toEqual({
      kind: "items",
      sample: false,
      items: [
        {
          assetId: "1",
          marketHashName: "AK-47 | Redline (Field-Tested)",
          iconUrl: "https://community.cloudflare.steamstatic.com/economy/image/abc-DEF_123/360fx360f",
          inspectLink: null,
          stickers: ["Crown (Foil)"],
          nameTag: null,
        },
      ],
    });
  });

  it("marks the demo route as a sample with placeholders", () => {
    const view = inventoryView(demoInventory);
    expect(view.kind).toBe("items");
    if (view.kind !== "items") return;
    expect(view.sample).toBe(true);
    expect(view.items.map((i) => i.assetId)).toEqual(demoInventory.items.map((i) => i.assetId));
    expect(view.items.every((i) => i.iconUrl === null)).toBe(true);
    expect(view.items[0]).toMatchObject({ stickers: ["Cometa", "Órbita"], nameTag: "Atardecer" });
  });
});

describe("steamIconSrc", () => {
  it("builds Steam's CDN URL from the icon path", () => {
    expect(steamIconSrc("-9a81dlWLwJ2UUGcVs_nsVtzdOEdtWwKGZZLQHTxDZ7I56KU0Zwwo4NUX4oFJZEHLbXH5ApeO4YmlhxYQknCRvCo04DEVlxkKgpot7HxfDhjxszJemkV09-5lpKKqPrxN7LEmyVQ7MEpiLuSrYmnjQO3-UdsZGHyd4_Bd1RvNQ7T_FDrw-_ng5Pu75iY1zI97bhLsvQz")).toMatch(
      /^https:\/\/community\.cloudflare\.steamstatic\.com\/economy\/image\/-9a81.*\/360fx360f$/,
    );
  });

  it("keeps a full https URL on one of Steam's CDN hosts", () => {
    const cloudflare = "https://community.cloudflare.steamstatic.com/economy/image/abc/360fx360f";
    const akamai = "https://steamcommunity-a.akamaihd.net/economy/image/abc/360fx360f";
    expect(steamIconSrc(cloudflare)).toBe(cloudflare);
    expect(steamIconSrc(akamai)).toBe(akamai);
  });

  it("rejects full URLs that are not https on a Steam CDN host", () => {
    expect(steamIconSrc("https://cdn.example/icon.png")).toBeNull();
    expect(steamIconSrc("http://community.cloudflare.steamstatic.com/economy/image/abc")).toBeNull();
    expect(steamIconSrc("http://steamcommunity-a.akamaihd.net/economy/image/abc")).toBeNull();
    expect(steamIconSrc("https://community.cloudflare.steamstatic.com.evil.com/economy/image/abc")).toBeNull();
    expect(steamIconSrc("https://evil.com/?community.cloudflare.steamstatic.com")).toBeNull();
    expect(steamIconSrc("https://evil.com/community.cloudflare.steamstatic.com/icon.png")).toBeNull();
    expect(steamIconSrc("javascript:alert(1)")).toBeNull();
    expect(steamIconSrc("javascript://community.cloudflare.steamstatic.com/%0aalert(1)")).toBeNull();
  });

  it("falls back to the placeholder for null, empty or odd values", () => {
    expect(steamIconSrc(null)).toBeNull();
    expect(steamIconSrc(undefined)).toBeNull();
    expect(steamIconSrc("")).toBeNull();
    expect(steamIconSrc("  ")).toBeNull();
    expect(steamIconSrc("http://insecure/icon.png")).toBeNull();
    expect(steamIconSrc("javascript:alert(1)")).toBeNull();
  });
});

describe("searchInventory", () => {
  const entries: InventoryEntry[] = [
    { assetId: "1", marketHashName: "AK-47 | Redline (Field-Tested)", iconUrl: null, inspectLink: null, stickers: ["Crown (Foil)"], nameTag: null },
    { assetId: "2", marketHashName: "AWP | Asiimov (Battle-Scarred)", iconUrl: null, inspectLink: null, stickers: [], nameTag: "La del domingo" },
    { assetId: "3", marketHashName: "Carabina | Ámbar", iconUrl: null, inspectLink: null, stickers: [], nameTag: null },
    { assetId: "4", marketHashName: "StatTrak™ AK-47 | Slate (Minimal Wear)", iconUrl: null, inspectLink: null, stickers: [], nameTag: null },
  ];
  const ids = (query: string) => searchInventory(entries, query).map((e) => e.assetId);

  it("returns everything for an empty query", () => {
    expect(ids("")).toEqual(["1", "2", "3", "4"]);
    expect(ids("   ")).toEqual(["1", "2", "3", "4"]);
  });

  it("matches every word, in any order, ignoring case and punctuation", () => {
    expect(ids("ak")).toEqual(["1", "4"]);
    expect(ids("redline ak")).toEqual(["1"]);
    expect(ids("AK-47 | Slate")).toEqual(["4"]);
    expect(ids("ak47")).toEqual(["1", "4"]);
    expect(ids("field tested")).toEqual(["1"]);
  });

  it("searches stickers and name tags too", () => {
    expect(ids("crown")).toEqual(["1"]);
    expect(ids("domingo")).toEqual(["2"]);
  });

  it("ignores accents both ways", () => {
    expect(ids("ambar")).toEqual(["3"]);
    expect(ids("ÁMBAR")).toEqual(["3"]);
  });

  it("finds nothing when a word doesn't match", () => {
    expect(ids("ak dragon")).toEqual([]);
  });
});

describe("splitMarketHashName", () => {
  it("splits weapon, skin and wear", () => {
    expect(splitMarketHashName("AK-47 | Redline (Field-Tested)")).toEqual({
      weapon: "AK-47",
      skin: "Redline",
      wear: "Field-Tested",
    });
    expect(splitMarketHashName("★ Karambit | Doppler (Factory New)")).toEqual({
      weapon: "★ Karambit",
      skin: "Doppler",
      wear: "Factory New",
    });
  });

  it("keeps names without a skin or a wear whole", () => {
    expect(splitMarketHashName("Carabina | Ámbar")).toEqual({ weapon: "Carabina", skin: "Ámbar", wear: null });
    expect(splitMarketHashName("Operation Breakout Weapon Case")).toEqual({
      weapon: "Operation Breakout Weapon Case",
      skin: null,
      wear: null,
    });
    expect(splitMarketHashName("Sealed Graffiti (Lambda)")).toEqual({ weapon: "Sealed Graffiti (Lambda)", skin: null, wear: null });
  });
});

describe("formatDuration", () => {
  it("speaks hours under 3 days and days from there", () => {
    expect(formatDuration(CS2_DEADLINES.shipDeadlineSecs)).toBe("48 horas");
    expect(formatDuration(CS2_DEADLINES.claimWindowSecs)).toBe("10 días");
    expect(formatDuration(CS2_DEADLINES.deliveryWindowSecs)).toBe("8 días");
    expect(formatDuration(DEFAULT_PROTOCOL.shipDeadlineSecs)).toBe("5 días");
    expect(formatDuration(604_800n)).toBe("7 días");
    expect(formatDuration(86_400n)).toBe("24 horas");
    expect(formatDuration(3_600n)).toBe("1 hora");
  });
});

describe("cs2DeadlinePlan and createOrderDeadlines", () => {
  const legacyConfig = {
    deliveryOracle: PublicKey.default,
    shipDeadlineSecs: 432_000n,
    claimWindowSecs: 604_800n,
  };
  const v2Config = { ...legacyConfig, deliveryOracle: Keypair.generate().publicKey };

  it("uses the CS2 deadlines when the vault takes per-order deadlines", () => {
    const plan = cs2DeadlinePlan(v2Config);
    expect(plan).toEqual({ perOrder: true, ...CS2_DEADLINES });
    expect(createOrderDeadlines(plan, WIRE)).toEqual({ ...CS2_DEADLINES });
  });

  it("shows the Config deadlines in a vault without them (devnet) and sends none", () => {
    const plan = cs2DeadlinePlan(legacyConfig);
    // 5 días y 7 desde el envío: no 48 h / 10 días, which that order won't have.
    expect(plan).toEqual({ perOrder: false, shipDeadlineSecs: 432_000n, claimWindowSecs: 604_800n, deliveryWindowSecs: 0n });
    const none = { shipDeadlineSecs: null, claimWindowSecs: null, deliveryWindowSecs: null };
    expect(createOrderDeadlines(plan, WIRE)).toEqual(none);
    // The API's deadlines aren't read there: another shape can't break the sale.
    expect(createOrderDeadlines(plan, undefined)).toEqual(none);
    expect(createOrderDeadlines(plan, { ship: 1 })).toEqual(none);
    expect(createOrderDeadlines(plan, "172800")).toEqual(none);
  });

  it("does read them when the order takes them, and fails on a bad shape", () => {
    const plan = cs2DeadlinePlan(v2Config);
    expect(() => createOrderDeadlines(plan, undefined)).toThrow(/shipDeadlineSecs/);
    expect(() => createOrderDeadlines(plan, { ...WIRE, deliveryWindowSecs: "8d" })).toThrow(/deliveryWindowSecs/);
  });

  it("refuses to create on deadlines other than the ones shown", () => {
    const plan = cs2DeadlinePlan(v2Config);
    expect(() => createOrderDeadlines(plan, { ...WIRE, claimWindowSecs: "604800" })).toThrow(DeadlinesChangedError);
  });
});

describe("Steam link helpers", () => {
  it("comes back to the CS2 form", () => {
    expect(CS2_SELL_PATH).toBe("/sell?category=cs2");
    expect(steamLoginPath()).toBe("/api/steam/login?returnTo=%2Fsell%3Fcategory%3Dcs2");
    const url = new URL(steamLoginPath(), "https://vaultix.app");
    expect(url.searchParams.get("returnTo")).toBe("/sell?category=cs2");
  });

  it("reads the callback's result", () => {
    expect(parseSteamLinkResult("linked")).toBe("linked");
    expect(parseSteamLinkResult("taken")).toBe("taken");
    expect(parseSteamLinkResult("error")).toBe("error");
    expect(parseSteamLinkResult(null)).toBeNull();
    expect(parseSteamLinkResult("TAKEN")).toBeNull();
  });
});

describe("mock Steam client", () => {
  it("links the test SteamID and comes back already linked", async () => {
    setMockSteamId(null);
    expect(await getLinkedSteamId(async () => null)).toBeNull();
    const back = await steamLinkUrl(CS2_SELL_PATH, async () => null);
    expect(back).toBe("/sell?category=cs2&steam=linked");
    // A review on another inventory state keeps it across the link.
    expect(await steamLinkUrl(steamReturnTo("private"), async () => null)).toBe(
      "/sell?category=cs2&mock-inventory=private&steam=linked",
    );
    expect(await getLinkedSteamId(async () => null)).toBe(MOCK_STEAM_ID64);
    setMockSteamId(null);
  });

  it("serves every inventory state, the demo one with the demo route's shape", async () => {
    const view = async (s: string) => inventoryView(await getSellerInventory(async () => null, parseMockInventoryScenario(s)));
    const ok = await view("ok");
    expect(ok.kind === "items" && !ok.sample && ok.items.length > 0).toBe(true);
    expect(await view("empty")).toEqual({ kind: "items", sample: false, items: [] });
    expect(await view("private")).toEqual({ kind: "private" });
    expect(await view("rate_limited")).toEqual({ kind: "unavailable", reason: "rate_limited" });
    expect(await view("unavailable")).toEqual({ kind: "unavailable", reason: "unavailable" });
    expect(await getSellerInventory(async () => null, "demo")).toEqual(demoInventory);
    expect(parseMockInventoryScenario("nope")).toBe("ok");
  });
});

describe("mock CS2 draft", () => {
  const entry: InventoryEntry = {
    assetId: "40000000001",
    marketHashName: "AK-47 | Redline (Field-Tested)",
    iconUrl: null,
    inspectLink: null,
    stickers: ["Crown (Foil)"],
    nameTag: null,
  };

  it("hashes the listing v2 and creates an order the mock accepts with the CS2 deadlines", async () => {
    const seller = Keypair.generate();
    const amount = 45_000_000n;
    const draft = await createCs2Draft({ item: entry, amount, description: "Float 0,18" }, seller.publicKey, async () => null);

    expect(draft.title).toBe(entry.marketHashName);
    expect(draft.deadlines).toEqual(WIRE);
    expect(draft.orderPda.equals(orderPda(seller.publicKey, draft.orderId))).toBe(true);
    expect(draft.listingHash).toEqual(
      await cs2ListingHash({ title: entry.marketHashName, description: "Float 0,18", amount, item: entry }),
    );

    const mock = new MockVaultixClient();
    const config = await mock.getConfig();
    const plan = cs2DeadlinePlan(config!);
    const tx = await mock.buildCreateOrderTx({
      seller: seller.publicKey,
      orderId: draft.orderId,
      amount,
      listingHash: draft.listingHash,
      ...createOrderDeadlines(plan, draft.deadlines),
    });
    tx.partialSign(seller);
    mock.applyTransaction(tx);
    const order = await mock.getOrder(draft.orderPda);
    expect(order).toMatchObject({ status: "Created", ...CS2_DEADLINES });
  });

  it("refuses less than 10 USDC", async () => {
    const seller = Keypair.generate();
    await expect(
      createCs2Draft({ item: entry, amount: CS2_MIN_AMOUNT - 1n, description: "" }, seller.publicKey, async () => null),
    ).rejects.toThrow("El mínimo para un skin es USDC 10.00.");
  });
});

describe("steamReturnTo", () => {
  it("keeps a known mock inventory state and drops anything else", () => {
    expect(steamReturnTo(null)).toBe(CS2_SELL_PATH);
    expect(steamReturnTo("demo")).toBe("/sell?category=cs2&mock-inventory=demo");
    expect(steamReturnTo("rate_limited")).toBe("/sell?category=cs2&mock-inventory=rate_limited");
    expect(steamReturnTo("../admin")).toBe(CS2_SELL_PATH);
  });
});

describe("keepSearchEnterInField", () => {
  function key(k: string, isComposing = false) {
    let prevented = false;
    const event = { key: k, nativeEvent: { isComposing }, preventDefault: () => void (prevented = true) };
    return { stopped: keepSearchEnterInField(event), prevented: () => prevented };
  }

  it("stops Enter (and the phone's search key) from submitting the sale form", () => {
    const enter = key("Enter");
    expect(enter.stopped).toBe(true);
    expect(enter.prevented()).toBe(true);
  });

  it("leaves typing, other keys and an IME composing a word alone", () => {
    for (const k of ["a", "Tab", "ArrowDown", "Escape"]) expect(key(k).prevented()).toBe(false);
    const composing = key("Enter", true);
    expect(composing.stopped).toBe(false);
    expect(composing.prevented()).toBe(false);
  });
});

describe("parseDeadlines", () => {
  it("reads B-15's deadlines as bigint seconds", () => {
    expect(parseDeadlines({ shipDeadlineSecs: "172800", claimWindowSecs: "864000", deliveryWindowSecs: 691200 })).toEqual({
      ...CS2_DEADLINES,
    });
  });

  it("fails when one is missing or malformed", () => {
    expect(() => parseDeadlines(undefined)).toThrow(/shipDeadlineSecs/);
    expect(() => parseDeadlines({ shipDeadlineSecs: "172800", claimWindowSecs: "-1", deliveryWindowSecs: "1" })).toThrow(
      /claimWindowSecs/,
    );
    expect(() => parseDeadlines({ shipDeadlineSecs: 1.5, claimWindowSecs: "1", deliveryWindowSecs: "1" })).toThrow(
      /shipDeadlineSecs/,
    );
  });
});
