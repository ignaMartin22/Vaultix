/**
 * How each on-chain status looks in the UI (specs/03-frontend.md §3).
 * Colors are token names from styles/tokens.css, never hex.
 */
import type { ListingCategory } from "./cs2";
import { ORDER_STATUSES, type OrderAccount, type OrderStatus } from "./vaultix/contract";

/** How often an open order page re-reads the vault, so both sides see the other's moves. */
export const LIVE_POLL_MS = 5_000;

export type StatusColorToken = "steel" | "ultra-violet" | "ion-blue" | "plasma" | "released";

export interface StatusDisplay {
  label: string;
  color: StatusColorToken;
}

export const ORDER_STATUS_DISPLAY: Record<OrderStatus, StatusDisplay> = {
  Created: { label: "Creado", color: "steel" },
  Paid: { label: "En bóveda", color: "ultra-violet" },
  Shipped: { label: "Enviado", color: "ion-blue" },
  Disputed: { label: "En disputa", color: "plasma" },
  Released: { label: "Liberado", color: "released" },
  Refunded: { label: "Reembolsado", color: "steel" },
  Resolved: { label: "Resuelto", color: "steel" },
};

export function statusDisplay(status: OrderStatus): StatusDisplay {
  return ORDER_STATUS_DISPLAY[status];
}

/** `var(--token)` for inline styles. */
export function statusColorVar(status: OrderStatus): string {
  return `var(--${ORDER_STATUS_DISPLAY[status].color})`;
}

/** The enum discriminant (first byte after the account discriminator) to a status. */
export function statusFromIndex(index: number): OrderStatus {
  const status = ORDER_STATUSES[index];
  if (status === undefined) throw new RangeError(`Unknown order status index: ${index}`);
  return status;
}

/**
 * Where a `Shipped` order's claim window stands (07 §3.2, §5):
 * - `legacy`: the order has no delivery window (devnet runs the program
 *   before 07), so only the deadline from the dispatch exists.
 * - `awaitingCarrier` / `awaitingSteam`: nothing reported yet; the backup
 *   deadline (`shipped_at + claim_window_secs`) runs.
 * - `delivered`: the carrier reported the delivery; the window runs from it.
 * - `protected`: CS2, the item showed up in the buyer's inventory.
 */
export type ClaimStage = "legacy" | "awaitingCarrier" | "awaitingSteam" | "delivered" | "protected";

export function claimStage(
  order: Pick<OrderAccount, "deliveredAt" | "deliveryWindowSecs">,
  category: ListingCategory,
): ClaimStage {
  if (order.deliveredAt > 0n) return category === "cs2" ? "protected" : "delivered";
  if (order.deliveryWindowSecs === 0n) return "legacy";
  return category === "cs2" ? "awaitingSteam" : "awaitingCarrier";
}

export interface ClaimCopyInput {
  /** The claim deadline, formatted (`formatDeadline(claimDeadline(order))`). */
  deadline: string;
  /** When the delivery was registered (`formatShortDate(order.deliveredAt)`). */
  deliveredOn: string;
  /** `order.deliveryWindowSecs` as a duration: "3 días". */
  window: string;
}

export interface ClaimCopy {
  /** The deadline sentence. */
  line: string;
  /** What changes the deadline, when something still can. */
  detail: string | null;
}

/**
 * What each side reads while a `Shipped` order's claim window runs (07 §5).
 * The delivery is "registered", not "delivered on": the daily check can see
 * it up to a day late, and the window starts from that moment.
 */
export function claimCopy(stage: ClaimStage, role: "seller" | "buyer", { deadline, deliveredOn, window }: ClaimCopyInput): ClaimCopy {
  if (role === "buyer") {
    switch (stage) {
      case "legacy":
        return { line: `Podés reclamar hasta el ${deadline}. Después el pago se libera solo.`, detail: null };
      case "awaitingCarrier":
        return {
          line: `Si el correo no informa la entrega, el plazo para reclamar vence el ${deadline}.`,
          detail: `Si la informa, tenés ${window} desde la entrega.`,
        };
      case "awaitingSteam":
        return {
          line: `Si no detectamos el ítem en tu inventario, el plazo para reclamar vence el ${deadline}.`,
          detail: `Si lo detectamos, tenés ${window} desde ese momento.`,
        };
      case "delivered":
        return {
          line: `Registramos la entrega el ${deliveredOn}. Tenés hasta el ${deadline} para reclamar.`,
          detail: "Después el pago se libera solo.",
        };
      case "protected":
        return { line: `En protección hasta el ${deadline}.`, detail: null };
    }
  }
  switch (stage) {
    case "legacy":
      return { line: `Tu pago se libera el ${deadline}, o antes si el comprador confirma.`, detail: null };
    case "awaitingCarrier":
      return {
        line: `Si el correo no informa la entrega, cobrás el ${deadline}.`,
        detail: `Si la informa, cobrás a los ${window} de la entrega, o antes si el comprador confirma.`,
      };
    case "awaitingSteam":
      return {
        line: `Si no detectamos el ítem en el inventario del comprador, cobrás el ${deadline}.`,
        detail: `Si lo detectamos, cobrás a los ${window} de ese momento, o antes si el comprador confirma.`,
      };
    case "delivered":
      return {
        line: `Registramos la entrega el ${deliveredOn}. Cobrás el ${deadline}, o antes si el comprador confirma.`,
        detail: null,
      };
    case "protected":
      return { line: `Cobrás el ${deadline}.`, detail: null };
  }
}
