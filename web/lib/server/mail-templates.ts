/**
 * Notification emails (specs/02-backend.md §4): voseo, the data first, no
 * crypto jargon (05 §6). Pure: given an event and its context, which mails go
 * to whom. `mail.ts` resolves the addresses and sends them.
 */
import { formatUsdc } from "../amounts";
import type { ListingCategory, SnapshotStatus } from "../cs2";
import { formatDeadline } from "../deadlines";
import type { OrderEventRow } from "./events";

export const STEAM_TRADE_OFFERS_URL = "https://steamcommunity.com/my/tradeoffers/";
export const CS2_OFFER_REMINDER_AFTER_SECS = 86_400n; // 24 h

export type Recipient = "seller" | "buyer" | "arbiter";

export interface MailContext {
  /** Product title from the listing; falls back to a neutral name. */
  product: string | null;
  /** Public link to the order page. */
  orderUrl: string;
  /** Only for OrderPaid: when the seller must ship by. */
  shipBy?: bigint | null;
  /** Sale category; omitted or `"physical"` keeps physical copy untouched. */
  category?: ListingCategory;
  /** CS2 only: seller SteamID64 to verify against impostor bots. */
  sellerSteamId64?: string | null;
  /** CS2 only: 48 h deadline for the buyer to accept the Steam offer. */
  acceptBy?: bigint | null;
  /** CS2 only: on-chain `claimDeadline(order)` when funds would release if no dispute is opened. */
  claimBy?: bigint | null;
}

export interface Mail {
  to: Recipient;
  subject: string;
  text: string;
  html: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : String(v ?? ""));

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Plain, readable mail: one or two short paragraphs and the link(s). */
function mail(
  to: Recipient,
  subject: string,
  body: string[],
  ctx: MailContext,
  cta = "Ver la orden",
  extraLink?: { label: string; url: string },
): Mail {
  const linksText = extraLink
    ? [`${extraLink.label}: ${extraLink.url}`, `${cta}: ${ctx.orderUrl}`]
    : [`${cta}: ${ctx.orderUrl}`];
  const linksHtml = extraLink
    ? [
        `<p style="margin:16px 0 8px"><a href="${escapeHtml(extraLink.url)}">${escapeHtml(extraLink.label)}</a></p>`,
        `<p style="margin:8px 0 16px"><a href="${escapeHtml(ctx.orderUrl)}">${escapeHtml(cta)}</a></p>`,
      ]
    : [`<p style="margin:16px 0"><a href="${escapeHtml(ctx.orderUrl)}">${escapeHtml(cta)}</a></p>`];
  const text = [...body, "", ...linksText, "", "Vaultix · Pago protegido"].join("\n");
  const html = [
    `<div style="font-family:Inter,Arial,sans-serif;font-size:16px;line-height:1.5">`,
    ...body.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`),
    ...linksHtml,
    `<p style="margin:24px 0 0;font-size:12px">Vaultix · Pago protegido</p>`,
    `</div>`,
  ].join("");
  return { to, subject, text, html };
}

function cs2SellerVerificationLine(ctx: MailContext): string {
  const steamId = ctx.sellerSteamId64?.trim() || null;
  if (steamId) {
    return `Verificá el remitente antes de aceptar: SteamID ${steamId} (https://steamcommunity.com/profiles/${steamId}). Aceptá solo si viene de este perfil para evitar bots impostores.`;
  }
  return "Verificá el perfil del vendedor en la página de la orden antes de aceptar. Aceptá solo si viene de este perfil para evitar bots impostores.";
}

function cs2AcceptDeadlineLine(acceptBy: bigint | null | undefined): string {
  return acceptBy
    ? `Tenés 48 h (hasta el ${formatDeadline(acceptBy)}) para aceptarla en Steam.`
    : "Tenés 48 h para aceptarla en Steam.";
}

/** 24 h reminder when the snapshot still shows the CS2 item in the seller's inventory (B-19). */
export function cs2OfferReminderMail(ctx: MailContext): Mail {
  const product = ctx.product ?? "tu skin de CS2";
  return mail(
    "buyer",
    `Recordatorio: tu oferta en Steam por ${product} sigue pendiente.`,
    [
      `Todavía vemos ${product} en el inventario del vendedor: parece que aún no aceptaste la oferta en Steam.`,
      cs2SellerVerificationLine(ctx),
      cs2AcceptDeadlineLine(ctx.acceptBy),
    ],
    ctx,
    "Ver la orden",
    { label: "Abrir tus ofertas en Steam", url: STEAM_TRADE_OFFERS_URL },
  );
}

/**
 * Pure rule for the 24 h CS2 offer reminder (B-19): fires once 24 h have
 * passed since `shippedAt` and the latest snapshot still shows the item in the
 * seller's inventory (and not in the buyer's, nor errored).
 */
export function shouldSendCs2OfferReminder(params: {
  shippedAt: bigint;
  now: bigint;
  sellerStatus: SnapshotStatus;
  buyerStatus: SnapshotStatus;
  alreadyReminded: boolean;
}): boolean {
  if (params.alreadyReminded) return false;
  if (params.shippedAt <= 0n || params.now < params.shippedAt + CS2_OFFER_REMINDER_AFTER_SECS) return false;
  if (params.buyerStatus === "error" || params.buyerStatus === "present") return false;
  return params.sellerStatus === "present";
}

/** The mails one new event triggers (02 §4). Events not in the table send nothing. */
export function mailsFor(event: Pick<OrderEventRow, "event_type" | "payload">, ctx: MailContext): Mail[] {
  const product = ctx.product ?? "tu producto";
  const p = event.payload;

  switch (event.event_type) {
    case "OrderPaid": {
      const by = ctx.shipBy ? formatDeadline(ctx.shipBy) : null;
      return [
        mail(
          "seller",
          by ? `Te pagaron ${product}. Despachá antes del ${by}.` : `Te pagaron ${product}. Despachalo cuanto antes.`,
          [
            `Tu comprador pagó ${formatUsdc(BigInt(str(p.amount)))} y la plata ya está en bóveda.`,
            by
              ? `Despachalo antes del ${by}. Si no, le devolvemos todo al comprador.`
              : "Despachalo cuanto antes. Si pasa el plazo, le devolvemos todo al comprador.",
            "Los datos de envío están en la página de la orden.",
          ],
          ctx,
        ),
      ];
    }
    case "OrderShipped":
      if (ctx.category === "cs2") {
        const vaultLine = ctx.claimBy
          ? `Tu plata queda en bóveda hasta que confirmes que la recibiste o venza el plazo de reclamo (${formatDeadline(ctx.claimBy)}).`
          : "Tu plata queda en bóveda hasta que confirmes que la recibiste o venza el plazo de reclamo.";
        return [
          mail(
            "buyer",
            `El vendedor te mandó la oferta en Steam por ${product}: aceptala.`,
            [
              `El vendedor te mandó la oferta en Steam: aceptala. ${vaultLine}`,
              cs2SellerVerificationLine(ctx),
              cs2AcceptDeadlineLine(ctx.acceptBy),
            ],
            ctx,
            "Ver la orden",
            { label: "Abrir tus ofertas en Steam", url: STEAM_TRADE_OFFERS_URL },
          ),
        ];
      }
      return [
        mail(
          "buyer",
          `El vendedor despachó ${product}.`,
          [
            "Tu plata sigue en bóveda hasta que confirmes que llegó.",
            "Cuando lo recibas, confirmalo. Si algo está mal, podés abrir un reclamo desde la orden.",
          ],
          ctx,
        ),
      ];
    case "OrderReleased": {
      const amount = formatUsdc(BigInt(str(p.seller_amount)));
      return [
        mail(
          "seller",
          `Cobraste ${amount} por ${product}.`,
          [
            p.by_timeout === true
              ? `Pasó el plazo de reclamo sin problemas y te liberamos ${amount}.`
              : `El comprador confirmó que le llegó y te liberamos ${amount}.`,
            "Ya está en tu cuenta.",
          ],
          ctx,
        ),
      ];
    }
    case "OrderRefunded": {
      const amount = formatUsdc(BigInt(str(p.buyer_amount)));
      return [
        mail(
          "buyer",
          `Te devolvimos ${amount}.`,
          [`El vendedor no despachó ${product} a tiempo, así que te devolvimos ${amount}. No se cobró comisión.`],
          ctx,
        ),
      ];
    }
    case "DisputeOpened":
      return [
        mail(
          "seller",
          `Abrieron un reclamo por ${product}. Subí tu evidencia.`,
          [
            "El comprador abrió un reclamo. La plata sigue en bóveda mientras se revisa.",
            "Subí fotos del paquete, el comprobante del correo o lo que muestre que lo mandaste bien. Un árbitro va a decidir.",
          ],
          ctx,
          "Subir evidencia",
        ),
        mail(
          "arbiter",
          `Abrieron un reclamo por ${product}.`,
          ["Hay un reclamo nuevo para revisar en el panel de reclamos."],
          { ...ctx, orderUrl: ctx.orderUrl.replace(/\/p\/[^/]+$/, "/admin/disputes") },
          "Abrir el panel",
        ),
      ];
    case "DisputeResolved": {
      const buyerAmount = formatUsdc(BigInt(str(p.buyer_amount)));
      const sellerAmount = formatUsdc(BigInt(str(p.seller_amount)));
      const body = [`El árbitro resolvió el reclamo por ${product}.`, `Comprador: ${buyerAmount}. Vendedor: ${sellerAmount}.`];
      return [
        mail("buyer", `Se resolvió el reclamo por ${product}.`, body, ctx),
        mail("seller", `Se resolvió el reclamo por ${product}.`, body, ctx),
      ];
    }
    default:
      return [];
  }
}

/**
 * Buyer mail when `markDelivered` succeeds (07 W-17, B-17). The deadline is
 * computed with `claimDeadline(order)` so the date matches on-chain rules.
 */
export function deliveryRegisteredMail(ctx: MailContext, deadline: bigint): Mail {
  const product = ctx.product ?? "tu compra";
  const by = formatDeadline(deadline);
  return mail(
    "buyer",
    `Se registró la entrega de ${product}: tenés hasta el ${by} para reclamar.`,
    [
      `Registramos la entrega de ${product}.`,
      `Tenés hasta el ${by} para revisar que esté todo bien o abrir un reclamo desde la orden.`,
      "Si todo está bien, podés confirmar la recepción antes.",
    ],
    ctx,
  );
}

/** Buyer mail when a CS2 snapshot sees their Steam inventory as private (06 §5.5, B-17). */
export function cs2BuyerPrivateMail(ctx: MailContext): Mail {
  const product = ctx.product ?? "tu skin de CS2";
  return mail(
    "buyer",
    `Hacé público tu inventario de Steam para ${product}.`,
    [
      `No pudimos verificar ${product} porque tu inventario de Steam está privado.`,
      "Hacelo público durante la protección de intercambio; si sigue privado, perdés la evidencia a tu favor en caso de reclamo.",
    ],
    ctx,
  );
}

/** Both-parties alert when a CS2 item returns to the seller after being in the buyer's inventory (06 §5.5, B-17). */
export function cs2PossibleReversalMails(ctx: MailContext): Mail[] {
  const product = ctx.product ?? "el skin de CS2";
  return [
    mail(
      "buyer",
      `Posible reversión en ${product}: el ítem volvió al vendedor.`,
      [
        `Detectamos que ${product} volvió al inventario de Steam del vendedor después de haber estado en el tuyo.`,
        "Guardamos el registro como evidencia. Si el intercambio se revirtió, abrí un reclamo desde la orden antes de que venza el plazo.",
      ],
      ctx,
      "Abrir reclamo",
    ),
    mail(
      "seller",
      `Posible reversión en ${product}: el ítem volvió a tu inventario.`,
      [
        `Detectamos que ${product} volvió a aparecer en tu inventario de Steam después de haber estado en el del comprador.`,
        "Guardamos el registro como evidencia en caso de que el comprador abra un reclamo.",
      ],
      ctx,
    ),
  ];
}

/** Words the UI and mails never use (AGENTS.md, 05 §6). */
export const FORBIDDEN_WORDS = [
  "wallet",
  "billetera",
  "gas",
  "fee de red",
  "smart contract",
  "contrato inteligente",
  "programa",
  "seed phrase",
  "blockchain",
  "on-chain",
  "escrow",
  "transacción",
  "token",
];
