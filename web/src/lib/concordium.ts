import "server-only";
import { resolve } from "node:path";
import type pg from "pg";
import {
  AccountAddress,
  AccountTransactionType,
  buildBasicAccountSigner,
  CcdAmount,
  signTransaction,
  TransactionExpiry,
  TransactionHash,
  TransactionKindString,
  TransactionSummaryType,
  verifyMessageSignature,
  type AccountTransactionSignature,
} from "@concordium/web-sdk";
import {
  ConcordiumGRPCNodeClient,
  credentials,
} from "@concordium/web-sdk/nodejs";
import {
  CCD_ASSET_IDENTIFIER,
  CONCORDIUM_ADDRESS_REGEX,
  CONCORDIUM_TESTNET_CAIP2,
  getConcordiumGrpcUrl,
  parseGrpcUrl,
  toConcordiumFacilitatorSigner,
} from "@x402/concordium";
import { ExactConcordiumScheme as ExactConcordiumClientScheme } from "@x402/concordium/exact/client";
import { ExactConcordiumScheme as ExactConcordiumFacilitatorScheme } from "@x402/concordium/exact/facilitator";

function ensureEnvLoaded(): void {
  if (
    process.env.CONCORDIUM_SPONSOR_ADDRESS &&
    process.env.DATABASE_URL &&
    process.env.CONCORDIUM_AGENT_ADDRESS
  ) {
    return;
  }
  for (const candidate of [
    resolve(process.cwd(), ".env.local"),
    resolve(process.cwd(), "..", ".env.local"),
  ]) {
    try {
      process.loadEnvFile(candidate);
    } catch {
      // Ignore missing or unreadable env file candidates.
    }
  }
}

export interface ConcordiumMerchantConfig {
  network: typeof CONCORDIUM_TESTNET_CAIP2;
  asset: typeof CCD_ASSET_IDENTIFIER;
  explorerBase: string;
  merchantAddress: string;
  sponsorAddress: string;
  sponsorPrivateKey: string;
}

export interface ConcordiumConfig extends ConcordiumMerchantConfig {
  agentId: string;
  agentAddress: string;
  agentPrivateKey: string;
}

function requireAddress(name: string, value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`MISSING_${name}`);
  }
  if (!CONCORDIUM_ADDRESS_REGEX.test(trimmed)) {
    throw new Error(`INVALID_${name}`);
  }
  return trimmed;
}

function requireSecret(name: string, value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`MISSING_${name}`);
  }
  return trimmed;
}

export function getConcordiumMerchantConfig(): ConcordiumMerchantConfig {
  ensureEnvLoaded();

  const merchantAddress = requireAddress(
    "CONCORDIUM_MERCHANT_ADDRESS",
    process.env.CONCORDIUM_MERCHANT_ADDRESS,
  );
  const sponsorAddress = requireAddress(
    "CONCORDIUM_SPONSOR_ADDRESS",
    process.env.CONCORDIUM_SPONSOR_ADDRESS,
  );
  const sponsorPrivateKey = requireSecret(
    "CONCORDIUM_SPONSOR_PRIVATE_KEY",
    process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY,
  );

  if (merchantAddress === sponsorAddress) {
    throw new Error("CONCORDIUM_ACCOUNTS_MUST_BE_DISTINCT");
  }

  const explorerBase = (
    process.env.CONCORDIUM_EXPLORER_BASE?.trim() ||
    "https://ccdexplorer.io/testnet"
  ).replace(/\/+$/, "");

  return {
    network: CONCORDIUM_TESTNET_CAIP2,
    asset: CCD_ASSET_IDENTIFIER,
    explorerBase,
    merchantAddress,
    sponsorAddress,
    sponsorPrivateKey,
  };
}

export function getConcordiumConfig(): ConcordiumConfig {
  const base = getConcordiumMerchantConfig();

  const agentAddress = requireAddress(
    "CONCORDIUM_AGENT_ADDRESS",
    process.env.CONCORDIUM_AGENT_ADDRESS,
  );
  const agentPrivateKey = requireSecret(
    "CONCORDIUM_AGENT_PRIVATE_KEY",
    process.env.CONCORDIUM_AGENT_PRIVATE_KEY,
  );

  // Rule 9: sender, recipient, and sponsor must be 3 distinct accounts.
  if (
    new Set([agentAddress, base.merchantAddress, base.sponsorAddress]).size !== 3
  ) {
    throw new Error("CONCORDIUM_ACCOUNTS_MUST_BE_DISTINCT");
  }

  const agentId = process.env.CONCORDIUM_AGENT_ID?.trim() || agentAddress;

  return {
    ...base,
    agentId,
    agentAddress,
    agentPrivateKey,
  };
}

export function getDatabaseUrl(): string {
  ensureEnvLoaded();
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("MISSING_DATABASE_URL");
  }
  return url;
}

export function buildConcordiumTxUrl(txHash: string): string {
  ensureEnvLoaded();
  const base = (
    process.env.CONCORDIUM_EXPLORER_BASE?.trim() ||
    "https://ccdexplorer.io/testnet"
  ).replace(/\/+$/, "");
  return `${base}/transaction/${txHash}`;
}

export function getPublicConcordiumAgentInfo(): {
  concordiumAgentId: string;
  agentAddress: string;
  explorerBase: string;
} {
  ensureEnvLoaded();
  const agentAddress = process.env.CONCORDIUM_AGENT_ADDRESS?.trim() || "";
  const concordiumAgentId =
    process.env.CONCORDIUM_AGENT_ID?.trim() || agentAddress;
  const explorerBase = (
    process.env.CONCORDIUM_EXPLORER_BASE?.trim() ||
    "https://ccdexplorer.io/testnet"
  ).replace(/\/+$/, "");
  return { concordiumAgentId, agentAddress, explorerBase };
}

export const SPONSOR_LOW_GAS_THRESHOLD_MICRO_CCD = 5_000_000n;

export function getPublicConcordiumSponsorAddress(): string {
  ensureEnvLoaded();
  return process.env.CONCORDIUM_SPONSOR_ADDRESS?.trim() || "";
}

export function isSponsorLowGas(
  balanceMicroCcd: string | null | undefined,
): boolean {
  if (!balanceMicroCcd || !/^\d+$/.test(balanceMicroCcd)) {
    return false;
  }
  return BigInt(balanceMicroCcd) < SPONSOR_LOW_GAS_THRESHOLD_MICRO_CCD;
}

export async function getConcordiumAccountBalanceMicroCcd(
  address: string,
): Promise<string> {
  const merchantConfig = getConcordiumMerchantConfig();
  const [host, port] = parseGrpcUrl(
    getConcordiumGrpcUrl(CONCORDIUM_TESTNET_CAIP2),
  );
  const signer = toConcordiumFacilitatorSigner(
    merchantConfig.sponsorAddress,
    merchantConfig.sponsorPrivateKey,
    { host, port, useTls: true, network: CONCORDIUM_TESTNET_CAIP2 },
  );
  const info = await signer.getAccountInfo(address);
  return info.accountAmount?.microCcdAmount?.toString?.() ?? "0";
}

export async function transferFromAgentAccountMicroCcd(
  toAddress: string,
  microCcdAmount: bigint,
): Promise<string> {
  if (!CONCORDIUM_ADDRESS_REGEX.test(toAddress)) {
    throw new Error("INVALID_CONCORDIUM_ADDRESS");
  }
  if (microCcdAmount <= 0n) {
    throw new Error("INVALID_TRANSFER_AMOUNT");
  }
  const config = getConcordiumConfig();
  const [host, port] = parseGrpcUrl(
    getConcordiumGrpcUrl(CONCORDIUM_TESTNET_CAIP2),
  );
  const client = new ConcordiumGRPCNodeClient(
    host,
    port,
    credentials.createSsl(),
  );
  const sender = AccountAddress.fromBase58(config.agentAddress);
  const nonce = await client.getNextAccountNonce(sender);
  const tx = {
    type: AccountTransactionType.Transfer,
    header: {
      expiry: TransactionExpiry.fromDate(new Date(Date.now() + 5 * 60 * 1000)),
      nonce: nonce.nonce,
      sender,
    },
    payload: {
      amount: CcdAmount.fromMicroCcd(microCcdAmount),
      toAddress: AccountAddress.fromBase58(toAddress),
    },
  };
  const signature = await signTransaction(
    tx,
    buildBasicAccountSigner(config.agentPrivateKey),
  );
  const txHash = await client.sendAccountTransaction(tx, signature);
  return txHash.toString();
}

export function createConcordiumClientScheme(
  config: ConcordiumConfig = getConcordiumConfig(),
): ExactConcordiumClientScheme {
  return new ExactConcordiumClientScheme({
    accountAddress: AccountAddress.fromBase58(config.agentAddress),
    signer: buildBasicAccountSigner(config.agentPrivateKey),
  });
}

export function createConcordiumFacilitatorScheme(
  config: ConcordiumMerchantConfig = getConcordiumMerchantConfig(),
): ExactConcordiumFacilitatorScheme {
  const [host, port] = parseGrpcUrl(
    getConcordiumGrpcUrl(CONCORDIUM_TESTNET_CAIP2),
  );
  const signer = toConcordiumFacilitatorSigner(
    config.sponsorAddress,
    config.sponsorPrivateKey,
    { host, port, useTls: true, network: CONCORDIUM_TESTNET_CAIP2 },
  );
  return new ExactConcordiumFacilitatorScheme({
    signer,
    requireFinalization: true,
  });
}

function createTestnetGrpcClient(): ConcordiumGRPCNodeClient {
  const [host, port] = parseGrpcUrl(
    getConcordiumGrpcUrl(CONCORDIUM_TESTNET_CAIP2),
  );
  return new ConcordiumGRPCNodeClient(host, port, credentials.createSsl());
}

let ownerAddressSchemaReady: Promise<void> | null = null;

export function ensureOwnerAddressColumns(pool: pg.Pool): Promise<void> {
  if (!ownerAddressSchemaReady) {
    ownerAddressSchemaReady = (async () => {
      await pool.query(
        `ALTER TABLE earmark_paypal.mandates ADD COLUMN IF NOT EXISTS owner_address TEXT`,
      );
      await pool.query(
        `ALTER TABLE earmark_paypal.attempts ADD COLUMN IF NOT EXISTS owner_address TEXT`,
      );
      await pool.query(
        `ALTER TABLE earmark_paypal.attempts ADD COLUMN IF NOT EXISTS network TEXT DEFAULT 'concordium-testnet'`,
      );
      await pool.query(
        `ALTER TABLE earmark_paypal.attempts ADD COLUMN IF NOT EXISTS tool_id TEXT`,
      );
      await pool.query(
        `ALTER TABLE earmark_paypal.attempts ADD COLUMN IF NOT EXISTS category TEXT`,
      );
      await pool.query(
        `ALTER TABLE earmark_paypal.attempts
         ADD COLUMN IF NOT EXISTS request_id TEXT,
         ADD COLUMN IF NOT EXISTS policy_version TEXT DEFAULT 'neon-policy-v1'`,
      );
      await pool.query(
        `ALTER TABLE earmark_paypal.audit ADD COLUMN IF NOT EXISTS owner_address TEXT`,
      );
      await pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS attempts_request_id_uidx
         ON earmark_paypal.attempts (request_id)
         WHERE request_id IS NOT NULL`,
      );
      await pool.query(
        `CREATE INDEX IF NOT EXISTS mandates_owner_address_created_idx
         ON earmark_paypal.mandates (owner_address, created_at DESC)
         WHERE owner_address IS NOT NULL`,
      );
      await pool.query(
        `CREATE INDEX IF NOT EXISTS attempts_owner_address_created_idx
         ON earmark_paypal.attempts (owner_address, created_at DESC)
         WHERE owner_address IS NOT NULL`,
      );
      await pool.query(
        `CREATE INDEX IF NOT EXISTS audit_owner_address_created_idx
         ON earmark_paypal.audit (owner_address, created_at DESC)
         WHERE owner_address IS NOT NULL`,
      );
    })().catch((err) => {
      ownerAddressSchemaReady = null;
      throw err;
    });
  }
  return ownerAddressSchemaReady;
}

export async function verifyWalletMessageSignature(
  address: string,
  message: string,
  signature: AccountTransactionSignature,
): Promise<boolean> {
  if (!CONCORDIUM_ADDRESS_REGEX.test(address)) return false;
  const client = createTestnetGrpcClient();
  const accountAddress = AccountAddress.fromBase58(address);
  const accountInfo = await client.getAccountInfo(accountAddress);
  return verifyMessageSignature(message, signature, accountInfo);
}

export async function verifyFinalizedCcdTransfer(params: {
  txHash: string;
  expectedSender: string;
  expectedRecipient: string;
  expectedMicroCcd: bigint;
  timeoutMs?: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const {
    txHash,
    expectedSender,
    expectedRecipient,
    expectedMicroCcd,
    timeoutMs = 30_000,
  } = params;
  if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
    return { ok: false, error: "INVALID_TX_HASH" };
  }
  const client = createTestnetGrpcClient();
  const outcome = await client.waitForTransactionFinalization(
    TransactionHash.fromHexString(txHash),
    timeoutMs,
  );
  const { summary } = outcome;
  if (!summary) {
    throw new Error("Transaction summary not available yet.");
  }
  if (summary.type !== TransactionSummaryType.AccountTransaction) {
    throw new Error("Transaction is not an account transaction.");
  }
  if (summary.transactionType !== TransactionKindString.Transfer) {
    throw new Error("Transaction is not a standard CCD transfer.");
  }
  if (
    !AccountAddress.equals(
      summary.sender,
      AccountAddress.fromBase58(expectedSender),
    )
  ) {
    return { ok: false, error: "TX_SENDER_MISMATCH" };
  }
  if (
    !AccountAddress.equals(
      summary.transfer.to,
      AccountAddress.fromBase58(expectedRecipient),
    )
  ) {
    return { ok: false, error: "TX_RECIPIENT_MISMATCH" };
  }
  if (summary.transfer.amount.microCcdAmount !== expectedMicroCcd) {
    return { ok: false, error: "TX_AMOUNT_MISMATCH" };
  }
  return { ok: true };
}

const MAX_MANDATE_CAP_MINOR = 999_999_999_999_999_999n;

export async function getHalfAgentTestnetBalanceMinor(): Promise<string> {
  const { agentAddress } = getPublicConcordiumAgentInfo();
  if (!agentAddress || !CONCORDIUM_ADDRESS_REGEX.test(agentAddress)) {
    throw new Error("MISSING_CONCORDIUM_AGENT_ADDRESS");
  }
  const client = createTestnetGrpcClient();
  const info = await client.getAccountInfo(
    AccountAddress.fromBase58(agentAddress),
  );
  const microCcd = info.accountAmount?.microCcdAmount ?? 0n;
  const half = microCcd / 2n;
  if (half <= 0n) {
    throw new Error("AGENT_TESTNET_BALANCE_INSUFFICIENT");
  }
  const capped = half > MAX_MANDATE_CAP_MINOR ? MAX_MANDATE_CAP_MINOR : half;
  return capped.toString();
}
