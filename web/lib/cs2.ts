/**
 * Shared constants and types for the "Skin de CS2" category (specs/06-cs2.md
 * §4–§5.2). The on-chain program never sees categories: these reach it only
 * as per-order deadlines and the `listing_hash`.
 */
export const CS2_DEADLINES = {
  shipDeadlineSecs: 172_800n, // 48 h
  claimWindowSecs: 864_000n, // 10 días (respaldo)
  deliveryWindowSecs: 691_200n, // 8 días desde la entrega
} as const;
export const CS2_ACCEPT_WINDOW_SECS = 172_800n; // regla de la app: 48 h para aceptar
export const CS2_MIN_AMOUNT = 10_000_000n; // 10 USDC

export type ListingCategory = "physical" | "cs2";

/** Lo que se guarda en listings.cs2_item (06 §5.2). */
export interface Cs2Item {
  assetId: string;
  classId: string;
  instanceId: string;
  marketHashName: string;
  iconUrl: string;
  inspectLink: string | null;
  stickers: string[];
  nameTag: string | null;
  sellerSteamId64: string;
}

export type SnapshotSide = "seller" | "buyer";
export type SnapshotStatus = "present" | "absent" | "private" | "error";

export interface InventorySnapshot {
  orderPda: string;
  side: SnapshotSide;
  steamId64: string;
  takenAt: string; // ISO
  status: SnapshotStatus;
  matchedAsset: Record<string, unknown> | null;
  rawHash: string | null;
}
