import "server-only";
import { directTransferConcordiumAdapter } from "./direct-transfer-concordium";
import {
  PaymentAdapterError,
  type PaymentAdapter,
  type PaymentRailId,
} from "./types";
import { x402ConcordiumAdapter } from "./x402-concordium";

const ADAPTER_REGISTRY: Readonly<Record<PaymentRailId, PaymentAdapter>> = {
  "x402-concordium": x402ConcordiumAdapter,
  "direct-transfer-concordium": directTransferConcordiumAdapter,
};

export function isPaymentRailId(value: unknown): value is PaymentRailId {
  return (
    value === "x402-concordium" || value === "direct-transfer-concordium"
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
  return [x402ConcordiumAdapter, directTransferConcordiumAdapter];
}
