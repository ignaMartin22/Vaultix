/**
 * Canonical `listing_hash` (specs/02-backend.md §2.4): SHA-256 of the listing
 * JSON with keys in a fixed order and no whitespace. The single implementation
 * used by the client (create_order) and the API (activate, dispute panel).
 */
export interface ListingHashInput {
  title: string;
  description: string;
  /** Minimum units. */
  amount: bigint;
  /** Storage paths, in display order. */
  photos: readonly string[];
}

/** The exact string that gets hashed. */
export function canonicalListingJson(listing: ListingHashInput): string {
  // Object literal order is the canonical key order; JSON.stringify adds no spaces.
  return JSON.stringify({
    v: 1,
    title: listing.title,
    description: listing.description,
    amount: listing.amount.toString(),
    photos: [...listing.photos],
  });
}

/** 32 bytes, as stored in `Order.listing_hash`. Works in the browser and Node. */
export async function listingHash(listing: ListingHashInput): Promise<Uint8Array> {
  return hashListingJson(canonicalListingJson(listing));
}

async function hashListingJson(json: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(json);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export interface Cs2ListingHashInput {
  title: string;
  description: string;
  amount: bigint;
  item: {
    marketHashName: string;
    assetId: string;
    inspectLink: string | null;
    stickers: readonly string[];
    nameTag: string | null;
  };
}

/** The canonical CS2 wire format in specs/06-cs2.md §5.3. */
export function canonicalCs2ListingJson({ title, description, amount, item }: Cs2ListingHashInput): string {
  return JSON.stringify({
    v: 2,
    category: "cs2",
    title,
    description,
    amount: amount.toString(),
    item: {
      market_hash_name: item.marketHashName,
      asset_id: item.assetId,
      inspect_link: item.inspectLink,
      stickers: [...item.stickers],
      name_tag: item.nameTag,
    },
  });
}

export function cs2ListingHash(listing: Cs2ListingHashInput): Promise<Uint8Array> {
  return hashListingJson(canonicalCs2ListingJson(listing));
}


/** Lowercase hex, as stored in `listings.listing_hash`. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function listingHashHex(listing: ListingHashInput): Promise<string> {
  return toHex(await listingHash(listing));
}
