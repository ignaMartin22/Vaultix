import { describe, expect, it } from "vitest";

import { canonicalCs2ListingJson, canonicalListingJson, cs2ListingHash, listingHash, listingHashHex, toHex } from "./listing-hash";

const LISTING = {
  title: "Campera de cuero",
  description: "Talle M, poco uso",
  amount: 45_000_000n,
  photos: ["listings/abc/1.jpg", "listings/abc/2.jpg"],
};

describe("listing hash", () => {
  it("serializes with the canonical key order and no spaces", () => {
    expect(canonicalListingJson(LISTING)).toBe(
      '{"v":1,"title":"Campera de cuero","description":"Talle M, poco uso","amount":"45000000","photos":["listings/abc/1.jpg","listings/abc/2.jpg"]}',
    );
  });

  it("matches a known SHA-256 vector (computed with sha256sum)", async () => {
    expect(await listingHashHex(LISTING)).toBe(
      "85aea6d1293b5da15e3fc38ee4ca7660118e19906b45f0bfc400f72c37390cc5",
    );
    expect((await listingHash(LISTING)).length).toBe(32);
  });

  it("does not depend on the input object's key order", async () => {
    const shuffled = {
      photos: LISTING.photos,
      amount: LISTING.amount,
      description: LISTING.description,
      title: LISTING.title,
    };
    expect(await listingHashHex(shuffled)).toBe(await listingHashHex(LISTING));
  });

  it("changes when any field or the photo order changes", async () => {
    const base = await listingHashHex(LISTING);
    const variants = [
      { ...LISTING, title: "Campera de cuero " },
      { ...LISTING, amount: 45_000_001n },
      { ...LISTING, photos: [...LISTING.photos].reverse() },
    ];
    for (const v of variants) expect(await listingHashHex(v)).not.toBe(base);
  });
});

describe("CS2 listing hash", () => {
  it("matches the UTF-8 v2 vector with the specified field order", async () => {
    const listing = {
      title: "Mi cuchillo ★",
      description: "Edición de prueba",
      amount: 10_000_000n,
      item: {
        assetId: "900001",
        marketHashName: "★ Karambit | Doppler (Factory New)",
        inspectLink: "steam://rungame/730/76561200490290817/+csgo_econ_action_preview%20S76561197960265729A900001D1",
        stickers: ["Sticker A", "Sticker B"],
        nameTag: "Mi cuchillo",
      },
    };
    expect(canonicalCs2ListingJson(listing)).toBe(
      '{"v":2,"category":"cs2","title":"Mi cuchillo ★","description":"Edición de prueba","amount":"10000000","item":{"market_hash_name":"★ Karambit | Doppler (Factory New)","asset_id":"900001","inspect_link":"steam://rungame/730/76561200490290817/+csgo_econ_action_preview%20S76561197960265729A900001D1","stickers":["Sticker A","Sticker B"],"name_tag":"Mi cuchillo"}}',
    );
    expect(toHex(await cs2ListingHash(listing))).toBe("8ecbd9ba652fbe3c56540d56891c17d58cc97ac1bd85720c23aaf340dfa97210");
    const nullable = {
      ...listing,
      title: "Skin de prueba",
      description: "",
      item: { ...listing.item, inspectLink: null, stickers: [], nameTag: null },
    };
    expect(toHex(await cs2ListingHash(nullable))).toBe("2a1bedeee0b062e15b52b4cd28b252a51deae16d617498348015990f46f2d825");
  });
});
