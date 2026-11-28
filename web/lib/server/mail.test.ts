import { Keypair } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import type { OrderEventRow } from "./events";
import { createNotifier, type NotifierDeps, type OutgoingMail } from "./mail";
import {
  CS2_OFFER_REMINDER_AFTER_SECS,
  cs2BuyerPrivateMail,
  cs2OfferReminderMail,
  cs2PossibleReversalMails,
  deliveryRegisteredMail,
  FORBIDDEN_WORDS,
  mailsFor,
  shouldSendCs2OfferReminder,
  STEAM_TRADE_OFFERS_URL,
  type MailContext,
} from "./mail-templates";

const ctx: MailContext = { product: "Campera de cuero", orderUrl: "https://vaultix.app/p/PDA1" };

function row(event_type: OrderEventRow["event_type"], payload: OrderEventRow["payload"], order_pda = "PDA1"): OrderEventRow {
  return { signature: "s", event_index: 0, order_pda, event_type, payload, slot: 1, block_time: null };
}

const EVENTS: OrderEventRow[] = [
  row("OrderPaid", { buyer: "BUYER", amount: "45000000" }),
  row("OrderShipped", { tracking_hash: null }),
  row("OrderReleased", { seller_amount: "44325000", fee: "675000", by_timeout: false }),
  row("OrderRefunded", { buyer_amount: "45000000" }),
  row("DisputeOpened", { deposit: "2250000" }),
  row("DisputeResolved", { buyer_amount: "35580000", seller_amount: "11570000", fee: "100000", deposit_to_buyer: true }),
];

describe("mail templates (02 §4)", () => {
  it("use the subjects of the table, data first", () => {
    const subjects = (e: OrderEventRow, c: MailContext = ctx) => mailsFor(e, c).map((m) => [m.to, m.subject]);
    // 2026-11-12 17:30 UTC = jueves 12/11, 14:30 in Buenos Aires.
    const shipBy = BigInt(Date.UTC(2026, 10, 12, 17, 30) / 1000);
    expect(subjects(EVENTS[0], { ...ctx, shipBy })).toEqual([
      ["seller", "Te pagaron Campera de cuero. Despachá antes del jueves 12/11, 14:30."],
    ]);
    expect(subjects(EVENTS[1])).toEqual([["buyer", "El vendedor despachó Campera de cuero."]]);
    expect(subjects(EVENTS[2])).toEqual([["seller", "Cobraste USDC 44.325 por Campera de cuero."]]);
    expect(subjects(EVENTS[3])).toEqual([["buyer", "Te devolvimos USDC 45.00."]]);
    expect(subjects(EVENTS[4])).toEqual([
      ["seller", "Abrieron un reclamo por Campera de cuero. Subí tu evidencia."],
      ["arbiter", "Abrieron un reclamo por Campera de cuero."],
    ]);
    expect(subjects(EVENTS[5])).toEqual([
      ["buyer", "Se resolvió el reclamo por Campera de cuero."],
      ["seller", "Se resolvió el reclamo por Campera de cuero."],
    ]);
  });

  it("never use forbidden jargon", () => {
    for (const event of EVENTS) {
      for (const m of mailsFor(event, { ...ctx, shipBy: 1_750_000_000n })) {
        const text = `${m.subject}\n${m.text}`.toLowerCase();
        for (const word of FORBIDDEN_WORDS) expect(text, `${event.event_type}: "${word}"`).not.toMatch(new RegExp(`\b${word}\b`));
      }
    }
  });

  it("link to the order (and the arbiter to the panel), escaping HTML", () => {
    const [seller, arbiter] = mailsFor(EVENTS[4], ctx);
    expect(seller.text).toContain("https://vaultix.app/p/PDA1");
    expect(arbiter.text).toContain("https://vaultix.app/admin/disputes");
    const [refund] = mailsFor(EVENTS[3], { ...ctx, product: "<b>Bici</b>" });
    expect(refund.html).toContain("&lt;b&gt;Bici&lt;/b&gt;");
    expect(refund.html).not.toContain("<b>Bici</b>");
  });

  it("send nothing for events outside the table", () => {
    expect(mailsFor(row("OrderCreated", {}), ctx)).toEqual([]);
    expect(mailsFor(row("OrderClosed", {}), ctx)).toEqual([]);
  });

  it("sends the Steam offer mail (not physical dispatch) for CS2 OrderShipped with verification and deadlines", () => {
    // 2026-11-14 17:30 UTC = sábado 14/11, 14:30 in Buenos Aires.
    const acceptBy = BigInt(Date.UTC(2026, 10, 14, 17, 30) / 1000);
    // 2026-11-19 17:30 UTC = jueves 19/11, 14:30 in Buenos Aires.
    const claimBy = BigInt(Date.UTC(2026, 10, 19, 17, 30) / 1000);
    const cs2Ctx: MailContext = {
      product: "AK-47 | <Redline> (Field-Tested)",
      orderUrl: "https://vaultix.app/p/PDA_CS2",
      category: "cs2",
      sellerSteamId64: "76561198000000001",
      acceptBy,
      claimBy,
    };

    const [m] = mailsFor(row("OrderShipped", { tracking_hash: null }), cs2Ctx);
    expect(m?.to).toBe("buyer");
    expect(m?.subject).toContain("El vendedor te mandó la oferta en Steam");
    expect(m?.subject).toContain("aceptala");
    expect(m?.subject).not.toContain("despachó");

    expect(m?.text).toContain("Tu plata queda en bóveda hasta que confirmes que la recibiste o venza el plazo de reclamo (jueves 19/11, 14:30).");
    expect(m?.text).not.toContain("durante toda la protección");
    expect(m?.text).toContain(STEAM_TRADE_OFFERS_URL);
    expect(m?.text).toContain("76561198000000001");
    expect(m?.text).toContain("https://steamcommunity.com/profiles/76561198000000001");
    expect(m?.text).toContain("Aceptá solo si viene de este perfil");
    expect(m?.text).toContain("48 h");
    expect(m?.text).toContain("sábado 14/11, 14:30");

    // HTML escapes product safely and links directly to Steam trade offers.
    expect(m?.html).toContain(`href="${STEAM_TRADE_OFFERS_URL}"`);

    const lower = `${m?.subject}\n${m?.text}`.toLowerCase();
    for (const word of FORBIDDEN_WORDS) {
      expect(lower, `CS2 OrderShipped: "${word}"`).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
  });

  it("builds the 24 h CS2 offer reminder mail and evaluates the reminder rule", () => {
    const acceptBy = BigInt(Date.UTC(2026, 10, 14, 17, 30) / 1000);
    const reminder = cs2OfferReminderMail({
      product: "AWP | Asiimov",
      orderUrl: "https://vaultix.app/p/PDA_CS2",
      category: "cs2",
      sellerSteamId64: "76561198000000001",
      acceptBy,
    });

    expect(reminder.to).toBe("buyer");
    expect(reminder.subject).toContain("Recordatorio");
    expect(reminder.text).toContain(STEAM_TRADE_OFFERS_URL);
    expect(reminder.text).toContain("76561198000000001");
    expect(reminder.text).toContain("Aceptá solo si viene de este perfil");
    expect(reminder.text).toContain("48 h");
    const lower = `${reminder.subject}\n${reminder.text}`.toLowerCase();
    for (const word of FORBIDDEN_WORDS) {
      expect(lower, `CS2 reminder: "${word}"`).not.toMatch(new RegExp(`\\b${word}\\b`));
    }

    const shippedAt = 1_700_000_000n;
    const at24h = shippedAt + CS2_OFFER_REMINDER_AFTER_SECS;
    // Before 24 h: false.
    expect(
      shouldSendCs2OfferReminder({
        shippedAt,
        now: at24h - 1n,
        sellerStatus: "present",
        buyerStatus: "absent",
        alreadyReminded: false,
      }),
    ).toBe(false);
    // At 24 h with item still in seller: true.
    expect(
      shouldSendCs2OfferReminder({
        shippedAt,
        now: at24h,
        sellerStatus: "present",
        buyerStatus: "absent",
        alreadyReminded: false,
      }),
    ).toBe(true);
    // Already accepted (absent in seller / present in buyer) or already reminded or Steam error: false.
    expect(
      shouldSendCs2OfferReminder({
        shippedAt,
        now: at24h,
        sellerStatus: "absent",
        buyerStatus: "present",
        alreadyReminded: false,
      }),
    ).toBe(false);
    expect(
      shouldSendCs2OfferReminder({
        shippedAt,
        now: at24h,
        sellerStatus: "present",
        buyerStatus: "absent",
        alreadyReminded: true,
      }),
    ).toBe(false);
    expect(
      shouldSendCs2OfferReminder({
        shippedAt,
        now: at24h,
        sellerStatus: "present",
        buyerStatus: "error",
        alreadyReminded: false,
      }),
    ).toBe(false);
  });

  it("builds CS2 delivery, private-inventory, and possible-reversal mails without forbidden jargon", () => {
    const cs2Ctx: MailContext = { product: "AK-47 | Redline (Field-Tested)", orderUrl: "https://vaultix.app/p/PDA2" };
    // 2026-11-20 17:30 UTC = viernes 20/11, 14:30 in Buenos Aires.
    const deadline = BigInt(Date.UTC(2026, 10, 20, 17, 30) / 1000);
    const delivered = deliveryRegisteredMail(cs2Ctx, deadline);
    const priv = cs2BuyerPrivateMail(cs2Ctx);
    const reversal = cs2PossibleReversalMails(cs2Ctx);

    expect(delivered.to).toBe("buyer");
    expect(delivered.subject).toContain("Se registró la entrega");
    expect(delivered.subject).toContain("viernes 20/11, 14:30");

    expect(priv.to).toBe("buyer");
    expect(priv.text).toContain("público");

    expect(reversal.map((m) => m.to)).toEqual(["buyer", "seller"]);
    expect(reversal[0]?.text).toContain("reclamo");

    for (const m of [delivered, priv, ...reversal]) {
      const text = `${m.subject}\n${m.text}`.toLowerCase();
      for (const word of FORBIDDEN_WORDS) {
        expect(text, `${m.subject}: "${word}"`).not.toMatch(new RegExp(`\\b${word}\\b`));
      }
      expect(m.text).toContain("https://vaultix.app/p/PDA2");
    }
  });
});

describe("notifier", () => {
  function setup(overrides: Partial<NotifierDeps> = {}) {
    const sent: OutgoingMail[] = [];
    const deps: NotifierDeps = {
      siteUrl: "https://vaultix.app",
      arbiterEmail: "arbitro@vaultix.app",
      listings: async () => new Map([["PDA1", { title: "Campera", seller: "SELLER" }]]),
      buyers: async () => new Map(),
      emails: async (keys) =>
        new Map(keys.flatMap((k) => (k === "SELLER" ? [[k, "vende@x.com"]] : k === "BUYER" ? [[k, "compra@x.com"]] : []))),
      readOrder: async () => null,
      send: vi.fn(async (m: OutgoingMail) => void sent.push(m)),
      ...overrides,
    };
    return { notify: createNotifier(deps), sent, deps };
  }

  it("addresses each mail from profiles, and the arbiter from ARBITER_EMAIL", async () => {
    const { notify, sent } = setup();
    await notify([row("OrderPaid", { buyer: "BUYER", amount: "45000000" }), row("OrderShipped", {}), row("DisputeOpened", {})]);
    expect(sent.map((m) => m.to)).toEqual(["vende@x.com", "compra@x.com", "vende@x.com", "arbitro@vaultix.app"]);
  });

  it("finds the buyer from stored OrderPaid events when not in the batch", async () => {
    const { notify, sent } = setup({ buyers: async () => new Map([["PDA1", "BUYER"]]) });
    await notify([row("OrderRefunded", { buyer_amount: "45000000" })]);
    expect(sent.map((m) => m.to)).toEqual(["compra@x.com"]);
  });

  it("uses the order's own ship deadline in the OrderPaid subject", async () => {
    const paidAt = BigInt(Date.UTC(2026, 10, 7, 17, 30) / 1000);
    const pda = Keypair.generate().publicKey.toBase58();
    const { notify, sent } = setup({
      listings: async () => new Map([[pda, { title: "Campera", seller: "SELLER" }]]),
      // 7/11 + 5 days.
      readOrder: async () =>
        ({ paidAt, shipDeadlineSecs: 432_000n }) as unknown as Awaited<ReturnType<NotifierDeps["readOrder"]>>,
    });
    await notify([row("OrderPaid", { buyer: "BUYER", amount: "1000000" }, pda)]);
    expect(sent[0]?.subject).toBe("Te pagaron Campera. Despachá antes del jueves 12/11, 14:30.");
  });

  it("sends the CS2 Steam offer mail with seller SteamID, 48 h deadline, and on-chain claim deadline on OrderShipped", async () => {
    // 2026-11-12 17:30 UTC + 48 h = sábado 14/11, 14:30; + 7 d = jueves 19/11, 14:30 in Buenos Aires.
    const shippedAt = BigInt(Date.UTC(2026, 10, 12, 17, 30) / 1000);
    const pda = Keypair.generate().publicKey.toBase58();
    const { notify, sent } = setup({
      listings: async () =>
        new Map([
          [
            pda,
            {
              title: "AK-47 | Redline",
              seller: "SELLER",
              category: "cs2" as const,
              sellerSteamId64: "76561198000000001",
            },
          ],
        ]),
      buyers: async () => new Map([[pda, "BUYER"]]),
      readOrder: async () =>
        ({
          shippedAt,
          claimWindowSecs: 604_800n, // 7 days (current devnet config)
          deliveredAt: 0n,
          deliveryWindowSecs: 259_200n,
        }) as unknown as Awaited<ReturnType<NotifierDeps["readOrder"]>>,
    });

    await notify([row("OrderShipped", { tracking_hash: null }, pda)]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("compra@x.com");
    expect(sent[0]?.subject).toBe("El vendedor te mandó la oferta en Steam por AK-47 | Redline: aceptala.");
    expect(sent[0]?.text).toContain(STEAM_TRADE_OFFERS_URL);
    expect(sent[0]?.text).toContain("76561198000000001");
    expect(sent[0]?.text).toContain("sábado 14/11, 14:30");
    expect(sent[0]?.text).toContain("jueves 19/11, 14:30");
  });

  it("skips people without email and keeps going when one send fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async (m: OutgoingMail) => {
      if (m.to === "vende@x.com") throw new Error("Resend down");
    });
    const { notify } = setup({ send, emails: async () => new Map([["SELLER", "vende@x.com"]]) });
    const res = await notify([row("DisputeOpened", {}), row("OrderShipped", {})]);
    expect(res).toEqual({ sent: 1, failed: 1 }); // arbiter sent; buyer has no email
    err.mockRestore();
  });
});
