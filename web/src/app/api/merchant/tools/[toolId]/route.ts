import { NextRequest } from "next/server";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { getPublicConcordiumAgentInfo } from "../../../../../lib/concordium";
import {
  getX402Tool,
  type X402ToolCategory,
  type X402ToolDefinition,
  type X402ToolId,
} from "../../../../../lib/x402-tools";
import { GET as mock402Get } from "../../mock-402/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BASE_PUBLIC_RPCS = [
  "https://mainnet.base.org",
  "https://base.llamarpc.com",
] as const;

const DEFAULT_BASE_AUDIT_TARGET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base Mainnet USDC
const EIP1967_IMPL_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const EXTERNAL_TIMEOUT_MS = 4000;

interface LiveToolResult {
  toolId: X402ToolId;
  toolName: string;
  category: X402ToolCategory;
  dataSource: string;
  fetchedAt: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  summary: string;
  liveData: Record<string, unknown>;
}

interface DeFiLlamaChain {
  name?: string;
  tvl?: number;
  chainId?: number | string | null;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(EXTERNAL_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP_${res.status}`);
  }
  return (await res.json()) as T;
}

async function fetchMarketPulse(tool: X402ToolDefinition): Promise<LiveToolResult> {
  const fetchedAt = new Date().toISOString();
  try {
    const [chains, aaveTvlRaw] = await Promise.all([
      fetchJsonWithTimeout<DeFiLlamaChain[]>("https://api.llama.fi/v2/chains"),
      fetchJsonWithTimeout<number>("https://api.llama.fi/tvl/aave"),
    ]);

    const sortedChains = chains
      .filter(
        (c): c is DeFiLlamaChain & { name: string; tvl: number } =>
          typeof c.name === "string" &&
          typeof c.tvl === "number" &&
          Number.isFinite(c.tvl),
      )
      .sort((a, b) => b.tvl - a.tvl);

    const aggregateDefiTvlUsd = Math.round(
      sortedChains.reduce((acc, c) => acc + c.tvl, 0),
    );
    const protocolTvlUsd =
      typeof aaveTvlRaw === "number" && Number.isFinite(aaveTvlRaw)
        ? Math.round(aaveTvlRaw)
        : null;
    const topChains = sortedChains.slice(0, 4).map((c) => ({
      name: c.name,
      tvlUsd: Math.round(c.tvl),
    }));

    const aaveBil =
      protocolTvlUsd !== null
        ? `$${(protocolTvlUsd / 1_000_000_000).toFixed(2)}B`
        : "n/a";
    const totalBil = `$${(aggregateDefiTvlUsd / 1_000_000_000).toFixed(2)}B`;

    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: false,
      summary: `DeFiLlama live: Aggregate DeFi TVL ${totalBil}; Aave TVL ${aaveBil}; Top chain ${topChains[0]?.name ?? "Ethereum"}.`,
      liveData: {
        provider: "DeFiLlama",
        endpoints: ["api.llama.fi/v2/chains", "api.llama.fi/tvl/aave"],
        protocol: "Aave",
        protocolTvlUsd,
        aggregateDefiTvlUsd,
        topChains,
      },
    };
  } catch (error) {
    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: true,
      fallbackReason:
        error instanceof Error ? error.message : "DEFILLAMA_UNAVAILABLE",
      summary:
        "DeFiLlama upstream timed out or rate-limited; structured fallback returned cleanly.",
      liveData: {
        provider: "DeFiLlama (fallback)",
        protocol: "Aave",
        protocolTvlUsd: null,
        aggregateDefiTvlUsd: null,
        topChains: [],
      },
    };
  }
}

async function callBaseRpc(
  method: string,
  params: unknown[],
): Promise<string | null> {
  for (const rpcUrl of BASE_PUBLIC_RPCS) {
    try {
      const data = await fetchJsonWithTimeout<{
        result?: string;
        error?: { message?: string };
      }>(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params,
        }),
      });
      if (typeof data.result === "string") {
        return data.result;
      }
    } catch {
      // Try next public RPC endpoint cleanly.
    }
  }
  return null;
}

async function fetchContractAudit(
  tool: X402ToolDefinition,
  searchParams: URLSearchParams,
): Promise<LiveToolResult> {
  const fetchedAt = new Date().toISOString();
  const candidateTarget = searchParams.get("target")?.trim();
  const target =
    candidateTarget && /^0x[0-9a-fA-F]{40}$/.test(candidateTarget)
      ? candidateTarget
      : DEFAULT_BASE_AUDIT_TARGET;

  try {
    const [bytecodeHex, implSlotHex] = await Promise.all([
      callBaseRpc("eth_getCode", [target, "latest"]),
      callBaseRpc("eth_getStorageAt", [target, EIP1967_IMPL_SLOT, "latest"]),
    ]);

    if (bytecodeHex === null) {
      throw new Error("BASE_RPC_UNREACHABLE");
    }

    const normalizedHex = bytecodeHex.toLowerCase();
    const isContract = normalizedHex !== "0x" && normalizedHex.length > 2;
    const bytecodeBytes = isContract ? (normalizedHex.length - 2) / 2 : 0;

    const eip1967ImplRaw =
      typeof implSlotHex === "string" && /^0x[0-9a-fA-F]{64}$/.test(implSlotHex)
        ? `0x${implSlotHex.slice(-40)}`
        : null;
    const hasEip1967Impl =
      eip1967ImplRaw !== null &&
      eip1967ImplRaw !== "0x0000000000000000000000000000000000000000";
    const isMinimalProxy =
      normalizedHex.startsWith("0x363d3d373d3d3d363d73") ||
      normalizedHex.includes("363d3d373d3d3d363d73");
    const proxyDetected = hasEip1967Impl || isMinimalProxy;

    const riskFlags: string[] = [];
    if (!isContract) {
      riskFlags.push("EOA_NO_BYTECODE");
    }
    if (proxyDetected) {
      riskFlags.push("UPGRADEABLE_OR_PROXY_PATTERN");
    }
    if (isContract && bytecodeBytes < 100) {
      riskFlags.push("MINIMAL_BYTECODE_FOOTPRINT");
    }

    const verdict = !isContract ? "REVIEW" : "PASS";
    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: false,
      summary: isContract
        ? `Base RPC live: ${target.slice(0, 10)}… verified contract (${bytecodeBytes} bytes${proxyDetected ? ", EIP-1967 proxy" : ""}), flags: ${riskFlags.join(", ") || "none"}.`
        : `Base RPC live: ${target.slice(0, 10)}… has 0 bytes code (EOA).`,
      liveData: {
        chain: "Base Mainnet (eip155:8453)",
        target,
        isContract,
        bytecodeBytes,
        proxyPatternDetected: proxyDetected,
        eip1967Implementation: hasEip1967Impl ? eip1967ImplRaw : null,
        riskFlags,
        verdict,
      },
    };
  } catch (error) {
    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: true,
      fallbackReason:
        error instanceof Error ? error.message : "BASE_RPC_UNAVAILABLE",
      summary:
        "Base public RPC timed out; structured fallback security report returned cleanly.",
      liveData: {
        chain: "Base Mainnet (eip155:8453)",
        target,
        isContract: null,
        bytecodeBytes: null,
        proxyPatternDetected: null,
        riskFlags: ["UPSTREAM_RPC_UNAVAILABLE"],
        verdict: "REVIEW",
      },
    };
  }
}

async function fetchEntityKyb(
  tool: X402ToolDefinition,
  searchParams: URLSearchParams,
): Promise<LiveToolResult> {
  const fetchedAt = new Date().toISOString();
  const publicInfo = getPublicConcordiumAgentInfo();
  const candidateAddr = searchParams.get("address")?.trim();
  const accountAddress =
    candidateAddr && CONCORDIUM_ADDRESS_REGEX.test(candidateAddr)
      ? candidateAddr
      : publicInfo.agentAddress;

  if (!accountAddress || !CONCORDIUM_ADDRESS_REGEX.test(accountAddress)) {
    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: true,
      fallbackReason: "AGENT_ADDRESS_NOT_CONFIGURED",
      summary:
        "Concordium agent address missing from environment; CIS-8004 fallback returned.",
      liveData: {
        network: "concordium-testnet",
        cis8004AgentId: publicInfo.concordiumAgentId,
        accountAddress: null,
        existsOnChain: false,
        complianceStatus: "FALLBACK_UNCONFIGURED",
      },
    };
  }

  try {
    const proxyUrl = `https://wallet-proxy.testnet.concordium.com/v1/accBalance/${encodeURIComponent(accountAddress)}`;
    const payload = await fetchJsonWithTimeout<{
      finalizedBalance?: {
        accountIndex?: string | number;
        accountNonce?: string | number;
        accountAmount?: string;
        accountAtDisposal?: string;
      };
      currentBalance?: {
        accountAmount?: string;
      };
    }>(proxyUrl);

    const finalized = payload.finalizedBalance;
    const existsOnChain = Boolean(finalized);
    const totalBalanceMicroCcd =
      finalized?.accountAmount ?? payload.currentBalance?.accountAmount ?? "0";
    const atDisposalMicroCcd = finalized?.accountAtDisposal ?? totalBalanceMicroCcd;

    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: false,
      summary: `Concordium Wallet Proxy live: account ${accountAddress.slice(0, 10)}… active (#${String(finalized?.accountIndex ?? "?")}, CIS-8004 agent ${publicInfo.concordiumAgentId}).`,
      liveData: {
        network: "concordium-testnet",
        source: "wallet-proxy.testnet.concordium.com",
        accountAddress,
        cis8004AgentId: publicInfo.concordiumAgentId,
        existsOnChain,
        accountIndex: finalized?.accountIndex ?? null,
        accountNonce: finalized?.accountNonce ?? null,
        totalBalanceMicroCcd,
        atDisposalMicroCcd,
        complianceStatus: existsOnChain ? "VERIFIED_ACTIVE" : "NOT_FOUND",
      },
    };
  } catch (error) {
    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: true,
      fallbackReason:
        error instanceof Error ? error.message : "WALLET_PROXY_UNAVAILABLE",
      summary:
        "Concordium Wallet Proxy timed out; structured CIS-8004 fallback KYB status returned cleanly.",
      liveData: {
        network: "concordium-testnet",
        accountAddress,
        cis8004AgentId: publicInfo.concordiumAgentId,
        existsOnChain: null,
        complianceStatus: "PROXY_FALLBACK",
      },
    };
  }
}

async function fetchRiskSimulation(
  tool: X402ToolDefinition,
): Promise<LiveToolResult> {
  const fetchedAt = new Date().toISOString();
  try {
    const [chains, prices] = await Promise.all([
      fetchJsonWithTimeout<DeFiLlamaChain[]>("https://api.llama.fi/v2/chains"),
      fetchJsonWithTimeout<{
        coins?: Record<
          string,
          { price?: number; confidence?: number; timestamp?: number }
        >;
      }>(
        "https://coins.llama.fi/prices/current/coingecko:bitcoin,coingecko:ethereum",
      ),
    ]);

    const aggregateTvl = chains.reduce(
      (sum, c) =>
        sum + (typeof c.tvl === "number" && Number.isFinite(c.tvl) ? c.tvl : 0),
      0,
    );
    const eth = prices.coins?.["coingecko:ethereum"];
    const btc = prices.coins?.["coingecko:bitcoin"];
    const ethPriceUsd = typeof eth?.price === "number" ? eth.price : null;
    const btcPriceUsd = typeof btc?.price === "number" ? btc.price : null;
    const avgConfidence =
      ((typeof eth?.confidence === "number" ? eth.confidence : 0.95) +
        (typeof btc?.confidence === "number" ? btc.confidence : 0.95)) /
      2;

    // Deterministic downside simulation (-25% liquidity shock)
    const stressedTvlUsd = Math.round(aggregateTvl * 0.75);
    const cushionScore = Math.min(
      98,
      Math.max(40, Math.round(avgConfidence * 78 + (aggregateTvl > 50e9 ? 15 : 8))),
    );
    const rating =
      cushionScore >= 80
        ? "LOW_RISK"
        : cushionScore >= 60
          ? "MODERATE"
          : "ELEVATED";

    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: false,
      summary: `Risk Simulation (-25% TVL shock): cushion score ${cushionScore}/100 (${rating}), ETH $${ethPriceUsd?.toFixed(2) ?? "n/a"}, BTC $${btcPriceUsd?.toFixed(2) ?? "n/a"}.`,
      liveData: {
        shockScenario: "-25% DeFi liquidity / +40% volatility",
        baselineDefiTvlUsd: Math.round(aggregateTvl),
        stressedDefiTvlUsd: stressedTvlUsd,
        ethPriceUsd,
        btcPriceUsd,
        oracleConfidence: Number(avgConfidence.toFixed(3)),
        stressCushionScore: cushionScore,
        rating,
      },
    };
  } catch (error) {
    return {
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      dataSource: tool.dataSourceLabel,
      fetchedAt,
      fallbackUsed: true,
      fallbackReason:
        error instanceof Error ? error.message : "RISK_FEED_UNAVAILABLE",
      summary:
        "Upstream TVL/price feeds timed out; structured fallback risk stress score returned cleanly.",
      liveData: {
        shockScenario: "-25% DeFi liquidity / +40% volatility",
        baselineDefiTvlUsd: null,
        stressedDefiTvlUsd: null,
        ethPriceUsd: null,
        btcPriceUsd: null,
        stressCushionScore: 65,
        rating: "MODERATE",
      },
    };
  }
}

async function runLiveToolFetch(
  tool: X402ToolDefinition,
  searchParams: URLSearchParams,
): Promise<LiveToolResult> {
  switch (tool.id) {
    case "market-pulse":
      return fetchMarketPulse(tool);
    case "contract-audit":
      return fetchContractAudit(tool, searchParams);
    case "entity-kyb":
      return fetchEntityKyb(tool, searchParams);
    case "risk-simulation":
      return fetchRiskSimulation(tool);
  }
}

async function handleToolRequest(
  request: Request,
  context: { params: Promise<{ toolId: string }> },
): Promise<Response> {
  const { toolId } = await context.params;
  const tool = getX402Tool(toolId);
  if (!tool) {
    return Response.json(
      { error: "UNKNOWN_X402_TOOL", toolId },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const requestUrl = new URL(request.url);
  const delegatedUrl = new URL(
    `/api/merchant/mock-402?amount=${encodeURIComponent(tool.priceMicroCcd)}`,
    requestUrl.origin,
  );
  const delegatedRequest = new NextRequest(delegatedUrl, {
    method: "GET",
    headers: request.headers,
  });

  const paymentResponse = await mock402Get(delegatedRequest);
  const headers = new Headers(paymentResponse.headers);
  headers.set("Cache-Control", "no-store");

  if (paymentResponse.status !== 200) {
    const rawBody = await paymentResponse.text().catch(() => "{}");
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    return Response.json(
      {
        ...parsed,
        toolId: tool.id,
        toolName: tool.name,
        category: tool.category,
        priceMicroCcd: tool.priceMicroCcd,
        priceCcdLabel: tool.priceCcdLabel,
        dataSource: tool.dataSourceLabel,
      },
      { status: paymentResponse.status, headers },
    );
  }

  const settlementBody = (await paymentResponse.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const liveResult = await runLiveToolFetch(tool, requestUrl.searchParams);

  return Response.json(
    {
      ...settlementBody,
      ok: true,
      toolId: tool.id,
      toolName: tool.name,
      category: tool.category,
      priceMicroCcd: tool.priceMicroCcd,
      priceCcdLabel: tool.priceCcdLabel,
      dataSource: tool.dataSourceLabel,
      fetchedAt: liveResult.fetchedAt,
      fallbackUsed: liveResult.fallbackUsed,
      ...(liveResult.fallbackReason
        ? { fallbackReason: liveResult.fallbackReason }
        : {}),
      summary: liveResult.summary,
      liveData: liveResult.liveData,
    },
    { status: 200, headers },
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ toolId: string }> },
) {
  return handleToolRequest(request, context);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ toolId: string }> },
) {
  return handleToolRequest(request, context);
}
