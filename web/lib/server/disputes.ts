/**
 * Dispute evidence and the arbiter's queue (specs/02-backend.md §2.5, §3; B-09).
 * - Only the buyer and seller upload, only while `Disputed`.
 * - Buyer, seller and arbiter read, through 10-minute signed URLs.
 * - Files go to the private `dispute-evidence` bucket (50 MB, image or mp4/mov).
 */
import { PublicKey } from "@solana/web3.js";

import {
  CS2_ACCEPT_WINDOW_SECS,
  type Cs2Item,
  type InventorySnapshot,
  type SnapshotSide,
  type SnapshotStatus,
} from "../cs2";
import { cs2ListingHash, listingHashHex, toHex } from "../listing-hash";
import type { ConfigAccount, OrderAccount } from "../vaultix/contract";
import type { AuthUser } from "./auth";
import { readConfig, readOrder, readOrdersByStatus } from "./chain";
import type { Json } from "./db-types";
import { ApiError } from "./errors";
import { PHOTOS_BUCKET, type ListingRow } from "./listings";
import type { Shipment, ShippingInfo } from "./shipping";
import { supabaseAdmin } from "./supabase";

export const EVIDENCE_BUCKET = "dispute-evidence";
export const MAX_EVIDENCE_BYTES = 50 * 1024 * 1024;
export const MAX_NOTE = 2000;
export const SIGNED_URL_SECS = 600;

const FILE_TYPES: Record<string, { kind: "photo" | "video"; ext: string }> = {
  "image/jpeg": { kind: "photo", ext: "jpg" },
  "image/png": { kind: "photo", ext: "png" },
  "image/webp": { kind: "photo", ext: "webp" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/quicktime": { kind: "video", ext: "mov" },
};

export interface EvidenceRow {
  id: string;
  order_pda: string;
  uploader_pubkey: string;
  kind: "photo" | "video" | "note";
  storage_path: string | null;
  note: string | null;
  created_at: string;
}

export interface DisputeListingRow extends ListingRow {
  category?: string;
  cs2_item?: Json | null;
}

export interface SteamPartyLinks {
  steamId64: string;
  profileUrl: string;
  inventoryUrl: string;
}

/** Advisory reading for the arbiter (06 §5.5, §7): helps review, never decides automatically. */
export type SnapshotReading = "a favor del vendedor" | "a favor del comprador" | "no cuenta";

export interface InterpretedSnapshot extends InventorySnapshot {
  reading: SnapshotReading;
  note: string;
}

export interface Cs2DisputeEvidence {
  item: Cs2Item | null;
  tradeOfferId: string | null;
  seller: SteamPartyLinks | null;
  buyer: SteamPartyLinks | null;
  snapshots: InterpretedSnapshot[];
}

export interface DisputesDeps {
  newId(): string;
  readOrder(address: PublicKey): Promise<OrderAccount | null>;
  readConfig(): Promise<ConfigAccount | null>;
  readDisputedOrders(): Promise<{ address: PublicKey; account: OrderAccount }[]>;
  insertEvidence(row: Omit<EvidenceRow, "created_at">): Promise<void>;
  listEvidence(orderPdas: string[]): Promise<EvidenceRow[]>;
  createUploadUrl(path: string): Promise<{ signedUrl: string; token: string; path: string }>;
  /** Signed read URLs by path; missing objects are left out. */
  signedUrls(paths: string[], expiresIn: number): Promise<Map<string, string>>;
  listingsByOrder(orderPdas: string[]): Promise<DisputeListingRow[]>;
  publicPhotoUrl(path: string): string;
  shipments(orderPdas: string[]): Promise<Map<string, Shipment>>;
  shippingInfo(pairs: { orderPda: string; buyer: string }[]): Promise<Map<string, ShippingInfo>>;
  /** CS2 order metadata (order_pda → trade_offer_id). Optional for physical-only callers. */
  cs2TradeOffers?(orderPdas: string[]): Promise<Map<string, string | null>>;
  /** Wallet pubkey → SteamID64 from `profiles.steam_id64`. */
  steamIds?(pubkeys: string[]): Promise<Map<string, string>>;
  /** Inventory snapshots for CS2 orders. */
  inventorySnapshots?(orderPdas: string[]): Promise<InventorySnapshot[]>;
}

export function steamPartyLinks(steamId64: string | null): SteamPartyLinks | null {
  if (!steamId64) return null;
  return {
    steamId64,
    profileUrl: `https://steamcommunity.com/profiles/${steamId64}`,
    inventoryUrl: `https://steamcommunity.com/profiles/${steamId64}/inventory/#730`,
  };
}

/** Parses `listings.cs2_item` accepting both camelCase (`web/lib/cs2.ts`) and snake_case (`06 §5.2`). */
export function parseCs2Item(raw: Json | null | undefined): Cs2Item | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const strField = (camel: string, snake: string) =>
    typeof r[camel] === "string" ? (r[camel] as string) : typeof r[snake] === "string" ? (r[snake] as string) : null;
  const assetId = strField("assetId", "asset_id");
  const classId = strField("classId", "class_id");
  const instanceId = strField("instanceId", "instance_id");
  const marketHashName = strField("marketHashName", "market_hash_name");
  const iconUrl = strField("iconUrl", "icon_url");
  const sellerSteamId64 = strField("sellerSteamId64", "seller_steam_id64");
  if (!assetId || !classId || !instanceId || !marketHashName || !iconUrl || !sellerSteamId64) return null;
  const stickersRaw = Array.isArray(r.stickers) ? r.stickers.filter((s): s is string => typeof s === "string") : [];
  return {
    assetId,
    classId,
    instanceId,
    marketHashName,
    iconUrl,
    inspectLink: strField("inspectLink", "inspect_link"),
    stickers: stickersRaw,
    nameTag: strField("nameTag", "name_tag"),
    sellerSteamId64,
  };
}

/**
 * Orders CS2 inventory snapshots chronologically and attaches an advisory
 * reading for the arbiter following `specs/06-cs2.md §5.5`.
 */
export function interpretSnapshotTimeline(
  snapshots: readonly InventorySnapshot[],
  shippedAtSecs: bigint,
): InterpretedSnapshot[] {
  const ordered = [...snapshots].sort((a, b) => {
    const cmp = a.takenAt.localeCompare(b.takenAt);
    if (cmp !== 0) return cmp;
    if (a.side === b.side) return 0;
    return a.side === "buyer" ? -1 : 1;
  });

  const pairByTime = new Map<string, { buyer?: SnapshotStatus; seller?: SnapshotStatus }>();
  for (const s of ordered) {
    const pair = pairByTime.get(s.takenAt) ?? {};
    pair[s.side] = s.status;
    pairByTime.set(s.takenAt, pair);
  }

  let buyerHadItem = false;
  const acceptDeadlineSecs = shippedAtSecs > 0n ? shippedAtSecs + CS2_ACCEPT_WINDOW_SECS : null;

  return ordered.map((s) => {
    const pair = pairByTime.get(s.takenAt) ?? {};
    const ms = Date.parse(s.takenAt);
    const takenSecs = Number.isFinite(ms) ? BigInt(Math.floor(ms / 1000)) : null;
    const pastAcceptWindow = acceptDeadlineSecs !== null && takenSecs !== null && takenSecs > acceptDeadlineSecs;

    if (s.status === "error") {
      return {
        ...s,
        reading: "no cuenta" as const,
        note: "Error al consultar Steam (429 o caído): no cuenta como evidencia.",
      };
    }

    if (s.side === "buyer") {
      if (s.status === "present") {
        buyerHadItem = true;
        return {
          ...s,
          reading: "a favor del vendedor" as const,
          note: "Ítem presente en el inventario del comprador.",
        };
      }
      if (s.status === "private") {
        return {
          ...s,
          reading: "a favor del vendedor" as const,
          note: "Inventario del comprador privado durante la protección (regla aceptada antes de pagar).",
        };
      }
      // buyer: absent
      if (buyerHadItem && pair.seller === "present") {
        return {
          ...s,
          reading: "a favor del comprador" as const,
          note: "Ítem ausente en el comprador y de vuelta en el vendedor: posible trade revertido.",
        };
      }
      if (pastAcceptWindow && pair.seller === "present") {
        return {
          ...s,
          reading: "a favor del comprador" as const,
          note: "Ítem ausente en el comprador y aún en el vendedor tras las 48 h para aceptar.",
        };
      }
      return {
        ...s,
        reading: "no cuenta" as const,
        note: "Ítem todavía no aparece en el comprador.",
      };
    }

    // side === "seller"
    if (s.status === "present") {
      if (buyerHadItem && pair.buyer !== "present") {
        return {
          ...s,
          reading: "a favor del comprador" as const,
          note: "El ítem volvió al vendedor después de haber estado en el comprador: posible trade revertido.",
        };
      }
      if (pastAcceptWindow && pair.buyer !== "present") {
        return {
          ...s,
          reading: "a favor del comprador" as const,
          note: "Ítem aún en el vendedor pasadas las 48 h para aceptar; verificar trade_offer_id.",
        };
      }
      return {
        ...s,
        reading: "no cuenta" as const,
        note: "Ítem todavía en el vendedor dentro del plazo de 48 h para aceptar.",
      };
    }

    if (s.status === "absent" && pair.buyer === "present") {
      return {
        ...s,
        reading: "a favor del vendedor" as const,
        note: "Ítem salió del vendedor y está presente en el comprador.",
      };
    }

    return {
      ...s,
      reading: "no cuenta" as const,
      note:
        s.status === "private"
          ? "Inventario del vendedor privado; no aporta evidencia concluyente."
          : "Ítem ausente en el vendedor sin confirmación en el comprador.",
    };
  });
}

function bad(message: string): never {
  throw new ApiError("bad_request", message);
}

function parsePda(value: string): PublicKey {
  try {
    return new PublicKey(value);
  } catch {
    throw new ApiError("not_found", "Esta orden no existe.");
  }
}

const has = (user: AuthUser, key: PublicKey | null) => key !== null && user.solanaPubkeys.includes(key.toBase58());

export type EvidenceInput =
  | { kind: "note"; note: string }
  | { kind: "photo" | "video"; contentType: string; ext: string; note: string | null };

export function parseEvidenceInput(body: unknown): EvidenceInput {
  if (typeof body !== "object" || body === null) bad("Faltan datos.");
  const b = body as Record<string, unknown>;
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length > MAX_NOTE) bad(`La nota puede tener hasta ${MAX_NOTE} caracteres.`);

  if (b.kind === "note") {
    if (!note) bad("Escribí qué pasó.");
    return { kind: "note", note };
  }
  if (b.kind !== "photo" && b.kind !== "video") bad("Subí una foto, un video o una nota.");
  const type = typeof b.contentType === "string" ? FILE_TYPES[b.contentType] : undefined;
  if (!type || type.kind !== b.kind) bad("Las fotos tienen que ser JPG, PNG o WebP, y los videos MP4 o MOV.");
  if (typeof b.size !== "number" || b.size <= 0 || b.size > MAX_EVIDENCE_BYTES) bad("El archivo puede pesar hasta 50 MB.");
  return { kind: type.kind, contentType: b.contentType as string, ext: type.ext, note: note || null };
}

export function createDisputesApi(deps: DisputesDeps) {
  async function order(pda: PublicKey) {
    const o = await deps.readOrder(pda);
    if (!o) throw new ApiError("not_found", "Esta orden no existe.");
    return o;
  }

  async function isArbiter(user: AuthUser): Promise<boolean> {
    const config = await deps.readConfig();
    return config !== null && has(user, config.arbiter);
  }

  async function signEvidence(rows: EvidenceRow[]) {
    const paths = rows.flatMap((r) => (r.storage_path ? [r.storage_path] : []));
    const urls = paths.length > 0 ? await deps.signedUrls(paths, SIGNED_URL_SECS) : new Map<string, string>();
    return rows
      // A file row whose upload never finished has nothing to show.
      .filter((r) => !r.storage_path || urls.has(r.storage_path))
      .map((r) => ({
        id: r.id,
        orderPda: r.order_pda,
        uploader: r.uploader_pubkey,
        kind: r.kind,
        note: r.note,
        url: r.storage_path ? urls.get(r.storage_path)! : null,
        createdAt: r.created_at,
      }));
  }

  /** `POST /api/disputes/:pda/evidence` */
  async function addEvidence(user: AuthUser, pdaParam: string, body: unknown) {
    const pda = parsePda(pdaParam);
    const input = parseEvidenceInput(body);
    const o = await order(pda);
    if (!has(user, o.buyer) && !has(user, o.seller)) throw new ApiError("forbidden");
    if (o.status !== "Disputed") throw new ApiError("forbidden", "Solo se sube evidencia mientras hay un reclamo abierto.");

    const id = deps.newId();
    const storagePath = input.kind === "note" ? null : `${pda.toBase58()}/${id}.${input.ext}`;
    const upload = storagePath ? await deps.createUploadUrl(storagePath) : undefined;
    await deps.insertEvidence({
      id,
      order_pda: pda.toBase58(),
      uploader_pubkey: user.pubkey,
      kind: input.kind,
      storage_path: storagePath,
      note: input.note,
    });
    return { id, ...(upload ? { upload } : {}) };
  }

  /** `GET /api/disputes/:pda/evidence` */
  async function listEvidence(user: AuthUser, pdaParam: string) {
    const pda = parsePda(pdaParam);
    const o = await order(pda);
    if (!has(user, o.buyer) && !has(user, o.seller) && !(await isArbiter(user))) throw new ApiError("forbidden");
    return { items: await signEvidence(await deps.listEvidence([pda.toBase58()])) };
  }

  /** `GET /api/admin/disputes`: every `Disputed` order with product, shipping and evidence. */
  async function adminDisputes(user: AuthUser) {
    // 404, not 403: the panel doesn't exist for anyone but the arbiter (03 §5.6).
    if (!(await isArbiter(user))) throw new ApiError("not_found");
    const disputed = await deps.readDisputedOrders();
    const pdas = disputed.map((d) => d.address.toBase58());
    if (pdas.length === 0) return { disputes: [] };

    const [listings, shipments, shipping, evidence] = await Promise.all([
      deps.listingsByOrder(pdas),
      deps.shipments(pdas),
      deps.shippingInfo(
        disputed.flatMap((d) => (d.account.buyer ? [{ orderPda: d.address.toBase58(), buyer: d.account.buyer.toBase58() }] : [])),
      ),
      deps.listEvidence(pdas).then(signEvidence),
    ]);

    const cs2Pdas = listings.flatMap((l) => (l.category === "cs2" && l.order_pda ? [l.order_pda] : []));
    const cs2Pubkeys = [
      ...new Set(
        disputed
          .filter((d) => cs2Pdas.includes(d.address.toBase58()))
          .flatMap((d) => [d.account.seller.toBase58(), ...(d.account.buyer ? [d.account.buyer.toBase58()] : [])]),
      ),
    ];

    const [tradeOffers, steamIds, allSnapshots] =
      cs2Pdas.length > 0
        ? await Promise.all([
            deps.cs2TradeOffers ? deps.cs2TradeOffers(cs2Pdas) : Promise.resolve(new Map<string, string | null>()),
            deps.steamIds && cs2Pubkeys.length > 0 ? deps.steamIds(cs2Pubkeys) : Promise.resolve(new Map<string, string>()),
            deps.inventorySnapshots ? deps.inventorySnapshots(cs2Pdas) : Promise.resolve([] as InventorySnapshot[]),
          ])
        : [new Map<string, string | null>(), new Map<string, string>(), [] as InventorySnapshot[]];

    const disputes = await Promise.all(
      disputed.map(async ({ address, account: o }) => {
        const pda = address.toBase58();
        const listing = listings.find((l) => l.order_pda === pda) ?? null;
        const isCs2 = listing?.category === "cs2";
        const cs2Item = isCs2 ? parseCs2Item(listing.cs2_item) : null;

        // The arbiter checks the product shown is the one the buyer paid for.
        const listingVerified =
          listing !== null &&
          (isCs2
            ? cs2Item !== null &&
              toHex(
                await cs2ListingHash({
                  title: listing.title,
                  description: listing.description ?? "",
                  amount: BigInt(listing.amount_units),
                  item: {
                    marketHashName: cs2Item.marketHashName,
                    assetId: cs2Item.assetId,
                    inspectLink: cs2Item.inspectLink,
                    stickers: cs2Item.stickers,
                    nameTag: cs2Item.nameTag,
                  },
                }),
              ) === toHex(o.listingHash)
            : (await listingHashHex({
                title: listing.title,
                description: listing.description ?? "",
                amount: BigInt(listing.amount_units),
                photos: listing.photo_paths,
              })) === toHex(o.listingHash));

        const cs2: Cs2DisputeEvidence | undefined = isCs2
          ? {
              item: cs2Item,
              tradeOfferId: tradeOffers.get(pda) ?? null,
              seller: steamPartyLinks(cs2Item?.sellerSteamId64 ?? steamIds.get(o.seller.toBase58()) ?? null),
              buyer: steamPartyLinks(o.buyer ? (steamIds.get(o.buyer.toBase58()) ?? null) : null),
              snapshots: interpretSnapshotTimeline(
                allSnapshots.filter((s) => s.orderPda === pda),
                o.shippedAt,
              ),
            }
          : undefined;

        return {
          orderPda: pda,
          order: {
            seller: o.seller.toBase58(),
            buyer: o.buyer?.toBase58() ?? null,
            amountUnits: o.amount.toString(),
            feeBps: o.feeBps,
            disputeDepositUnits: o.disputeDeposit.toString(),
            paidAt: Number(o.paidAt),
            shippedAt: Number(o.shippedAt),
            trackingHash: o.trackingHash ? toHex(o.trackingHash) : null,
          },
          listing: listing
            ? {
                title: listing.title,
                description: listing.description ?? "",
                photoUrls: listing.photo_paths.map((p) => deps.publicPhotoUrl(p)),
                verified: listingVerified,
              }
            : null,
          shipment: shipments.get(pda) ?? null,
          shipping: shipping.get(pda) ?? null,
          evidence: evidence.filter((e) => e.orderPda === pda),
          ...(cs2 ? { cs2 } : {}),
        };
      }),
    );
    return { disputes };
  }

  return { addEvidence, listEvidence, adminDisputes };
}

// ---------------------------------------------------------------------------
// Default (Supabase + devnet) dependencies
// ---------------------------------------------------------------------------


function defaultDeps(): DisputesDeps {
  const db = supabaseAdmin();
  const fail = (what: string, error: { message: string }): never => {
    throw new Error(`${what}: ${error.message}`, { cause: error });
  };
  return {
    newId: () => crypto.randomUUID(),
    readOrder,
    readConfig,
    readDisputedOrders: () => readOrdersByStatus("Disputed"),
    async insertEvidence(row) {
      const { error } = await db.from("dispute_evidence").insert(row);
      if (error) fail("dispute_evidence insert", error);
    },
    async listEvidence(orderPdas) {
      const { data, error } = await db
        .from("dispute_evidence")
        .select("id, order_pda, uploader_pubkey, kind, storage_path, note, created_at")
        .in("order_pda", orderPdas)
        .order("created_at", { ascending: true });
      if (error) fail("dispute_evidence select", error);
      return (data ?? []) as EvidenceRow[];
    },
    async createUploadUrl(path) {
      const { data, error } = await db.storage.from(EVIDENCE_BUCKET).createSignedUploadUrl(path);
      if (error || !data) return fail("evidence upload url", error ?? { message: "no data" });
      return { signedUrl: data.signedUrl, token: data.token, path: data.path };
    },
    async signedUrls(paths, expiresIn) {
      const { data, error } = await db.storage.from(EVIDENCE_BUCKET).createSignedUrls(paths, expiresIn);
      if (error) fail("evidence signed urls", error);
      const urls = new Map<string, string>();
      for (const item of data ?? []) if (item.path && item.signedUrl && !item.error) urls.set(item.path, item.signedUrl);
      return urls;
    },
    async listingsByOrder(orderPdas) {
      const { data, error } = await db
        .from("listings")
        .select(
          "id, seller_pubkey, title, description, photo_paths, amount_units, order_id, order_pda, listing_hash, publication, category, cs2_item",
        )
        .in("order_pda", orderPdas);
      if (error) fail("listings by order", error);
      return data ?? [];
    },
    publicPhotoUrl: (path) => db.storage.from(PHOTOS_BUCKET).getPublicUrl(path).data.publicUrl,
    async shipments(orderPdas) {
      const { data, error } = await db.from("shipments").select("order_pda, carrier, tracking_number").in("order_pda", orderPdas);
      if (error) fail("shipments", error);
      return new Map(
        (data ?? []).map((s) => [s.order_pda, { carrier: s.carrier, tracking_number: s.tracking_number } as Shipment]),
      );
    },
    async shippingInfo(pairs) {
      const result = new Map<string, ShippingInfo>();
      if (pairs.length === 0) return result;
      const { data, error } = await db
        .from("shipping_info")
        .select("order_pda, buyer_pubkey, full_name, phone, street, city, province, postal_code, notes")
        .in("order_pda", pairs.map((p) => p.orderPda));
      if (error) fail("shipping_info", error);
      for (const row of data ?? []) {
        // Only the address of whoever actually paid.
        if (pairs.some((p) => p.orderPda === row.order_pda && p.buyer === row.buyer_pubkey)) {
          const { order_pda, buyer_pubkey, ...info } = row;
          void buyer_pubkey;
          result.set(order_pda, info);
        }
      }
      return result;
    },
    async cs2TradeOffers(orderPdas) {
      const { data, error } = await db.from("orders").select("order_pda, trade_offer_id").in("order_pda", orderPdas);
      if (error) fail("orders trade_offer_id", error);
      return new Map((data ?? []).map((r) => [r.order_pda, r.trade_offer_id]));
    },
    async steamIds(pubkeys) {
      const { data, error } = await db
        .from("profiles")
        .select("wallet_pubkey, steam_id64")
        .in("wallet_pubkey", pubkeys);
      if (error) fail("profiles steam_id64", error);
      return new Map((data ?? []).flatMap((p) => (p.steam_id64 ? [[p.wallet_pubkey, p.steam_id64]] : [])));
    },
    async inventorySnapshots(orderPdas) {
      const { data, error } = await db
        .from("inventory_snapshots")
        .select("order_pda, side, steam_id64, taken_at, status, matched_asset, raw_hash")
        .in("order_pda", orderPdas)
        .order("taken_at", { ascending: true });
      if (error) fail("inventory_snapshots", error);
      return (data ?? []).flatMap((row) => {
        if (row.side !== "seller" && row.side !== "buyer") return [];
        if (row.status !== "present" && row.status !== "absent" && row.status !== "private" && row.status !== "error") {
          return [];
        }
        const matched =
          row.matched_asset && typeof row.matched_asset === "object" && !Array.isArray(row.matched_asset)
            ? (row.matched_asset as Record<string, unknown>)
            : null;
        return [
          {
            orderPda: row.order_pda,
            side: row.side as SnapshotSide,
            steamId64: row.steam_id64,
            takenAt: row.taken_at,
            status: row.status as SnapshotStatus,
            matchedAsset: matched,
            rawHash: row.raw_hash,
          },
        ];
      });
    },
  };
}

let api: ReturnType<typeof createDisputesApi> | undefined;

export function disputesApi() {
  api ??= createDisputesApi(defaultDeps());
  return api;
}
