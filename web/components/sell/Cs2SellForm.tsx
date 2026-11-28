"use client";

import { useState, type FormEvent, type ReactNode } from "react";

import { Amount } from "@/components/Amount";
import { LinkPreview } from "@/components/LinkPreview";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Feedback";
import { Field, TextAreaField } from "@/components/ui/Field";
import { formatUsdc } from "@/lib/amounts";
import { CS2_MIN_AMOUNT } from "@/lib/cs2";
import {
  STEAM_MOBILE_URL,
  steamProfileUrl,
  validateCs2Price,
  type Cs2DeadlinePlan,
  type InventoryEntry,
} from "@/lib/cs2-sell";
import type { ConfigAccount } from "@/lib/vaultix/contract";

import { Cs2Rules } from "./Cs2Rules";
import { InventoryGrid } from "./InventoryGrid";
import { MAX_DESCRIPTION } from "./SellForm";

export interface Cs2SellFormValues {
  item: InventoryEntry;
  amount: bigint;
  description: string;
}

export interface Cs2SellFormProps {
  config: ConfigAccount;
  plan: Cs2DeadlinePlan;
  items: InventoryEntry[];
  /** The demo inventory: shown with its label, never published. */
  sample: boolean;
  steamId64: string;
  initial?: { item?: InventoryEntry; priceText?: string; description?: string };
  busy: boolean;
  progress?: string | null;
  onSubmit: (values: Cs2SellFormValues, priceText: string) => void;
}

function Step({ n, title, aside, children }: { n: number; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-6 border-t border-steel/15 pt-6">
      <legend className="float-left mb-6 flex w-full flex-wrap items-baseline gap-x-3 gap-y-2">
        <span className="font-mono text-label text-steel">{String(n).padStart(2, "0")}</span>
        <span className="font-display text-title text-bone">{title}</span>
        {aside ? <span className="ml-auto">{aside}</span> : null}
      </legend>
      <div className="clear-both flex flex-col gap-6">{children}</div>
    </fieldset>
  );
}

/** The item, the price, the warnings and the rules, in one step (06 W-12). */
export function Cs2SellForm({
  config,
  plan,
  items,
  sample,
  steamId64,
  initial,
  busy,
  progress,
  onSubmit,
}: Cs2SellFormProps) {
  const [item, setItem] = useState<InventoryEntry | null>(initial?.item ?? null);
  const [priceText, setPriceText] = useState(initial?.priceText ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [touched, setTouched] = useState(false);

  const price = priceText ? validateCs2Price(priceText, config.maxOrderAmount) : {};
  const itemError = touched && !item ? "Elegí el skin que vendés." : undefined;
  const priceError = touched && !priceText ? "Poné el precio." : price.error;
  const host = typeof window === "undefined" ? "vaultix" : window.location.host;

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (sample || !item || price.amount === undefined) return;
    onSubmit({ item, amount: price.amount, description: description.trim() }, priceText);
  }

  return (
    <form onSubmit={submit} className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-20" noValidate>
      <div className="flex min-w-0 flex-col gap-12">
        <Step n={1} title="El skin" aside={sample ? <Badge tone="ember">Inventario de ejemplo</Badge> : undefined}>
          {sample ? (
            <p className="text-body text-steel text-pretty">
              Todavía no podemos leer inventarios de Steam acá, así que te mostramos ítems de ejemplo para que veas cómo
              funciona. Con estos ítems no se puede crear un link.
            </p>
          ) : (
            <p className="text-label text-steel">
              Tu cuenta de Steam: <span className="font-mono text-bone">{steamId64}</span> ·{" "}
              <a
                href={steamProfileUrl(steamId64)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-bone underline decoration-steel/50 underline-offset-4 hover:decoration-bone"
              >
                Ver perfil
              </a>
            </p>
          )}
          <InventoryGrid
            items={items}
            selectedId={item?.assetId ?? null}
            onSelect={setItem}
            error={itemError}
            disabled={busy}
          />
        </Step>

        <Step n={2} title="El precio">
          <div className="flex flex-col gap-3">
            <Field
              label="Precio en USDC"
              inputMode="decimal"
              placeholder="45,00"
              value={priceText}
              onChange={(e) => setPriceText(e.target.value)}
              error={priceError}
              hint={`1 USDC ≈ 1 dólar. Mínimo ${formatUsdc(CS2_MIN_AMOUNT)}, máximo ${formatUsdc(config.maxOrderAmount)}.`}
              className="font-mono tabular-nums"
              disabled={busy}
            />
            {price.amount !== undefined ? <Amount units={price.amount} /> : null}
          </div>
          <TextAreaField
            id="cs2-description"
            label={
              <>
                Detalles <span className="font-normal text-steel">(opcional)</span>
              </>
            }
            value={description}
            maxLength={MAX_DESCRIPTION}
            rows={3}
            placeholder="Float, pattern, lo que quieras aclarar…"
            onChange={(e) => setDescription(e.target.value)}
            disabled={busy}
          />
        </Step>

        <Step n={3} title="Antes de publicar">
          <ul className="flex flex-col gap-3">
            <Notice title="Tu inventario tiene que ser público">
              Así comprobamos que el comprador recibió el skin. Dejalo público hasta que cobres.
            </Notice>
            <Notice title="Activá el Steam Guard Mobile Authenticator">
              Sin él, Steam retiene los intercambios hasta 15 días y no llegás con los plazos de la venta. Se activa
              desde la{" "}
              <a
                href={STEAM_MOBILE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-bone underline decoration-steel/50 underline-offset-4 hover:decoration-bone"
              >
                app de Steam
              </a>
              .
            </Notice>
          </ul>
        </Step>

        <Step n={4} title="Las reglas">
          {price.amount !== undefined ? (
            <Cs2Rules
              amount={price.amount}
              feeBps={config.feeBps}
              disputeDepositBps={config.disputeDepositBps}
              plan={plan}
            />
          ) : (
            <p className="text-body text-steel">Poné el precio y te mostramos cuánto recibís y los plazos.</p>
          )}
        </Step>

        <div className="flex flex-col gap-3 border-t border-steel/15 pt-6" aria-live="polite">
          <Button type="submit" disabled={busy || sample}>
            {busy ? <Spinner className="size-4" /> : null}
            {busy ? (progress ?? "Preparando tu link…") : "Creá el link de pago"}
          </Button>
          {sample ? (
            <p className="text-label text-steel">Con el inventario de ejemplo no se puede crear el link.</p>
          ) : !busy ? (
            <p className="text-label text-steel">La comisión se cobra solo cuando cobrás.</p>
          ) : null}
        </div>
      </div>

      <aside className="hidden lg:block" aria-label="Vista previa">
        <div className="sticky top-8 flex flex-col gap-3">
          <span className="font-mono text-label uppercase text-steel">Así lo ve tu comprador</span>
          <LinkPreview
            title={item?.marketHashName ?? ""}
            amount={price.amount !== undefined ? formatUsdc(price.amount) : null}
            photoUrl={item?.iconUrl ?? null}
            address={`${host}/p/…`}
          />
          <p className="text-label text-steel">Esta vista aparece cuando compartís el link por WhatsApp o Discord.</p>
        </div>
      </aside>
    </form>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4 rounded-2xl border border-steel/15 bg-graphite p-4 sm:p-5">
      <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rotate-45 bg-ion-blue" />
      <span className="flex flex-col gap-1">
        <span className="text-body font-medium text-bone">{title}</span>
        <span className="text-body text-steel text-pretty">{children}</span>
      </span>
    </li>
  );
}
