"use client";

import { useState, type ReactNode } from "react";

import { Button, ButtonAnchor } from "@/components/ui/Button";
import { ErrorNote, Spinner } from "@/components/ui/Feedback";
import { ApiClientError } from "@/lib/api";
import { STEAM_PRIVACY_URL, type SteamLinkResult } from "@/lib/cs2-sell";

/** A panel for each stop before the grid: link Steam, private inventory, Steam down. */
function Panel({ eyebrow, title, children }: { eyebrow: string; title: string; children: ReactNode }) {
  return (
    <section className="flex max-w-xl flex-col gap-5 rounded-2xl border border-steel/20 bg-graphite p-5 sm:p-6">
      <div className="flex flex-col gap-2">
        <span className="font-mono text-label uppercase text-steel">{eyebrow}</span>
        <h2 className="font-display text-title text-bone text-balance">{title}</h2>
      </div>
      {children}
    </section>
  );
}

/** `?steam=` after Steam's callback, when it didn't link. */
export function SteamLinkNote({ result }: { result: SteamLinkResult | null }) {
  if (result === "taken") {
    return (
      <ErrorNote className="max-w-xl">
        Esa cuenta de Steam ya está vinculada a otro perfil de Vaultix. Entrá con ese perfil para vender sus skins, o
        vinculá otra cuenta de Steam.
      </ErrorNote>
    );
  }
  if (result === "error") {
    return <ErrorNote className="max-w-xl">No pudimos vincular tu cuenta de Steam. Probá de nuevo.</ErrorNote>;
  }
  return null;
}

/** No SteamID on the profile yet (B-13). */
export function SteamLinkStep({ onLink }: { onLink: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function link() {
    setBusy(true);
    setError(undefined);
    try {
      await onLink();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "No pudimos abrir Steam. Probá de nuevo.");
      setBusy(false);
    }
  }

  return (
    <Panel eyebrow="Paso 1 · Steam" title="Vinculá tu cuenta de Steam">
      <p className="text-body text-steel text-pretty">
        Así leemos tu inventario público y le mostramos tu perfil al comprador. Solo guardamos tu SteamID: nunca te
        pedimos la contraseña ni el código de Steam Guard.
      </p>
      <div className="flex flex-col gap-3">
        <Button onClick={() => void link()} disabled={busy} className="sm:self-start">
          {busy ? <Spinner className="size-4" /> : null}
          {busy ? "Abriendo Steam…" : "Vinculá tu cuenta de Steam"}
        </Button>
        <p className="text-label text-steel">Te lleva a steamcommunity.com para entrar y volvés acá.</p>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </div>
    </Panel>
  );
}

export function PrivateInventory({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  return (
    <Panel eyebrow="Inventario privado" title="Tu inventario de Steam es privado">
      <p className="text-body text-steel text-pretty">
        Para elegir un skin, hacelo público: en Steam, Editar perfil → Configuración de privacidad → Inventario:
        Público. Tiene que quedar público hasta que cobres.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <ButtonAnchor href={STEAM_PRIVACY_URL} target="_blank" rel="noopener noreferrer">
          Abrí la privacidad en Steam
        </ButtonAnchor>
        <Button variant="secondary" onClick={onRetry} disabled={retrying}>
          {retrying ? <Spinner className="size-4" /> : null}
          Ya lo hice público
        </Button>
      </div>
    </Panel>
  );
}

export function SteamUnavailable({
  reason,
  onRetry,
  retrying,
}: {
  reason: "rate_limited" | "unavailable";
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <Panel eyebrow="Steam no disponible" title="No pudimos leer tu inventario">
      <p className="text-body text-steel text-pretty">
        {reason === "rate_limited"
          ? "Steam está recibiendo demasiadas consultas. Probá en unos minutos."
          : "Steam no responde ahora. Probá en unos minutos."}
      </p>
      <Button variant="secondary" onClick={onRetry} disabled={retrying} className="sm:self-start">
        {retrying ? <Spinner className="size-4" /> : null}
        Probá de nuevo
      </Button>
    </Panel>
  );
}

export function EmptyInventory({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  return (
    <Panel eyebrow="Sin ítems" title="No encontramos skins para vender">
      <p className="text-body text-steel text-pretty">
        Tu inventario de CS2 no tiene ítems que Steam deje intercambiar. Lo que compraste o recibiste hace poco puede
        quedar bloqueado unos días.
      </p>
      <Button variant="secondary" onClick={onRetry} disabled={retrying} className="sm:self-start">
        {retrying ? <Spinner className="size-4" /> : null}
        Revisá de nuevo
      </Button>
    </Panel>
  );
}
