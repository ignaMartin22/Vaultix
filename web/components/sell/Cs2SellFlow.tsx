"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useRef, useState, type ReactNode } from "react";

import { LoginHint } from "@/components/LoginHint";
import { Button } from "@/components/ui/Button";
import { ErrorNote, Loading, PageIntro } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { ApiClientError, type GetAccessToken } from "@/lib/api";
import { useSession } from "@/lib/auth/session";
import { createCs2Draft, type Cs2Draft } from "@/lib/cs2-listings-client";
import {
  createOrderDeadlines,
  cs2DeadlinePlan,
  DeadlinesChangedError,
  inventoryView,
  parseSteamLinkResult,
  type CreateOrderDeadlines,
} from "@/lib/cs2-sell";
import { activateListing, paymentLink, rememberMockCs2Listing } from "@/lib/listings-client";
import {
  getLinkedSteamId,
  getSellerInventory,
  parseMockInventoryScenario,
  steamLinkUrl,
  steamReturnTo,
} from "@/lib/steam-client";
import { isOrderIdCollision } from "@/lib/tx/errors";
import type { TxPhase } from "@/lib/tx/run";
import { useVaultixTx, vaultixKeys } from "@/lib/tx/useVaultixTx";
import { getVaultixClient } from "@/lib/vaultix/client";
import { USE_MOCK } from "@/lib/vaultix/mode";

import { CategoryEyebrow } from "./CategoryEyebrow";
import { Cs2SellForm, type Cs2SellFormValues } from "./Cs2SellForm";
import { SellSuccess } from "./SellSuccess";
import { EmptyInventory, PrivateInventory, SteamLinkNote, SteamLinkStep, SteamUnavailable } from "./SteamStates";

type Step = "form" | "draft" | "tx" | "activate" | "done";

const TX_COPY: Partial<Record<TxPhase, string>> = {
  signing: "Confirmá en tu cuenta…",
  sending: "Enviando…",
  confirming: "Confirmando…",
};

const MAX_ORDER_ID_TRIES = 3;
const ACTIVATE_TRIES = 3;
/** Steam rate-limits hard (06 §5.4): the inventory is read on demand, not on every focus. */
const INVENTORY_STALE_MS = 10 * 60_000;

const steamKeys = {
  linked: (owner: string | null) => ["steam", "linked", owner] as const,
  inventory: (steamId64: string | null, scenario: string) => ["steam", "inventory", steamId64, scenario] as const,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The RPC behind the API may lag a moment behind our confirmation. */
async function activateWhenIndexed(draft: Cs2Draft, getAccessToken: GetAccessToken): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await activateListing(draft, getAccessToken);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "not_found" && attempt < ACTIVATE_TRIES) {
        await sleep(1_500);
        continue;
      }
      throw err;
    }
  }
}

/**
 * `/sell?category=cs2` (06 W-12): link Steam → pick an item of the inventory →
 * price → draft (B-15) → create_order with its deadlines → activate → share.
 */
export function Cs2SellFlow() {
  const session = useSession();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useSearchParams();
  const linkResult = parseSteamLinkResult(params.get("steam"));
  const mockScenario = parseMockInventoryScenario(USE_MOCK ? params.get("mock-inventory") : null);

  const [step, setStep] = useState<Step>("form");
  const [values, setValues] = useState<Cs2SellFormValues & { priceText: string }>();
  const [done, setDone] = useState<{ link: string; title: string; amount: bigint; photoUrl: string | null }>();
  const pending = useRef<{ draft: Cs2Draft; deadlines: CreateOrderDeadlines; amount: bigint } | null>(null);

  const config = useQuery({
    queryKey: vaultixKeys.config,
    queryFn: () => getVaultixClient().getConfig(),
  });
  const plan = useMemo(() => (config.data ? cs2DeadlinePlan(config.data) : null), [config.data]);

  const owner = session.pubkey?.toBase58() ?? null;
  const steam = useQuery({
    queryKey: steamKeys.linked(owner),
    queryFn: () => getLinkedSteamId(session.getAccessToken),
    enabled: session.authenticated,
  });
  const steamId64 = steam.data ?? null;

  const inventory = useQuery({
    queryKey: steamKeys.inventory(steamId64, mockScenario),
    queryFn: async () => inventoryView(await getSellerInventory(session.getAccessToken, mockScenario)),
    enabled: steamId64 !== null,
    staleTime: INVENTORY_STALE_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const tx = useVaultixTx({
    signer: session.pubkey,
    toastErrors: false,
    build: (client) => {
      const { draft, deadlines, amount } = pending.current!;
      return client.buildCreateOrderTx({
        seller: session.pubkey!,
        orderId: draft.orderId,
        amount,
        listingHash: draft.listingHash,
        ...deadlines,
      });
    },
  });

  async function linkSteam() {
    // Mock mode keeps `?mock-inventory=`; the real return is always `/sell?category=cs2`.
    const url = await steamLinkUrl(steamReturnTo(params.get("mock-inventory")), session.getAccessToken);
    if (url.startsWith("/")) {
      // Mock: linked in place, no trip to Steam.
      await queryClient.invalidateQueries({ queryKey: ["steam"] });
      router.replace(url);
    } else {
      window.location.assign(url);
    }
  }

  async function create(form: Cs2SellFormValues, priceText: string) {
    const seller = session.pubkey;
    if (!seller) return session.login();
    if (!plan) return;
    setValues({ ...form, priceText });

    try {
      for (let attempt = 1; ; attempt++) {
        setStep("draft");
        const draft = await createCs2Draft(form, seller, session.getAccessToken);
        // The order gets exactly the deadlines on screen, or none is created.
        pending.current = { draft, deadlines: createOrderDeadlines(plan, draft.deadlines), amount: form.amount };
        setStep("tx");
        const outcome = await tx.run();
        if (outcome.ok) break;
        // A colliding order_id is our bad luck, not the user's: new draft, new id.
        if (isOrderIdCollision(outcome.error) && attempt < MAX_ORDER_ID_TRIES) continue;
        throw Object.assign(new Error(outcome.message), { userMessage: outcome.message });
      }

      setStep("activate");
      const { draft } = pending.current!;
      await activateWhenIndexed(draft, session.getAccessToken);

      if (USE_MOCK) {
        rememberMockCs2Listing(
          draft,
          { title: draft.title, description: form.description, amount: form.amount, imageUrl: form.item.iconUrl },
          seller,
        );
      }
      setDone({
        link: paymentLink(window.location.origin, draft.orderPda),
        title: draft.title,
        amount: form.amount,
        photoUrl: form.item.iconUrl,
      });
      setStep("done");
    } catch (err) {
      if (err instanceof DeadlinesChangedError) void config.refetch();
      const message =
        (err as { userMessage?: string }).userMessage ??
        (err instanceof ApiClientError ? err.message : "No pudimos crear el link. Probá de nuevo.");
      toast.show(message, "error");
      setStep("form");
    }
  }

  if (!session.ready || config.isPending) {
    return <Loading />;
  }

  const intro = (lede: ReactNode, canChange = true) => (
    <PageIntro eyebrow={<CategoryEyebrow label="Skin de CS2" canChange={canChange} />} title="Creá tu link de pago">
      {lede}
    </PageIntro>
  );
  const lede = "Elegí un skin de tu inventario de Steam. Tu comprador paga y la plata queda en bóveda hasta que el intercambio queda firme.";

  if (!session.authenticated) {
    return (
      <div className="flex max-w-xl flex-col gap-8">
        {intro(`${lede} Para empezar, entrá con tu email, Google o Phantom.`)}
        <div className="flex flex-col gap-3">
          <Button onClick={session.login}>Entrá para crear tu link</Button>
          <LoginHint />
        </div>
      </div>
    );
  }

  if (!config.data || !plan) {
    return <ErrorNote>No pudimos cargar las reglas de la bóveda. Probá de nuevo en un rato.</ErrorNote>;
  }

  if (step === "done" && done) {
    return (
      <SellSuccess
        {...done}
        onCreateAnother={() => {
          pending.current = null;
          setValues(undefined);
          setDone(undefined);
          tx.reset();
          setStep("form");
        }}
      />
    );
  }

  let body: ReactNode;
  if (steam.isPending) {
    body = <Loading label="Buscando tu cuenta de Steam…" />;
  } else if (steam.isError) {
    body = (
      <Retry onRetry={() => void steam.refetch()} retrying={steam.isFetching}>
        {steam.error instanceof ApiClientError ? steam.error.message : "No pudimos ver tu cuenta de Steam."}
      </Retry>
    );
  } else if (steamId64 === null) {
    body = (
      <>
        <SteamLinkNote result={linkResult} />
        <SteamLinkStep onLink={linkSteam} />
      </>
    );
  } else if (inventory.isPending) {
    body = <Loading label="Leyendo tu inventario de Steam…" />;
  } else if (inventory.isError) {
    body = (
      <Retry onRetry={() => void inventory.refetch()} retrying={inventory.isFetching}>
        {inventory.error instanceof ApiClientError ? inventory.error.message : "No pudimos leer tu inventario."}
      </Retry>
    );
  } else {
    const view = inventory.data;
    const retry = () => void inventory.refetch();
    const retrying = inventory.isFetching;
    if (view.kind === "private") {
      body = <PrivateInventory onRetry={retry} retrying={retrying} />;
    } else if (view.kind === "unavailable") {
      body = <SteamUnavailable reason={view.reason} onRetry={retry} retrying={retrying} />;
    } else if (view.items.length === 0) {
      body = <EmptyInventory onRetry={retry} retrying={retrying} />;
    } else {
      const progress =
        step === "draft"
          ? "Preparando tu link…"
          : step === "tx"
            ? (TX_COPY[tx.phase] ?? "Preparando tu link…")
            : step === "activate"
              ? "Activando tu link…"
              : null;
      body = (
        <>
          {linkResult === "linked" ? (
            <p role="status" className="flex items-start gap-3 text-body text-bone">
              <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rotate-45 bg-released" />
              Listo: vinculaste tu cuenta de Steam.
            </p>
          ) : (
            <SteamLinkNote result={linkResult} />
          )}
          <Cs2SellForm
            config={config.data}
            plan={plan}
            items={view.items}
            sample={view.sample}
            steamId64={steamId64}
            initial={values}
            busy={step !== "form"}
            progress={progress}
            onSubmit={(v, p) => void create(v, p)}
          />
        </>
      );
    }
  }

  return (
    <div className="flex flex-col gap-12">
      {intro(lede, step === "form")}
      <div className="flex flex-col gap-8">{body}</div>
    </div>
  );
}

function Retry({ children, onRetry, retrying }: { children: ReactNode; onRetry: () => void; retrying: boolean }) {
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <ErrorNote>{children}</ErrorNote>
      <Button variant="secondary" onClick={onRetry} disabled={retrying} className="sm:self-start">
        Probá de nuevo
      </Button>
    </div>
  );
}
