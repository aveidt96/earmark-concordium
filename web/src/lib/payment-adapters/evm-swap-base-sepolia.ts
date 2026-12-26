import "server-only";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  isAddress,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { validateEvmRecipientAddress } from "./evm-erc20-base-sepolia";
import {
  PaymentAdapterError,
  type DestinationVerification,
  type PaymentAdapter,
  type PaymentIntent,
  type PaymentQuote,
  type SettlementReceipt,
  type SwapQuotePayload,
} from "./types";

const BASE_SEPOLIA_CAIP2 = "eip155:84532" as const;
const DEFAULT_BASE_SEPOLIA_RPC = "https://sepolia.base.org";
const DEFAULT_USDC_CONTRACT = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const DEFAULT_WETH_CONTRACT = "0x4200000000000000000000000000000000000006";
const DEFAULT_MAX_SWAP_SLIPPAGE_BPS = 100;
const ABSOLUTE_MAX_SLIPPAGE_BPS = 1000;
const DEFAULT_SWAP_QUOTE_TTL_SECONDS = 120;
const DEFAULT_SWAP_DEADLINE_SECONDS = 300;
const DEFAULT_POOL_FEE = 3000;
const ALLOWED_POOL_FEES = new Set<number>([100, 500, 3000, 10000]);
const MAX_SWAP_AMOUNT_IN = 999_999_999_999_999_999n;

const ERC20_APPROVE_ABI = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
]);

const QUOTER_V2_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const SWAP_ROUTER_02_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

function getBaseSepoliaRpcUrl(): string {
  return process.env.EVM_BASE_SEPOLIA_RPC_URL?.trim() || DEFAULT_BASE_SEPOLIA_RPC;
}

function getBaseSepoliaUsdcContract(): `0x${string}` {
  const configured =
    process.env.EVM_BASE_SEPOLIA_USDC_ADDRESS?.trim() || DEFAULT_USDC_CONTRACT;
  return getAddress(configured);
}

function getBaseSepoliaWethContract(): `0x${string}` {
  const configured =
    process.env.EVM_BASE_SEPOLIA_WETH_ADDRESS?.trim() || DEFAULT_WETH_CONTRACT;
  return getAddress(configured);
}

function getEvmAgentPrivateKey(): `0x${string}` | null {
  const raw = process.env.EVM_AGENT_PRIVATE_KEY?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    return null;
  }
  return normalized as `0x${string}`;
}

export function getApprovedSwapRouters(): `0x${string}`[] {
  const raw = process.env.EVM_SWAP_APPROVED_ROUTERS?.trim();
  if (!raw) return [];
  const routers = new Set<`0x${string}`>();
  for (const entry of raw.split(",")) {
    const check = validateEvmRecipientAddress(entry);
    if (check.valid && check.normalized) {
      routers.add(check.normalized);
    }
  }
  return Array.from(routers);
}

function getSwapQuoterAddress(): `0x${string}` | null {
  const raw = process.env.EVM_SWAP_QUOTER_ADDRESS?.trim();
  if (!raw) return null;
  const check = validateEvmRecipientAddress(raw);
  return check.valid && check.normalized ? check.normalized : null;
}

export function getMaxSwapSlippageBps(): number {
  const raw = process.env.MAX_SWAP_SLIPPAGE_BPS?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return DEFAULT_MAX_SWAP_SLIPPAGE_BPS;
  }
  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > ABSOLUTE_MAX_SLIPPAGE_BPS
  ) {
    return DEFAULT_MAX_SWAP_SLIPPAGE_BPS;
  }
  return parsed;
}

export function getSwapRailPublicInfo() {
  const approvedRouters = getApprovedSwapRouters();
  const quoterAddress = getSwapQuoterAddress();
  const usdcAddress = getBaseSepoliaUsdcContract();
  const wethAddress = getBaseSepoliaWethContract();
  return {
    routerConfigured: approvedRouters.length > 0,
    quoterConfigured: quoterAddress !== null,
    approvedRouters,
    maxSlippageBps: getMaxSwapSlippageBps(),
    quoteTtlSeconds: DEFAULT_SWAP_QUOTE_TTL_SECONDS,
    supportedTokens: {
      USDC: usdcAddress,
      WETH: wethAddress,
    },
  };
}

function getSwapQuoteHmacKey(): Buffer {
  const raw =
    process.env.EVM_SWAP_QUOTE_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.CONCORDIUM_AGENT_PRIVATE_KEY?.trim() ||
    process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY?.trim() ||
    process.env.DATABASE_URL?.trim();
  if (!raw) {
    throw new PaymentAdapterError(
      "SWAP_QUOTE_SECRET_MISSING",
      503,
      "Server signing secret is not configured for swap quotes.",
    );
  }
  return createHash("sha256").update(`earmark:swap-quote:v1:${raw}`).digest();
}

function signQuotePayloadB64(payloadB64: string): string {
  return createHmac("sha256", getSwapQuoteHmacKey())
    .update(payloadB64)
    .digest("base64url");
}

export function signSwapQuote(payload: SwapQuotePayload): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = signQuotePayloadB64(payloadB64);
  return `${payloadB64}.${sig}`;
}

function isPositiveIntegerString(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,17}$/.test(value);
}

export function verifySwapQuoteToken(token: string): SwapQuotePayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = signQuotePayloadB64(payloadB64);
    const a = Buffer.from(sigB64);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return null;
    }

    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as Partial<SwapQuotePayload>;

    if (
      typeof parsed.quoteId !== "string" ||
      !parsed.quoteId ||
      typeof parsed.ownerAddress !== "string" ||
      !parsed.ownerAddress ||
      typeof parsed.routerAddress !== "string" ||
      typeof parsed.tokenIn !== "string" ||
      typeof parsed.tokenOut !== "string" ||
      !isPositiveIntegerString(parsed.amountIn) ||
      !isPositiveIntegerString(parsed.expectedAmountOut) ||
      !isPositiveIntegerString(parsed.amountOutMin) ||
      typeof parsed.slippageBps !== "number" ||
      !Number.isInteger(parsed.slippageBps) ||
      parsed.slippageBps < 1 ||
      typeof parsed.poolFee !== "number" ||
      !ALLOWED_POOL_FEES.has(parsed.poolFee) ||
      typeof parsed.deadline !== "number" ||
      !Number.isInteger(parsed.deadline) ||
      typeof parsed.issuedAt !== "number" ||
      typeof parsed.expiresAt !== "number" ||
      parsed.network !== BASE_SEPOLIA_CAIP2 ||
      typeof parsed.currency !== "string" ||
      !parsed.currency
    ) {
      return null;
    }

    return parsed as SwapQuotePayload;
  } catch {
    return null;
  }
}

export async function createSignedSwapQuote(params: {
  ownerAddress: string;
  routerAddress: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  slippageBps: number;
  deadlineSeconds?: number;
  poolFee?: number;
  nowMs?: number;
}): Promise<{ quote: SwapQuotePayload; quoteToken: string }> {
  const nowMs = params.nowMs ?? Date.now();
  const maxSlippageBps = getMaxSwapSlippageBps();

  const routerCheck = validateEvmRecipientAddress(params.routerAddress);
  if (!routerCheck.valid || !routerCheck.normalized) {
    throw new PaymentAdapterError(
      routerCheck.errorCode || "INVALID_SWAP_ROUTER",
      400,
      routerCheck.reason,
    );
  }
  const tokenInCheck = validateEvmRecipientAddress(params.tokenIn);
  if (!tokenInCheck.valid || !tokenInCheck.normalized) {
    throw new PaymentAdapterError(
      "INVALID_TOKEN_IN",
      400,
      tokenInCheck.reason || "tokenIn must be a valid EIP-55 EVM address.",
    );
  }
  const tokenOutCheck = validateEvmRecipientAddress(params.tokenOut);
  if (!tokenOutCheck.valid || !tokenOutCheck.normalized) {
    throw new PaymentAdapterError(
      "INVALID_TOKEN_OUT",
      400,
      tokenOutCheck.reason || "tokenOut must be a valid EIP-55 EVM address.",
    );
  }
  if (tokenInCheck.normalized === tokenOutCheck.normalized) {
    throw new PaymentAdapterError(
      "INVALID_SWAP_PAIR",
      400,
      "tokenIn and tokenOut must be distinct ERC-20 contracts.",
    );
  }

  const amountRaw = params.amountIn.trim();
  if (!isPositiveIntegerString(amountRaw)) {
    throw new PaymentAdapterError(
      "INVALID_AMOUNT_IN",
      400,
      "amountIn must be a positive integer string.",
    );
  }
  const amountBig = BigInt(amountRaw);
  if (amountBig <= 0n || amountBig > MAX_SWAP_AMOUNT_IN) {
    throw new PaymentAdapterError(
      "INVALID_AMOUNT_IN",
      400,
      "amountIn out of supported range.",
    );
  }

  if (
    !Number.isInteger(params.slippageBps) ||
    params.slippageBps < 1
  ) {
    throw new PaymentAdapterError(
      "INVALID_SLIPPAGE_BPS",
      400,
      "slippageBps must be a positive integer.",
    );
  }
  if (params.slippageBps > maxSlippageBps) {
    throw new PaymentAdapterError(
      "SLIPPAGE_EXCEEDED",
      403,
      `Requested slippage (${params.slippageBps} bps) exceeds server ceiling (${maxSlippageBps} bps).`,
    );
  }

  const poolFee = params.poolFee ?? DEFAULT_POOL_FEE;
  if (!ALLOWED_POOL_FEES.has(poolFee)) {
    throw new PaymentAdapterError(
      "INVALID_POOL_FEE",
      400,
      "poolFee must be one of 100, 500, 3000, or 10000.",
    );
  }

  const deadlineSeconds = params.deadlineSeconds ?? DEFAULT_SWAP_DEADLINE_SECONDS;
  if (
    !Number.isInteger(deadlineSeconds) ||
    deadlineSeconds < 30 ||
    deadlineSeconds > 900
  ) {
    throw new PaymentAdapterError(
      "INVALID_SWAP_DEADLINE",
      400,
      "deadlineSeconds must be an integer between 30 and 900.",
    );
  }

  const usdcContract = getBaseSepoliaUsdcContract();
  if (tokenInCheck.normalized !== usdcContract) {
    throw new PaymentAdapterError(
      "UNSUPPORTED_SWAP_TOKEN_IN",
      400,
      `Only Base Sepolia USDC (${usdcContract}) is supported as tokenIn on this rail.`,
    );
  }

  const approvedRouters = getApprovedSwapRouters();
  if (approvedRouters.length === 0) {
    throw new PaymentAdapterError(
      "SWAP_ROUTER_NOT_CONFIGURED",
      503,
      "EVM_SWAP_APPROVED_ROUTERS is not configured on this deployment.",
    );
  }
  if (!approvedRouters.includes(routerCheck.normalized)) {
    throw new PaymentAdapterError(
      "UNAPPROVED_SWAP_ROUTER",
      403,
      `Swap router ${routerCheck.normalized} is not in the server-side Base Sepolia allowlist.`,
    );
  }

  const quoterAddress = getSwapQuoterAddress();
  if (!quoterAddress) {
    throw new PaymentAdapterError(
      "SWAP_QUOTER_NOT_CONFIGURED",
      503,
      "EVM_SWAP_QUOTER_ADDRESS is not configured on this deployment.",
    );
  }

  const publicClient = createPublicClient({
    chain: baseSepolia,
    transport: http(getBaseSepoliaRpcUrl()),
  });

  let expectedAmountOut: bigint;
  try {
    const sim = await publicClient.simulateContract({
      address: quoterAddress,
      abi: QUOTER_V2_ABI,
      functionName: "quoteExactInputSingle",
      args: [
        {
          tokenIn: tokenInCheck.normalized,
          tokenOut: tokenOutCheck.normalized,
          amountIn: amountBig,
          fee: poolFee,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    expectedAmountOut = sim.result[0];
  } catch (err) {
    const detail =
      err instanceof Error
        ? err.message.split("\n")[0]?.slice(0, 140)
        : "On-chain quote failed.";
    throw new PaymentAdapterError("SWAP_QUOTE_FAILED", 502, detail);
  }

  if (expectedAmountOut <= 0n) {
    throw new PaymentAdapterError(
      "SWAP_QUOTE_ZERO_OUTPUT",
      502,
      "On-chain quoter returned zero output for the requested pair.",
    );
  }

  const amountOutMin =
    (expectedAmountOut * BigInt(10_000 - params.slippageBps)) / 10_000n;
  if (amountOutMin <= 0n) {
    throw new PaymentAdapterError(
      "SWAP_QUOTE_ZERO_MIN_OUTPUT",
      400,
      "Computed amountOutMin is zero after applying slippage.",
    );
  }

  const quote: SwapQuotePayload = {
    quoteId: randomUUID(),
    ownerAddress: params.ownerAddress,
    routerAddress: routerCheck.normalized,
    tokenIn: tokenInCheck.normalized,
    tokenOut: tokenOutCheck.normalized,
    amountIn: amountRaw,
    expectedAmountOut: expectedAmountOut.toString(),
    amountOutMin: amountOutMin.toString(),
    slippageBps: params.slippageBps,
    poolFee,
    deadline: Math.floor(nowMs / 1000) + deadlineSeconds,
    issuedAt: nowMs,
    expiresAt: nowMs + DEFAULT_SWAP_QUOTE_TTL_SECONDS * 1000,
    network: BASE_SEPOLIA_CAIP2,
    currency: "USDC",
  };

  const quoteToken = signSwapQuote(quote);
  return { quote, quoteToken };
}

function validateSwapIntent(intent: PaymentIntent): SwapQuotePayload {
  const swap = intent.swap;
  if (!swap) {
    throw new PaymentAdapterError(
      "MISSING_SWAP_QUOTE",
      400,
      "swap parameters and signed quoteToken are required.",
    );
  }

  const maxSlippageBps = getMaxSwapSlippageBps();
  const routerCheck = validateEvmRecipientAddress(swap.routerAddress);
  if (!routerCheck.valid || !routerCheck.normalized) {
    throw new PaymentAdapterError(
      routerCheck.errorCode || "INVALID_SWAP_ROUTER",
      400,
      routerCheck.reason,
    );
  }
  const tokenInCheck = validateEvmRecipientAddress(swap.tokenIn);
  if (!tokenInCheck.valid || !tokenInCheck.normalized) {
    throw new PaymentAdapterError(
      "INVALID_TOKEN_IN",
      400,
      tokenInCheck.reason || "tokenIn must be a valid EIP-55 EVM address.",
    );
  }
  const tokenOutCheck = validateEvmRecipientAddress(swap.tokenOut);
  if (!tokenOutCheck.valid || !tokenOutCheck.normalized) {
    throw new PaymentAdapterError(
      "INVALID_TOKEN_OUT",
      400,
      tokenOutCheck.reason || "tokenOut must be a valid EIP-55 EVM address.",
    );
  }
  if (tokenInCheck.normalized === tokenOutCheck.normalized) {
    throw new PaymentAdapterError(
      "INVALID_SWAP_PAIR",
      400,
      "tokenIn and tokenOut must be distinct ERC-20 contracts.",
    );
  }
  if (!isPositiveIntegerString(swap.amountIn)) {
    throw new PaymentAdapterError(
      "INVALID_AMOUNT_IN",
      400,
      "amountIn must be a positive integer string.",
    );
  }
  if (!isPositiveIntegerString(swap.amountOutMin)) {
    throw new PaymentAdapterError(
      "INVALID_AMOUNT_OUT_MIN",
      400,
      "amountOutMin must be a positive integer string.",
    );
  }
  if (!Number.isInteger(swap.slippageBps) || swap.slippageBps < 1) {
    throw new PaymentAdapterError(
      "INVALID_SLIPPAGE_BPS",
      400,
      "slippageBps must be a positive integer.",
    );
  }
  if (swap.slippageBps > maxSlippageBps) {
    throw new PaymentAdapterError(
      "SLIPPAGE_EXCEEDED",
      403,
      `Requested slippage (${swap.slippageBps} bps) exceeds server ceiling (${maxSlippageBps} bps).`,
    );
  }

  const approvedRouters = getApprovedSwapRouters();
  if (approvedRouters.length === 0) {
    throw new PaymentAdapterError(
      "SWAP_ROUTER_NOT_CONFIGURED",
      503,
      "EVM_SWAP_APPROVED_ROUTERS is not configured on this deployment.",
    );
  }
  if (!approvedRouters.includes(routerCheck.normalized)) {
    throw new PaymentAdapterError(
      "UNAPPROVED_SWAP_ROUTER",
      403,
      `Swap router ${routerCheck.normalized} is not in the server-side Base Sepolia allowlist.`,
    );
  }

  const verifiedQuote = verifySwapQuoteToken(swap.quoteToken);
  if (!verifiedQuote) {
    throw new PaymentAdapterError(
      "INVALID_SWAP_QUOTE",
      403,
      "Swap quoteToken is missing, malformed, or failed HMAC verification.",
    );
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  if (verifiedQuote.expiresAt <= nowMs || verifiedQuote.deadline <= nowSec) {
    throw new PaymentAdapterError(
      "SWAP_QUOTE_EXPIRED",
      403,
      "Swap quote or transaction deadline has expired. Request a fresh quote.",
    );
  }

  if (verifiedQuote.slippageBps > maxSlippageBps) {
    throw new PaymentAdapterError(
      "SLIPPAGE_EXCEEDED",
      403,
      `Quoted slippage (${verifiedQuote.slippageBps} bps) exceeds server ceiling (${maxSlippageBps} bps).`,
    );
  }

  if (
    verifiedQuote.ownerAddress !== intent.ownerAddress ||
    verifiedQuote.routerAddress !== routerCheck.normalized ||
    verifiedQuote.tokenIn !== tokenInCheck.normalized ||
    verifiedQuote.tokenOut !== tokenOutCheck.normalized ||
    verifiedQuote.amountIn !== swap.amountIn ||
    verifiedQuote.amountOutMin !== swap.amountOutMin ||
    verifiedQuote.slippageBps !== swap.slippageBps ||
    verifiedQuote.deadline !== swap.deadline ||
    (swap.quoteId !== undefined && verifiedQuote.quoteId !== swap.quoteId) ||
    (swap.poolFee !== undefined && verifiedQuote.poolFee !== swap.poolFee)
  ) {
    throw new PaymentAdapterError(
      "INVALID_SWAP_QUOTE",
      403,
      "Swap execution parameters do not match the signed quote.",
    );
  }

  const usdcContract = getBaseSepoliaUsdcContract();
  if (verifiedQuote.tokenIn !== usdcContract) {
    throw new PaymentAdapterError(
      "UNSUPPORTED_SWAP_TOKEN_IN",
      400,
      `Only Base Sepolia USDC (${usdcContract}) is supported as tokenIn on this rail.`,
    );
  }

  return verifiedQuote;
}

export const evmSwapBaseSepoliaAdapter: PaymentAdapter = {
  id: "evm-swap-base-sepolia",
  capabilities: {
    id: "evm-swap-base-sepolia",
    name: "Base Sepolia Token Swap (Uniswap V3)",
    description:
      "Policy-gated token swap on Base Sepolia (eip155:84532) with HMAC-signed quotes, router allowlist, and strict slippage ceiling.",
    network: BASE_SEPOLIA_CAIP2,
    asset: "USDC",
    gasSponsored: false,
    supportsMemo: true,
    supportsToolCatalog: false,
    requiresAllowlist: true,
    supportsSwaps: true,
  },

  async quote(intent: PaymentIntent): Promise<PaymentQuote> {
    const verified = validateSwapIntent(intent);
    const memo = intent.memo?.trim();

    return {
      rail: "evm-swap-base-sepolia",
      network: BASE_SEPOLIA_CAIP2,
      asset: "USDC",
      currency: verified.currency,
      amountMinor: verified.amountIn,
      destination: verified.routerAddress,
      description:
        memo ||
        `Base Sepolia swap ${verified.tokenIn} -> ${verified.tokenOut} (slippage ${verified.slippageBps} bps)`,
      ...(memo ? { memo: memo.slice(0, 256) } : {}),
      swap: verified,
    };
  },

  verifyDestination(
    destination: string,
    allowedMerchants: readonly string[],
  ): DestinationVerification {
    const addrCheck = validateEvmRecipientAddress(destination);
    if (!addrCheck.valid || !addrCheck.normalized) {
      return {
        valid: false,
        errorCode: addrCheck.errorCode || "INVALID_SWAP_ROUTER",
        ...(addrCheck.reason ? { reason: addrCheck.reason } : {}),
        httpStatus: 400,
      };
    }

    const approvedRouters = getApprovedSwapRouters();
    if (approvedRouters.length === 0) {
      return {
        valid: false,
        errorCode: "SWAP_ROUTER_NOT_CONFIGURED",
        reason: "EVM_SWAP_APPROVED_ROUTERS is not configured on this deployment.",
        httpStatus: 503,
      };
    }
    if (!approvedRouters.includes(addrCheck.normalized)) {
      return {
        valid: false,
        errorCode: "UNAPPROVED_SWAP_ROUTER",
        reason:
          "Swap router is not in the server-side Base Sepolia router allowlist.",
        httpStatus: 403,
      };
    }

    const normalizedAllowed = new Set<string>();
    for (const merchant of allowedMerchants) {
      const m = merchant.trim();
      if (isAddress(m)) {
        normalizedAllowed.add(getAddress(m));
      } else {
        normalizedAllowed.add(m);
      }
    }
    if (!normalizedAllowed.has(addrCheck.normalized)) {
      return {
        valid: false,
        errorCode: "UNAPPROVED_SWAP_ROUTER",
        reason:
          "Swap router is not in the active mandate's approved_merchants allowlist.",
        httpStatus: 403,
      };
    }

    return {
      valid: true,
      normalizedDestination: addrCheck.normalized,
    };
  },

  async execute(
    _intent: PaymentIntent,
    quote: PaymentQuote,
  ): Promise<SettlementReceipt> {
    const swap = quote.swap;
    if (!swap) {
      throw new PaymentAdapterError(
        "MISSING_SWAP_QUOTE",
        400,
        "Verified swap quote payload is required for execution.",
      );
    }

    const privateKey = getEvmAgentPrivateKey();
    if (!privateKey) {
      throw new PaymentAdapterError(
        "RAIL_NOT_CONFIGURED",
        503,
        "EVM_AGENT_PRIVATE_KEY is not configured on this deployment.",
      );
    }

    const approvedRouters = getApprovedSwapRouters();
    const router = getAddress(swap.routerAddress);
    if (!approvedRouters.includes(router)) {
      throw new PaymentAdapterError(
        "UNAPPROVED_SWAP_ROUTER",
        403,
        `Swap router ${router} is not in the server-side Base Sepolia allowlist.`,
      );
    }

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    if (swap.expiresAt <= nowMs || swap.deadline <= nowSec) {
      throw new PaymentAdapterError(
        "SWAP_QUOTE_EXPIRED",
        403,
        "Swap quote or deadline expired before signing.",
      );
    }

    const account = privateKeyToAccount(privateKey);
    const tokenIn = getAddress(swap.tokenIn);
    const tokenOut = getAddress(swap.tokenOut);
    const amountIn = BigInt(swap.amountIn);
    const amountOutMin = BigInt(swap.amountOutMin);
    const transport = http(getBaseSepoliaRpcUrl());

    const publicClient = createPublicClient({
      chain: baseSepolia,
      transport,
    });
    const walletClient = createWalletClient({
      account,
      chain: baseSepolia,
      transport,
    });

    // Exact-amount ERC-20 allowance (never unlimited MaxUint256 approval).
    const currentAllowance = await publicClient.readContract({
      address: tokenIn,
      abi: ERC20_APPROVE_ABI,
      functionName: "allowance",
      args: [account.address, router],
    });

    if (currentAllowance < amountIn) {
      const approveTxHash = await walletClient.writeContract({
        address: tokenIn,
        abi: ERC20_APPROVE_ABI,
        functionName: "approve",
        args: [router, amountIn],
      });
      const approveReceipt = await publicClient.waitForTransactionReceipt({
        hash: approveTxHash,
      });
      if (approveReceipt.status !== "success") {
        throw new PaymentAdapterError(
          "SWAP_APPROVAL_REVERTED",
          502,
          `ERC-20 approve reverted on Base Sepolia (tx: ${approveTxHash}, status: ${approveReceipt.status}).`,
        );
      }
    }

    const exactInputCalldata = encodeFunctionData({
      abi: SWAP_ROUTER_02_ABI,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn,
          tokenOut,
          fee: swap.poolFee,
          recipient: account.address,
          amountIn,
          amountOutMinimum: amountOutMin,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });

    const txHash = await walletClient.writeContract({
      address: router,
      abi: SWAP_ROUTER_02_ABI,
      functionName: "multicall",
      args: [BigInt(swap.deadline), [exactInputCalldata]],
    });

    const swapReceipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
    });
    if (swapReceipt.status !== "success") {
      throw new PaymentAdapterError(
        "SWAP_REVERTED",
        502,
        `Swap transaction reverted on Base Sepolia (tx: ${txHash}, status: ${swapReceipt.status}).`,
      );
    }

    return {
      rail: "evm-swap-base-sepolia",
      network: BASE_SEPOLIA_CAIP2,
      asset: "USDC",
      destination: router,
      amountMinor: swap.amountIn,
      txHash,
      explorerUrl: `https://sepolia.basescan.org/tx/${txHash}`,
      fetchedAt: new Date().toISOString(),
      ...(quote.memo ? { memo: quote.memo } : {}),
      swap,
    };
  },
};
