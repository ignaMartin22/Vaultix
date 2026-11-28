/**
 * Delivery oracle signer (07 §3.3, §4.3): the only module that reads
 * `DELIVERY_ORACLE_SECRET`. A dedicated key — not the fee payer nor the
 * arbiter — signs `mark_delivered` so the claim window starts at the
 * reported delivery; 07 §6 bounds what a leaked key can do. No API route
 * exposes this: only server code (the daily cron) calls `markDelivered`.
 *
 * Devnet is not migrated (X-06 skipped): the deployed program has no
 * `mark_delivered` and its legacy Config decodes `deliveryOracle` as the
 * default key. Every unconfigured or unmigrated state answers `skipped`,
 * never a transaction that can only fail.
 */
import { PublicKey, type Connection, type Keypair, type Transaction } from "@solana/web3.js";

import { claimFallback, CLOCK_MARGIN_SECS } from "../deadlines";
import { AnchorVaultixClient } from "../vaultix/client";
import {
  VAULTIX_ERROR_CODES,
  type BuildMarkDeliveredParams,
  type ConfigAccount,
  type OrderAccount,
  type VaultixErrorName,
} from "../vaultix/contract";
import { USE_MOCK } from "../vaultix/mode";
import { readConfig, readOrder } from "./chain";
import { need, serverEnv } from "./env";
import { parseSecretKey, solanaConnection } from "./fee-payer";

export type MarkDeliveredResult =
  | { status: "marked"; signature: string }
  | { status: "already" } // delivered_at > 0
  | { status: "skipped"; reason: "not_shipped" | "past_fallback" | "mock" | "not_configured" };

export interface DeliveryOracleDeps {
  /** `NEXT_PUBLIC_USE_MOCK`: the oracle never signs against the mock client. */
  useMock: boolean;
  /** Raw `DELIVERY_ORACLE_SECRET` (JSON array of 64 bytes); unset disables the oracle. */
  oracleSecret?: string;
  readConfig(): Promise<ConfigAccount | null>;
  readOrder(order: PublicKey): Promise<OrderAccount | null>;
  /** Unsigned tx: fee payer + blockhash set, a single `mark_delivered` instruction. */
  build(params: BuildMarkDeliveredParams): Promise<Transaction>;
  /** Signs with the fee payer plus `signers`, sends and confirms; returns the signature. */
  signAndSend(tx: Transaction, signers: Keypair[]): Promise<string>;
  now(): bigint;
}

/**
 * A send that raced the order: another mark landed or the fallback expired
 * between our read and the program's check. Anything else is a real failure.
 */
const KNOWN_SEND_ERRORS: [VaultixErrorName, MarkDeliveredResult][] = [
  ["InvalidStatus", { status: "already" }],
  ["ClaimWindowClosed", { status: "skipped", reason: "past_fallback" }],
];

function sendErrorResult(err: unknown): MarkDeliveredResult | null {
  // `SendTransactionError` carries the simulation logs in `.logs`; a plain
  // rejection only has its message (e.g. "custom program error: 0x177e"); a
  // failed confirmation carries the decimal code (`{"Custom":6001}`).
  const logs = (err as { logs?: string[] }).logs;
  const text = [err instanceof Error ? err.message : String(err), ...(Array.isArray(logs) ? logs : [])].join(
    "\n",
  );
  for (const [name, result] of KNOWN_SEND_ERRORS) {
    const code = VAULTIX_ERROR_CODES[name];
    if (text.includes(name) || text.includes(`0x${code.toString(16)}`) || text.includes(`"Custom":${code}`)) {
      return result;
    }
  }
  return null;
}

export function createDeliveryOracle(deps: DeliveryOracleDeps) {
  return async function markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult> {
    const order58 = orderPda.toBase58();
    // One structured line per call; the secret is never logged (07 §4.3).
    const report = (result: MarkDeliveredResult): MarkDeliveredResult => {
      console.info(JSON.stringify({ event: "mark_delivered", order: order58, ...result }));
      return result;
    };

    if (deps.useMock) return report({ status: "skipped", reason: "mock" });
    if (!deps.oracleSecret) return report({ status: "skipped", reason: "not_configured" });
    // A malformed secret is a real config error, not a missing one: throw.
    const oracle = parseSecretKey(deps.oracleSecret, "DELIVERY_ORACLE_SECRET");

    const config = await deps.readConfig();
    // Legacy Config (devnet not migrated) has no oracle key: nobody can sign.
    if (!config || config.deliveryOracle.equals(PublicKey.default)) {
      return report({ status: "skipped", reason: "not_configured" });
    }
    if (!config.deliveryOracle.equals(oracle.publicKey)) {
      console.warn(
        JSON.stringify({
          event: "delivery_oracle_mismatch",
          order: order58,
          configured: config.deliveryOracle.toBase58(),
          loaded: oracle.publicKey.toBase58(),
        }),
      );
      return report({ status: "skipped", reason: "not_configured" });
    }

    const order = await deps.readOrder(orderPda);
    if (!order || order.status !== "Shipped") return report({ status: "skipped", reason: "not_shipped" });
    if (order.deliveredAt > 0n) return report({ status: "already" });
    // The program accepts while `now <= fallback`; the same margin the crank
    // uses keeps us from sending a mark that lands a second late.
    if (deps.now() + CLOCK_MARGIN_SECS > claimFallback(order)) {
      return report({ status: "skipped", reason: "past_fallback" });
    }

    try {
      const tx = await deps.build({ order: orderPda, oracle: oracle.publicKey });
      const signature = await deps.signAndSend(tx, [oracle]);
      return report({ status: "marked", signature });
    } catch (err) {
      const mapped = sendErrorResult(err);
      if (mapped) return report(mapped);
      throw err;
    }
  };
}

function defaultDeps(): DeliveryOracleDeps {
  // Chain- and key-touching deps are lazy: mock mode and "not configured"
  // never parse a secret or open an RPC connection.
  let connection: Connection | undefined;
  let feePayer: Keypair | undefined;
  let client: AnchorVaultixClient | undefined;
  const conn = () => (connection ??= solanaConnection());
  const payer = () => (feePayer ??= parseSecretKey(need("feePayerSecretKey")));
  const vaultix = () =>
    (client ??= new AnchorVaultixClient({ connection: conn(), feePayer: payer().publicKey }));
  return {
    useMock: USE_MOCK,
    oracleSecret: serverEnv().deliveryOracleSecret,
    readConfig,
    readOrder,
    build: (params) => vaultix().buildMarkDeliveredTx(params),
    async signAndSend(tx, signers) {
      tx.sign(payer(), ...signers);
      const signature = await conn().sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
      const { value } = await conn().confirmTransaction(
        { signature, blockhash: tx.recentBlockhash!, lastValidBlockHeight: tx.lastValidBlockHeight! },
        "confirmed",
      );
      if (value.err) throw new Error(`Transaction failed: ${JSON.stringify(value.err)}`);
      return signature;
    },
    now: () => BigInt(Math.floor(Date.now() / 1000)),
  };
}

let impl: ReturnType<typeof createDeliveryOracle> | undefined;

export function markDelivered(orderPda: PublicKey): Promise<MarkDeliveredResult> {
  impl ??= createDeliveryOracle(defaultDeps());
  return impl(orderPda);
}

/**
 * Reports whether the oracle secret and on-chain oracle key are both configured,
 * without exposing the secret outside this module (07 §4.3). Callers like the
 * 17TRACK tracker use this to avoid spending external API quotas when
 * `markDelivered` could only answer `skipped`.
 */
export async function isOracleConfigured(
  deps: Pick<DeliveryOracleDeps, "useMock" | "oracleSecret" | "readConfig"> = {
    useMock: USE_MOCK,
    oracleSecret: serverEnv().deliveryOracleSecret,
    readConfig,
  },
): Promise<boolean> {
  if (deps.useMock || !deps.oracleSecret) return false;
  const config = await deps.readConfig();
  return config !== null && !config.deliveryOracle.equals(PublicKey.default);
}
