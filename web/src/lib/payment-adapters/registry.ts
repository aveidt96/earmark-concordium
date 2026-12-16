import "server-only";
import { directTransferConcordiumAdapter } from "./direct-transfer-concordium";
import { evmErc20BaseSepoliaAdapter } from "./evm-erc20-base-sepolia";
import {
  PaymentAdapterError,
  type PaymentAdapter,
  type PaymentRailId,
} from "./types";
import { x402ConcordiumAdapter } from "./x402-concordium";

const ADAPTER_REGISTRY: Readonly<Record<PaymentRailId, PaymentAdapter>> = {
  "x402-concordium": x402ConcordiumAdapter,
  "direct-transfer-concordium": directTransferConcordiumAdapter,
  "evm-erc20-base-sepolia": evmErc20BaseSepoliaAdapter,
};

export function isPaymentRailId(value: unknown): value is PaymentRailId {
  return (
    value === "x402-concordium" ||
    value === "direct-transfer-concordium" ||
    value === "evm-erc20-base-sepolia"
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
  ];
}
