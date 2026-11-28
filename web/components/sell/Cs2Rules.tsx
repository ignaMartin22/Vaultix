import { percent } from "@/components/RulesSummary";
import { formatUsdc } from "@/lib/amounts";
import { formatDuration, type Cs2DeadlinePlan } from "@/lib/cs2-sell";
import { computeReleaseSplit, disputeDepositFor } from "@/lib/fees";

export interface Cs2RulesProps {
  amount: bigint;
  feeBps: number;
  disputeDepositBps: number;
  /** The deadlines the new order will hold (`cs2DeadlinePlan`), never fixed text. */
  plan: Cs2DeadlinePlan;
}

/**
 * The seller's rules before creating a CS2 link (06 §4, W-12): the two
 * deadlines first, then what they get and when. Same shape as `RulesSummary`.
 */
export function Cs2Rules({ amount, feeBps, disputeDepositBps, plan }: Cs2RulesProps) {
  const { sellerNet, fee } = computeReleaseSplit(amount, feeBps);
  const deposit = disputeDepositFor(amount, disputeDepositBps);
  const ship = formatDuration(plan.shipDeadlineSecs);
  const claim = formatDuration(plan.claimWindowSecs);
  const fromAcceptance = plan.deliveryWindowSecs > 0n;

  const lines = [
    `Vas a recibir ${formatUsdc(sellerNet)}. La comisión es ${formatUsdc(fee)} (${percent(feeBps)}).`,
    `Cuando te paguen, tenés ${ship} para mandar la oferta en Steam y marcarla como enviada. Si no, le devolvemos todo al comprador.`,
    fromAcceptance
      ? `Cobrás cuando el comprador confirma que lo recibió. Si no reclama, a los ${formatDuration(plan.deliveryWindowSecs)} de que acepta la oferta, o a los ${claim} del envío si no vemos la aceptación en Steam.`
      : `Cobrás cuando el comprador confirma que lo recibió, o a los ${claim} del envío si no reclama.`,
  ];

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3">
        <Fact label="Para enviar" value={ship} detail="desde el pago" />
        <Fact label="Cobertura" value={claim} detail="desde el envío" />
      </dl>

      {!plan.perOrder ? (
        <p className="text-label text-steel text-pretty">
          Por ahora la bóveda aplica a los skins los plazos generales de cualquier link. Estos son los que va a tener
          tu orden.
        </p>
      ) : null}

      <div className="flex flex-col rounded-2xl border border-steel/15 bg-graphite">
        <ol className="flex flex-col px-5 sm:px-6">
          {lines.map((line, i) => (
            <li key={line} className="flex gap-4 border-b border-steel/15 py-4 text-body text-bone">
              <span className="font-mono text-label leading-6 text-steel">{String(i + 1).padStart(2, "0")}</span>
              <span className="text-pretty">{line}</span>
            </li>
          ))}
        </ol>
        <details className="group px-5 py-4 text-body text-steel sm:px-6">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-bone [&::-webkit-details-marker]:hidden">
            ¿Cómo funciona?
            <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 text-steel transition-transform group-open:rotate-180">
              <path d="M2 4.5 6 8.5l4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </summary>
          <div className="mt-2 flex flex-col gap-3 text-pretty">
            <p>
              Steam deja revertir un intercambio durante 7 días desde que se acepta. Por eso la plata queda en bóveda
              mientras tanto: nadie la puede tocar, ni vos, ni el comprador, ni nosotros.
            </p>
            <p>
              Mientras dura la venta revisamos tu inventario y el del comprador y guardamos lo que vemos. Si hay un
              problema, el comprador abre un reclamo dejando un depósito de {formatUsdc(deposit)} (
              {percent(disputeDepositBps)}) y un árbitro decide con esa evidencia.
            </p>
            <p>La comisión se cobra solo cuando cobrás. Si hay reembolso, no se cobra nada.</p>
          </div>
        </details>
      </div>
    </div>
  );
}

function Fact({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-2xl border border-steel/15 bg-graphite p-4">
      <dt className="font-mono text-label uppercase text-steel">{label}</dt>
      <dd className="flex flex-col">
        <span className="font-display text-title text-bone">{value}</span>
        <span className="text-label text-steel">{detail}</span>
      </dd>
    </div>
  );
}
