import { PublicKey } from "@solana/web3.js";

import { CS2_DEADLINES, CS2_MIN_AMOUNT } from "../cs2";
import { activeDeadline } from "../deadlines";
import { cs2ListingHash, toHex } from "../listing-hash";
import { parseTradeUrl } from "../steam-trade-url";
import { createMockVaultixClient } from "../vaultix/mock";
import { orderPda } from "../vaultix/pdas";
import { demoInventory } from "./steam-demo";

const DEMO_BUYER_TRADE_URL = "https://steamcommunity.com/tradeoffer/new/?partner=1&token=DemoOnly";
const DEMO_BUYER_STEAM_ID64 = "76561197960265729";
const DEMO_OFFER_ID = "12345678901234567890";

/** Every call creates a fresh in-memory order using synthetic public keys and balances. */
export async function simulateCs2Order(now: bigint) {
  const item = demoInventory.items[0];
  const amount = CS2_MIN_AMOUNT;
  const listingHash = await cs2ListingHash({
    title: item.marketHashName,
    description: "",
    amount,
    item: { ...item, inspectLink: null },
  });
  const mock = createMockVaultixClient({ now });
  const seller = new PublicKey(new Uint8Array(32).fill(21));
  const buyer = new PublicKey(new Uint8Array(32).fill(22));
  const orderId = 1n;
  const order = orderPda(seller, orderId, mock.programId);
  mock.mintUsdc(buyer, amount);

  async function snapshot(stage: "created" | "paid" | "offered" | "protected" | "released") {
    const account = await mock.getOrder(order);
    if (!account) throw new Error("Missing mock CS2 order");
    const deadline = activeDeadline(account);
    return {
      stage,
      status: account.status,
      deliveredAt: account.deliveredAt === 0n ? null : account.deliveredAt.toString(),
      deadline: deadline ? { kind: deadline.kind, at: deadline.at.toString() } : null,
    };
  }

  const create = await mock.buildCreateOrderTx({ seller, orderId, amount, listingHash, ...CS2_DEADLINES });
  mock.applyTransaction(create, { signers: [seller] });
  const created = await snapshot("created");

  const tradeUrl = parseTradeUrl(DEMO_BUYER_TRADE_URL);
  if (tradeUrl?.steamId64 !== DEMO_BUYER_STEAM_ID64) throw new Error("Invalid mock trade URL");
  mock.advanceClock(60n);
  const pay = await mock.buildPayTx({ order, buyer });
  mock.applyTransaction(pay, { signers: [buyer] });
  const paid = await snapshot("paid");

  mock.advanceClock(60n);
  const trackingHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(DEMO_OFFER_ID)));
  const ship = await mock.buildMarkShippedTx({ order, seller, trackingHash });
  mock.applyTransaction(ship, { signers: [seller] });
  const offered = await snapshot("offered");

  mock.advanceClock(60n);
  mock.mockMarkDelivered(order);
  const protectedStep = await snapshot("protected");

  mock.advanceClock(CS2_DEADLINES.deliveryWindowSecs + 1n);
  mock.applyTransaction(await mock.buildReleaseTx({ order }));
  const released = await snapshot("released");

  return {
    source: "demo",
    publishable: false,
    item,
    amountUnits: amount.toString(),
    listingHash: toHex(listingHash),
    trackingHash: toHex(trackingHash),
    stages: [created, paid, offered, protectedStep, released],
  } as const;
}
