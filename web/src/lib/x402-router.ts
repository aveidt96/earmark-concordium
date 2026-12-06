import "server-only";
import { CONCORDIUM_TESTNET_CAIP2 } from "@x402/concordium";
import { x402Client } from "@x402/core/client";
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
} from "@x402/core/types";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";
import {
  buildConcordiumTxUrl,
  createConcordiumClientScheme,
  type ConcordiumConfig,
} from "./concordium";

export type PaymentRail = "concordium-testnet" | "evm";

export interface PaymentAdapter {
  readonly rail: PaymentRail;
  readonly enabled: boolean;
  supportsNetwork(network: string): boolean;
  createPaymentPayload(
    paymentRequired: PaymentRequired,
    requirements: PaymentRequirements,
  ): Promise<PaymentPayload>;
  buildExplorerUrl(txHash: string, network?: string | null): string;
}

const EVM_EXPLORER_BY_CAIP2: Record<string, string> = {
  "eip155:1": "https://etherscan.io",
  "eip155:10": "https://optimistic.etherscan.io",
  "eip155:137": "https://polygonscan.com",
  "eip155:8453": "https://basescan.org",
  "eip155:84532": "https://sepolia.basescan.org",
  "eip155:10143": "https://testnet.monadexplorer.com",
  "eip155:42161": "https://arbiscan.io",
  "eip155:421614": "https://sepolia.arbiscan.io",
  "eip155:11155111": "https://sepolia.etherscan.io",
};

export function isConcordiumNetwork(network?: string | null): boolean {
  if (!network) return true;
  const trimmed = network.trim().toLowerCase();
  return (
    trimmed === "" ||
    trimmed === CONCORDIUM_TESTNET_CAIP2.toLowerCase() ||
    trimmed.startsWith("ccd:") ||
    trimmed === "concordium-testnet" ||
    trimmed.startsWith("concordium:")
  );
}

export function normalizeConcordiumNetwork(
  network?: string | null,
): typeof CONCORDIUM_TESTNET_CAIP2 {
  if (!network) return CONCORDIUM_TESTNET_CAIP2;
  const trimmed = network.trim();
  if (trimmed === CONCORDIUM_TESTNET_CAIP2) {
    return CONCORDIUM_TESTNET_CAIP2;
  }
  return CONCORDIUM_TESTNET_CAIP2;
}

export function isEvmNetwork(network?: string | null): boolean {
  if (!network) return false;
  return network.trim().toLowerCase().startsWith("eip155:");
}

export function buildMultichainTxUrl(
  txHash: string,
  network?: string | null,
): string {
  if (isConcordiumNetwork(network)) {
    return buildConcordiumTxUrl(txHash);
  }
  const normalized = network?.trim().toLowerCase() ?? "";
  const base = (
    EVM_EXPLORER_BY_CAIP2[normalized] ||
    process.env.EVM_EXPLORER_BASE?.trim() ||
    "https://sepolia.basescan.org"
  ).replace(/\/+$/, "");
  return `${base}/tx/${txHash}`;
}

function getOptionalEvmPrivateKey(): `0x${string}` | null {
  const raw = process.env.EVM_AGENT_PRIVATE_KEY?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    return null;
  }
  return normalized as `0x${string}`;
}

export interface MultichainRailsStatus {
  concordium: "Primary";
  evm: "Active" | "Standby";
}

export function getMultichainRailsStatus(): MultichainRailsStatus {
  return {
    concordium: "Primary",
    evm: getOptionalEvmPrivateKey() !== null ? "Active" : "Standby",
  };
}

export interface MultichainX402Router {
  readonly concordiumEnabled: boolean;
  readonly evmEnabled: boolean;
  readonly adapters: readonly PaymentAdapter[];
  selectRequirements(paymentRequired: PaymentRequired): {
    requirements: PaymentRequirements;
    adapter: PaymentAdapter;
  };
  signPaymentPayload(
    paymentRequired: PaymentRequired,
    requirements: PaymentRequirements,
  ): Promise<PaymentPayload>;
  buildExplorerUrl(txHash: string, network?: string | null): string;
}

export function createMultichainX402Router(
  concordiumConfig: ConcordiumConfig,
): MultichainX402Router {
  const client = new x402Client();

  // Primary default rail: Concordium Testnet (@x402/concordium).
  const concordiumScheme = createConcordiumClientScheme(concordiumConfig);
  client.register(CONCORDIUM_TESTNET_CAIP2, concordiumScheme);

  const concordiumAdapter: PaymentAdapter = {
    rail: "concordium-testnet",
    enabled: true,
    supportsNetwork: isConcordiumNetwork,
    async createPaymentPayload(paymentRequired, requirements) {
      const normalizedRequirements: PaymentRequirements = {
        ...requirements,
        network: normalizeConcordiumNetwork(requirements.network),
      };
      const signed = await concordiumScheme.createPaymentPayload(
        paymentRequired.x402Version,
        normalizedRequirements,
      );
      return {
        x402Version: paymentRequired.x402Version,
        resource: paymentRequired.resource,
        accepted: normalizedRequirements,
        payload: signed.payload,
      };
    },
    buildExplorerUrl: (txHash) => buildConcordiumTxUrl(txHash),
  };

  // Optional secondary rail: EVM (eip155:*) via @x402/evm when EVM_AGENT_PRIVATE_KEY is set.
  const evmPrivateKey = getOptionalEvmPrivateKey();
  let evmEnabled = false;
  if (evmPrivateKey) {
    const account = privateKeyToAccount(evmPrivateKey);
    const evmSigner = toClientEvmSigner(account);
    const evmScheme = new ExactEvmScheme(evmSigner);
    client.register("eip155:*", evmScheme);
    evmEnabled = true;
  }

  const evmAdapter: PaymentAdapter = {
    rail: "evm",
    enabled: evmEnabled,
    supportsNetwork: isEvmNetwork,
    async createPaymentPayload(paymentRequired, requirements) {
      if (!evmEnabled) {
        throw new Error("EVM_SIGNING_DISABLED");
      }
      return client.createPaymentPayload({
        ...paymentRequired,
        accepts: [requirements],
      });
    },
    buildExplorerUrl: (txHash, network) => buildMultichainTxUrl(txHash, network),
  };

  const adapters: readonly PaymentAdapter[] = [concordiumAdapter, evmAdapter];

  return {
    concordiumEnabled: true,
    evmEnabled,
    adapters,
    selectRequirements(paymentRequired: PaymentRequired) {
      // Concordium is always preferred when offered by the merchant.
      const concordiumReq = paymentRequired.accepts.find((req) =>
        concordiumAdapter.supportsNetwork(req.network),
      );
      if (concordiumReq) {
        return { requirements: concordiumReq, adapter: concordiumAdapter };
      }

      const evmReq = paymentRequired.accepts.find((req) =>
        evmAdapter.supportsNetwork(req.network),
      );
      if (evmReq) {
        if (!evmAdapter.enabled) {
          throw new Error("EVM_SIGNING_DISABLED");
        }
        return { requirements: evmReq, adapter: evmAdapter };
      }

      throw new Error("UNSUPPORTED_X402_NETWORK");
    },
    async signPaymentPayload(paymentRequired, requirements) {
      const adapter = adapters.find((item) =>
        item.supportsNetwork(requirements.network),
      );
      if (!adapter) {
        throw new Error("UNSUPPORTED_X402_NETWORK");
      }
      return adapter.createPaymentPayload(paymentRequired, requirements);
    },
    buildExplorerUrl: buildMultichainTxUrl,
  };
}
