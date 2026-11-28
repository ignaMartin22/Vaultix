"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type ComponentType, type FormEvent } from "react";

import { Button } from "@/components/ui/Button";
import { PageIntro } from "@/components/ui/Feedback";
import type { ListingCategory } from "@/lib/cs2";
import { sellHref } from "@/lib/sell";

interface Option {
  value: ListingCategory;
  title: string;
  description: string;
  meta: string;
  Icon: ComponentType;
}

const OPTIONS: readonly Option[] = [
  {
    value: "physical",
    title: "Producto",
    description: "Algo que despachás por correo: ropa, tecnología, lo que sea.",
    meta: "Envío por correo",
    Icon: BoxIcon,
  },
  {
    value: "cs2",
    title: "Skin de CS2",
    description: "Un ítem de tu inventario de Steam, entregado por trade.",
    meta: "Trade de Steam",
    Icon: TradeIcon,
  },
];

/**
 * First step of `/sell` (06 W-11): what's being sold. A native radio group, so
 * arrow keys move between the options; "Seguir" opens `/sell?category=…`.
 */
export function CategoryPicker() {
  const router = useRouter();
  const [category, setCategory] = useState<ListingCategory | null>(null);
  const [error, setError] = useState<string>();
  const errorId = useId();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!category) {
      setError("Elegí qué vas a vender.");
      return;
    }
    router.push(sellHref(category));
  }

  return (
    <div className="flex flex-col gap-12">
      <PageIntro eyebrow="Vender" title="Creá tu link de pago">
        Primero elegí qué vendés. Tu comprador paga y la plata queda en bóveda hasta que le llega.
      </PageIntro>

      <form onSubmit={submit} noValidate className="flex max-w-3xl flex-col gap-6">
        <fieldset aria-describedby={error ? errorId : undefined}>
          <legend className="mb-4 font-mono text-label uppercase text-steel">Qué vendés</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            {OPTIONS.map(({ value, title, description, meta, Icon }) => {
              const checked = category === value;
              return (
                <label
                  key={value}
                  className={`relative flex min-h-48 cursor-pointer flex-col gap-3 rounded-2xl border bg-graphite p-5 transition-colors duration-200 ease-vault has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ion-blue sm:p-6 ${
                    checked ? "border-ion-blue" : "border-steel/20 hover:border-steel/50"
                  }`}
                >
                  <input
                    type="radio"
                    name="category"
                    value={value}
                    checked={checked}
                    onChange={() => {
                      setCategory(value);
                      setError(undefined);
                    }}
                    className="sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className={`absolute right-5 top-5 grid size-5 place-items-center rounded-full border transition-colors sm:right-6 sm:top-6 ${
                      checked ? "border-ion-blue" : "border-steel/60"
                    }`}
                  >
                    <span
                      className={`size-2.5 rounded-full bg-ion-blue transition-transform duration-200 ease-vault ${
                        checked ? "scale-100" : "scale-0"
                      }`}
                    />
                  </span>
                  <span className={`transition-colors ${checked ? "text-ion-blue" : "text-steel"}`}>
                    <Icon />
                  </span>
                  <span className="mt-auto font-display text-title text-bone">{title}</span>
                  <span className="text-body text-steel text-pretty">{description}</span>
                  <span className="font-mono text-label uppercase text-steel">{meta}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {error ? (
          <p id={errorId} role="alert" className="text-label text-ember">
            {error}
          </p>
        ) : null}

        <Button type="submit" className="sm:self-start">
          Seguir
        </Button>
      </form>
    </div>
  );
}

function BoxIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-7"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    >
      <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="M4 7.5 12 12l8-4.5M12 12v9" />
    </svg>
  );
}

function TradeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-7"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 8h15M15 4l4 4-4 4" />
      <path d="M20 16H5M9 12l-4 4 4 4" />
    </svg>
  );
}
