import "server-only";
import { privateKeyToAccount } from "viem/accounts";
import { directTransferConcordiumAdapter } from "./direct-transfer-concordium";
import { evmErc20BaseSepoliaAdapter } from "./evm-erc20-base-sepolia";
import {
  evmSwapBaseSepoliaAdapter,
  getSwapRailPublicInfo,
} from "./evm-swap-base-sepolia";
import {
  PaymentAdapterError,
  type PaymentAdapter,
  type PaymentAdapterCapabilities,
  type PaymentRailId,
} from "./types";
import { x402ConcordiumAdapter } from "./x402-concordium";

export type EnrichedPaymentRail =
  | PaymentAdapterCapabilities
  | (PaymentAdapterCapabilities & {
      configured: boolean;
      agentAddress: `0x${string}` | null;
      agentExplorerUrl: string | null;
    })
  | (PaymentAdapterCapabilities & {
      configured: boolean;
      agentAddress: `0x${string}` | null;
      agentExplorerUrl: string | null;
      routerConfigured: boolean;
      quoterConfigured: boolean;
      approvedRouters: `0x${string}`[];
      maxSlippageBps: number;
      quoteTtlSeconds: number;
      supportedTokens: {
        USDC: `0x${string}`;
        WETH: `0x${string}`;
      };
    });

const ADAPTER_REGISTRY: Readonly<Record<PaymentRailId, PaymentAdapter>> = {
  "x402-concordium": x402ConcordiumAdapter,
  "direct-transfer-concordium": directTransferConcordiumAdapter,
  "evm-erc20-base-sepolia": evmErc20BaseSepoliaAdapter,
  "evm-swap-base-sepolia": evmSwapBaseSepoliaAdapter,
};

export function getPublicEvmAgentAddress(): `0x${string}` | null {
  try {
    const raw = process.env.EVM_AGENT_PRIVATE_KEY?.trim();
    if (!raw || !/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) {
      return null;
    }
    const pk = (raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`;
    return privateKeyToAccount(pk).address;
  } catch {
    return null;
  }
}

export function isPaymentRailId(value: unknown): value is PaymentRailId {
  return (
    value === "x402-concordium" ||
    value === "direct-transfer-concordium" ||
    value === "evm-erc20-base-sepolia" ||
    value === "evm-swap-base-sepolia"
  );
}

export function getPaymentAdapter(rail: PaymentRailId): PaymentAdapter {
  const adapter = ADAPTER_REGISTRY[rail];
  if (!adapter) {
    throw new PaymentAdapterError("UNSUPPORTED_PAYMENT_RAIL", 400, String(rail));
  }
  return adapter;
}

export function listPaymentAdapters(): readonly PaymentAdapter[] {
  return [
    x402ConcordiumAdapter,
    directTransferConcordiumAdapter,
    evmErc20BaseSepoliaAdapter,
    evmSwapBaseSepoliaAdapter,
  ];
}

export function listEnrichedPaymentRails(): EnrichedPaymentRail[] {
  const evmAgentAddress = getPublicEvmAgentAddress();
  const swapInfo = getSwapRailPublicInfo();
  return listPaymentAdapters().map((adapter) => {
    if (adapter.id === "evm-erc20-base-sepolia") {
      return {
        ...adapter.capabilities,
        configured: evmAgentAddress !== null,
        agentAddress: evmAgentAddress,
        agentExplorerUrl: evmAgentAddress
          ? `https://sepolia.basescan.org/address/${evmAgentAddress}`
          : null,
      };
    }
    if (adapter.id === "evm-swap-base-sepolia") {
      return {
        ...adapter.capabilities,
        configured:
          evmAgentAddress !== null &&
          swapInfo.routerConfigured &&
          swapInfo.quoterConfigured,
        agentAddress: evmAgentAddress,
        agentExplorerUrl: evmAgentAddress
          ? `https://sepolia.basescan.org/address/${evmAgentAddress}`
          : null,
        ...swapInfo,
      };
    }
    return adapter.capabilities;
  });
}
