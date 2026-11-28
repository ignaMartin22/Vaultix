import { Keypair, type PublicKey } from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";

import { CS2_ACCEPT_WINDOW_SECS, type Cs2Item, type InventorySnapshot } from "../cs2";
import { cs2ListingHash, listingHash } from "../listing-hash";
import { DEFAULT_PROTOCOL, type OrderAccount, type OrderStatus } from "../vaultix/contract";
import type { AuthUser } from "./auth";
import {
  createDisputesApi,
  interpretSnapshotTimeline,
  parseCs2Item,
  parseEvidenceInput,
  steamPartyLinks,
  type DisputesDeps,
  type EvidenceRow,
} from "./disputes";
import { ApiError } from "./errors";
import type { ListingRow } from "./listings";

const k = { seller: Keypair.generate(), buyer: Keypair.generate(), arbiter: Keypair.generate(), other: Keypair.generate() };
const asUser = (kp: Keypair): AuthUser => ({
  privyUserId: kp.publicKey.toBase58(),
  pubkey: kp.publicKey.toBase58(),
  solanaPubkeys: [kp.publicKey.toBase58()],
  email: null,
});
const seller = asUser(k.seller);
const buyer = asUser(k.buyer);
const arbiter = asUser(k.arbiter);
const other = asUser(k.other);
const pda = Keypair.generate().publicKey;

const listing: ListingRow = {
  id: "l1",
  seller_pubkey: seller.pubkey,
  title: "Campera",
  description: "Talle M",
  photo_paths: ["l1/1.jpg"],
  amount_units: 45_000_000,
  order_id: 7,
  order_pda: pda.toBase58(),
  listing_hash: null,
  publication: "listed",
};

let status: OrderStatus;
let orderHash: Uint8Array;
let rows: EvidenceRow[];
let uploaded: Set<string>;
let api: ReturnType<typeof createDisputesApi>;
let ids = 0;

function order(): OrderAccount {
  return {
    status,
    seller: k.seller.publicKey,
    buyer: k.buyer.publicKey,
    orderId: 7n,
    mint: Keypair.generate().publicKey,
    amount: 45_000_000n,
    feeBps: 150,
    disputeDepositBps: 500,
    shipDeadlineSecs: 432_000n,
    claimWindowSecs: 864_000n,
    deliveryWindowSecs: 259_200n,
    listingHash: orderHash,
    trackingHash: null,
    disputeDeposit: 2_250_000n,
    createdAt: 1n,
    paidAt: 2n,
    shippedAt: 3n,
    deliveredAt: 0n,
    rentPayer: k.seller.publicKey,
    bump: 255,
  };
}

beforeEach(async () => {
  status = "Disputed";
  orderHash = await listingHash({ title: "Campera", description: "Talle M", amount: 45_000_000n, photos: ["l1/1.jpg"] });
  rows = [];
  uploaded = new Set();
  const deps: DisputesDeps = {
    newId: () => `e${++ids}`,
    readOrder: async (p: PublicKey) => (p.equals(pda) ? order() : null),
    readConfig: async () => ({
      admin: k.arbiter.publicKey,
      arbiter: k.arbiter.publicKey,
      treasury: Keypair.generate().publicKey,
      allowedMint: Keypair.generate().publicKey,
      deliveryOracle: Keypair.generate().publicKey,
      ...DEFAULT_PROTOCOL,
      bump: 255,
    }),
    readDisputedOrders: async () => (status === "Disputed" ? [{ address: pda, account: order() }] : []),
    insertEvidence: async (row) => void rows.push({ ...row, created_at: new Date(ids).toISOString() }),
    listEvidence: async (pdas) => rows.filter((r) => pdas.includes(r.order_pda)),
    createUploadUrl: async (path) => ({ path, signedUrl: `https://up/${path}`, token: "t" }),
    signedUrls: async (paths) => new Map(paths.filter((p) => uploaded.has(p)).map((p) => [p, `https://read/${p}`])),
    listingsByOrder: async () => [listing],
    publicPhotoUrl: (p) => `https://cdn/${p}`,
    shipments: async () => new Map([[pda.toBase58(), { carrier: "oca" as const, tracking_number: "X123" }]]),
    shippingInfo: async () => new Map(),
  };
  api = createDisputesApi(deps);
});

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).code).toBe(code);
}

const photo = { kind: "photo", contentType: "image/jpeg", size: 1_000 };

describe("parseEvidenceInput", () => {
  it("accepts notes, photos and videos within the limits", () => {
    expect(parseEvidenceInput({ kind: "note", note: " Llegó roto " })).toEqual({ kind: "note", note: "Llegó roto" });
    expect(parseEvidenceInput({ ...photo, note: "" })).toMatchObject({ kind: "photo", ext: "jpg", note: null });
    expect(parseEvidenceInput({ kind: "video", contentType: "video/quicktime", size: 5 })).toMatchObject({ ext: "mov" });
  });

  it("rejects wrong types, sizes and empty notes", () => {
    expect(() => parseEvidenceInput({ kind: "note", note: "  " })).toThrow(/Escribí/);
    expect(() => parseEvidenceInput({ ...photo, contentType: "image/gif" })).toThrow(/JPG/);
    expect(() => parseEvidenceInput({ kind: "photo", contentType: "video/mp4", size: 1 })).toThrow(/JPG/);
    expect(() => parseEvidenceInput({ ...photo, size: 50 * 1024 * 1024 + 1 })).toThrow(/50 MB/);
    expect(() => parseEvidenceInput({ kind: "audio" })).toThrow();
  });
});

describe("evidence access", () => {
  it("lets buyer and seller upload while Disputed, with a signed upload URL for files", async () => {
    const res = await api.addEvidence(buyer, pda.toBase58(), photo);
    expect(res).toMatchObject({ id: "e1", upload: { signedUrl: `https://up/${pda.toBase58()}/e1.jpg` } });
    await expect(api.addEvidence(seller, pda.toBase58(), { kind: "note", note: "Salió bien" })).resolves.not.toHaveProperty("upload");
    expect(rows.map((r) => r.uploader_pubkey)).toEqual([buyer.pubkey, seller.pubkey]);
  });

  it("denies the arbiter and strangers uploading, and any upload outside a dispute", async () => {
    await expectCode(api.addEvidence(arbiter, pda.toBase58(), photo), "forbidden");
    await expectCode(api.addEvidence(other, pda.toBase58(), photo), "forbidden");
    status = "Shipped";
    await expectCode(api.addEvidence(buyer, pda.toBase58(), photo), "forbidden");
  });

  it("lists for buyer, seller and arbiter only, hiding files that never got uploaded", async () => {
    await api.addEvidence(buyer, pda.toBase58(), photo); // e.. uploaded below
    await api.addEvidence(seller, pda.toBase58(), photo); // never uploaded
    await api.addEvidence(seller, pda.toBase58(), { kind: "note", note: "Comprobante adjunto" });
    uploaded.add(rows[0].storage_path!);

    for (const u of [buyer, seller, arbiter]) {
      const { items } = await api.listEvidence(u, pda.toBase58());
      expect(items.map((i) => i.kind)).toEqual(["photo", "note"]);
      expect(items[0].url).toBe(`https://read/${rows[0].storage_path}`);
    }
    await expectCode(api.listEvidence(other, pda.toBase58()), "forbidden");
    await expectCode(api.listEvidence(buyer, "garbage"), "not_found");
  });
});

describe("adminDisputes", () => {
  it("is a 404 for anyone but the arbiter", async () => {
    for (const u of [buyer, seller, other]) await expectCode(api.adminDisputes(u), "not_found");
  });

  it("returns each dispute with product (hash-verified), tracking and evidence", async () => {
    await api.addEvidence(buyer, pda.toBase58(), { kind: "note", note: "No llegó" });
    const { disputes } = await api.adminDisputes(arbiter);
    expect(disputes).toHaveLength(1);
    expect(disputes[0]).toMatchObject({
      orderPda: pda.toBase58(),
      order: { amountUnits: "45000000", disputeDepositUnits: "2250000", buyer: buyer.pubkey },
      listing: { title: "Campera", photoUrls: ["https://cdn/l1/1.jpg"], verified: true },
      shipment: { carrier: "oca", tracking_number: "X123" },
    });
    expect(disputes[0].evidence.map((e) => e.note)).toEqual(["No llegó"]);
  });

  it("flags a listing that doesn't match what was paid for", async () => {
    orderHash = new Uint8Array(32);
    const { disputes } = await api.adminDisputes(arbiter);
    expect(disputes[0].listing?.verified).toBe(false);
  });

  it("is empty when nothing is disputed", async () => {
    status = "Shipped";
    await expect(api.adminDisputes(arbiter)).resolves.toEqual({ disputes: [] });
  });

  it("keeps physical disputes unchanged (no cs2 field)", async () => {
    const { disputes } = await api.adminDisputes(arbiter);
    expect(disputes[0]).not.toHaveProperty("cs2");
  });

  it("includes CS2 item, tradeOfferId, Steam links, v2 hash verification, and ordered snapshot readings", async () => {
    const cs2Pda = Keypair.generate().publicKey;
    const sellerSteamId = "76561198000000001";
    const buyerSteamId = "76561198000000002";
    const shippedAt = BigInt(Date.UTC(2026, 10, 10, 12, 0, 0) / 1000);

    const cs2Item: Cs2Item = {
      assetId: "1001",
      classId: "2001",
      instanceId: "0",
      marketHashName: "AK-47 | Redline (Field-Tested)",
      iconUrl: "https://steamcdn-a.akamaihd.net/economy/image/example",
      inspectLink: null,
      stickers: ["Sticker | FaZe Clan"],
      nameTag: "La Roja",
      sellerSteamId64: sellerSteamId,
    };

    const cs2Hash = await cs2ListingHash({
      title: cs2Item.marketHashName,
      description: "Skin tradeable",
      amount: 25_000_000n,
      item: {
        marketHashName: cs2Item.marketHashName,
        assetId: cs2Item.assetId,
        inspectLink: cs2Item.inspectLink,
        stickers: cs2Item.stickers,
        nameTag: cs2Item.nameTag,
      },
    });

    const cs2Order: OrderAccount = {
      ...order(),
      amount: 25_000_000n,
      listingHash: cs2Hash,
      shippedAt,
    };

    const t1 = new Date(Number(shippedAt + 3_600n) * 1000).toISOString();
    const t2 = new Date(Number(shippedAt + 86_400n) * 1000).toISOString();
    const t3 = new Date(Number(shippedAt + 172_800n) * 1000).toISOString();

    const snapshots: InventorySnapshot[] = [
      // Intentionally unsorted to verify chronological sorting.
      { orderPda: cs2Pda.toBase58(), side: "seller", steamId64: sellerSteamId, takenAt: t3, status: "present", matchedAsset: { assetId: "1001" }, rawHash: "c".repeat(64) },
      { orderPda: cs2Pda.toBase58(), side: "buyer", steamId64: buyerSteamId, takenAt: t3, status: "absent", matchedAsset: null, rawHash: "d".repeat(64) },
      { orderPda: cs2Pda.toBase58(), side: "buyer", steamId64: buyerSteamId, takenAt: t2, status: "present", matchedAsset: { assetId: "9999" }, rawHash: "b".repeat(64) },
      { orderPda: cs2Pda.toBase58(), side: "seller", steamId64: sellerSteamId, takenAt: t2, status: "absent", matchedAsset: null, rawHash: "b".repeat(64) },
      { orderPda: cs2Pda.toBase58(), side: "buyer", steamId64: buyerSteamId, takenAt: t1, status: "error", matchedAsset: null, rawHash: null },
    ];

    const cs2Api = createDisputesApi({
      newId: () => "e-cs2",
      readOrder: async (p) => (p.equals(cs2Pda) ? cs2Order : null),
      readConfig: async () => ({
        admin: k.arbiter.publicKey,
        arbiter: k.arbiter.publicKey,
        treasury: Keypair.generate().publicKey,
        allowedMint: Keypair.generate().publicKey,
        deliveryOracle: Keypair.generate().publicKey,
        ...DEFAULT_PROTOCOL,
        bump: 255,
      }),
      readDisputedOrders: async () => [{ address: cs2Pda, account: cs2Order }],
      insertEvidence: async () => {},
      listEvidence: async () => [],
      createUploadUrl: async (path) => ({ path, signedUrl: `https://up/${path}`, token: "t" }),
      signedUrls: async () => new Map(),
      listingsByOrder: async () => [
        {
          id: "l-cs2",
          seller_pubkey: seller.pubkey,
          title: cs2Item.marketHashName,
          description: "Skin tradeable",
          photo_paths: [],
          amount_units: 25_000_000,
          order_id: 9,
          order_pda: cs2Pda.toBase58(),
          listing_hash: null,
          publication: "listed",
          category: "cs2",
          cs2_item: cs2Item as unknown as import("./db-types").Json,
        },
      ],
      publicPhotoUrl: (p) => `https://cdn/${p}`,
      shipments: async () => new Map(),
      shippingInfo: async () => new Map(),
      cs2TradeOffers: async () => new Map([[cs2Pda.toBase58(), "7123456789"]]),
      steamIds: async () =>
        new Map([
          [seller.pubkey, sellerSteamId],
          [buyer.pubkey, buyerSteamId],
        ]),
      inventorySnapshots: async () => snapshots,
    });

    const { disputes } = await cs2Api.adminDisputes(arbiter);
    expect(disputes).toHaveLength(1);
    expect(disputes[0]?.listing?.verified).toBe(true);
    expect(disputes[0]?.cs2).toMatchObject({
      item: cs2Item,
      tradeOfferId: "7123456789",
      seller: {
        steamId64: sellerSteamId,
        profileUrl: `https://steamcommunity.com/profiles/${sellerSteamId}`,
        inventoryUrl: `https://steamcommunity.com/profiles/${sellerSteamId}/inventory/#730`,
      },
      buyer: {
        steamId64: buyerSteamId,
        profileUrl: `https://steamcommunity.com/profiles/${buyerSteamId}`,
        inventoryUrl: `https://steamcommunity.com/profiles/${buyerSteamId}/inventory/#730`,
      },
    });

    const timeline = disputes[0]?.cs2?.snapshots ?? [];
    expect(timeline.map((s) => [s.takenAt, s.side, s.status, s.reading])).toEqual([
      [t1, "buyer", "error", "no cuenta"],
      [t2, "buyer", "present", "a favor del vendedor"],
      [t2, "seller", "absent", "a favor del vendedor"],
      [t3, "buyer", "absent", "a favor del comprador"],
      [t3, "seller", "present", "a favor del comprador"],
    ]);
  });
});

describe("CS2 dispute helpers (06 §5.5)", () => {
  const shippedAt = BigInt(Date.UTC(2026, 10, 10, 12, 0, 0) / 1000);
  const snap = (side: "buyer" | "seller", status: InventorySnapshot["status"], offsetSecs: bigint): InventorySnapshot => ({
    orderPda: "PDA",
    side,
    steamId64: side === "buyer" ? "76561198000000002" : "76561198000000001",
    takenAt: new Date(Number(shippedAt + offsetSecs) * 1000).toISOString(),
    status,
    matchedAsset: null,
    rawHash: status === "error" || status === "private" ? null : "a".repeat(64),
  });

  it("reads private buyer inventory as a favor del vendedor", () => {
    const out = interpretSnapshotTimeline([snap("buyer", "private", 3_600n), snap("seller", "absent", 3_600n)], shippedAt);
    expect(out[0]?.reading).toBe("a favor del vendedor");
    expect(out[1]?.reading).toBe("no cuenta");
  });

  it("reads seller still holding item within 48 h as no cuenta, and after 48 h as a favor del comprador", () => {
    const before48h = CS2_ACCEPT_WINDOW_SECS - 60n;
    const after48h = CS2_ACCEPT_WINDOW_SECS + 60n;
    const out = interpretSnapshotTimeline(
      [
        snap("buyer", "absent", before48h),
        snap("seller", "present", before48h),
        snap("buyer", "absent", after48h),
        snap("seller", "present", after48h),
      ],
      shippedAt,
    );
    expect(out.map((s) => [s.side, s.reading])).toEqual([
      ["buyer", "no cuenta"],
      ["seller", "no cuenta"],
      ["buyer", "a favor del comprador"],
      ["seller", "a favor del comprador"],
    ]);
  });

  it("parses snake_case cs2_item payloads and builds Steam links", () => {
    expect(
      parseCs2Item({
        asset_id: "1",
        class_id: "2",
        instance_id: "0",
        market_hash_name: "AWP | Asiimov",
        icon_url: "https://cdn/awp.png",
        inspect_link: null,
        stickers: ["S1"],
        name_tag: null,
        seller_steam_id64: "76561198000000001",
      }),
    ).toMatchObject({ marketHashName: "AWP | Asiimov", sellerSteamId64: "76561198000000001" });
    expect(steamPartyLinks(null)).toBeNull();
  });
});

