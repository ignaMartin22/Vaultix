/**
 * The two ways to load a Vaultix account (06 W-15), as anchors of the
 * landing's "Cargá tu cuenta" section, so the payment sheet can link to one.
 */
export type TopUpPath = "new" | "crypto";

/** The anchor ids, in Spanish: they show in the URL people share. */
export const TOP_UP_ANCHORS: Record<TopUpPath, string> = {
  new: "no-tengo-cripto",
  crypto: "ya-tengo-cripto",
};

export function topUpHref(path: TopUpPath): string {
  return `/#${TOP_UP_ANCHORS[path]}`;
}

/** `location.hash` → the path it opens, or null when it isn't one of them. */
export function parseTopUpHash(hash: string): TopUpPath | null {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  if (id === TOP_UP_ANCHORS.new) return "new";
  if (id === TOP_UP_ANCHORS.crypto) return "crypto";
  return null;
}
