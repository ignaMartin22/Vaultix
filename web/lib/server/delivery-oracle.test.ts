import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import { AnchorVaultixClient } from "../vaultix/client";
import {
  VAULTIX_ERROR_CODES,
  type ConfigAccount,
  type OrderAccount,
  type OrderStatus,
  type VaultixErrorName,
} from "../vaultix/contract";
import idl from "../vaultix/idl.json";
import { configPda, PROGRAM_ID } from "../vaultix/pdas";
import { CLOCK_MARGIN_SECS } from "./crank";
import { createDeliveryOracle, isOracleConfigured, type DeliveryOracleDeps } from "./delivery-oracle";

const NOW = 2_000_000_000n;
const SHIP = 432_000n;
const CLAIM = 864_000n;
const DELIVERY = 259_200n;

const oracle = Keypair.generate();
const ORACLE_SECRET = JSON.stringify([...oracle.secretKey]);
const ORDER_PDA = Keypair.generate().publicKey;

function order(patch: Partial<OrderAccount> = {}): OrderAccount {
  return {
    status: "Shipped",
    seller: Keypair.generate().publicKey,
    buyer: Keypair.generate().publicKey,
    orderId: 1n,
    mint: Keypair.generate().publicKey,
    amount: 1n,
    feeBps: 150,
    disputeDepositBps: 500,
    shipDeadlineSecs: SHIP,
    claimWindowSecs: CLAIM,
    deliveryWindowSecs: DELIVERY,
    listingHash: new Uint8Array(32),
    trackingHash: null,
    disputeDeposit: 0n,
    createdAt: 1n,
    paidAt: NOW - SHIP + 60n,
    shippedAt: NOW - 3_600n, // fallback far ahead of NOW + margin
    deliveredAt: 0n,
    rentPayer: Keypair.generate().publicKey,
    bump: 255,
    ...patch,
  };
}

function config(patch: Partial<ConfigAccount> = {}): ConfigAccount {
  return {
    admin: Keypair.generate().publicKey,
    arbiter: Keypair.generate().publicKey,
    treasury: Keypair.generate().publicKey,
    allowedMint: Keypair.generate().publicKey,
    feeBps: 150,
    disputeDepositBps: 500,
    shipDeadlineSecs: SHIP,
    claimWindowSecs: CLAIM,
    maxOrderAmount: 500_000_000n,
    bump: 255,
    deliveryOracle: oracle.publicKey,
    deliveryWindowSecs: DELIVERY,
    ...patch,
  };
}

function deps(overrides: Partial<DeliveryOracleDeps> = {}): DeliveryOracleDeps {
  return {
    useMock: false,
    oracleSecret: ORACLE_SECRET,
    readConfig: async () => config(),
    readOrder: async () => order(),
    build: async () => new Transaction(),
    signAndSend: vi.fn(async () => "sig"),
    now: () => NOW,
    ...overrides,
  };
}

describe("markDelivered: never a doomed transaction", () => {
  it("skips in mock mode without touching keys, accounts or the chain", async () => {
    const readConfig = vi.fn<DeliveryOracleDeps["readConfig"]>();
    const mark = createDeliveryOracle(deps({ useMock: true, oracleSecret: undefined, readConfig }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "mock" });
    expect(readConfig).not.toHaveBeenCalled();
  });

  it("skips not_configured when DELIVERY_ORACLE_SECRET is unset", async () => {
    const readConfig = vi.fn<DeliveryOracleDeps["readConfig"]>();
    const mark = createDeliveryOracle(deps({ oracleSecret: undefined, readConfig }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "not_configured" });
    expect(readConfig).not.toHaveBeenCalled();
  });

  it("throws on a malformed DELIVERY_ORACLE_SECRET (a real config error)", async () => {
    const mark = createDeliveryOracle(deps({ oracleSecret: "not-json" }));
    await expect(mark(ORDER_PDA)).rejects.toThrow(/DELIVERY_ORACLE_SECRET must be a JSON array of 64 bytes/);
    const short = createDeliveryOracle(deps({ oracleSecret: "[1,2,3]" }));
    await expect(short(ORDER_PDA)).rejects.toThrow(/DELIVERY_ORACLE_SECRET/);
  });

  it("skips not_configured when the Config is missing", async () => {
    const mark = createDeliveryOracle(deps({ readConfig: async () => null }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "not_configured" });
  });

  it("skips not_configured on the legacy Config (devnet not migrated)", async () => {
    // decodeConfigAccount reads a 165-byte Config with the default oracle key.
    const readOrder = vi.fn();
    const mark = createDeliveryOracle(
      deps({ readConfig: async () => config({ deliveryOracle: PublicKey.default }), readOrder }),
    );
    expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "not_configured" });
    expect(readOrder).not.toHaveBeenCalled();
  });

  it("skips not_configured and warns when the loaded key is not config.deliveryOracle", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wrong = Keypair.generate().publicKey;
    const mark = createDeliveryOracle(deps({ readConfig: async () => config({ deliveryOracle: wrong }) }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "not_configured" });
    const line = warn.mock.calls[0]?.[0] as string;
    expect(JSON.parse(line)).toMatchObject({
      event: "delivery_oracle_mismatch",
      order: ORDER_PDA.toBase58(),
      configured: wrong.toBase58(),
      loaded: oracle.publicKey.toBase58(),
    });
    warn.mockRestore();
  });

  it("skips not_shipped when the order is missing or not Shipped", async () => {
    const missing = createDeliveryOracle(deps({ readOrder: async () => null }));
    expect(await missing(ORDER_PDA)).toEqual({ status: "skipped", reason: "not_shipped" });
    for (const status of ["Created", "Paid", "Disputed", "Released", "Refunded", "Resolved"] as OrderStatus[]) {
      const mark = createDeliveryOracle(deps({ readOrder: async () => order({ status }) }));
      expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "not_shipped" });
    }
  });

  it("reports already when delivered_at is set, even past the fallback", async () => {
    const shippedAt = NOW - CLAIM; // fallback = NOW: already past
    const mark = createDeliveryOracle(
      deps({ readOrder: async () => order({ shippedAt, deliveredAt: NOW - 1n }) }),
    );
    expect(await mark(ORDER_PDA)).toEqual({ status: "already" });
  });

  it("skips past_fallback, with the crank's clock margin at the boundary", async () => {
    const fallbackAt = (extra: bigint) => order({ shippedAt: NOW + extra - CLAIM });
    // fallback = NOW + margin - 1: inside the margin, too late to be sure.
    const late = createDeliveryOracle(deps({ readOrder: async () => fallbackAt(CLOCK_MARGIN_SECS - 1n) }));
    expect(await late(ORDER_PDA)).toEqual({ status: "skipped", reason: "past_fallback" });
    // fallback = NOW + margin: still far enough, the tx goes out.
    const signAndSend = vi.fn(async () => "sig-edge");
    const inTime = createDeliveryOracle(
      deps({ readOrder: async () => fallbackAt(CLOCK_MARGIN_SECS), signAndSend }),
    );
    expect(await inTime(ORDER_PDA)).toEqual({ status: "marked", signature: "sig-edge" });
  });

  it("logs one structured line per call and never the secret", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const mark = createDeliveryOracle(deps({}));
    const res = await mark(ORDER_PDA);
    expect(res).toEqual({ status: "marked", signature: "sig" });
    expect(info).toHaveBeenCalledTimes(1);
    const line = info.mock.calls[0]?.[0] as string;
    expect(line).not.toContain(ORACLE_SECRET);
    expect(line).not.toContain(Buffer.from(oracle.secretKey).toString("base64").slice(0, 16));
    expect(JSON.parse(line)).toMatchObject({
      event: "mark_delivered",
      order: ORDER_PDA.toBase58(),
      status: "marked",
      signature: "sig",
    });
    info.mockRestore();
  });
});

describe("markDelivered: happy path", () => {
  it("signs only mark_delivered with exactly the fee payer and the oracle", async () => {
    const feePayer = Keypair.generate();
    // The real builder; only the blockhash fetch is stubbed.
    const connection = {
      getLatestBlockhash: async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 1,
      }),
    } as unknown as Connection;
    const client = new AnchorVaultixClient({ connection, feePayer: feePayer.publicKey });

    let sent: Transaction | undefined;
    const signAndSend = vi.fn<DeliveryOracleDeps["signAndSend"]>(async (tx, signers) => {
      tx.sign(feePayer, ...signers);
      sent = tx;
      return "sig-real";
    });
    const mark = createDeliveryOracle(
      deps({ build: (p) => client.buildMarkDeliveredTx(p), signAndSend }),
    );

    expect(await mark(ORDER_PDA)).toEqual({ status: "marked", signature: "sig-real" });
    expect(signAndSend).toHaveBeenCalledTimes(1);
    expect(signAndSend.mock.calls[0]?.[1].map((k) => k.publicKey.toBase58())).toEqual([
      oracle.publicKey.toBase58(),
    ]);

    const tx = sent!;
    expect(tx.feePayer?.toBase58()).toBe(feePayer.publicKey.toBase58());
    expect(tx.instructions).toHaveLength(1);
    const ix = tx.instructions[0];
    expect(ix.programId.toBase58()).toBe(PROGRAM_ID.toBase58());
    const markDelivered = idl.instructions.find((i) => i.name === "mark_delivered")!;
    expect([...ix.data.subarray(0, 8)]).toEqual(markDelivered.discriminator);
    expect(ix.data.length).toBe(8);
    expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [oracle.publicKey.toBase58(), true, false],
      [configPda().toBase58(), false, false],
      [ORDER_PDA.toBase58(), false, true],
    ]);
    expect(tx.signatures.map((s) => s.publicKey.toBase58())).toEqual([
      feePayer.publicKey.toBase58(),
      oracle.publicKey.toBase58(),
    ]);
    expect(tx.verifySignatures()).toBe(true);
  });
});

describe("markDelivered: program errors on send", () => {
  const simError = (name: VaultixErrorName) =>
    new Error(
      `Transaction simulation failed: Error processing Instruction 0: custom program error: 0x${VAULTIX_ERROR_CODES[name].toString(16)}`,
    );

  it("maps InvalidStatus to already (the mark landed between read and send)", async () => {
    const signAndSend = vi.fn(async () => {
      throw simError("InvalidStatus");
    });
    const mark = createDeliveryOracle(deps({ signAndSend }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "already" });
  });

  it("maps ClaimWindowClosed to past_fallback, also from simulation logs", async () => {
    const withLogs = Object.assign(new Error("Transaction simulation failed"), {
      logs: ["Program log: AnchorError occurred. Error Code: ClaimWindowClosed. Error Number: 6014."],
    });
    const signAndSend = vi.fn(async () => {
      throw withLogs;
    });
    const mark = createDeliveryOracle(deps({ signAndSend }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "skipped", reason: "past_fallback" });
  });

  it("maps a failed confirmation with a decimal custom code", async () => {
    const confirmError = new Error(
      `Transaction failed: {"InstructionError":[0,{"Custom":${VAULTIX_ERROR_CODES.InvalidStatus}}]}`,
    );
    const signAndSend = vi.fn(async () => {
      throw confirmError;
    });
    const mark = createDeliveryOracle(deps({ signAndSend }));
    expect(await mark(ORDER_PDA)).toEqual({ status: "already" });
  });

  it("rethrows any other send failure", async () => {
    const signAndSend = vi.fn(async () => {
      throw new Error("blockhash not found");
    });
    const mark = createDeliveryOracle(deps({ signAndSend }));
    await expect(mark(ORDER_PDA)).rejects.toThrow("blockhash not found");
  });
});

describe("secret containment", () => {
  const webRoot = process.cwd();
  const sources = (dir: string): string[] => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
      }
    };
    walk(join(webRoot, dir));
    return out;
  };
  const read = (f: string) => readFileSync(f, "utf8");
  const rel = (f: string) => relative(webRoot, f).replaceAll("\\", "/");

  it("no file under app/ references the oracle signer", () => {
    const offenders = sources("app").filter((f) => /delivery-oracle/.test(read(f)));
    expect(offenders.map(rel)).toEqual([]);
  });

  it("DELIVERY_ORACLE_SECRET is read in env.ts and delivery-oracle.ts only", () => {
    const allowed = new Set([
      "lib/server/env.ts",
      "lib/server/env.test.ts",
      "lib/server/delivery-oracle.ts",
      "lib/server/delivery-oracle.test.ts",
    ]);
    const offenders = ["app", "components", "lib"]
      .flatMap(sources)
      .filter((f) => /DELIVERY_ORACLE_SECRET|deliveryOracleSecret/.test(read(f)))
      .map(rel)
      .filter((f) => !allowed.has(f));
    expect(offenders).toEqual([]);
  });
});

describe("isOracleConfigured", () => {
  it("returns false when mock mode, secret missing, config missing, or legacy default oracle", async () => {
    const readConfig = vi.fn(async () => config());
    expect(await isOracleConfigured({ useMock: true, oracleSecret: ORACLE_SECRET, readConfig })).toBe(false);
    expect(await isOracleConfigured({ useMock: false, oracleSecret: undefined, readConfig })).toBe(false);
    expect(readConfig).not.toHaveBeenCalled();

    expect(
      await isOracleConfigured({ useMock: false, oracleSecret: ORACLE_SECRET, readConfig: async () => null }),
    ).toBe(false);
    expect(
      await isOracleConfigured({
        useMock: false,
        oracleSecret: ORACLE_SECRET,
        readConfig: async () => config({ deliveryOracle: PublicKey.default }),
      }),
    ).toBe(false);
  });

  it("returns true when secret and non-default on-chain oracle are configured", async () => {
    expect(
      await isOracleConfigured({
        useMock: false,
        oracleSecret: ORACLE_SECRET,
        readConfig: async () => config({ deliveryOracle: oracle.publicKey }),
      }),
    ).toBe(true);
  });
});
