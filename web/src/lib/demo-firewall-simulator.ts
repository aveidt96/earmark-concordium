export type DemoRailId =
  | "x402-concordium"
  | "direct-transfer-concordium"
  | "evm-erc20-base-sepolia"
  | "evm-swap-base-sepolia";

export type DemoCurrency = "USDC" | "CCD";

export const DEMO_POLICY_VERSION = "sim-policy-v1";
export const DEMO_APPROVAL_TTL_MS = 15 * 60 * 1000;
export const DEMO_USDC_RECIPIENT =
  "0x000000000000000000000000000000000000dEaD";
export const DEMO_USDC_UNAPPROVED_RECIPIENT =
  "0x1111111111111111111111111111111111111111";
export const DEMO_CCD_RECIPIENT =
  "4N88F7PSsYCgw1NNUKFz1AVthSVeSgbrpfJQu9zhJkYC9wdMqU";
export const DEMO_CCD_UNAPPROVED_RECIPIENT =
  "3unapprovedDemoRecipientForPolicyBlockTest00000001";
export const DEMO_SWAP_ROUTER =
  "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4";
export const DEMO_SWAP_UNAPPROVED_ROUTER =
  "0x2222222222222222222222222222222222222222";
export const DEMO_BASE_SEPOLIA_USDC =
  "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
export const DEMO_BASE_SEPOLIA_WETH =
  "0x4200000000000000000000000000000000000006";
export const DEMO_MAX_SWAP_SLIPPAGE_BPS = 100;
export const DEMO_SWAP_QUOTE_TTL_MS = 120 * 1000;

const ZERO_EVM_ADDRESS = "0x0000000000000000000000000000000000000000";
const BARE_EVM_ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const BARE_CONCORDIUM_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{50}$/;

export interface DemoSwapQuote {
  quoteId: string;
  quoteToken: string;
  routerAddress: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  expectedAmountOut: string;
  amountOutMin: string;
  slippageBps: number;
  deadline: number;
  expiresAt: number;
  isSimulated: true;
}

export interface DemoSwapExecuteInput {
  quoteToken: string;
  routerAddress: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOutMin: string;
  slippageBps: number;
  deadline: number;
  expiresAt?: number;
}

export const DEMO_X402_TOOL_PRICES_MICRO: Record<string, string> = {
  "market-pulse": "50000",
  "contract-audit": "100000",
  "entity-kyb": "150000",
  "risk-simulation": "350000",
};

export interface DemoMandateItem {
  id: string;
  currency: DemoCurrency;
  capMinor: string;
  consumedMinor: string;
  availableMinor: string;
  perTransactionMinor: string;
  expiresAt: string;
  approvedMerchants: string[];
  createdAt: string;
  isSimulated: true;
  label: "SIM-DEMO";
}

export interface DemoApprovalItem {
  id: string;
  requestId: string;
  mandateId: string;
  rail: DemoRailId;
  currency: DemoCurrency;
  amountMinor: string;
  destination: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "EXECUTED";
  reason: string | null;
  decisionNote: string | null;
  expiresAt: string;
  decidedAt: string | null;
  txHash: string | null;
  createdAt: string;
  isSimulated: true;
  memo?: string;
}

export interface DemoReceiptItem {
  id: string;
  requestId: string;
  mandateId: string;
  rail: DemoRailId;
  currency: DemoCurrency;
  amountMinor: string;
  destination: string;
  createdAt: string;
  isSimulated: true;
  swap?: DemoSwapQuote;
}

export interface DemoExecuteResult {
  kind: "settled" | "pending" | "blocked";
  httpStatus: number;
  rail: DemoRailId;
  requestId: string;
  replayed: boolean;
  isSimulated: true;
  policyVersion: string;
  txHash?: string;
  amountMinor?: string;
  asset?: DemoCurrency;
  approvalId?: string;
  expiresAt?: string;
  error?: string;
  detail?: string;
  mandateCurrency?: string;
  railCurrency?: string;
  swap?: DemoSwapQuote;
}

export interface DemoFirewallState {
  mandates: DemoMandateItem[];
  approvals: DemoApprovalItem[];
  receipts: DemoReceiptItem[];
  idempotencyCache: Record<string, DemoExecuteResult>;
  seq: number;
}

export interface DemoExecuteInput {
  rail: DemoRailId;
  requestId: string;
  mandateId?: string | null;
  toolId?: string;
  recipientAddress?: string;
  amountMinor?: string;
  memo?: string;
  requireApproval?: boolean;
  swap?: DemoSwapExecuteInput;
}

export interface DemoMandateRotateInput {
  currency: DemoCurrency;
  capMinor: string;
  perTransactionMinor: string;
  approvedMerchants?: string[];
  ttlDays?: number;
}

export type DemoMandateRotateOutcome =
  | { state: DemoFirewallState; ok: true; mandate: DemoMandateItem }
  | { state: DemoFirewallState; ok: false; error: string; detail: string };

export type DemoApprovalDecisionOutcome =
  | {
      state: DemoFirewallState;
      ok: true;
      httpStatus: 200;
      approval: DemoApprovalItem;
      txHash?: string;
    }
  | {
      state: DemoFirewallState;
      ok: false;
      httpStatus: 403 | 404 | 409 | 410;
      error: string;
      detail: string;
      approval?: DemoApprovalItem;
    };

function railCurrency(rail: DemoRailId): DemoCurrency {
  return rail === "evm-erc20-base-sepolia" || rail === "evm-swap-base-sepolia"
    ? "USDC"
    : "CCD";
}

export function createDemoSwapQuote(
  input: {
    routerAddress?: string;
    tokenIn?: string;
    tokenOut?: string;
    amountIn: string;
    slippageBps?: number;
    ttlMs?: number;
  },
  nowMs: number = Date.now(),
):
  | { ok: true; quote: DemoSwapQuote }
  | { ok: false; httpStatus: 400 | 403; error: string; detail: string } {
  const routerAddress = (input.routerAddress ?? DEMO_SWAP_ROUTER).trim();
  const tokenIn = (input.tokenIn ?? DEMO_BASE_SEPOLIA_USDC).trim();
  const tokenOut = (input.tokenOut ?? DEMO_BASE_SEPOLIA_WETH).trim();
  const slippageBps = input.slippageBps ?? 50;

  if (
    !BARE_EVM_ADDRESS_REGEX.test(routerAddress) ||
    routerAddress.toLowerCase() === ZERO_EVM_ADDRESS
  ) {
    return {
      ok: false,
      httpStatus: 400,
      error: "INVALID_SWAP_ROUTER",
      detail: "routerAddress must be a bare non-zero 0x EVM address.",
    };
  }
  if (routerAddress.toLowerCase() !== DEMO_SWAP_ROUTER.toLowerCase()) {
    return {
      ok: false,
      httpStatus: 403,
      error: "UNAPPROVED_SWAP_ROUTER",
      detail: `Simulated swap router ${routerAddress} is not allowlisted (allowed: ${DEMO_SWAP_ROUTER}).`,
    };
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 1) {
    return {
      ok: false,
      httpStatus: 400,
      error: "INVALID_SLIPPAGE_BPS",
      detail: "slippageBps must be a positive integer.",
    };
  }
  if (slippageBps > DEMO_MAX_SWAP_SLIPPAGE_BPS) {
    return {
      ok: false,
      httpStatus: 403,
      error: "SLIPPAGE_EXCEEDED",
      detail: `Simulated slippage (${slippageBps} bps) exceeds demo ceiling (${DEMO_MAX_SWAP_SLIPPAGE_BPS} bps).`,
    };
  }
  if (!/^[1-9]\d{0,17}$/.test(input.amountIn)) {
    return {
      ok: false,
      httpStatus: 400,
      error: "INVALID_AMOUNT_IN",
      detail: "amountIn must be a positive integer in microUSDC.",
    };
  }

  // Deterministic simulated rate: ~0.00033 WETH per 1.00 USDC (purely for browser demo).
  const amountInBig = BigInt(input.amountIn);
  const expectedAmountOut = amountInBig * 330_000_000n;
  const amountOutMin =
    (expectedAmountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const quoteId = `sim_qid_${nowMs.toString(36)}`;
  const ttlMs = input.ttlMs ?? DEMO_SWAP_QUOTE_TTL_MS;
  const expiresAt = nowMs + ttlMs;
  const deadline = Math.floor(expiresAt / 1000) + 180;

  return {
    ok: true,
    quote: {
      quoteId,
      quoteToken: `sim_quote_${nowMs.toString(36)}_${amountInBig.toString(36)}`,
      routerAddress,
      tokenIn,
      tokenOut,
      amountIn: input.amountIn,
      expectedAmountOut: expectedAmountOut.toString(),
      amountOutMin: amountOutMin.toString(),
      slippageBps,
      deadline,
      expiresAt,
      isSimulated: true,
    },
  };
}

function expirePendingApprovals(
  approvals: DemoApprovalItem[],
  nowMs: number,
): DemoApprovalItem[] {
  const nowIso = new Date(nowMs).toISOString();
  let changed = false;
  const next = approvals.map((item) => {
    if (item.status === "PENDING" && Date.parse(item.expiresAt) <= nowMs) {
      changed = true;
      return {
        ...item,
        status: "EXPIRED" as const,
        decidedAt: item.decidedAt ?? nowIso,
      };
    }
    return item;
  });
  return changed ? next : approvals;
}

function makeSimulatedTxId(seq: number, requestId: string): string {
  const suffix =
    requestId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase() || "demo";
  return `sim_tx_${String(seq).padStart(4, "0")}_${suffix}`;
}

function makeSimulatedApprovalId(seq: number): string {
  return `sim_apr_${String(seq).padStart(4, "0")}`;
}

export function createDemoFirewallState(
  nowMs: number = Date.now(),
): DemoFirewallState {
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();

  return {
    mandates: [
      {
        id: "sim-demo-usdc",
        currency: "USDC",
        capMinor: "10000000",
        consumedMinor: "0",
        availableMinor: "10000000",
        perTransactionMinor: "10000000",
        expiresAt,
        approvedMerchants: [DEMO_USDC_RECIPIENT, DEMO_SWAP_ROUTER],
        createdAt,
        isSimulated: true,
        label: "SIM-DEMO",
      },
      {
        id: "sim-demo-ccd",
        currency: "CCD",
        capMinor: "2500000",
        consumedMinor: "0",
        availableMinor: "2500000",
        perTransactionMinor: "2500000",
        expiresAt,
        approvedMerchants: [
          DEMO_CCD_RECIPIENT,
          "market-pulse",
          "contract-audit",
          "entity-kyb",
          "risk-simulation",
        ],
        createdAt,
        isSimulated: true,
        label: "SIM-DEMO",
      },
    ],
    approvals: [],
    receipts: [],
    idempotencyCache: {},
    seq: 0,
  };
}

export function simulateDemoMandateCreateOrRotate(
  state: DemoFirewallState,
  input: DemoMandateRotateInput,
  nowMs: number = Date.now(),
): DemoMandateRotateOutcome {
  if (!/^[1-9]\d{0,17}$/.test(input.capMinor)) {
    return {
      state,
      ok: false,
      error: "INVALID_CAP",
      detail: "Cap must be a positive integer minor-unit string.",
    };
  }
  if (!/^[1-9]\d{0,17}$/.test(input.perTransactionMinor)) {
    return {
      state,
      ok: false,
      error: "INVALID_PER_TX_CAP",
      detail: "Per-transaction limit must be a positive integer.",
    };
  }
  const capBig = BigInt(input.capMinor);
  const perTxBig = BigInt(input.perTransactionMinor);
  if (perTxBig > capBig) {
    return {
      state,
      ok: false,
      error: "PER_TX_EXCEEDS_CAP",
      detail: "Per-transaction limit cannot exceed total mandate cap.",
    };
  }

  let normalizedMerchants: string[];
  if (input.currency === "USDC") {
    const rawList = (input.approvedMerchants ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawList.length === 0) {
      normalizedMerchants = [DEMO_USDC_RECIPIENT];
    } else {
      for (const addr of rawList) {
        if (
          addr.toLowerCase().startsWith("eip155:") ||
          !BARE_EVM_ADDRESS_REGEX.test(addr) ||
          addr.toLowerCase() === ZERO_EVM_ADDRESS
        ) {
          return {
            state,
            ok: false,
            error: "INVALID_APPROVED_MERCHANT",
            detail: `Invalid demo USDC recipient '${addr}'. Must be a bare non-zero 0x address.`,
          };
        }
      }
      normalizedMerchants = Array.from(new Set(rawList));
    }
  } else {
    const rawList = (input.approvedMerchants ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    normalizedMerchants =
      rawList.length > 0
        ? Array.from(new Set(rawList))
        : [
            DEMO_CCD_RECIPIENT,
            "market-pulse",
            "contract-audit",
            "entity-kyb",
            "risk-simulation",
          ];
  }

  const nextSeq = state.seq + 1;
  const ttlDays = Math.max(1, Math.min(365, input.ttlDays ?? 30));
  const newMandate: DemoMandateItem = {
    id: `sim-demo-${input.currency.toLowerCase()}-${nextSeq}`,
    currency: input.currency,
    capMinor: input.capMinor,
    consumedMinor: "0",
    availableMinor: input.capMinor,
    perTransactionMinor: input.perTransactionMinor,
    expiresAt: new Date(nowMs + ttlDays * 24 * 60 * 60 * 1000).toISOString(),
    approvedMerchants: normalizedMerchants,
    createdAt: new Date(nowMs).toISOString(),
    isSimulated: true,
    label: "SIM-DEMO",
  };

  const otherMandates = state.mandates.filter(
    (m) => m.currency !== input.currency,
  );
  const nextMandates =
    input.currency === "USDC"
      ? [newMandate, ...otherMandates]
      : [...otherMandates, newMandate];

  return {
    state: {
      ...state,
      mandates: nextMandates,
      seq: nextSeq,
    },
    ok: true,
    mandate: newMandate,
  };
}

export function simulateDemoExecute(
  state: DemoFirewallState,
  input: DemoExecuteInput,
  nowMs: number = Date.now(),
): { state: DemoFirewallState; result: DemoExecuteResult } {
  const approvals = expirePendingApprovals(state.approvals, nowMs);
  const currentState: DemoFirewallState =
    approvals === state.approvals ? state : { ...state, approvals };

  const requestId = input.requestId.trim();
  if (!requestId) {
    return {
      state: currentState,
      result: {
        kind: "blocked",
        httpStatus: 400,
        rail: input.rail,
        requestId: "",
        replayed: false,
        isSimulated: true,
        policyVersion: DEMO_POLICY_VERSION,
        error: "REQUEST_ID_REQUIRED",
        detail: "Idempotency requestId is required.",
      },
    };
  }

  // 1. Idempotency replay guard
  const cached = currentState.idempotencyCache[requestId];
  if (cached) {
    return {
      state: currentState,
      result: {
        ...cached,
        replayed: true,
      },
    };
  }

  // Resolve mandate
  const mandate = input.mandateId
    ? currentState.mandates.find((m) => m.id === input.mandateId)
    : (currentState.mandates.find((m) => m.currency === "CCD") ??
      currentState.mandates[0]);

  if (!mandate) {
    return {
      state: currentState,
      result: {
        kind: "blocked",
        httpStatus: 404,
        rail: input.rail,
        requestId,
        replayed: false,
        isSimulated: true,
        policyVersion: DEMO_POLICY_VERSION,
        error: "MANDATE_NOT_FOUND",
        detail: "Selected demo mandate does not exist.",
      },
    };
  }

  // 2. Cross-rail currency isolation
  const targetCurrency = railCurrency(input.rail);
  if (mandate.currency !== targetCurrency) {
    return {
      state: currentState,
      result: {
        kind: "blocked",
        httpStatus: 403,
        rail: input.rail,
        requestId,
        replayed: false,
        isSimulated: true,
        policyVersion: DEMO_POLICY_VERSION,
        error: "CURRENCY_MISMATCH",
        detail: `Simulated firewall blocked pre-sign: ${mandate.currency} mandate cannot pay on ${targetCurrency} rail (${input.rail}).`,
        mandateCurrency: mandate.currency,
        railCurrency: targetCurrency,
      },
    };
  }

  // 3. Address sanitization & recipient allowlist
  let destination = "";
  let amountMinor = "";

  if (input.rail === "x402-concordium") {
    const tool = (input.toolId ?? "market-pulse").trim();
    const price = DEMO_X402_TOOL_PRICES_MICRO[tool];
    if (!price || !mandate.approvedMerchants.includes(tool)) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "UNAPPROVED_MERCHANT",
          detail: `Tool '${tool}' is not in the simulated demo allowlist.`,
        },
      };
    }
    destination = tool;
    amountMinor = price;
  } else if (input.rail === "direct-transfer-concordium") {
    const recipient = (input.recipientAddress ?? "").trim();
    if (
      recipient.toLowerCase().startsWith("ccd:") ||
      !BARE_CONCORDIUM_ADDRESS_REGEX.test(recipient)
    ) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_RECIPIENT_ADDRESS",
          detail:
            "Recipient must be a bare 50-character Base58 Concordium address (no ccd: prefix).",
        },
      };
    }
    if (!input.amountMinor || !/^[1-9]\d{0,17}$/.test(input.amountMinor)) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_AMOUNT",
          detail: "Amount must be a positive integer in microCCD.",
        },
      };
    }
    if (!mandate.approvedMerchants.includes(recipient)) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "UNAPPROVED_MERCHANT",
          detail: `Recipient ${recipient} is not allowlisted on simulated CCD mandate.`,
        },
      };
    }
    destination = recipient;
    amountMinor = input.amountMinor;
  } else if (input.rail === "evm-swap-base-sepolia") {
    const swap = input.swap;
    if (!swap || !swap.quoteToken?.trim()) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "MISSING_SWAP_QUOTE",
          detail: "Simulated swap requires a signed demo quoteToken and swap parameters.",
        },
      };
    }
    const router = swap.routerAddress.trim();
    if (
      router.toLowerCase().startsWith("eip155:") ||
      !BARE_EVM_ADDRESS_REGEX.test(router) ||
      router.toLowerCase() === ZERO_EVM_ADDRESS
    ) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_SWAP_ROUTER",
          detail: "Swap router must be a bare non-zero 0x EVM address.",
        },
      };
    }
    if (!Number.isInteger(swap.slippageBps) || swap.slippageBps < 1) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_SLIPPAGE_BPS",
          detail: "slippageBps must be a positive integer.",
        },
      };
    }
    if (swap.slippageBps > DEMO_MAX_SWAP_SLIPPAGE_BPS) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "SLIPPAGE_EXCEEDED",
          detail: `Simulated slippage (${swap.slippageBps} bps) exceeds demo ceiling (${DEMO_MAX_SWAP_SLIPPAGE_BPS} bps).`,
        },
      };
    }
    const routerAllowlisted =
      router.toLowerCase() === DEMO_SWAP_ROUTER.toLowerCase() &&
      mandate.approvedMerchants.some(
        (allowed) => allowed.toLowerCase() === router.toLowerCase(),
      );
    if (!routerAllowlisted) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "UNAPPROVED_SWAP_ROUTER",
          detail: `Simulated swap router ${router} is not in the allowlist.`,
        },
      };
    }
    if (!swap.quoteToken.startsWith("sim_quote_")) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_SWAP_QUOTE",
          detail: "Simulated swap quoteToken failed verification.",
        },
      };
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (
      (swap.expiresAt !== undefined && swap.expiresAt <= nowMs) ||
      swap.deadline <= nowSec
    ) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "SWAP_QUOTE_EXPIRED",
          detail: "Simulated swap quote or deadline expired before execution.",
        },
      };
    }
    if (!/^[1-9]\d{0,17}$/.test(swap.amountIn)) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_AMOUNT_IN",
          detail: "amountIn must be a positive integer in microUSDC.",
        },
      };
    }
    destination = router;
    amountMinor = swap.amountIn;
  } else {
    const recipient = (input.recipientAddress ?? "").trim();
    if (
      recipient.toLowerCase().startsWith("eip155:") ||
      !BARE_EVM_ADDRESS_REGEX.test(recipient) ||
      recipient.toLowerCase() === ZERO_EVM_ADDRESS
    ) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_RECIPIENT_ADDRESS",
          detail:
            "Recipient must be a bare non-zero 0x EVM address (no eip155: prefix).",
        },
      };
    }
    if (!input.amountMinor || !/^[1-9]\d{0,17}$/.test(input.amountMinor)) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 400,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "INVALID_AMOUNT",
          detail: "Amount must be a positive integer in microUSDC.",
        },
      };
    }
    const allowlisted = mandate.approvedMerchants.some(
      (allowed) => allowed.toLowerCase() === recipient.toLowerCase(),
    );
    if (!allowlisted) {
      return {
        state: currentState,
        result: {
          kind: "blocked",
          httpStatus: 403,
          rail: input.rail,
          requestId,
          replayed: false,
          isSimulated: true,
          policyVersion: DEMO_POLICY_VERSION,
          error: "UNAPPROVED_MERCHANT",
          detail: `Recipient ${recipient} is not on the simulated USDC allowlist (allowed: ${mandate.approvedMerchants.join(", ")}).`,
        },
      };
    }
    destination = recipient;
    amountMinor = input.amountMinor;
  }

  // 4. Remaining cap & per-transaction check
  const amountBig = BigInt(amountMinor);
  const availableBig = BigInt(mandate.availableMinor);
  const perTxBig = BigInt(mandate.perTransactionMinor);
  if (amountBig > perTxBig || amountBig > availableBig) {
    return {
      state: currentState,
      result: {
        kind: "blocked",
        httpStatus: 403,
        rail: input.rail,
        requestId,
        replayed: false,
        isSimulated: true,
        policyVersion: DEMO_POLICY_VERSION,
        error: "CAP_EXCEEDED",
        detail: `Requested ${amountMinor} exceeds simulated ${mandate.currency} mandate remaining allowance (${mandate.availableMinor}).`,
      },
    };
  }

  const nextSeq = currentState.seq + 1;
  const nowIso = new Date(nowMs).toISOString();

  // 5. Step-Up HITL gate (EU AI Act Art. 14) — NO balance deduction yet
  if (input.requireApproval === true) {
    const approvalId = makeSimulatedApprovalId(nextSeq);
    const expiresAt = new Date(nowMs + DEMO_APPROVAL_TTL_MS).toISOString();
    const newApproval: DemoApprovalItem = {
      id: approvalId,
      requestId,
      mandateId: mandate.id,
      rail: input.rail,
      currency: targetCurrency,
      amountMinor,
      destination,
      status: "PENDING",
      reason: "EXPLICIT_STEP_UP_REQUESTED",
      decisionNote: null,
      expiresAt,
      decidedAt: null,
      txHash: null,
      createdAt: nowIso,
      isSimulated: true,
      ...(input.memo?.trim() ? { memo: input.memo.trim() } : {}),
    };
    const result: DemoExecuteResult = {
      kind: "pending",
      httpStatus: 202,
      rail: input.rail,
      requestId,
      replayed: false,
      isSimulated: true,
      policyVersion: DEMO_POLICY_VERSION,
      approvalId,
      expiresAt,
      amountMinor,
      asset: targetCurrency,
    };
    return {
      state: {
        ...currentState,
        approvals: [newApproval, ...currentState.approvals],
        idempotencyCache: {
          ...currentState.idempotencyCache,
          [requestId]: result,
        },
        seq: nextSeq,
      },
      result,
    };
  }

  // 6. Direct simulated settlement
  const simTxId = makeSimulatedTxId(nextSeq, requestId);
  const nextConsumed = (BigInt(mandate.consumedMinor) + amountBig).toString();
  const nextAvailable = (availableBig - amountBig).toString();
  const nextMandates = currentState.mandates.map((m) =>
    m.id === mandate.id
      ? { ...m, consumedMinor: nextConsumed, availableMinor: nextAvailable }
      : m,
  );
  const swapRecord: DemoSwapQuote | undefined =
    input.rail === "evm-swap-base-sepolia" && input.swap
      ? {
          quoteId: `sim_qid_${nextSeq}`,
          quoteToken: input.swap.quoteToken,
          routerAddress: destination,
          tokenIn: input.swap.tokenIn,
          tokenOut: input.swap.tokenOut,
          amountIn: input.swap.amountIn,
          expectedAmountOut: input.swap.amountOutMin,
          amountOutMin: input.swap.amountOutMin,
          slippageBps: input.swap.slippageBps,
          deadline: input.swap.deadline,
          expiresAt: input.swap.expiresAt ?? nowMs + DEMO_SWAP_QUOTE_TTL_MS,
          isSimulated: true,
        }
      : undefined;
  const newReceipt: DemoReceiptItem = {
    id: simTxId,
    requestId,
    mandateId: mandate.id,
    rail: input.rail,
    currency: targetCurrency,
    amountMinor,
    destination,
    createdAt: nowIso,
    isSimulated: true,
    ...(swapRecord ? { swap: swapRecord } : {}),
  };
  const result: DemoExecuteResult = {
    kind: "settled",
    httpStatus: 200,
    rail: input.rail,
    requestId,
    replayed: false,
    isSimulated: true,
    policyVersion: DEMO_POLICY_VERSION,
    txHash: simTxId,
    amountMinor,
    asset: targetCurrency,
    ...(swapRecord ? { swap: swapRecord } : {}),
  };

  return {
    state: {
      ...currentState,
      mandates: nextMandates,
      receipts: [newReceipt, ...currentState.receipts],
      idempotencyCache: {
        ...currentState.idempotencyCache,
        [requestId]: result,
      },
      seq: nextSeq,
    },
    result,
  };
}

export function simulateDemoApprove(
  state: DemoFirewallState,
  approvalId: string,
  nowMs: number = Date.now(),
  note = "Approved by operator in simulated demo.",
): DemoApprovalDecisionOutcome {
  const target = state.approvals.find((a) => a.id === approvalId);
  if (!target) {
    return {
      state,
      ok: false,
      httpStatus: 404,
      error: "APPROVAL_NOT_FOUND",
      detail: `Simulated approval '${approvalId}' was not found.`,
    };
  }

  if (target.status !== "PENDING") {
    return {
      state,
      ok: false,
      httpStatus: 409,
      error: "APPROVAL_ALREADY_DECIDED",
      detail: `Approval is already ${target.status} and cannot be approved again.`,
      approval: target,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  if (Date.parse(target.expiresAt) <= nowMs) {
    const expiredItem: DemoApprovalItem = {
      ...target,
      status: "EXPIRED",
      decidedAt: nowIso,
    };
    return {
      state: {
        ...state,
        approvals: state.approvals.map((a) =>
          a.id === approvalId ? expiredItem : a,
        ),
      },
      ok: false,
      httpStatus: 410,
      error: "APPROVAL_EXPIRED",
      detail: "Simulated step-up approval expired before operator approval.",
      approval: expiredItem,
    };
  }

  const mandate = state.mandates.find((m) => m.id === target.mandateId);
  if (!mandate) {
    return {
      state,
      ok: false,
      httpStatus: 404,
      error: "MANDATE_NOT_FOUND",
      detail: "Bound simulated mandate no longer exists.",
      approval: target,
    };
  }

  const amountBig = BigInt(target.amountMinor);
  const availableBig = BigInt(mandate.availableMinor);
  if (amountBig > availableBig) {
    return {
      state,
      ok: false,
      httpStatus: 403,
      error: "CAP_EXCEEDED",
      detail: `Insufficient simulated ${mandate.currency} allowance remaining (${mandate.availableMinor}) to execute approval.`,
      approval: target,
    };
  }

  const nextSeq = state.seq + 1;
  const simTxId = makeSimulatedTxId(nextSeq, target.requestId);
  const nextConsumed = (BigInt(mandate.consumedMinor) + amountBig).toString();
  const nextAvailable = (availableBig - amountBig).toString();

  const executedApproval: DemoApprovalItem = {
    ...target,
    status: "EXECUTED",
    decisionNote: note,
    decidedAt: nowIso,
    txHash: simTxId,
  };
  const receipt: DemoReceiptItem = {
    id: simTxId,
    requestId: target.requestId,
    mandateId: mandate.id,
    rail: target.rail,
    currency: target.currency,
    amountMinor: target.amountMinor,
    destination: target.destination,
    createdAt: nowIso,
    isSimulated: true,
  };
  const settledCacheEntry: DemoExecuteResult = {
    kind: "settled",
    httpStatus: 200,
    rail: target.rail,
    requestId: target.requestId,
    replayed: false,
    isSimulated: true,
    policyVersion: DEMO_POLICY_VERSION,
    txHash: simTxId,
    amountMinor: target.amountMinor,
    asset: target.currency,
  };

  return {
    state: {
      ...state,
      mandates: state.mandates.map((m) =>
        m.id === mandate.id
          ? { ...m, consumedMinor: nextConsumed, availableMinor: nextAvailable }
          : m,
      ),
      approvals: state.approvals.map((a) =>
        a.id === approvalId ? executedApproval : a,
      ),
      receipts: [receipt, ...state.receipts],
      idempotencyCache: {
        ...state.idempotencyCache,
        [target.requestId]: settledCacheEntry,
      },
      seq: nextSeq,
    },
    ok: true,
    httpStatus: 200,
    approval: executedApproval,
    txHash: simTxId,
  };
}

export function simulateDemoReject(
  state: DemoFirewallState,
  approvalId: string,
  nowMs: number = Date.now(),
  note = "Rejected by operator in simulated demo.",
): DemoApprovalDecisionOutcome {
  const target = state.approvals.find((a) => a.id === approvalId);
  if (!target) {
    return {
      state,
      ok: false,
      httpStatus: 404,
      error: "APPROVAL_NOT_FOUND",
      detail: `Simulated approval '${approvalId}' was not found.`,
    };
  }

  if (target.status !== "PENDING") {
    return {
      state,
      ok: false,
      httpStatus: 409,
      error: "APPROVAL_ALREADY_DECIDED",
      detail: `Approval is already ${target.status} and cannot be rejected.`,
      approval: target,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  if (Date.parse(target.expiresAt) <= nowMs) {
    const expiredItem: DemoApprovalItem = {
      ...target,
      status: "EXPIRED",
      decidedAt: nowIso,
    };
    return {
      state: {
        ...state,
        approvals: state.approvals.map((a) =>
          a.id === approvalId ? expiredItem : a,
        ),
      },
      ok: false,
      httpStatus: 410,
      error: "APPROVAL_EXPIRED",
      detail: "Simulated step-up approval already expired.",
      approval: expiredItem,
    };
  }

  const rejectedApproval: DemoApprovalItem = {
    ...target,
    status: "REJECTED",
    decisionNote: note,
    decidedAt: nowIso,
  };

  return {
    state: {
      ...state,
      approvals: state.approvals.map((a) =>
        a.id === approvalId ? rejectedApproval : a,
      ),
    },
    ok: true,
    httpStatus: 200,
    approval: rejectedApproval,
  };
}
