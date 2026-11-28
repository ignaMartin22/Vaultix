"use client";

import { useDeferredValue, useId, useMemo, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { keepSearchEnterInField, searchInventory, splitMarketHashName, type InventoryEntry } from "@/lib/cs2-sell";

/** Cards drawn at once; "Ver más" adds this many again. Inventories can hold 2000 items. */
const PAGE = 24;

export interface InventoryGridProps {
  items: InventoryEntry[];
  selectedId: string | null;
  onSelect: (item: InventoryEntry) => void;
  error?: string;
  disabled?: boolean;
}

/**
 * The seller's tradable items with a search (06 W-12). A native radio group:
 * Tab enters it, the arrow keys move between the cards.
 */
export function InventoryGrid({ items, selectedId, onSelect, error, disabled }: InventoryGridProps) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const deferred = useDeferredValue(query);
  const matches = useMemo(() => searchInventory(items, deferred), [items, deferred]);
  const visible = matches.slice(0, shown);
  const selected = items.find((i) => i.assetId === selectedId) ?? null;
  const name = useId();
  const countId = `${name}-count`;
  const errorId = `${name}-error`;

  return (
    <div className="flex flex-col gap-4">
      <Field
        label="Buscá en tu inventario"
        type="search"
        placeholder="AK-47, Asiimov, un sticker…"
        value={query}
        enterKeyHint="search"
        autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value);
          setShown(PAGE);
        }}
        // Inside the sale form: Enter filters, it never submits the sale.
        onKeyDown={keepSearchEnterInField}
        aria-controls={countId}
      />

      <p id={countId} aria-live="polite" className="font-mono text-label uppercase text-steel">
        {matches.length === items.length
          ? `${items.length} ${items.length === 1 ? "ítem" : "ítems"} para vender`
          : `${matches.length} de ${items.length}`}
      </p>

      {matches.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-steel/30 px-5 py-8 text-center text-body text-steel">
          Ningún ítem coincide con «{query.trim()}».
        </p>
      ) : (
        <fieldset disabled={disabled} aria-describedby={error ? errorId : undefined} className="min-w-0">
          <legend className="sr-only">Elegí el skin que vendés</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {visible.map((item) => (
              <ItemCard
                key={item.assetId}
                item={item}
                name={name}
                checked={item.assetId === selectedId}
                onSelect={() => onSelect(item)}
              />
            ))}
          </div>
        </fieldset>
      )}

      {matches.length > visible.length ? (
        <Button variant="secondary" onClick={() => setShown((n) => n + PAGE)} className="sm:self-start">
          Ver más ({matches.length - visible.length})
        </Button>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="text-label text-ember">
          {error}
        </p>
      ) : selected ? (
        <p className="text-label text-steel" aria-live="polite">
          Elegiste <span className="text-bone">{selected.marketHashName}</span>.
        </p>
      ) : null}
    </div>
  );
}

function ItemCard({
  item,
  name,
  checked,
  onSelect,
}: {
  item: InventoryEntry;
  name: string;
  checked: boolean;
  onSelect: () => void;
}) {
  const { weapon, skin, wear } = splitMarketHashName(item.marketHashName);
  return (
    <label
      className={`relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-2xl border bg-graphite transition-colors duration-200 ease-vault has-[:disabled]:cursor-default has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ion-blue ${
        checked ? "border-ion-blue" : "border-steel/20 hover:border-steel/50"
      }`}
    >
      <input
        type="radio"
        name={name}
        value={item.assetId}
        checked={checked}
        onChange={onSelect}
        aria-label={describe(item)}
        className="sr-only"
      />
      <ItemArt src={item.iconUrl} />
      <span
        aria-hidden="true"
        className={`absolute right-2.5 top-2.5 grid size-5 place-items-center rounded-full border bg-vault-black/70 transition-colors ${
          checked ? "border-ion-blue" : "border-steel/60"
        }`}
      >
        <span
          className={`size-2.5 rounded-full bg-ion-blue transition-transform duration-200 ease-vault ${
            checked ? "scale-100" : "scale-0"
          }`}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 p-3" aria-hidden="true">
        <span className="truncate font-mono text-label uppercase text-steel">{weapon}</span>
        {skin ? <span className="line-clamp-2 text-body font-medium text-bone">{skin}</span> : null}
        {wear ? <span className="truncate text-label text-steel">{wear}</span> : null}
        {item.nameTag ? (
          <span className="truncate text-label text-bone">
            <span className="text-steel">Nombre: </span>«{item.nameTag}»
          </span>
        ) : null}
        {item.stickers.length > 0 ? (
          <span className="mt-auto flex min-w-0 items-start gap-1.5 pt-1 text-label text-steel">
            <StickerIcon />
            <span className="line-clamp-2">{item.stickers.join(" · ")}</span>
          </span>
        ) : null}
      </span>
    </label>
  );
}

/** What a screen reader says for a card: the full name, then name tag and stickers. */
function describe(item: InventoryEntry): string {
  const tag = item.nameTag ? `, con el nombre «${item.nameTag}»` : "";
  const stickers = item.stickers.length > 0 ? `, stickers: ${item.stickers.join(", ")}` : "";
  return `${item.marketHashName}${tag}${stickers}`;
}

/** Steam's image, or a crosshair when there's none (demo items) or it doesn't load. */
function ItemArt({ src }: { src: string | null }) {
  const [broken, setBroken] = useState<string | null>(null);
  const show = src !== null && broken !== src;
  return (
    <span className="relative grid aspect-[4/3] place-items-center bg-[radial-gradient(circle_at_50%_60%,color-mix(in_srgb,var(--steel)_14%,transparent),transparent_70%)] bg-vault-black">
      {show ? (
        // eslint-disable-next-line @next/next/no-img-element -- Steam's CDN, sizes unknown
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(src)}
          className="h-full w-full object-contain p-3"
        />
      ) : (
        <svg viewBox="0 0 48 48" aria-hidden="true" className="size-10 text-steel/50" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="24" cy="24" r="13" />
          <circle cx="24" cy="24" r="2" fill="currentColor" stroke="none" />
          <path d="M24 5v10M24 33v10M5 24h10M33 24h10" strokeLinecap="round" />
        </svg>
      )}
    </span>
  );
}

function StickerIcon() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className="mt-0.5 size-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.2">
      <path d="M2 2h8v4.5L6.5 10H2V2Z" strokeLinejoin="round" />
      <path d="M10 6.5H6.5V10" strokeLinejoin="round" />
    </svg>
  );
}
