"use client";

import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

import { parseTopUpHash, type TopUpPath } from "@/lib/top-up";

interface Step {
  title: string;
  detail: string;
}

const PATHS: { key: TopUpPath; label: string; steps: Step[] }[] = [
  {
    key: "new",
    label: "No tengo cripto",
    steps: [
      {
        title: "Entrá a Vaultix.",
        detail: "Con tu email o Google. Te creamos la cuenta y tu dirección para recibir USDC.",
      },
      {
        title: "Comprá USDC.",
        detail: "En Bitso u otra app que envíe USDC por la red Solana, con pesos. Es como comprar dólares.",
      },
      {
        title: "Mandalos a tu dirección.",
        detail: "En Cuenta la copiás o escaneás el QR. En la app elegí la red Solana.",
      },
      {
        title: "Listo para pagar.",
        detail: "En unos segundos el saldo aparece en tu cuenta.",
      },
    ],
  },
  {
    key: "crypto",
    label: "Ya tengo cripto",
    steps: [
      {
        title: "Entrá y copiá tu dirección.",
        detail: "Con tu email o Google. Tu dirección para recibir USDC está en Cuenta, con su QR.",
      },
      {
        title: "Retirá USDC desde tu app.",
        detail:
          "En el exchange o la app donde los tenés, elegí enviar o retirar USDC y pegá tu dirección. Si tenés otra moneda, primero cambiala a USDC.",
      },
      {
        title: "Elegí la red Solana.",
        detail:
          "Si la app ofrece varias redes, elegí Solana. Algunas cobran por retirar y lo descuentan: mandá un poco más de lo que necesitás.",
      },
      {
        title: "Llega en minutos.",
        detail: "La red tarda segundos. Tu app puede demorar unos minutos en procesar el retiro.",
      },
    ],
  },
];

// The URL hash as an external store: `/#ya-tengo-cripto` opens that path.
// On the server (and during hydration) there's no hash, so the first path shows.
function subscribeToHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
const hashPath = () => parseTopUpHash(window.location.hash);
const noHashPath = () => null;

/**
 * "Cargá tu cuenta" (06 W-15): two paths as tabs, "No tengo cripto" and
 * "Ya tengo cripto". Arrow keys, Home and End move between them (WAI-ARIA tabs).
 */
export function TopUpPaths() {
  const fromHash = useSyncExternalStore(subscribeToHash, hashPath, noHashPath);
  const [chosen, setChosen] = useState<TopUpPath | null>(null);
  const active = chosen ?? fromHash ?? "new";
  const tabs = useRef<Partial<Record<TopUpPath, HTMLButtonElement | null>>>({});
  const id = useId();

  function select(path: TopUpPath) {
    setChosen(path);
    tabs.current[path]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const i = PATHS.findIndex((p) => p.key === active);
    const last = PATHS.length - 1;
    const next =
      event.key === "ArrowRight"
        ? (i + 1) % PATHS.length
        : event.key === "ArrowLeft"
          ? (i - 1 + PATHS.length) % PATHS.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    select(PATHS[next].key);
  }

  return (
    <div className="mt-10 flex flex-col gap-6">
      <div
        role="tablist"
        aria-label="Cómo cargar tu cuenta"
        onKeyDown={onKeyDown}
        className="flex w-full gap-1 rounded-xl border border-steel/20 bg-graphite p-1 sm:w-auto sm:self-start"
      >
        {PATHS.map(({ key, label }) => {
          const selected = key === active;
          return (
            <button
              key={key}
              ref={(el) => {
                tabs.current[key] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${key}`}
              aria-selected={selected}
              aria-controls={`${id}-panel-${key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(key)}
              className={`h-11 flex-1 rounded-lg px-4 text-body font-medium transition-colors duration-200 sm:flex-none ${
                selected ? "bg-vault-black text-bone" : "text-steel hover:text-bone"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {PATHS.map(({ key, steps }) => (
        <div
          key={key}
          role="tabpanel"
          id={`${id}-panel-${key}`}
          aria-labelledby={`${id}-tab-${key}`}
          hidden={key !== active}
          tabIndex={0}
          className="rounded-lg"
        >
          <ol className="grid gap-x-8 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((step, i) => (
              <li key={step.title} className="flex flex-col gap-2 border-t border-steel/15 py-5">
                <span className="font-mono text-label text-steel">{String(i + 1).padStart(2, "0")}</span>
                <span className="text-body font-medium text-bone text-pretty">{step.title}</span>
                <span className="text-body text-steel text-pretty">{step.detail}</span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}
