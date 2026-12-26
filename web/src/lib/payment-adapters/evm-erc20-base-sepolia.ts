import "server-only";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isAddress,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  PaymentAdapterError,
  type DestinationVerification,
  type PaymentAdapter,
  type PaymentIntent,
  type PaymentQuote,
  type SettlementReceipt,
} from "./types";

const BASE_SEPOLIA_CAIP2 = "eip155:84532" as const;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const MAX_TRANSFER_MICRO_USDC = 999_999_999_999_999_999n;

const DEFAULT_BASE_SEPOLIA_RPC =
  process.env.EVM_BASE_SEPOLIA_RPC_URL?.trim() || "https://sepolia.base.org";
const DEFAULT_USDC_CONTRACT =
  process.env.EVM_BASE_SEPOLIA_USDC_ADDRESS?.trim() ||
  "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

const ERC20_TRANSFER_ABI = parseAbi([
  "function transfer(address to, uint256 value) returns (bool)",
]);

function getBaseSepoliaRpcUrl(): string {
  return (
    process.env.EVM_BASE_SEPOLIA_RPC_URL?.trim() || DEFAULT_BASE_SEPOLIA_RPC
  );
}

function getBaseSepoliaUsdcContract(): `0x${string}` {
  const configured =
    process.env.EVM_BASE_SEPOLIA_USDC_ADDRESS?.trim() || DEFAULT_USDC_CONTRACT;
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

export function validateEvmRecipientAddress(raw: string | undefined): {
  valid: boolean;
  normalized?: `0x${string}`;
  errorCode?: string;
  reason?: string;
} {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason: "recipientAddress is required.",
    };
  }
  if (trimmed.includes(":") || /^eip155:/i.test(trimmed)) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason:
        "recipientAddress must be a bare 0x-prefixed 42-character EVM address without any eip155:<chain-id>: prefix.",
    };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason: "recipientAddress must be a valid 0x-prefixed 40-hex EVM address.",
    };
  }
  if (trimmed.toLowerCase() === ZERO_ADDRESS) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason: "Zero address (0x0000...0000) is forbidden as a payment recipient.",
    };
  }
  if (!isAddress(trimmed)) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason: "recipientAddress failed EVM / EIP-55 checksum validation.",
    };
  }

  const hexBody = trimmed.slice(2);
  const hasLower = /[a-f]/.test(hexBody);
  const hasUpper = /[A-F]/.test(hexBody);
  const checksummed = getAddress(trimmed);
  if (hasLower && hasUpper && checksummed !== trimmed) {
    return {
      valid: false,
      errorCode: "INVALID_RECIPIENT_ADDRESS",
      reason: "recipientAddress has an invalid mixed-case EIP-55 checksum.",
    };
  }

  return {
    valid: true,
    normalized: checksummed,
  };
}

export const evmErc20BaseSepoliaAdapter: PaymentAdapter = {
  id: "evm-erc20-base-sepolia",
  capabilities: {
    id: "evm-erc20-base-sepolia",
    name: "Base Sepolia USDC (ERC-20)",
    description:
      "Policy-gated USDC ERC-20 transfer on Base Sepolia (eip155:84532) governed by Earmark's Neon firewall.",
    network: BASE_SEPOLIA_CAIP2,
    asset: "USDC",
    gasSponsored: false,
    supportsMemo: true,
    supportsToolCatalog: false,
    requiresAllowlist: true,
  },

  async quote(intent: PaymentIntent): Promise<PaymentQuote> {
    const addrCheck = validateEvmRecipientAddress(intent.recipientAddress);
    if (!addrCheck.valid || !addrCheck.normalized) {
      throw new PaymentAdapterError(
        addrCheck.errorCode || "INVALID_RECIPIENT_ADDRESS",
        400,
        addrCheck.reason,
      );
    }

    const amountRaw = intent.amountMicroUsdc?.trim() ?? "";
    if (!/^[1-9][0-9]{0,17}$/.test(amountRaw)) {
      throw new PaymentAdapterError(
        "INVALID_AMOUNT_MICRO_USDC",
        400,
        "amountMicroUsdc must be a positive integer string (6 decimals, e.g. '1000000' for 1.00 USDC).",
      );
    }
    const amountBig = BigInt(amountRaw);
    if (amountBig <= 0n || amountBig > MAX_TRANSFER_MICRO_USDC) {
      throw new PaymentAdapterError(
        "INVALID_AMOUNT_MICRO_USDC",
        400,
        "amountMicroUsdc out of supported range.",
      );
    }

    const memo = intent.memo?.trim();

    return {
      rail: "evm-erc20-base-sepolia",
      network: BASE_SEPOLIA_CAIP2,
      asset: "USDC",
      currency: "USDC",
      amountMinor: amountRaw,
      destination: addrCheck.normalized,
      description: memo || "Base Sepolia USDC transfer",
      ...(memo ? { memo: memo.slice(0, 256) } : {}),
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
        errorCode: addrCheck.errorCode || "INVALID_RECIPIENT_ADDRESS",
        ...(addrCheck.reason ? { reason: addrCheck.reason } : {}),
        httpStatus: 400,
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
        errorCode: "UNAPPROVED_MERCHANT",
        reason:
          "recipientAddress is not in the active mandate's approved_merchants allowlist.",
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
    const privateKey = getEvmAgentPrivateKey();
    if (!privateKey) {
      throw new PaymentAdapterError(
        "RAIL_NOT_CONFIGURED",
        503,
        "EVM_AGENT_PRIVATE_KEY is not configured on this deployment.",
      );
    }

    const account = privateKeyToAccount(privateKey);
    const rpcUrl = getBaseSepoliaRpcUrl();
    const usdcContract = getBaseSepoliaUsdcContract();
    const recipient = getAddress(quote.destination);
    const amount = BigInt(quote.amountMinor);

    const transport = http(rpcUrl);
    const walletClient = createWalletClient({
      account,
      chain: baseSepolia,
      transport,
    });
    const publicClient = createPublicClient({
      chain: baseSepolia,
      transport,
    });

    const txHash = await walletClient.writeContract({
      address: usdcContract,
      abi: ERC20_TRANSFER_ABI,
      functionName: "transfer",
      args: [recipient, amount],
    });

    const receipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
    });
    if (receipt.status !== "success") {
      throw new PaymentAdapterError(
        "ERC20_TRANSFER_REVERTED",
        502,
        `ERC-20 transfer reverted on Base Sepolia (tx: ${txHash}, status: ${receipt.status}).`,
      );
    }

    return {
      rail: "evm-erc20-base-sepolia",
      network: BASE_SEPOLIA_CAIP2,
      asset: "USDC",
      destination: recipient,
      amountMinor: quote.amountMinor,
      txHash,
      explorerUrl: `https://sepolia.basescan.org/tx/${txHash}`,
      fetchedAt: new Date().toISOString(),
      ...(quote.memo ? { memo: quote.memo } : {}),
    };
  },
};
