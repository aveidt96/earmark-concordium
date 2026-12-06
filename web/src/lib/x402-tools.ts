export type X402ToolCategory =
  | "market-data"
  | "security"
  | "compliance"
  | "compute";

export type X402ToolId =
  | "market-pulse"
  | "contract-audit"
  | "entity-kyb"
  | "risk-simulation";

export const CONCORDIUM_TESTNET_NETWORK =
  "ccd:4221332d34e1694168c2a0c0b3fd0f27" as const;

export interface X402ToolDefinition {
  id: X402ToolId;
  name: string;
  category: X402ToolCategory;
  categoryLabel: string;
  network: typeof CONCORDIUM_TESTNET_NETWORK;
  priceMicroCcd: string;
  priceCcdLabel: string;
  endpoint: `/api/merchant/tools/${X402ToolId}`;
  dataSourceLabel: string;
  merchantId: string;
  description: string;
}

export const X402_TOOLS: readonly X402ToolDefinition[] = [
  {
    id: "market-pulse",
    name: "Market Pulse",
    category: "market-data",
    categoryLabel: "market-data",
    network: CONCORDIUM_TESTNET_NETWORK,
    priceMicroCcd: "50000",
    priceCcdLabel: "0.05 CCD",
    endpoint: "/api/merchant/tools/market-pulse",
    dataSourceLabel: "DeFiLlama TVL",
    merchantId: "earmark-x402-market-pulse",
    description:
      "Live DeFi protocol & chain TVL metrics from DeFiLlama keyless API.",
  },
  {
    id: "contract-audit",
    name: "Contract Audit",
    category: "security",
    categoryLabel: "security",
    network: CONCORDIUM_TESTNET_NETWORK,
    priceMicroCcd: "100000",
    priceCcdLabel: "0.10 CCD",
    endpoint: "/api/merchant/tools/contract-audit",
    dataSourceLabel: "Base RPC eth_getCode",
    merchantId: "earmark-x402-contract-audit",
    description:
      "Live on-chain EVM bytecode size, proxy/EOA status, and deterministic risk flags.",
  },
  {
    id: "entity-kyb",
    name: "Entity KYB",
    category: "compliance",
    categoryLabel: "compliance",
    network: CONCORDIUM_TESTNET_NETWORK,
    priceMicroCcd: "150000",
    priceCcdLabel: "0.15 CCD",
    endpoint: "/api/merchant/tools/entity-kyb",
    dataSourceLabel: "Concordium Wallet Proxy",
    merchantId: "earmark-x402-entity-kyb",
    description:
      "Live Concordium Testnet account state and CIS-8004 counterparty attestation check.",
  },
  {
    id: "risk-simulation",
    name: "Risk Simulation",
    category: "compute",
    categoryLabel: "compute",
    network: CONCORDIUM_TESTNET_NETWORK,
    priceMicroCcd: "350000",
    priceCcdLabel: "0.35 CCD",
    endpoint: "/api/merchant/tools/risk-simulation",
    dataSourceLabel: "DeFiLlama TVL + Volatility",
    merchantId: "earmark-x402-risk-simulation",
    description:
      "Downside stress-test score computed from live TVL and asset price inputs.",
  },
] as const;

export const X402_TOOL_MAP: Readonly<Record<X402ToolId, X402ToolDefinition>> = {
  "market-pulse": X402_TOOLS[0]!,
  "contract-audit": X402_TOOLS[1]!,
  "entity-kyb": X402_TOOLS[2]!,
  "risk-simulation": X402_TOOLS[3]!,
};

export const DUE_DILIGENCE_CHAIN_IDS: readonly X402ToolId[] = [
  "market-pulse",
  "contract-audit",
  "entity-kyb",
];

export const FULL_STRESS_CHAIN_IDS: readonly X402ToolId[] = [
  "market-pulse",
  "contract-audit",
  "entity-kyb",
  "risk-simulation",
];

export const DUE_DILIGENCE_SAMPLE_PROMPT =
  "Run counterparty due diligence chain: query Market Pulse (DeFiLlama TVL), run Contract Audit (Base USDC bytecode), and verify Entity KYB (Concordium CIS-8004) in 3 sequential x402 steps.";

export const FULL_STRESS_SAMPLE_PROMPT =
  "Run all 4 live x402 tools in sequence: Market Pulse, Contract Audit, Entity KYB, and Risk Simulation stress test (0.65 CCD total).";

export function isX402ToolId(value: string): value is X402ToolId {
  return Object.prototype.hasOwnProperty.call(X402_TOOL_MAP, value);
}

export function getX402Tool(toolId: string): X402ToolDefinition | null {
  return isX402ToolId(toolId) ? X402_TOOL_MAP[toolId] : null;
}

export function formatMicroCcd(microCcd: string | number | bigint): string {
  let raw = BigInt(0);
  try {
    raw = BigInt(microCcd);
  } catch {
    return "0.00 CCD";
  }
  const negative = raw < BigInt(0);
  const abs = negative ? -raw : raw;
  const whole = abs / BigInt(1_000_000);
  const frac = (abs % BigInt(1_000_000)).toString().padStart(6, "0");
  // Trim trailing zeros down to at least 2 decimals for clean display (e.g. 50000 -> 0.05)
  const trimmedFrac = frac.replace(/0+$/, "");
  const displayFrac =
    trimmedFrac.length >= 2 ? trimmedFrac : frac.slice(0, 2);
  return `${negative ? "-" : ""}${whole.toString()}.${displayFrac} CCD`;
}

export function isX402ChainInstruction(instruction: string): boolean {
  const lower = instruction.toLowerCase();
  return /\b(market[- ]?pulse|contract[- ]?audit|entity[- ]?kyb|risk[- ]?simulation|due diligence|x402 tool|4 live x402|all 4|stress[- ]?test|chain|bytecode|eth_getcode|cis-8004|defillama)\b/.test(
    lower,
  );
}

export function selectToolsFromInstruction(instruction: string): X402ToolId[] {
  const lower = instruction.toLowerCase();
  const wantsAllFour =
    /\b(all 4|4 live|four tool|full stress|0\.65)\b/.test(lower);
  if (wantsAllFour) {
    return [...FULL_STRESS_CHAIN_IDS];
  }

  const selected: X402ToolId[] = [];
  const wantsDueDiligence = /\b(due diligence|dd chain|3 live|0\.30)\b/.test(
    lower,
  );

  if (
    wantsDueDiligence ||
    /\b(market[- ]?pulse|market[- ]?data|tvl|defillama|llama)\b/.test(lower)
  ) {
    selected.push("market-pulse");
  }
  if (
    wantsDueDiligence ||
    /\b(contract[- ]?audit|security|bytecode|eth_getcode|usdc|evm)\b/.test(
      lower,
    )
  ) {
    selected.push("contract-audit");
  }
  if (
    wantsDueDiligence ||
    /\b(entity[- ]?kyb|compliance|kyb|cis-8004|counterparty|wallet[- ]?proxy)\b/.test(
      lower,
    )
  ) {
    selected.push("entity-kyb");
  }
  if (
    /\b(risk[- ]?sim|risk[- ]?simulation|compute|stress[- ]?test|volatility|downside)\b/.test(
      lower,
    )
  ) {
    selected.push("risk-simulation");
  }

  if (selected.length === 0) {
    return [...DUE_DILIGENCE_CHAIN_IDS];
  }

  // Deduplicate while preserving catalog order.
  const deduped = new Set(selected);
  return X402_TOOLS.map((tool) => tool.id).filter((id) => deduped.has(id));
}
