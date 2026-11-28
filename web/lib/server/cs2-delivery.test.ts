import { Keypair } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { CS2_DEADLINES, type Cs2Item, type InventorySnapshot } from "../cs2";
import { claimDeadline, formatDeadline } from "../deadlines";
import { DEFAULT_PROTOCOL, type OrderAccount } from "../vaultix/contract";
import {
  createCs2Tracker,
  latestSnapshotsBySide,
  type Cs2DeliveryDeps,
  type Cs2InventoryItem,
  type InventoryResult,
  type ShippedCs2Order,
} from "./cs2-delivery";
import { FORBIDDEN_WORDS, type Mail } from "./mail-templates";

const SELLER_STEAM = "76561198000000001";
const BUYER_STEAM = "76561198000000002";
const BUYER_2_STEAM = "76561198000000003";
const NOW = BigInt(Date.UTC(2026, 10, 15, 12, 0, 0) / 1000);
const RAW_HASH_A = "a".repeat(64);
const RAW_HASH_B = "b".repeat(64);

const ITEM: Cs2Item = {
  assetId: "1001",
  classId: "2001",
  instanceId: "0",
  marketHashName: "AK-47 | Redline (Field-Tested)",
  iconUrl: "https://steamcdn-a.akamaihd.net/economy/image/example",
  inspectLink: null,
  stickers: ["Sticker | FaZe Clan | Paris 2023"],
  nameTag: "La Roja",
  sellerSteamId64: SELLER_STEAM,
};

function invItem(overrides: Partial<Cs2InventoryItem> = {}): Cs2InventoryItem {
  return {
    // Asset ID changes after a Steam trade; matching uses marketHashName + stickers + nameTag.
    assetId: "9999",
    classId: ITEM.classId,
    instanceId: ITEM.instanceId,
    marketHashName: ITEM.marketHashName,
    iconUrl: ITEM.iconUrl,
    inspectLink: ITEM.inspectLink,
    stickers: [...ITEM.stickers],
    nameTag: ITEM.nameTag,
    tradable: false,
    ...overrides,
  };
}

function matchItem(
  target: Pick<Cs2Item, "marketHashName" | "stickers" | "nameTag">,
  items: Cs2InventoryItem[],
): Cs2InventoryItem | null {
  return (
    items.find(
      (i) =>
        i.marketHashName === target.marketHashName &&
        i.nameTag === target.nameTag &&
        i.stickers.length === target.stickers.length &&
        i.stickers.every((s, idx) => s === target.stickers[idx]),
    ) ?? null
  );
}

function shippedCs2Order(overrides: Partial<OrderAccount> = {}, buyerSteamId64 = BUYER_STEAM): ShippedCs2Order {
  const seller = Keypair.generate().publicKey;
  const buyer = Keypair.generate().publicKey;
  const pda = Keypair.generate().publicKey.toBase58();
  return {
    orderPda: pda,
    item: ITEM,
    buyerSteamId64,
    sellerSteamId64: SELLER_STEAM,
    order: {
      status: "Shipped",
      seller,
      buyer,
      orderId: 1n,
      mint: Keypair.generate().publicKey,
      amount: 25_000_000n,
      feeBps: DEFAULT_PROTOCOL.feeBps,
      disputeDepositBps: DEFAULT_PROTOCOL.disputeDepositBps,
      shipDeadlineSecs: CS2_DEADLINES.shipDeadlineSecs,
      claimWindowSecs: CS2_DEADLINES.claimWindowSecs,
      deliveryWindowSecs: CS2_DEADLINES.deliveryWindowSecs,
      listingHash: new Uint8Array(32),
      trackingHash: new Uint8Array(32),
      disputeDeposit: 0n,
      createdAt: NOW - 100_000n,
      paidAt: NOW - 90_000n,
      shippedAt: NOW - 86_400n,
      deliveredAt: 0n,
      rentPayer: seller,
      bump: 255,
      ...overrides,
    },
  };
}

function setup(
  orders: ShippedCs2Order[],
  inventories: Record<string, InventoryResult>,
  overrides: Partial<Cs2DeliveryDeps> = {},
) {
  const saved: InventorySnapshot[] = [];
  const sent: { mail: Mail; orderPda: string }[] = [];
  const readInventory = vi.fn<Cs2DeliveryDeps["readInventory"]>(
    async (id) => inventories[id] ?? { status: "error", reason: "unavailable" },
  );
  const markDelivered = vi.fn<Cs2DeliveryDeps["markDelivered"]>(async () => ({
    status: "marked",
    signature: "sig-deliv",
  }));
  const sleep = vi.fn<NonNullable<Cs2DeliveryDeps["sleep"]>>(async () => {});

  const deps: Cs2DeliveryDeps = {
    listShippedCs2Orders: async () => orders,
    readInventory,
    matchItem,
    saveSnapshot: async (s) => void saved.push(s),
    lastSnapshots: async () => [],
    markDelivered,
    sendMail: async (mail, orderPda) => void sent.push({ mail, orderPda }),
    now: () => NOW,
    delayMs: 1_500,
    sleep,
    siteUrl: "https://vaultix.app",
    ...overrides,
  };

  return { tracker: createCs2Tracker(deps), saved, sent, readInventory, markDelivered, sleep };
}

describe("createCs2Tracker (B-17)", () => {
  it("detects first delivery (buyer:present, seller:absent), calls markDelivered, and emails buyer with claimDeadline", async () => {
    const entry = shippedCs2Order();
    const { tracker, saved, sent, markDelivered } = setup([entry], {
      [BUYER_STEAM]: { status: "ok", items: [invItem()], rawHash: RAW_HASH_A },
      [SELLER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_B },
    });

    const summary = await tracker.run();

    expect(summary.marked).toBe(1);
    expect(summary.errors).toBe(0);
    expect(saved).toHaveLength(2);
    expect(saved.find((s) => s.side === "buyer")).toMatchObject({
      orderPda: entry.orderPda,
      status: "present",
      rawHash: RAW_HASH_A,
    });
    expect(saved.find((s) => s.side === "seller")).toMatchObject({
      orderPda: entry.orderPda,
      status: "absent",
      matchedAsset: null,
      rawHash: RAW_HASH_B,
    });
    expect(markDelivered).toHaveBeenCalledTimes(1);
    expect(markDelivered.mock.calls[0]?.[0].toBase58()).toBe(entry.orderPda);

    const expectedDeadline = formatDeadline(claimDeadline({ ...entry.order, deliveredAt: NOW }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.mail.to).toBe("buyer");
    expect(sent[0]?.mail.subject).toContain("Se registró la entrega");
    expect(sent[0]?.mail.subject).toContain(expectedDeadline);
  });

  it("retries markDelivered on a later run after skipped/not_configured once the oracle is configured", async () => {
    const entry = shippedCs2Order();
    const inventories = {
      [BUYER_STEAM]: { status: "ok" as const, items: [invItem()], rawHash: RAW_HASH_A },
      [SELLER_STEAM]: { status: "ok" as const, items: [], rawHash: RAW_HASH_B },
    };

    // Run 1: unmigrated devnet / oracle not configured → snapshots saved, no mail, no error.
    const markRun1 = vi.fn<Cs2DeliveryDeps["markDelivered"]>(async () => ({
      status: "skipped",
      reason: "not_configured",
    }));
    const run1 = setup([entry], inventories, { markDelivered: markRun1 });
    const summary1 = await run1.tracker.run();
    expect(summary1.skipped).toBe(1);
    expect(summary1.errors).toBe(0);
    expect(run1.saved).toHaveLength(2);
    expect(markRun1).toHaveBeenCalledTimes(1);
    expect(run1.sent).toHaveLength(0);

    // Run 2: previous delivery snapshots already exist, order.deliveredAt is still 0,
    // and now the oracle is configured → must retry and mark delivered.
    const markRun2 = vi.fn<Cs2DeliveryDeps["markDelivered"]>(async () => ({
      status: "marked",
      signature: "sig-retry",
    }));
    const run2 = setup([entry], inventories, {
      lastSnapshots: async () => run1.saved,
      markDelivered: markRun2,
      now: () => NOW + 86_400n,
    });
    const summary2 = await run2.tracker.run();
    expect(summary2.marked).toBe(1);
    expect(summary2.errors).toBe(0);
    expect(markRun2).toHaveBeenCalledTimes(1);
    expect(run2.sent).toHaveLength(1);
    expect(run2.sent[0]?.mail.subject).toContain("Se registró la entrega");
  });

  it("handles already-marked orders (deliveredAt > 0 on-chain or raced oracle already)", async () => {
    const alreadyOnChain = shippedCs2Order({ deliveredAt: NOW - 3_600n });
    const racedOnChain = shippedCs2Order({}, BUYER_2_STEAM);

    const markDelivered = vi.fn<Cs2DeliveryDeps["markDelivered"]>(async () => ({ status: "already" }));
    const { tracker, sent } = setup(
      [alreadyOnChain, racedOnChain],
      {
        [BUYER_STEAM]: { status: "ok", items: [invItem()], rawHash: RAW_HASH_A },
        [BUYER_2_STEAM]: { status: "ok", items: [invItem()], rawHash: RAW_HASH_A },
        [SELLER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_B },
      },
      { markDelivered },
    );

    const summary = await tracker.run();
    expect(summary.already).toBe(2);
    expect(summary.errors).toBe(0);
    // Only the order with deliveredAt === 0 on-chain invokes markDelivered.
    expect(markDelivered).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(0);
  });

  it("resolves order links from NEXT_PUBLIC_SITE_URL when siteUrl is omitted from deps", async () => {
    const prev = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = "https://vaultixpay.vercel.app/";
    try {
      const entry = shippedCs2Order();
      const { tracker, sent } = setup(
        [entry],
        {
          [BUYER_STEAM]: { status: "private" },
          [SELLER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_B },
        },
        { siteUrl: undefined },
      );
      await tracker.run();
      expect(sent[0]?.mail.text).toContain(`https://vaultixpay.vercel.app/p/${entry.orderPda}`);
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = prev;
    }
  });

  it("notifies the buyer when their inventory is private (and avoids spamming if already private)", async () => {
    const entry = shippedCs2Order();
    const { tracker, saved, sent, markDelivered } = setup([entry], {
      [BUYER_STEAM]: { status: "private" },
      [SELLER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_B },
    });

    const summary = await tracker.run();
    expect(summary.privateNotified).toBe(1);
    expect(saved.find((s) => s.side === "buyer")?.status).toBe("private");
    expect(markDelivered).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.mail.to).toBe("buyer");
    expect(sent[0]?.mail.text.toLowerCase()).toContain("público");

    // Second run with previous snapshot already private: no duplicate email.
    const second = setup(
      [entry],
      {
        [BUYER_STEAM]: { status: "private" },
        [SELLER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_B },
      },
      { lastSnapshots: async () => saved },
    );
    const summary2 = await second.tracker.run();
    expect(summary2.privateNotified).toBe(0);
    expect(second.sent).toHaveLength(0);
  });

  it("alerts both buyer and seller when the item returns to the seller after being in the buyer's inventory", async () => {
    const entry = shippedCs2Order({ deliveredAt: NOW - 86_400n });
    const earlierTime = new Date(Number(NOW - 86_400n) * 1000).toISOString();
    const prior: InventorySnapshot[] = [
      {
        orderPda: entry.orderPda,
        side: "buyer",
        steamId64: BUYER_STEAM,
        takenAt: earlierTime,
        status: "present",
        matchedAsset: { assetId: "9999" },
        rawHash: RAW_HASH_A,
      },
      {
        orderPda: entry.orderPda,
        side: "seller",
        steamId64: SELLER_STEAM,
        takenAt: earlierTime,
        status: "absent",
        matchedAsset: null,
        rawHash: RAW_HASH_B,
      },
    ];

    const { tracker, saved, sent, markDelivered } = setup(
      [entry],
      {
        [BUYER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_A },
        [SELLER_STEAM]: { status: "ok", items: [invItem({ assetId: "1001" })], rawHash: RAW_HASH_B },
      },
      { lastSnapshots: async () => prior },
    );

    const summary = await tracker.run();
    expect(summary.reversalsNotified).toBe(1);
    expect(markDelivered).not.toHaveBeenCalled();
    expect(sent.map((s) => s.mail.to)).toEqual(["buyer", "seller"]);
    for (const { mail } of sent) {
      const text = `${mail.subject}\n${mail.text}`.toLowerCase();
      for (const word of FORBIDDEN_WORDS) {
        expect(text).not.toMatch(new RegExp(`\\b${word}\\b`));
      }
    }

    // Subsequent run after reversal was already captured: no duplicate alert.
    const next = setup(
      [entry],
      {
        [BUYER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_A },
        [SELLER_STEAM]: { status: "ok", items: [invItem({ assetId: "1001" })], rawHash: RAW_HASH_B },
      },
      { lastSnapshots: async () => [...prior, ...saved], now: () => NOW + 86_400n },
    );
    const summary2 = await next.tracker.run();
    expect(summary2.reversalsNotified).toBe(0);
    expect(next.sent).toHaveLength(0);
  });

  it("treats Steam 429 rate-limit errors as non-evidence and keeps processing other orders", async () => {
    const rateLimitedOrder = shippedCs2Order({}, BUYER_STEAM);
    const healthyOrder = shippedCs2Order({}, BUYER_2_STEAM);

    const { tracker, saved, sent, markDelivered } = setup([rateLimitedOrder, healthyOrder], {
      [BUYER_STEAM]: { status: "error", reason: "rate_limited" },
      [BUYER_2_STEAM]: { status: "ok", items: [invItem()], rawHash: RAW_HASH_A },
      [SELLER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_B },
    });

    const summary = await tracker.run();
    expect(summary.steamErrors).toBe(1);
    expect(summary.marked).toBe(1);
    expect(summary.errors).toBe(0);
    expect(saved.find((s) => s.orderPda === rateLimitedOrder.orderPda && s.side === "buyer")?.status).toBe("error");
    expect(markDelivered).toHaveBeenCalledTimes(1);
    expect(markDelivered.mock.calls[0]?.[0].toBase58()).toBe(healthyOrder.orderPda);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.orderPda).toBe(healthyOrder.orderPda);
  });

  it("reads each SteamID at most once per run and waits between distinct Steam requests", async () => {
    const o1 = shippedCs2Order({}, BUYER_STEAM);
    const o2 = shippedCs2Order({}, BUYER_2_STEAM);

    const { tracker, readInventory, sleep } = setup([o1, o2], {
      [BUYER_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_A },
      [BUYER_2_STEAM]: { status: "ok", items: [], rawHash: RAW_HASH_A },
      [SELLER_STEAM]: { status: "ok", items: [invItem()], rawHash: RAW_HASH_B },
    });

    const summary = await tracker.run();
    // 3 unique SteamIDs (BUYER_STEAM, SELLER_STEAM, BUYER_2_STEAM) instead of 4 calls.
    expect(summary.steamReads).toBe(3);
    expect(readInventory).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1_500);
  });
});

describe("latestSnapshotsBySide", () => {
  it("returns null when empty and the latest buyer + seller snapshots otherwise", () => {
    expect(latestSnapshotsBySide([])).toBeNull();
    const s1: InventorySnapshot = {
      orderPda: "PDA",
      side: "seller",
      steamId64: SELLER_STEAM,
      takenAt: "2026-11-10T09:00:00.000Z",
      status: "present",
      matchedAsset: null,
      rawHash: RAW_HASH_A,
    };
    const s2: InventorySnapshot = {
      orderPda: "PDA",
      side: "seller",
      steamId64: SELLER_STEAM,
      takenAt: "2026-11-11T09:00:00.000Z",
      status: "absent",
      matchedAsset: null,
      rawHash: RAW_HASH_B,
    };
    const b1: InventorySnapshot = {
      orderPda: "PDA",
      side: "buyer",
      steamId64: BUYER_STEAM,
      takenAt: "2026-11-11T09:00:00.000Z",
      status: "present",
      matchedAsset: { assetId: "9999" },
      rawHash: RAW_HASH_A,
    };

    expect(latestSnapshotsBySide([s2, b1, s1])).toEqual({ buyer: b1, seller: s2 });
  });
});
