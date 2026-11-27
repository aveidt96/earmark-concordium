import "server-only";
import { resolve } from "node:path";
import {
  AccountAddress,
  AccountTransactionType,
  buildBasicAccountSigner,
  CcdAmount,
  signTransaction,
  TransactionExpiry,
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
    "https://testnet.ccdexplorer.io"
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
    "https://testnet.ccdexplorer.io"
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
    "https://testnet.ccdexplorer.io"
  ).replace(/\/+$/, "");
  return { concordiumAgentId, agentAddress, explorerBase };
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
