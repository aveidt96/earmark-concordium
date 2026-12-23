"use client";

import { useCallback, useEffect, useState } from "react";
import {
  createDemoFirewallState,
  DEMO_CCD_RECIPIENT,
  DEMO_CCD_UNAPPROVED_RECIPIENT,
  DEMO_USDC_RECIPIENT,
  DEMO_USDC_UNAPPROVED_RECIPIENT,
  simulateDemoApprove,
  simulateDemoExecute,
  simulateDemoMandateCreateOrRotate,
  simulateDemoReject,
  type DemoFirewallState,
} from "../lib/demo-firewall-simulator";

type RailId =
  | "x402-concordium"
  | "direct-transfer-concordium"
  | "evm-erc20-base-sepolia";

interface RailCapability {
  id: RailId;
  name: string;
  description: string;
  network: string;
  asset: string;
  gasSponsored: boolean;
  supportsMemo: boolean;
  supportsToolCatalog: boolean;
  requiresAllowlist: boolean;
  configured?: boolean;
  agentAddress?: string | null;
  agentExplorerUrl?: string | null;
}

const V201_PROOF_TX_HASH =
  "0xe43a0a65bab40008a23177e6a0f32fd85084ae84cb6f9fb360684cd09da3d6ad";
const V201_PROOF_TX_URL = `https://sepolia.basescan.org/tx/${V201_PROOF_TX_HASH}`;
const V201_PROOF_TX_LABEL = "0xe43a...3d6ad";

interface ApprovalItem {
  id: string;
  requestId: string;
  mandateId: string;
  rail: string;
  currency: string;
  amountMinor: string;
  destination: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "EXECUTED";
  reason: string | null;
  decisionNote: string | null;
  expiresAt: string;
  decidedAt: string | null;
  txHash: string | null;
  createdAt: string;
  isSimulated?: boolean;
}

interface McpToolSummary {
  name: string;
  description: string;
}

interface McpManifest {
  name: string;
  version: string;
  protocolVersion: string;
  endpoint: string;
  transport?: string;
  auth?: {
    methods?: string[];
    discoveryRequiresAuth?: boolean;
    unauthenticatedTools?: string[];
  };
  tools: McpToolSummary[];
}

interface ExecuteFeedback {
  kind: "settled" | "pending" | "blocked";
  httpStatus: number;
  rail: string;
  requestId: string;
  idempotentReplay?: boolean;
  isSimulated?: boolean;
  txHash?: string;
  explorerUrl?: string;
  amountMinor?: string;
  asset?: string;
  approvalId?: string;
  expiresAt?: string;
  error?: string;
  detail?: string;
  mandateCurrency?: string;
  railCurrency?: string;
  policyVersion?: string;
}

const X402_TOOL_OPTIONS = [
  { id: "market-pulse", label: "market-pulse · 0.05 CCD (DeFiLlama)" },
  { id: "contract-audit", label: "contract-audit · 0.10 CCD (Base RPC)" },
  { id: "entity-kyb", label: "entity-kyb · 0.15 CCD (Concordium Proxy)" },
  { id: "risk-simulation", label: "risk-simulation · 0.35 CCD (Stress Test)" },
] as const;

function generateIntentKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function shortValue(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function formatMinorWithAsset(amountMinor: string, currency: string): string {
  if (!/^\d+$/.test(amountMinor)) return `${amountMinor} ${currency}`;
  const big = BigInt(amountMinor);
  const whole = big / 1_000_000n;
  const frac = (big % 1_000_000n).toString().padStart(6, "0").slice(0, 4);
  return `${whole.toString()}.${frac} ${currency}`;
}

function buildApprovalExplorerUrl(rail: string, txHash: string): string {
  if (rail === "evm-erc20-base-sepolia") {
    return `https://sepolia.basescan.org/tx/${txHash}`;
  }
  return `https://ccdexplorer.io/testnet/transaction/${txHash}`;
}

function isSimulatedTxId(txHash?: string | null): boolean {
  return Boolean(txHash && txHash.startsWith("sim_tx_"));
}

function approvalBadgeColors(status: ApprovalItem["status"]): {
  bg: string;
  color: string;
  border: string;
} {
  switch (status) {
    case "PENDING":
      return { bg: "#fff9ec", color: "#7a4e0c", border: "#e6c68a" };
    case "EXECUTED":
      return { bg: "#ddf3ea", color: "#0b6b4f", border: "#a8dfc8" };
    case "REJECTED":
      return { bg: "#ffebe9", color: "#b3261e", border: "#f5b5b0" };
    case "APPROVED":
      return { bg: "#edf4ff", color: "#1d4ed8", border: "#bfdbfe" };
    default:
      return { bg: "#f3f4f1", color: "#5b6470", border: "#d5d8d0" };
  }
}

interface MandateItem {
  id: string;
  currency: string;
  capMinor: string;
  consumedMinor: string;
  availableMinor: string;
  perTransactionMinor: string;
  expiresAt: string;
  approvedMerchants: string[];
  createdAt: string;
  isSimulated?: boolean;
  label?: string;
}

function parseDecimalToMicroUnits(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(trimmed)) return null;
  const [wholePart = "", fracPart = ""] = trimmed.split(".");
  const whole = wholePart ? BigInt(wholePart) : 0n;
  const frac = BigInt(fracPart.padEnd(6, "0"));
  const micro = whole * 1_000_000n + frac;
  return micro > 0n ? micro : null;
}

function formatMicroGrouped(micro: bigint): string {
  return micro.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function currencyForRail(rail: RailId): "CCD" | "USDC" {
  return rail === "evm-erc20-base-sepolia" ? "USDC" : "CCD";
}

function formatAllowanceCompact(amountMinor: string, currency: string): string {
  if (!/^\d+$/.test(amountMinor)) return `${amountMinor} ${currency}`;
  const big = BigInt(amountMinor);
  const whole = big / 1_000_000n;
  const frac = (big % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  const wholeFormatted = whole
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${wholeFormatted}.${frac} ${currency}`;
}

export function V2OperatorControlCenter({
  authenticated,
  isJudgeSandbox,
  onPaymentSettled,
  onRequestConnect,
}: {
  authenticated: boolean;
  isJudgeSandbox: boolean;
  onPaymentSettled?: () => void;
  onRequestConnect?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"rails" | "approvals" | "mcp">(
    "rails",
  );

  // Isolated in-memory Interactive Demo Mode (never persisted to localStorage)
  const [demoMode, setDemoMode] = useState(false);
  const [demoState, setDemoState] = useState<DemoFirewallState>(() =>
    createDemoFirewallState(),
  );
  const [demoSelectedMandateId, setDemoSelectedMandateId] =
    useState<string>("sim-demo-usdc");

  // Tab 1: Multi-Currency Mandates + Rails & Unified Pay
  const [mandates, setMandates] = useState<MandateItem[]>([]);
  const [mandatesLoading, setMandatesLoading] = useState(false);
  const [selectedMandateId, setSelectedMandateId] = useState<string | null>(
    null,
  );
  const [allowMismatch, setAllowMismatch] = useState(false);
  const [usdcFormOpen, setUsdcFormOpen] = useState(false);
  const [usdcCapInput, setUsdcCapInput] = useState("50");
  const [usdcPerTxInput, setUsdcPerTxInput] = useState("10");
  const [usdcRecipientsInput, setUsdcRecipientsInput] = useState("");
  const [usdcFormBusy, setUsdcFormBusy] = useState(false);
  const [usdcFormFeedback, setUsdcFormFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const [rails, setRails] = useState<RailCapability[]>([]);
  const [railsLoading, setRailsLoading] = useState(true);
  const [selectedRail, setSelectedRail] = useState<RailId>("x402-concordium");
  const [toolId, setToolId] = useState<string>("market-pulse");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [amountCcdInput, setAmountCcdInput] = useState("0.01");
  const [amountUsdcInput, setAmountUsdcInput] = useState("0.10");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  const [requireApproval, setRequireApproval] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    generateIntentKey(),
  );
  const [execBusy, setExecBusy] = useState(false);
  const [execFeedback, setExecFeedback] = useState<ExecuteFeedback | null>(
    null,
  );

  // Tab 2: Step-Up Approvals Queue
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [approvalsLoading, setApprovalsLoading] = useState(false);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [rowFeedback, setRowFeedback] = useState<
    Record<string, { tone: "ok" | "error"; text: string }>
  >({});

  // Tab 3: MCP Manifest, Quickstart Snippets & Scoped 24h Token (React memory only)
  const [mcpManifest, setMcpManifest] = useState<McpManifest | null>(null);
  const [mcpLoading, setMcpLoading] = useState(true);
  const [origin, setOrigin] = useState("https://earmark-concordium.vercel.app");
  const [mcpSnippetTab, setMcpSnippetTab] = useState<
    "claude" | "cursor" | "curl"
  >("claude");
  const [mcpTokenData, setMcpTokenData] = useState<{
    token: string;
    expiresAt: string;
    readOnlySandbox: boolean;
  } | null>(null);
  const [mcpTokenVisible, setMcpTokenVisible] = useState(false);
  const [mcpTokenBusy, setMcpTokenBusy] = useState(false);
  const [mcpTokenError, setMcpTokenError] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);

  const refreshMandates = useCallback(
    async (preferMandateId?: string) => {
      if (demoMode) return;
      if (!authenticated) {
        setMandates([]);
        setSelectedMandateId(null);
        return;
      }
      setMandatesLoading(true);
      try {
        const res = await fetch("/api/payments/mandates", {
          cache: "no-store",
          credentials: "same-origin",
        });
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          mandates?: MandateItem[];
        } | null;
        if (res.ok && body?.ok && Array.isArray(body.mandates)) {
          const list = body.mandates;
          setMandates(list);
          setSelectedMandateId((prev) => {
            if (preferMandateId && list.some((m) => m.id === preferMandateId)) {
              return preferMandateId;
            }
            if (prev && list.some((m) => m.id === prev)) {
              return prev;
            }
            const ccdDefault = list.find((m) => m.currency === "CCD");
            return ccdDefault?.id ?? list[0]?.id ?? null;
          });
        }
      } catch {
        // Keep current state on transient network error.
      } finally {
        setMandatesLoading(false);
      }
    },
    [authenticated, demoMode],
  );

  const refreshApprovals = useCallback(async () => {
    if (demoMode) return;
    if (!authenticated) {
      setApprovals([]);
      setApprovalsError(null);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("earmark:approvals-updated", {
            detail: { pendingCount: 0 },
          }),
        );
      }
      return;
    }
    setApprovalsLoading(true);
    setApprovalsError(null);
    try {
      const res = await fetch("/api/payments/approvals?status=ALL&limit=20", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        approvals?: ApprovalItem[];
        error?: string;
      } | null;
      if (!res.ok || !body?.ok) {
        setApprovalsError(body?.error || "Unable to load approval queue.");
        return;
      }
      const nextApprovals = Array.isArray(body.approvals) ? body.approvals : [];
      setApprovals(nextApprovals);
      if (typeof window !== "undefined") {
        const nextPendingCount = nextApprovals.filter(
          (a) => a.status === "PENDING",
        ).length;
        window.dispatchEvent(
          new CustomEvent("earmark:approvals-updated", {
            detail: { pendingCount: nextPendingCount },
          }),
        );
      }
    } catch {
      setApprovalsError("Network error while loading approvals.");
    } finally {
      setApprovalsLoading(false);
    }
  }, [authenticated, demoMode]);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const scrollToControlCenter = () => {
      document
        .getElementById("firewall-control-center")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const syncFromHash = () => {
      if (window.location.hash === "#approvals") {
        setActiveTab("approvals");
        scrollToControlCenter();
      }
    };
    const handleOpenTab = (event: Event) => {
      const detail = (
        event as CustomEvent<{ tab?: "rails" | "approvals" | "mcp" }>
      ).detail;
      if (
        detail?.tab === "rails" ||
        detail?.tab === "approvals" ||
        detail?.tab === "mcp"
      ) {
        setActiveTab(detail.tab);
        scrollToControlCenter();
      }
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    window.addEventListener("earmark:open-firewall-tab", handleOpenTab);
    return () => {
      window.removeEventListener("hashchange", syncFromHash);
      window.removeEventListener("earmark:open-firewall-tab", handleOpenTab);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRailsLoading(true);
    void fetch("/api/payments/rails", { cache: "no-store" })
      .then((res) => res.json())
      .then((body: { rails?: RailCapability[] }) => {
        if (!cancelled && Array.isArray(body.rails)) {
          setRails(body.rails);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRailsLoading(false);
      });

    setMcpLoading(true);
    void fetch("/api/mcp", { cache: "no-store" })
      .then((res) => res.json())
      .then((body: McpManifest) => {
        if (!cancelled && body && Array.isArray(body.tools)) {
          setMcpManifest(body);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setMcpLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-exit demo mode if a real (non-judge-sandbox) wallet connects.
  useEffect(() => {
    if (authenticated && !isJudgeSandbox && demoMode) {
      setDemoMode(false);
      setDemoState(createDemoFirewallState());
      setExecFeedback(null);
      setAmountError(null);
      setUsdcFormFeedback(null);
      setRowFeedback({});
      setRecipientAddress("");
    }
  }, [authenticated, isJudgeSandbox, demoMode]);

  useEffect(() => {
    if (!demoMode) {
      void refreshApprovals();
    }
  }, [refreshApprovals, demoMode]);

  useEffect(() => {
    if (!demoMode) {
      void refreshMandates();
    }
  }, [refreshMandates, demoMode]);

  const effectiveMandates: MandateItem[] = demoMode
    ? demoState.mandates
    : mandates;
  const effectiveSelectedMandateId = demoMode
    ? demoSelectedMandateId
    : selectedMandateId;
  const effectiveApprovals: ApprovalItem[] = demoMode
    ? demoState.approvals
    : approvals;
  const effectiveAuthenticated = demoMode || authenticated;
  const mutationsLocked = !demoMode && isJudgeSandbox;

  const pendingCount = effectiveApprovals.filter(
    (a) => a.status === "PENDING",
  ).length;

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent("earmark:approvals-updated", {
        detail: { pendingCount },
      }),
    );
  }, [pendingCount, demoMode]);

  // Clear stale PENDING_APPROVAL Execute banner once its bound approvalId leaves PENDING.
  useEffect(() => {
    if (
      !execFeedback ||
      execFeedback.kind !== "pending" ||
      !execFeedback.approvalId
    ) {
      return;
    }
    const matching = effectiveApprovals.find(
      (a) => a.id === execFeedback.approvalId,
    );
    if (matching && matching.status !== "PENDING") {
      setExecFeedback(null);
    }
  }, [effectiveApprovals, execFeedback]);

  function clearPendingBannerForApproval(approvalId: string) {
    setExecFeedback((prev) =>
      prev && prev.kind === "pending" && prev.approvalId === approvalId
        ? null
        : prev,
    );
  }

  const selectedMandate =
    effectiveMandates.find((m) => m.id === effectiveSelectedMandateId) ?? null;
  const selectedRailCurrency = currencyForRail(selectedRail);
  const activeAmountInput =
    selectedRail === "evm-erc20-base-sepolia"
      ? amountUsdcInput
      : amountCcdInput;
  const parsedAmountMicro = parseDecimalToMicroUnits(activeAmountInput);

  function enterDemoMode() {
    const fresh = createDemoFirewallState();
    setDemoState(fresh);
    setDemoMode(true);
    setDemoSelectedMandateId(fresh.mandates[0]?.id ?? "sim-demo-usdc");
    setSelectedRail("evm-erc20-base-sepolia");
    setRecipientAddress(DEMO_USDC_RECIPIENT);
    setAmountUsdcInput("0.10");
    setAmountCcdInput("0.05");
    setAllowMismatch(false);
    setRequireApproval(false);
    setExecFeedback(null);
    setAmountError(null);
    setUsdcFormOpen(false);
    setUsdcFormFeedback(null);
    setRowFeedback({});
    setIdempotencyKey(generateIntentKey());
    setActiveTab("rails");
  }

  function resetDemoMode() {
    const fresh = createDemoFirewallState();
    setDemoState(fresh);
    setDemoSelectedMandateId(fresh.mandates[0]?.id ?? "sim-demo-usdc");
    setSelectedRail("evm-erc20-base-sepolia");
    setRecipientAddress(DEMO_USDC_RECIPIENT);
    setAmountUsdcInput("0.10");
    setAmountCcdInput("0.05");
    setAllowMismatch(false);
    setRequireApproval(false);
    setExecFeedback(null);
    setAmountError(null);
    setUsdcFormOpen(false);
    setUsdcFormFeedback(null);
    setRowFeedback({});
    setIdempotencyKey(generateIntentKey());
  }

  function exitDemoMode() {
    setDemoMode(false);
    setDemoState(createDemoFirewallState());
    setExecFeedback(null);
    setAmountError(null);
    setUsdcFormOpen(false);
    setUsdcFormFeedback(null);
    setRowFeedback({});
    setRecipientAddress("");
    setIdempotencyKey(generateIntentKey());
    if (typeof window !== "undefined") {
      const realPendingCount = authenticated
        ? approvals.filter((a) => a.status === "PENDING").length
        : 0;
      window.dispatchEvent(
        new CustomEvent("earmark:approvals-updated", {
          detail: { pendingCount: realPendingCount },
        }),
      );
    }
  }

  function handleMandateSelect(mandate: MandateItem) {
    if (demoMode) {
      setDemoSelectedMandateId(mandate.id);
    } else {
      setSelectedMandateId(mandate.id);
    }
    setIdempotencyKey(generateIntentKey());
    setExecFeedback(null);
    setAmountError(null);
    if (!allowMismatch && currencyForRail(selectedRail) !== mandate.currency) {
      if (mandate.currency === "USDC") {
        setSelectedRail("evm-erc20-base-sepolia");
        if (demoMode) {
          setRecipientAddress(
            mandate.approvedMerchants[0] ?? DEMO_USDC_RECIPIENT,
          );
        }
      } else {
        setSelectedRail((current) =>
          current === "direct-transfer-concordium"
            ? "direct-transfer-concordium"
            : "x402-concordium",
        );
      }
    }
  }

  function handleRailChange(nextRail: RailId) {
    setSelectedRail(nextRail);
    setIdempotencyKey(generateIntentKey());
    setExecFeedback(null);
    setAmountError(null);
    const targetCurrency = currencyForRail(nextRail);
    if (!allowMismatch) {
      const matchingMandate = effectiveMandates.find(
        (m) => m.currency === targetCurrency,
      );
      if (matchingMandate) {
        if (demoMode) {
          setDemoSelectedMandateId(matchingMandate.id);
        } else {
          setSelectedMandateId(matchingMandate.id);
        }
      }
    }
    if (demoMode) {
      if (nextRail === "evm-erc20-base-sepolia") {
        const usdcMandate = demoState.mandates.find(
          (m) => m.currency === "USDC",
        );
        setRecipientAddress(
          usdcMandate?.approvedMerchants[0] ?? DEMO_USDC_RECIPIENT,
        );
      } else if (nextRail === "direct-transfer-concordium") {
        setRecipientAddress(DEMO_CCD_RECIPIENT);
      }
    }
  }

  async function handleCreateUsdcMandate() {
    if (mutationsLocked || !effectiveAuthenticated || usdcFormBusy) return;
    const capMicro = parseDecimalToMicroUnits(usdcCapInput);
    if (!capMicro) {
      setUsdcFormFeedback({
        tone: "error",
        text: "Enter a positive USDC cap (up to 6 decimals).",
      });
      return;
    }
    const perTxMicro = parseDecimalToMicroUnits(usdcPerTxInput);
    if (!perTxMicro) {
      setUsdcFormFeedback({
        tone: "error",
        text: "Enter a positive per-transaction USDC limit.",
      });
      return;
    }
    if (perTxMicro > capMicro) {
      setUsdcFormFeedback({
        tone: "error",
        text: "Per-transaction limit cannot exceed the total USDC cap.",
      });
      return;
    }

    const recipients = usdcRecipientsInput
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (demoMode) {
      const outcome = simulateDemoMandateCreateOrRotate(demoState, {
        currency: "USDC",
        capMinor: capMicro.toString(),
        perTransactionMinor: perTxMicro.toString(),
        ttlDays: 30,
        ...(recipients.length > 0 ? { approvedMerchants: recipients } : {}),
      });
      if (!outcome.ok) {
        setUsdcFormFeedback({
          tone: "error",
          text: outcome.detail || outcome.error,
        });
        return;
      }
      setDemoState(outcome.state);
      setDemoSelectedMandateId(outcome.mandate.id);
      if (!allowMismatch) {
        setSelectedRail("evm-erc20-base-sepolia");
      }
      setRecipientAddress(
        outcome.mandate.approvedMerchants[0] ?? DEMO_USDC_RECIPIENT,
      );
      setUsdcFormFeedback({
        tone: "ok",
        text: `Simulated USDC mandate ready (${formatAllowanceCompact(outcome.mandate.availableMinor, "USDC")}).`,
      });
      setUsdcFormOpen(false);
      return;
    }

    setUsdcFormBusy(true);
    setUsdcFormFeedback(null);
    try {
      const res = await fetch("/api/payments/mandates", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currency: "USDC",
          capMinor: capMicro.toString(),
          perTransactionMinor: perTxMicro.toString(),
          ttlDays: 30,
          ...(recipients.length > 0 ? { approvedMerchants: recipients } : {}),
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        detail?: string;
        mandate?: MandateItem;
      } | null;

      if (!res.ok || !body?.ok || !body.mandate) {
        setUsdcFormFeedback({
          tone: "error",
          text: body?.detail || body?.error || `Failed (${res.status})`,
        });
        return;
      }

      setUsdcFormFeedback({
        tone: "ok",
        text: `Active USDC mandate ready (${formatAllowanceCompact(body.mandate.availableMinor, "USDC")}).`,
      });
      await refreshMandates(body.mandate.id);
      if (!allowMismatch) {
        setSelectedRail("evm-erc20-base-sepolia");
      }
      setUsdcFormOpen(false);
    } catch {
      setUsdcFormFeedback({
        tone: "error",
        text: "Network error creating USDC mandate.",
      });
    } finally {
      setUsdcFormBusy(false);
    }
  }

  async function handleUnifiedExecute() {
    if (!effectiveAuthenticated) {
      onRequestConnect?.();
      return;
    }
    if (execBusy) return;

    let atomicAmountString = "";
    if (selectedRail !== "x402-concordium") {
      const parsed = parseDecimalToMicroUnits(activeAmountInput);
      if (!parsed) {
        setAmountError(
          `Enter a valid positive ${selectedRailCurrency} amount (up to 6 decimals, e.g. ${selectedRailCurrency === "USDC" ? "0.10" : "0.01"}).`,
        );
        return;
      }
      setAmountError(null);
      atomicAmountString = parsed.toString();
    } else {
      setAmountError(null);
    }

    const reqId = idempotencyKey.trim() || generateIntentKey();

    if (demoMode) {
      const { state: nextDemoState, result } = simulateDemoExecute(demoState, {
        rail: selectedRail,
        requestId: reqId,
        mandateId: demoSelectedMandateId,
        ...(selectedRail === "x402-concordium"
          ? { toolId }
          : {
              recipientAddress: recipientAddress.trim(),
              amountMinor: atomicAmountString,
              ...(memo.trim() ? { memo: memo.trim() } : {}),
            }),
        requireApproval,
      });
      setDemoState(nextDemoState);
      setExecFeedback({
        kind: result.kind,
        httpStatus: result.httpStatus,
        rail: result.rail,
        requestId: result.requestId,
        idempotentReplay: result.replayed,
        isSimulated: true,
        ...(result.txHash ? { txHash: result.txHash } : {}),
        ...(result.amountMinor ? { amountMinor: result.amountMinor } : {}),
        ...(result.asset ? { asset: result.asset } : {}),
        ...(result.approvalId ? { approvalId: result.approvalId } : {}),
        ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.detail ? { detail: result.detail } : {}),
        ...(result.mandateCurrency
          ? { mandateCurrency: result.mandateCurrency }
          : {}),
        ...(result.railCurrency ? { railCurrency: result.railCurrency } : {}),
        policyVersion: result.policyVersion,
      });
      if (result.kind === "settled" || result.kind === "pending") {
        setIdempotencyKey(generateIntentKey());
      }
      return;
    }

    const mandateField = selectedMandateId
      ? { mandateId: selectedMandateId }
      : {};
    const payload: Record<string, unknown> =
      selectedRail === "x402-concordium"
        ? {
            rail: "x402-concordium",
            toolId,
            requestId: reqId,
            ...mandateField,
            ...(requireApproval ? { requireApproval: true } : {}),
          }
        : selectedRail === "direct-transfer-concordium"
          ? {
              rail: "direct-transfer-concordium",
              recipientAddress: recipientAddress.trim(),
              amountMicroCcd: atomicAmountString,
              requestId: reqId,
              ...mandateField,
              ...(memo.trim() ? { memo: memo.trim() } : {}),
              ...(requireApproval ? { requireApproval: true } : {}),
            }
          : {
              rail: "evm-erc20-base-sepolia",
              recipientAddress: recipientAddress.trim(),
              amountMicroUsdc: atomicAmountString,
              requestId: reqId,
              ...mandateField,
              ...(memo.trim() ? { memo: memo.trim() } : {}),
              ...(requireApproval ? { requireApproval: true } : {}),
            };

    setExecBusy(true);
    setExecFeedback(null);
    try {
      const res = await fetch("/api/payments/execute", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": reqId,
        },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;

      if (res.status === 202 && body?.status === "PENDING_APPROVAL") {
        setExecFeedback({
          kind: "pending",
          httpStatus: 202,
          rail: selectedRail,
          requestId: reqId,
          ...(typeof body.approvalId === "string"
            ? { approvalId: body.approvalId }
            : {}),
          ...(typeof body.expiresAt === "string"
            ? { expiresAt: body.expiresAt }
            : {}),
          ...(typeof body.amountMinor === "string"
            ? { amountMinor: body.amountMinor }
            : {}),
          ...(typeof body.currency === "string" ? { asset: body.currency } : {}),
          ...(typeof body.policyVersion === "string"
            ? { policyVersion: body.policyVersion }
            : {}),
        });
        setIdempotencyKey(generateIntentKey());
        void refreshApprovals();
        return;
      }

      if (res.ok && body?.ok === true && typeof body.txHash === "string") {
        setExecFeedback({
          kind: "settled",
          httpStatus: res.status,
          rail: typeof body.rail === "string" ? body.rail : selectedRail,
          requestId: reqId,
          idempotentReplay: body.idempotentReplay === true,
          txHash: body.txHash,
          ...(typeof body.explorerUrl === "string"
            ? { explorerUrl: body.explorerUrl }
            : {}),
          ...(typeof body.amountMinor === "string"
            ? { amountMinor: body.amountMinor }
            : {}),
          ...(typeof body.asset === "string" ? { asset: body.asset } : {}),
          ...(typeof body.policyVersion === "string"
            ? { policyVersion: body.policyVersion }
            : {}),
        });
        setIdempotencyKey(generateIntentKey());
        void refreshMandates();
        onPaymentSettled?.();
        return;
      }

      setExecFeedback({
        kind: "blocked",
        httpStatus: res.status,
        rail: selectedRail,
        requestId: reqId,
        error:
          typeof body?.error === "string"
            ? body.error
            : `HTTP_${res.status}_BLOCKED`,
        ...(typeof body?.detail === "string" ? { detail: body.detail } : {}),
        ...(typeof body?.mandateCurrency === "string"
          ? { mandateCurrency: body.mandateCurrency }
          : {}),
        ...(typeof body?.railCurrency === "string"
          ? { railCurrency: body.railCurrency }
          : {}),
        ...(typeof body?.policyVersion === "string"
          ? { policyVersion: body.policyVersion }
          : {}),
      });
    } catch {
      setExecFeedback({
        kind: "blocked",
        httpStatus: 0,
        rail: selectedRail,
        requestId: reqId,
        error: "NETWORK_ERROR",
        detail: "Could not reach /api/payments/execute.",
      });
    } finally {
      setExecBusy(false);
    }
  }

  async function handleApprovalDecision(
    approvalId: string,
    action: "approve" | "reject",
  ) {
    if (mutationsLocked || rowBusyId) return;

    if (demoMode) {
      const outcome =
        action === "approve"
          ? simulateDemoApprove(demoState, approvalId)
          : simulateDemoReject(demoState, approvalId);
      setDemoState(outcome.state);
      if (
        outcome.ok ||
        (outcome.approval && outcome.approval.status !== "PENDING")
      ) {
        clearPendingBannerForApproval(approvalId);
      }
      if (!outcome.ok) {
        setRowFeedback((prev) => ({
          ...prev,
          [approvalId]: {
            tone: "error",
            text: outcome.detail || outcome.error,
          },
        }));
      } else {
        setRowFeedback((prev) => ({
          ...prev,
          [approvalId]: {
            tone: "ok",
            text:
              action === "approve"
                ? outcome.txHash
                  ? `Simulated execution (${outcome.txHash})`
                  : "Approved in simulated demo."
                : "Rejected — zero simulated allowance deducted.",
          },
        }));
      }
      return;
    }

    setRowBusyId(approvalId);
    try {
      const res = await fetch(
        `/api/payments/approvals/${encodeURIComponent(approvalId)}/${action}`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            action === "reject"
              ? { note: "Rejected by operator in console." }
              : { note: "Approved by operator in console." },
          ),
        },
      );
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: string;
        error?: string;
        detail?: string;
        payment?: { txHash?: string };
      } | null;

      if (!res.ok || !body?.ok) {
        if (res.status === 409 || res.status === 410) {
          clearPendingBannerForApproval(approvalId);
        }
        setRowFeedback((prev) => ({
          ...prev,
          [approvalId]: {
            tone: "error",
            text: body?.detail || body?.error || `Failed (${res.status})`,
          },
        }));
      } else {
        clearPendingBannerForApproval(approvalId);
        setRowFeedback((prev) => ({
          ...prev,
          [approvalId]: {
            tone: "ok",
            text:
              action === "approve"
                ? body.payment?.txHash
                  ? `Executed (${shortValue(body.payment.txHash, 8, 6)})`
                  : "Approved and executed."
                : "Rejected — zero funds moved.",
          },
        }));
        if (action === "approve") {
          onPaymentSettled?.();
        }
      }
      await refreshApprovals();
    } catch {
      setRowFeedback((prev) => ({
        ...prev,
        [approvalId]: {
          tone: "error",
          text: "Network error submitting operator decision.",
        },
      }));
    } finally {
      setRowBusyId(null);
    }
  }

  useEffect(() => {
    if (!authenticated || demoMode) {
      setMcpTokenData(null);
      setMcpTokenVisible(false);
      setMcpTokenError(null);
    }
  }, [authenticated, demoMode]);

  const mcpEndpointUrl = `${origin}${mcpManifest?.endpoint || "/api/mcp"}`;
  const activeMcpToken = mcpTokenData?.token ?? null;
  const maskedMcpToken = activeMcpToken
    ? `${activeMcpToken.slice(0, 8)}••••••••••••${activeMcpToken.slice(-6)}`
    : null;
  const tokenForCopy = activeMcpToken ?? "<YOUR_MCP_TOKEN>";
  const tokenForDisplay = activeMcpToken
    ? mcpTokenVisible
      ? activeMcpToken
      : maskedMcpToken || "<YOUR_MCP_TOKEN>"
    : "<YOUR_MCP_TOKEN>";

  const buildClaudeSnippet = (tok: string) =>
    `claude mcp add --transport http earmark ${mcpEndpointUrl} --header "Authorization: Bearer ${tok}"`;

  const buildCursorSnippet = (tok: string) =>
    JSON.stringify(
      {
        mcpServers: {
          earmark: {
            type: "http",
            url: mcpEndpointUrl,
            headers: {
              Authorization: `Bearer ${tok}`,
            },
          },
        },
      },
      null,
      2,
    );

  const curlSmokeSnippet = [
    `curl -sS -X POST ${mcpEndpointUrl} \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"earmark_list_rails","arguments":{}}}'`,
  ].join("\n");

  const activeSnippetDisplay =
    mcpSnippetTab === "claude"
      ? buildClaudeSnippet(tokenForDisplay)
      : mcpSnippetTab === "cursor"
        ? buildCursorSnippet(tokenForDisplay)
        : curlSmokeSnippet;

  const activeSnippetCopy =
    mcpSnippetTab === "claude"
      ? buildClaudeSnippet(tokenForCopy)
      : mcpSnippetTab === "cursor"
        ? buildCursorSnippet(tokenForCopy)
        : curlSmokeSnippet;

  async function handleGenerateMcpToken() {
    if (!authenticated || demoMode || mcpTokenBusy) return;
    setMcpTokenBusy(true);
    setMcpTokenError(null);
    try {
      const res = await fetch("/api/auth/mcp-token", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        token?: string;
        expiresAt?: string;
        readOnlySandbox?: boolean;
        error?: string;
        detail?: string;
      } | null;
      if (!res.ok || !body?.token || !body.expiresAt) {
        setMcpTokenError(
          body?.detail || body?.error || "Unable to mint 24h MCP token.",
        );
        return;
      }
      setMcpTokenData({
        token: body.token,
        expiresAt: body.expiresAt,
        readOnlySandbox: Boolean(body.readOnlySandbox),
      });
      setMcpTokenVisible(false);
    } catch {
      setMcpTokenError("Network error while generating MCP token.");
    } finally {
      setMcpTokenBusy(false);
    }
  }

  async function handleCopyMcpToken() {
    if (!activeMcpToken) return;
    try {
      await navigator.clipboard.writeText(activeMcpToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      setCopiedToken(false);
    }
  }

  async function handleCopyMcpConfig() {
    try {
      await navigator.clipboard.writeText(activeSnippetCopy);
      setCopiedConfig(true);
      setTimeout(() => setCopiedConfig(false), 2000);
    } catch {
      setCopiedConfig(false);
    }
  }

  return (
    <section
      id="firewall-control-center"
      aria-label="v2 Firewall and Operator Control Center"
      style={{
        marginTop: 0,
        background: "#fff",
        border: "1px solid #e4e6e0",
        borderRadius: "20px",
        padding: "18px 20px",
        color: "#11161c",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "10px",
          marginBottom: "14px",
        }}
      >
        <div>
          <h3
            style={{
              margin: 0,
              fontSize: "12px",
              fontFamily: "var(--font-mono)",
              letterSpacing: "0.06em",
              color: "#5b6470",
              textTransform: "uppercase",
            }}
          >
            v2 Firewall &amp; Operator Control Center
          </h3>
          <p
            style={{
              margin: "3px 0 0",
              fontSize: "12.5px",
              color: "#5b6470",
            }}
          >
            Multi-rail execution, EU AI Act Art. 14 step-up approvals, and
            external MCP agent onboarding.
          </p>
        </div>
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "6px",
          }}
        >
          <a
            href={V201_PROOF_TX_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="Verified v2.0.1 live Base Sepolia USDC settlement on BaseScan"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              fontWeight: 500,
              color: "#0b6b4f",
              background: "#ddf3ea",
              border: "1px solid #a8dfc8",
              borderRadius: "999px",
              padding: "3px 10px",
              textDecoration: "none",
            }}
          >
            v2.0.1 Proof {V201_PROOF_TX_LABEL} ↗
          </a>
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              color: "#5b6470",
              background: "#f3f4f1",
              border: "1px solid #e4e6e0",
              borderRadius: "999px",
              padding: "3px 10px",
            }}
          >
            {demoMode ? "sim-policy-v1" : "neon-policy-v1"}
          </span>
        </div>
      </div>

      {demoMode ? (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px 12px",
            padding: "10px 14px",
            marginBottom: "14px",
            borderRadius: "12px",
            background: "#fff4db",
            border: "1px solid #e0b45c",
            color: "#3b2705",
            fontSize: "12px",
            lineHeight: 1.4,
          }}
        >
          <span>
            <strong style={{ fontFamily: "var(--font-mono)" }}>
              SIMULATED DEMO MODE
            </strong>{" "}
            — local browser memory only, no wallet, no Neon writes, no real
            funds or on-chain tx.
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              onClick={resetDemoMode}
              style={{
                background: "#fff",
                color: "#11161c",
                border: "1px solid #d5b473",
                borderRadius: "8px",
                padding: "4px 10px",
                fontSize: "11.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Reset Demo
            </button>
            <button
              type="button"
              onClick={exitDemoMode}
              style={{
                background: "#11161c",
                color: "#fff",
                border: "1px solid #11161c",
                borderRadius: "8px",
                padding: "4px 10px",
                fontSize: "11.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Exit Demo
            </button>
          </div>
        </div>
      ) : !authenticated ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "10px 14px",
            padding: "12px 14px",
            marginBottom: "14px",
            borderRadius: "14px",
            background: "#f3f4f1",
            border: "1px solid #d5d8d0",
          }}
        >
          <div style={{ display: "grid", gap: "2px" }}>
            <strong style={{ fontSize: "12.5px", color: "#11161c" }}>
              No wallet connected? Test the firewall right now.
            </strong>
            <span style={{ fontSize: "12px", color: "#5b6470" }}>
              Try currency-isolated USDC &amp; CCD mandates, 403 blocks, and
              Step-Up Approve/Reject in local browser memory.
            </span>
          </div>
          <button
            type="button"
            onClick={enterDemoMode}
            style={{
              background: "#0d131a",
              color: "#fff",
              border: "1px solid #0d131a",
              borderRadius: "10px",
              padding: "7px 13px",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Try Interactive Demo (no wallet)
          </button>
        </div>
      ) : isJudgeSandbox ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px 12px",
            padding: "9px 12px",
            marginBottom: "14px",
            borderRadius: "12px",
            background: "#f9f9f7",
            border: "1px solid #e4e6e0",
            fontSize: "12px",
            color: "#5b6470",
          }}
        >
          <span>
            Want to test USDC mandates &amp; Step-Up Approve/Reject without
            Judge Sandbox read-only locks or spending Testnet CCD?
          </span>
          <button
            type="button"
            onClick={enterDemoMode}
            style={{
              background: "#fff",
              color: "#11161c",
              border: "1px solid #d5d8d0",
              borderRadius: "8px",
              padding: "4px 10px",
              fontSize: "11.5px",
              fontWeight: 600,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Try Interactive Demo (no wallet)
          </button>
        </div>
      ) : null}

      <div
        role="tablist"
        aria-label="Operator Control Center Tabs"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "6px",
          padding: "4px",
          background: "#f3f4f1",
          border: "1px solid #e4e6e0",
          borderRadius: "12px",
          marginBottom: "16px",
        }}
      >
        {(
          [
            { id: "rails", label: "Payment Rails & Unified Pay" },
            { id: "approvals", label: "Step-Up Approvals" },
            { id: "mcp", label: "Connect Agent (MCP)" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              style={{
                flex: "1 1 auto",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "6px",
                padding: "7px 12px",
                borderRadius: "9px",
                border: active ? "1px solid #d5d8d0" : "1px solid transparent",
                background: active ? "#fff" : "transparent",
                color: active ? "#0d131a" : "#5b6470",
                fontSize: "12.5px",
                fontWeight: active ? 600 : 500,
                cursor: "pointer",
              }}
            >
              <span>{tab.label}</span>
              {tab.id === "approvals" && pendingCount > 0 && (
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "10.5px",
                    fontWeight: 600,
                    background: "#fff9ec",
                    color: "#7a4e0c",
                    border: "1px solid #e6c68a",
                    borderRadius: "999px",
                    padding: "1px 6px",
                  }}
                >
                  {pendingCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: PAYMENT RAILS & UNIFIED PAY */}
      {activeTab === "rails" && (
        <div style={{ display: "grid", gap: "14px" }}>
          <div
            style={{
              padding: "12px 14px",
              borderRadius: "14px",
              border: "1px solid #e4e6e0",
              background: "#f9f9f7",
              display: "grid",
              gap: "10px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "8px",
              }}
            >
              <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong
                  style={{
                    fontSize: "11.5px",
                    fontFamily: "var(--font-mono)",
                    letterSpacing: "0.05em",
                    textTransform: "uppercase",
                    color: "#5b6470",
                  }}
                >
                  Active Mandate
                </strong>
                {selectedMandate && (
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "10.5px",
                      fontWeight: 600,
                      padding: "2px 8px",
                      borderRadius: "999px",
                      background:
                        selectedMandate.currency === selectedRailCurrency
                          ? "#ddf3ea"
                          : "#fff9ec",
                      color:
                        selectedMandate.currency === selectedRailCurrency
                          ? "#0b6b4f"
                          : "#7a4e0c",
                      border:
                        selectedMandate.currency === selectedRailCurrency
                          ? "1px solid #a8dfc8"
                          : "1px solid #e6c68a",
                    }}
                  >
                    {selectedMandate.currency === selectedRailCurrency
                      ? `${selectedMandate.currency} Mandate · Matches ${selectedRailCurrency} Rail`
                      : `${selectedMandate.currency} Mandate ≠ ${selectedRailCurrency} Rail (403 CURRENCY_MISMATCH)`}
                  </span>
                )}
                <label
                  className="inline-flex items-center gap-1.5"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    fontSize: "11px",
                    color: "#5b6470",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    className="shrink-0"
                    checked={allowMismatch}
                    onChange={(e) => setAllowMismatch(e.target.checked)}
                    style={{
                      width: "15px",
                      height: "15px",
                      minWidth: "15px",
                      margin: 0,
                      padding: 0,
                      flexShrink: 0,
                      accentColor: "#0d131a",
                      boxShadow: "none",
                      cursor: "pointer",
                    }}
                  />
                  <span>Allow mismatch (test 403 block)</span>
                </label>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <button
                  type="button"
                  disabled={mutationsLocked || !effectiveAuthenticated}
                  title={
                    mutationsLocked
                      ? "Read-only Judge Sandbox"
                      : demoMode
                        ? "Create or rotate a simulated USDC spending mandate in browser memory"
                        : "Create or rotate a Base Sepolia USDC spending mandate"
                  }
                  onClick={() => {
                    setUsdcFormOpen((open) => !open);
                    setUsdcFormFeedback(null);
                  }}
                  style={{
                    background: usdcFormOpen ? "#0d131a" : "#fff",
                    color: usdcFormOpen ? "#fff" : "#11161c",
                    border: "1px solid #d5d8d0",
                    borderRadius: "999px",
                    padding: "4px 10px",
                    fontSize: "11.5px",
                    fontWeight: 500,
                    cursor:
                      mutationsLocked || !effectiveAuthenticated
                        ? "not-allowed"
                        : "pointer",
                    opacity:
                      mutationsLocked || !effectiveAuthenticated ? 0.55 : 1,
                  }}
                >
                  {usdcFormOpen
                    ? "Close USDC Form"
                    : "+ Create / Rotate USDC Mandate"}
                </button>
                {mutationsLocked && (
                  <span style={{ fontSize: "11px", color: "#7a4e0c" }}>
                    Read-only Judge Sandbox
                  </span>
                )}
              </div>
            </div>

            {!effectiveAuthenticated ? (
              <span style={{ fontSize: "12px", color: "#5b6470" }}>
                Connect Concordium Wallet, open <code>/judge</code>, or start{" "}
                <strong>Interactive Demo Mode</strong> above to load mandates.
              </span>
            ) : !demoMode && mandatesLoading && effectiveMandates.length === 0 ? (
              <span style={{ fontSize: "12px", color: "#5b6470" }}>
                Loading active mandates…
              </span>
            ) : effectiveMandates.length === 0 ? (
              <span style={{ fontSize: "12px", color: "#5b6470" }}>
                No active mandates found for this session.
              </span>
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                {effectiveMandates.map((m) => {
                  const active = m.id === effectiveSelectedMandateId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleMandateSelect(m)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "7px",
                        padding: "6px 11px",
                        borderRadius: "999px",
                        border: active
                          ? "1px solid #0d131a"
                          : "1px solid #d5d8d0",
                        background: active ? "#0d131a" : "#fff",
                        color: active ? "#fff" : "#11161c",
                        fontSize: "12px",
                        fontWeight: active ? 600 : 500,
                        cursor: "pointer",
                      }}
                    >
                      {m.isSimulated && (
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: "9.5px",
                            fontWeight: 700,
                            padding: "1px 5px",
                            borderRadius: "999px",
                            background: active ? "#f5c469" : "#fff4db",
                            color: "#3b2705",
                          }}
                        >
                          {m.label ?? "SIM-DEMO"}
                        </span>
                      )}
                      <span
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "10.5px",
                          padding: "1px 6px",
                          borderRadius: "999px",
                          background: active
                            ? "rgba(255,255,255,0.16)"
                            : "#f3f4f1",
                          color: active ? "#fff" : "#5b6470",
                        }}
                      >
                        {m.currency}
                      </span>
                      <span style={{ fontFamily: "var(--font-mono)" }}>
                        {formatAllowanceCompact(m.availableMinor, m.currency)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {usdcFormOpen && effectiveAuthenticated && !mutationsLocked && (
              <div
                style={{
                  padding: "12px",
                  borderRadius: "12px",
                  border: "1px solid #d5d8d0",
                  background: "#fff",
                  display: "grid",
                  gap: "10px",
                }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                    gap: "8px",
                  }}
                >
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "11.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>Cap (USDC)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={usdcCapInput}
                      onChange={(e) => setUsdcCapInput(e.target.value)}
                      placeholder="50"
                      style={{
                        background: "#fff",
                        border: "1px solid #d5d8d0",
                        borderRadius: "8px",
                        padding: "6px 8px",
                        fontSize: "12.5px",
                        fontFamily: "var(--font-mono)",
                        color: "#11161c",
                      }}
                    />
                  </label>
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "11.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>Per-Tx Limit (USDC)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={usdcPerTxInput}
                      onChange={(e) => setUsdcPerTxInput(e.target.value)}
                      placeholder="10"
                      style={{
                        background: "#fff",
                        border: "1px solid #d5d8d0",
                        borderRadius: "8px",
                        padding: "6px 8px",
                        fontSize: "12.5px",
                        fontFamily: "var(--font-mono)",
                        color: "#11161c",
                      }}
                    />
                  </label>
                </div>
                <label
                  style={{
                    display: "grid",
                    gap: "4px",
                    fontSize: "11.5px",
                    color: "#5b6470",
                  }}
                >
                  <span>
                    Approved 0x Recipients (optional, comma or newline separated)
                  </span>
                  <textarea
                    rows={2}
                    value={usdcRecipientsInput}
                    onChange={(e) => setUsdcRecipientsInput(e.target.value)}
                    placeholder="0x036CbD53842c5426634e7929541eC2318f3dCF7e"
                    style={{
                      background: "#fff",
                      border: "1px solid #d5d8d0",
                      borderRadius: "8px",
                      padding: "6px 8px",
                      fontSize: "12px",
                      fontFamily: "var(--font-mono)",
                      color: "#11161c",
                      resize: "vertical",
                    }}
                  />
                </label>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    flexWrap: "wrap",
                  }}
                >
                  <button
                    type="button"
                    disabled={usdcFormBusy}
                    onClick={() => void handleCreateUsdcMandate()}
                    style={{
                      background: "#0d131a",
                      color: "#fff",
                      border: "1px solid #0d131a",
                      borderRadius: "8px",
                      padding: "6px 12px",
                      fontSize: "12px",
                      fontWeight: 500,
                      cursor: usdcFormBusy ? "not-allowed" : "pointer",
                      opacity: usdcFormBusy ? 0.6 : 1,
                    }}
                  >
                    {usdcFormBusy ? "Creating…" : "Save USDC Mandate"}
                  </button>
                  {usdcFormFeedback && (
                    <span
                      style={{
                        fontSize: "11.5px",
                        color:
                          usdcFormFeedback.tone === "ok"
                            ? "#0b6b4f"
                            : "#b3261e",
                      }}
                    >
                      {usdcFormFeedback.text}
                    </span>
                  )}
                </div>
              </div>
            )}

            {!usdcFormOpen && usdcFormFeedback && (
              <span
                style={{
                  fontSize: "11.5px",
                  color:
                    usdcFormFeedback.tone === "ok" ? "#0b6b4f" : "#b3261e",
                }}
              >
                {usdcFormFeedback.text}
              </span>
            )}
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: "10px",
            }}
          >
            {railsLoading ? (
              <p style={{ margin: 0, fontSize: "12.5px", color: "#5b6470" }}>
                Loading registered payment adapters…
              </p>
            ) : (
              rails.map((rail) => {
                const isSelected = selectedRail === rail.id;
                return (
                  <div
                    key={rail.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => handleRailChange(rail.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        handleRailChange(rail.id);
                      }
                    }}
                    style={{
                      textAlign: "left",
                      padding: "12px",
                      borderRadius: "14px",
                      border: isSelected
                        ? "1px solid #0d131a"
                        : "1px solid #e4e6e0",
                      background: isSelected ? "#f9f9f7" : "#fff",
                      cursor: "pointer",
                      display: "grid",
                      gap: "6px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                      }}
                    >
                      <strong style={{ fontSize: "12.5px", color: "#11161c" }}>
                        {rail.name}
                      </strong>
                      <span
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "10.5px",
                          fontWeight: 600,
                          background: "#f3f4f1",
                          border: "1px solid #e4e6e0",
                          borderRadius: "999px",
                          padding: "2px 7px",
                          color: "#11161c",
                        }}
                      >
                        {rail.asset}
                      </span>
                    </div>
                    <code
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "11px",
                        color: "#5b6470",
                        wordBreak: "break-all",
                      }}
                    >
                      {rail.id} · {shortValue(rail.network, 14, 6)}
                    </code>
                    {rail.agentAddress && (
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "6px",
                          fontFamily: "var(--font-mono)",
                          fontSize: "10.5px",
                          color: "#5b6470",
                        }}
                      >
                        <span title={rail.agentAddress}>
                          Agent: {shortValue(rail.agentAddress, 6, 4)}
                        </span>
                        {rail.agentExplorerUrl && (
                          <a
                            href={rail.agentExplorerUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(event) => event.stopPropagation()}
                            style={{
                              color: "#0b6b4f",
                              textDecoration: "underline",
                            }}
                          >
                            BaseScan ↗
                          </a>
                        )}
                      </div>
                    )}
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "4px",
                        marginTop: "2px",
                      }}
                    >
                      <span
                        style={{
                          fontSize: "10.5px",
                          padding: "2px 7px",
                          borderRadius: "999px",
                          background: rail.gasSponsored ? "#ddf3ea" : "#f3f4f1",
                          color: rail.gasSponsored ? "#0b6b4f" : "#5b6470",
                          border: rail.gasSponsored
                            ? "1px solid #a8dfc8"
                            : "1px solid #e4e6e0",
                        }}
                      >
                        {rail.gasSponsored
                          ? "Gas Sponsored"
                          : "Self-Funded Gas"}
                      </span>
                      {rail.requiresAllowlist && (
                        <span
                          style={{
                            fontSize: "10.5px",
                            padding: "2px 7px",
                            borderRadius: "999px",
                            background: "#f3f4f1",
                            color: "#5b6470",
                            border: "1px solid #e4e6e0",
                          }}
                        >
                          Allowlist
                        </span>
                      )}
                      {rail.supportsMemo && (
                        <span
                          style={{
                            fontSize: "10.5px",
                            padding: "2px 7px",
                            borderRadius: "999px",
                            background: "#f3f4f1",
                            color: "#5b6470",
                            border: "1px solid #e4e6e0",
                          }}
                        >
                          Memo
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div
            style={{
              padding: "14px",
              borderRadius: "14px",
              border: "1px solid #e4e6e0",
              background: "#f9f9f7",
              display: "grid",
              gap: "10px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: "8px",
              }}
            >
              <strong style={{ fontSize: "13px", color: "#11161c" }}>
                Execute via Policy Firewall
              </strong>
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "11px",
                  color: "#5b6470",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <span>Key: {shortValue(idempotencyKey, 8, 4)}</span>
                <button
                  type="button"
                  onClick={() => {
                    setIdempotencyKey(generateIntentKey());
                    setExecFeedback((prev) =>
                      prev?.kind === "pending" ? null : prev,
                    );
                  }}
                  style={{
                    background: "#fff",
                    border: "1px solid #d5d8d0",
                    borderRadius: "6px",
                    padding: "2px 6px",
                    fontSize: "10.5px",
                    color: "#11161c",
                    cursor: "pointer",
                  }}
                >
                  New key
                </button>
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: "8px",
              }}
            >
              <label
                style={{
                  display: "grid",
                  gap: "4px",
                  fontSize: "11.5px",
                  color: "#5b6470",
                }}
              >
                <span>Payment Rail</span>
                <select
                  value={selectedRail}
                  onChange={(e) => handleRailChange(e.target.value as RailId)}
                  style={{
                    background: "#fff",
                    border: "1px solid #d5d8d0",
                    borderRadius: "8px",
                    padding: "7px 8px",
                    fontSize: "12.5px",
                    color: "#11161c",
                  }}
                >
                  <option value="x402-concordium">
                    x402-concordium (CCD)
                  </option>
                  <option value="direct-transfer-concordium">
                    direct-transfer-concordium (CCD)
                  </option>
                  <option value="evm-erc20-base-sepolia">
                    evm-erc20-base-sepolia (USDC)
                  </option>
                </select>
              </label>

              {selectedRail === "x402-concordium" ? (
                <label
                  style={{
                    display: "grid",
                    gap: "4px",
                    fontSize: "11.5px",
                    color: "#5b6470",
                  }}
                >
                  <span>x402 Tool</span>
                  <select
                    value={toolId}
                    onChange={(e) => {
                      setToolId(e.target.value);
                      setIdempotencyKey(generateIntentKey());
                    }}
                    style={{
                      background: "#fff",
                      border: "1px solid #d5d8d0",
                      borderRadius: "8px",
                      padding: "7px 8px",
                      fontSize: "12.5px",
                      color: "#11161c",
                    }}
                  >
                    {X402_TOOL_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <>
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "11.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>
                      {selectedRail === "evm-erc20-base-sepolia"
                        ? "Recipient (0x 42-char EVM)"
                        : "Recipient (bare 50-char Base58)"}
                    </span>
                    <input
                      type="text"
                      value={recipientAddress}
                      onChange={(e) => setRecipientAddress(e.target.value)}
                      placeholder={
                        selectedRail === "evm-erc20-base-sepolia"
                          ? DEMO_USDC_RECIPIENT
                          : DEMO_CCD_RECIPIENT
                      }
                      style={{
                        background: "#fff",
                        border: "1px solid #d5d8d0",
                        borderRadius: "8px",
                        padding: "7px 8px",
                        fontSize: "12px",
                        fontFamily: "var(--font-mono)",
                        color: "#11161c",
                      }}
                    />
                    {demoMode && (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "6px",
                          marginTop: "2px",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            const validAddr =
                              selectedRail === "evm-erc20-base-sepolia"
                                ? (demoState.mandates.find(
                                    (m) => m.currency === "USDC",
                                  )?.approvedMerchants[0] ?? DEMO_USDC_RECIPIENT)
                                : DEMO_CCD_RECIPIENT;
                            setRecipientAddress(validAddr);
                            setExecFeedback(null);
                          }}
                          style={{
                            background: "#ddf3ea",
                            color: "#0b6b4f",
                            border: "1px solid #a8dfc8",
                            borderRadius: "6px",
                            padding: "2px 7px",
                            fontSize: "10.5px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Valid demo recipient
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRecipientAddress(
                              selectedRail === "evm-erc20-base-sepolia"
                                ? DEMO_USDC_UNAPPROVED_RECIPIENT
                                : DEMO_CCD_UNAPPROVED_RECIPIENT,
                            );
                            setExecFeedback(null);
                          }}
                          style={{
                            background: "#ffebe9",
                            color: "#b3261e",
                            border: "1px solid #f5b5b0",
                            borderRadius: "6px",
                            padding: "2px 7px",
                            fontSize: "10.5px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Test unapproved recipient (403)
                        </button>
                      </div>
                    )}
                  </label>
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "11.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>
                      {selectedRail === "evm-erc20-base-sepolia"
                        ? "Amount (USDC)"
                        : "Amount (CCD)"}
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={activeAmountInput}
                      placeholder={
                        selectedRail === "evm-erc20-base-sepolia"
                          ? "0.10"
                          : "0.01"
                      }
                      onChange={(e) => {
                        setAmountError(null);
                        if (selectedRail === "evm-erc20-base-sepolia") {
                          setAmountUsdcInput(e.target.value);
                        } else {
                          setAmountCcdInput(e.target.value);
                        }
                      }}
                      style={{
                        background: "#fff",
                        border: amountError
                          ? "1px solid #d92d20"
                          : "1px solid #d5d8d0",
                        borderRadius: "8px",
                        padding: "7px 8px",
                        fontSize: "12px",
                        fontFamily: "var(--font-mono)",
                        color: "#11161c",
                      }}
                    />
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "10.5px",
                        color: amountError
                          ? "#b3261e"
                          : parsedAmountMicro
                            ? "#5b6470"
                            : "#7a4e0c",
                      }}
                    >
                      {amountError
                        ? amountError
                        : parsedAmountMicro
                          ? `= ${formatMicroGrouped(parsedAmountMicro)} ${
                              selectedRail === "evm-erc20-base-sepolia"
                                ? "microUSDC"
                                : "microCCD"
                            }${
                              selectedMandate &&
                              selectedMandate.currency === selectedRailCurrency
                                ? ` · Avail ${formatAllowanceCompact(selectedMandate.availableMinor, selectedMandate.currency)}`
                                : ""
                            }`
                          : `Enter positive ${selectedRailCurrency} (max 6 decimals)`}
                    </span>
                  </label>
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "11.5px",
                      color: "#5b6470",
                    }}
                  >
                    <span>Memo (optional)</span>
                    <input
                      type="text"
                      value={memo}
                      onChange={(e) => setMemo(e.target.value)}
                      placeholder="Invoice or purpose"
                      style={{
                        background: "#fff",
                        border: "1px solid #d5d8d0",
                        borderRadius: "8px",
                        padding: "7px 8px",
                        fontSize: "12.5px",
                        color: "#11161c",
                      }}
                    />
                  </label>
                </>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <label
                className="flex items-center gap-2 min-w-0"
                style={{
                  fontSize: "12px",
                  lineHeight: 1.4,
                  color: "#11161c",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  className="shrink-0"
                  checked={requireApproval}
                  onChange={(e) => setRequireApproval(e.target.checked)}
                  style={{
                    width: "16px",
                    height: "16px",
                    minWidth: "16px",
                    margin: 0,
                    padding: 0,
                    flexShrink: 0,
                    accentColor: "#0d131a",
                    boxShadow: "none",
                    cursor: "pointer",
                  }}
                />
                <span className="min-w-0" style={{ overflowWrap: "break-word" }}>
                  Require Step-Up Human Approval (
                  <code style={{ fontFamily: "var(--font-mono)" }}>
                    requireApproval
                  </code>
                  )
                </span>
              </label>

              <button
                type="button"
                className="shrink-0 whitespace-nowrap"
                disabled={execBusy}
                onClick={() => void handleUnifiedExecute()}
                style={{
                  background: "#0d131a",
                  color: "#fff",
                  border: "1px solid #0d131a",
                  borderRadius: "10px",
                  padding: "8px 14px",
                  fontSize: "12.5px",
                  fontWeight: 500,
                  cursor: execBusy ? "not-allowed" : "pointer",
                  opacity: execBusy ? 0.6 : 1,
                }}
              >
                {execBusy
                  ? "Evaluating Firewall…"
                  : demoMode
                    ? "Simulate via Policy Firewall"
                    : authenticated
                      ? "Execute via Policy Firewall"
                      : "Connect Wallet to Execute"}
              </button>
            </div>

            {execFeedback && (
              <div
                role="status"
                style={{
                  position: "relative",
                  padding: "10px 32px 10px 12px",
                  borderRadius: "10px",
                  fontSize: "12px",
                  lineHeight: 1.5,
                  border:
                    execFeedback.kind === "settled"
                      ? "1px solid #a8dfc8"
                      : execFeedback.kind === "pending"
                        ? "1px solid #e6c68a"
                        : "1px solid #f5b5b0",
                  background:
                    execFeedback.kind === "settled"
                      ? "#ddf3ea"
                      : execFeedback.kind === "pending"
                        ? "#fff9ec"
                        : "#ffebe9",
                  color:
                    execFeedback.kind === "settled"
                      ? "#0b6b4f"
                      : execFeedback.kind === "pending"
                        ? "#7a4e0c"
                        : "#b3261e",
                }}
              >
                <button
                  type="button"
                  aria-label="Dismiss status message"
                  onClick={() => setExecFeedback(null)}
                  style={{
                    position: "absolute",
                    top: "8px",
                    right: "8px",
                    width: "22px",
                    height: "22px",
                    borderRadius: "999px",
                    border: "1px solid currentColor",
                    background: "transparent",
                    color: "inherit",
                    opacity: 0.72,
                    fontSize: "13px",
                    lineHeight: 1,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  ×
                </button>
                {execFeedback.kind === "settled" && (
                  <div style={{ display: "grid", gap: "4px" }}>
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "6px",
                      }}
                    >
                      {(execFeedback.isSimulated ||
                        isSimulatedTxId(execFeedback.txHash)) && (
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "1px 6px",
                            borderRadius: "999px",
                            background: "#fff4db",
                            color: "#3b2705",
                            border: "1px solid #e0b45c",
                          }}
                        >
                          SIMULATED
                        </span>
                      )}
                      <strong>
                        {execFeedback.isSimulated ||
                        isSimulatedTxId(execFeedback.txHash)
                          ? execFeedback.idempotentReplay
                            ? "SIMULATED IDEMPOTENT REPLAY (200)"
                            : "SIMULATED SETTLEMENT (200 — NO ON-CHAIN TX)"
                          : execFeedback.idempotentReplay
                            ? "IDEMPOTENT REPLAY (200)"
                            : "SETTLED ON-CHAIN (200)"}{" "}
                        · {execFeedback.rail}
                      </strong>
                    </div>
                    <span>
                      {execFeedback.amountMinor && execFeedback.asset
                        ? formatMinorWithAsset(
                            execFeedback.amountMinor,
                            execFeedback.asset,
                          )
                        : ""}{" "}
                      {execFeedback.txHash && (
                        <>
                          ·{" "}
                          {execFeedback.isSimulated ||
                          isSimulatedTxId(execFeedback.txHash) ? (
                            <>
                              Sim ID{" "}
                              <code style={{ fontFamily: "var(--font-mono)" }}>
                                {execFeedback.txHash}
                              </code>
                            </>
                          ) : execFeedback.explorerUrl ? (
                            <>
                              Tx{" "}
                              <a
                                href={execFeedback.explorerUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{
                                  color: "inherit",
                                  fontFamily: "var(--font-mono)",
                                  textDecoration: "underline",
                                }}
                              >
                                {shortValue(execFeedback.txHash, 10, 8)} ↗
                              </a>
                            </>
                          ) : (
                            <>
                              Tx{" "}
                              <code>{shortValue(execFeedback.txHash, 10, 8)}</code>
                            </>
                          )}
                        </>
                      )}
                    </span>
                  </div>
                )}

                {execFeedback.kind === "pending" && (
                  <div style={{ display: "grid", gap: "4px" }}>
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "6px",
                      }}
                    >
                      {execFeedback.isSimulated && (
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "1px 6px",
                            borderRadius: "999px",
                            background: "#fff4db",
                            color: "#3b2705",
                            border: "1px solid #e0b45c",
                          }}
                        >
                          SIMULATED
                        </span>
                      )}
                      <strong>
                        PENDING_APPROVAL (202) · EU AI Act Art. 14 Step-Up Queued
                      </strong>
                    </div>
                    <span>
                      Approval ID:{" "}
                      <code style={{ fontFamily: "var(--font-mono)" }}>
                        {execFeedback.approvalId}
                      </code>{" "}
                      {execFeedback.expiresAt
                        ? `· Expires ${new Date(execFeedback.expiresAt).toLocaleTimeString()}`
                        : ""}
                    </span>
                    <div>
                      <button
                        type="button"
                        onClick={() => setActiveTab("approvals")}
                        style={{
                          background: "#fff",
                          color: "#7a4e0c",
                          border: "1px solid #e6c68a",
                          borderRadius: "8px",
                          padding: "3px 9px",
                          fontSize: "11.5px",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        View in Step-Up Approvals Queue →
                      </button>
                    </div>
                  </div>
                )}

                {execFeedback.kind === "blocked" && (
                  <div style={{ display: "grid", gap: "3px" }}>
                    <strong>
                      {execFeedback.isSimulated
                        ? `SIMULATED BLOCK PRE-SIGN (${execFeedback.httpStatus})`
                        : `BLOCKED PRE-SIGN (${execFeedback.httpStatus})`}{" "}
                      · {execFeedback.error}
                    </strong>
                    {execFeedback.detail && <span>{execFeedback.detail}</span>}
                    {execFeedback.mandateCurrency &&
                      execFeedback.railCurrency && (
                        <span style={{ fontFamily: "var(--font-mono)", fontSize: "11px" }}>
                          Mandate: {execFeedback.mandateCurrency} ≠ Rail:{" "}
                          {execFeedback.railCurrency} · Gas: Not signed
                        </span>
                      )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: STEP-UP APPROVALS QUEUE */}
      {activeTab === "approvals" && (
        <div style={{ display: "grid", gap: "10px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
            }}
          >
            <span style={{ fontSize: "12.5px", color: "#5b6470" }}>
              {demoMode
                ? "Simulated EU AI Act Article 14 human oversight queue (local browser memory only)."
                : "EU AI Act Article 14 human oversight queue (15-min default TTL)."}
            </span>
            {!demoMode && (
              <button
                type="button"
                disabled={approvalsLoading || !authenticated}
                onClick={() => void refreshApprovals()}
                style={{
                  background: "#f3f4f1",
                  color: "#11161c",
                  border: "1px solid #d5d8d0",
                  borderRadius: "8px",
                  padding: "5px 10px",
                  fontSize: "12px",
                  fontWeight: 500,
                  cursor:
                    approvalsLoading || !authenticated
                      ? "not-allowed"
                      : "pointer",
                  opacity: approvalsLoading || !authenticated ? 0.55 : 1,
                }}
              >
                {approvalsLoading ? "Refreshing…" : "Refresh"}
              </button>
            )}
          </div>

          {mutationsLocked && (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: "10px",
                border: "1px solid #e6c68a",
                background: "#fff9ec",
                color: "#7a4e0c",
                fontSize: "12px",
              }}
            >
              <strong>Read-only Judge Sandbox:</strong> You can queue step-up
              approvals and inspect them here, but operator Approve / Reject
              mutations are locked in sandbox mode.
            </div>
          )}

          {!effectiveAuthenticated ? (
            <p style={{ margin: 0, fontSize: "12.5px", color: "#5b6470" }}>
              Connect your Concordium Wallet, open <code>/judge</code>, or start{" "}
              <strong>Interactive Demo Mode</strong> above to test step-up
              approvals.
            </p>
          ) : !demoMode && approvalsError ? (
            <p style={{ margin: 0, fontSize: "12.5px", color: "#b3261e" }}>
              {approvalsError}
            </p>
          ) : effectiveApprovals.length === 0 ? (
            <p style={{ margin: 0, fontSize: "12.5px", color: "#5b6470" }}>
              No step-up approval requests yet. Enable{" "}
              <code>requireApproval</code> in Tab 1 to queue one.
            </p>
          ) : (
            <div style={{ display: "grid", gap: "8px" }}>
              {effectiveApprovals.map((item) => {
                const badge = approvalBadgeColors(item.status);
                const busy = rowBusyId === item.id;
                const fb = rowFeedback[item.id];
                const isSimRow =
                  Boolean(item.isSimulated) || isSimulatedTxId(item.txHash);
                return (
                  <div
                    key={item.id}
                    style={{
                      padding: "12px",
                      borderRadius: "12px",
                      border: "1px solid #e4e6e0",
                      background: "#f9f9f7",
                      display: "grid",
                      gap: "6px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "8px",
                      }}
                    >
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          flexWrap: "wrap",
                        }}
                      >
                        {isSimRow && (
                          <span
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: "10px",
                              fontWeight: 700,
                              padding: "2px 6px",
                              borderRadius: "999px",
                              background: "#fff4db",
                              color: "#3b2705",
                              border: "1px solid #e0b45c",
                            }}
                          >
                            SIMULATED
                          </span>
                        )}
                        <span
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: "10.5px",
                            fontWeight: 600,
                            padding: "2px 8px",
                            borderRadius: "999px",
                            background: badge.bg,
                            color: badge.color,
                            border: `1px solid ${badge.border}`,
                          }}
                        >
                          {item.status}
                        </span>
                        <strong style={{ fontSize: "12.5px" }}>
                          {formatMinorWithAsset(
                            item.amountMinor,
                            item.currency,
                          )}
                        </strong>
                        <code
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: "11px",
                            color: "#5b6470",
                          }}
                        >
                          {item.rail}
                        </code>
                      </div>
                      <span
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "11px",
                          color: "#5b6470",
                        }}
                      >
                        Expires {new Date(item.expiresAt).toLocaleString()}
                      </span>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "12px",
                        fontSize: "11.5px",
                        color: "#5b6470",
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      <span title={item.destination}>
                        To: {shortValue(item.destination, 10, 6)}
                      </span>
                      <span title={item.requestId}>
                        Req: {shortValue(item.requestId, 12, 6)}
                      </span>
                      {item.txHash &&
                        (isSimRow ? (
                          <span
                            style={{
                              color: "#0b6b4f",
                              fontWeight: 600,
                            }}
                          >
                            SIMULATED · <code>{item.txHash}</code>
                          </span>
                        ) : (
                          <a
                            href={buildApprovalExplorerUrl(
                              item.rail,
                              item.txHash,
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              color: "#0b6b4f",
                              textDecoration: "underline",
                            }}
                          >
                            Tx {shortValue(item.txHash, 8, 6)} ↗
                          </a>
                        ))}
                    </div>

                    {item.status === "PENDING" && (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          flexWrap: "wrap",
                          marginTop: "4px",
                        }}
                      >
                        <button
                          type="button"
                          disabled={mutationsLocked || busy}
                          title={
                            mutationsLocked
                              ? "Read-only Judge Sandbox"
                              : demoMode
                                ? "Simulate approval and local allowance deduction (no real funds)"
                                : "Approve and execute this payment on-chain"
                          }
                          onClick={() =>
                            void handleApprovalDecision(item.id, "approve")
                          }
                          style={{
                            background: "#0d131a",
                            color: "#fff",
                            border: "1px solid #0d131a",
                            borderRadius: "8px",
                            padding: "5px 11px",
                            fontSize: "12px",
                            fontWeight: 500,
                            cursor:
                              mutationsLocked || busy
                                ? "not-allowed"
                                : "pointer",
                            opacity: mutationsLocked || busy ? 0.5 : 1,
                          }}
                        >
                          {busy ? "Working…" : "Approve & Execute"}
                        </button>
                        <button
                          type="button"
                          disabled={mutationsLocked || busy}
                          title={
                            mutationsLocked
                              ? "Read-only Judge Sandbox"
                              : "Reject this payment without moving funds"
                          }
                          onClick={() =>
                            void handleApprovalDecision(item.id, "reject")
                          }
                          style={{
                            background: "#fff",
                            color: "#b3261e",
                            border: "1px solid #f5b5b0",
                            borderRadius: "8px",
                            padding: "5px 11px",
                            fontSize: "12px",
                            fontWeight: 500,
                            cursor:
                              mutationsLocked || busy
                                ? "not-allowed"
                                : "pointer",
                            opacity: mutationsLocked || busy ? 0.5 : 1,
                          }}
                        >
                          Reject
                        </button>
                        {mutationsLocked && (
                          <span style={{ fontSize: "11.5px", color: "#7a4e0c" }}>
                            Read-only Judge Sandbox
                          </span>
                        )}
                      </div>
                    )}

                    {fb && (
                      <span
                        style={{
                          fontSize: "11.5px",
                          color: fb.tone === "ok" ? "#0b6b4f" : "#b3261e",
                        }}
                      >
                        {fb.text}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CONNECT EXTERNAL AGENT (MCP) */}
      {activeTab === "mcp" && (
        <div style={{ display: "grid", gap: "12px" }}>
          {demoMode && (
            <div
              role="status"
              style={{
                padding: "9px 12px",
                borderRadius: "10px",
                border: "1px solid #e0b45c",
                background: "#fff4db",
                color: "#3b2705",
                fontSize: "12px",
              }}
            >
              <strong>Interactive Demo Mode is browser-local:</strong> Live MCP
              endpoints (<code>/api/mcp</code>) require a real authenticated
              session token. No simulated Bearer token is generated.
            </div>
          )}
          {mcpLoading ? (
            <p style={{ margin: 0, fontSize: "12.5px", color: "#5b6470" }}>
              Loading MCP server manifest…
            </p>
          ) : (
            <>
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: "12px",
                  border: "1px solid #e4e6e0",
                  background: "#f9f9f7",
                  display: "grid",
                  gap: "6px",
                  fontSize: "12px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <strong>
                    {mcpManifest?.name || "earmark-mcp"} v
                    {mcpManifest?.version || "2.0.0"}
                  </strong>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "11px",
                      color: "#0b6b4f",
                      background: "#ddf3ea",
                      border: "1px solid #a8dfc8",
                      borderRadius: "999px",
                      padding: "2px 8px",
                    }}
                  >
                    MCP {mcpManifest?.protocolVersion || "2025-03-26"} ·
                    Streamable HTTP
                  </span>
                </div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: "11.5px" }}>
                  Endpoint: <strong>{mcpEndpointUrl}</strong>
                </div>
                <div style={{ color: "#5b6470", fontSize: "11.5px" }}>
                  Auth: <code>Cookie: earmark_session=...</code> or{" "}
                  <code>Authorization: Bearer &lt;token&gt;</code>
                </div>
              </div>

              {/* SCOPED 24H MCP-AGENT TOKEN GENERATOR (REACT MEMORY ONLY) */}
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: "12px",
                  border: "1px solid #e4e6e0",
                  background: "#fff",
                  display: "grid",
                  gap: "10px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <div style={{ display: "grid", gap: "2px" }}>
                    <strong style={{ fontSize: "12.5px", color: "#11161c" }}>
                      Scoped 24h Agent Token (<code>mcp-agent</code>)
                    </strong>
                    <span style={{ fontSize: "11.5px", color: "#5b6470" }}>
                      Kept in browser memory only (never stored in{" "}
                      <code>localStorage</code>). Cannot approve or reject
                      Step-Up requests (<code>403 MCP_TOKEN_CANNOT_APPROVE</code>
                      ).
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={!authenticated || demoMode || mcpTokenBusy}
                    onClick={() => void handleGenerateMcpToken()}
                    style={{
                      background:
                        !authenticated || demoMode ? "#f3f4f1" : "#0d131a",
                      color: !authenticated || demoMode ? "#5b6470" : "#fff",
                      border:
                        !authenticated || demoMode
                          ? "1px solid #d5d8d0"
                          : "1px solid #0d131a",
                      borderRadius: "8px",
                      padding: "6px 12px",
                      fontSize: "12px",
                      fontWeight: 500,
                      cursor:
                        !authenticated || demoMode || mcpTokenBusy
                          ? "not-allowed"
                          : "pointer",
                      opacity:
                        !authenticated || demoMode || mcpTokenBusy ? 0.65 : 1,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {mcpTokenBusy
                      ? "Generating…"
                      : mcpTokenData
                        ? "Regenerate 24h MCP Token"
                        : "Generate 24h MCP Token"}
                  </button>
                </div>

                {!authenticated && !demoMode && (
                  <p
                    style={{
                      margin: 0,
                      fontSize: "11.5px",
                      color: "#5b6470",
                    }}
                  >
                    Sign in with an EVM wallet (SIWE), Concordium Wallet, or{" "}
                    <code>/judge</code> to mint a 24h Bearer token. The{" "}
                    <strong>curl Smoke Test</strong> tab below works immediately
                    with zero authentication.
                  </p>
                )}

                {mcpTokenError && (
                  <p
                    role="alert"
                    style={{
                      margin: 0,
                      fontSize: "11.5px",
                      color: "#b3261e",
                    }}
                  >
                    {mcpTokenError}
                  </p>
                )}

                {mcpTokenData && (
                  <div style={{ display: "grid", gap: "8px" }}>
                    {mcpTokenData.readOnlySandbox && (
                      <div
                        role="status"
                        style={{
                          padding: "8px 10px",
                          borderRadius: "8px",
                          border: "1px solid #e6c68a",
                          background: "#fff9ec",
                          color: "#7a4e0c",
                          fontSize: "11.5px",
                          lineHeight: 1.4,
                        }}
                      >
                        <strong>Read-only /judge sandbox token:</strong>{" "}
                        Generated from <code>judge-sandbox</code>. Read tools
                        work, and write mutations remain sandbox-restricted.
                      </div>
                    )}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "8px",
                        padding: "8px 10px",
                        borderRadius: "8px",
                        border: "1px solid #e4e6e0",
                        background: "#f9f9f7",
                      }}
                    >
                      <code
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "11.5px",
                          color: "#11161c",
                          flex: "1 1 200px",
                          minWidth: 0,
                          wordBreak: "break-all",
                        }}
                      >
                        {mcpTokenVisible ? mcpTokenData.token : maskedMcpToken}
                      </code>
                      <div style={{ display: "inline-flex", gap: "6px" }}>
                        <button
                          type="button"
                          onClick={() => setMcpTokenVisible((v) => !v)}
                          style={{
                            background: "#fff",
                            color: "#11161c",
                            border: "1px solid #d5d8d0",
                            borderRadius: "6px",
                            padding: "4px 9px",
                            fontSize: "11.5px",
                            fontWeight: 500,
                            cursor: "pointer",
                          }}
                        >
                          {mcpTokenVisible ? "Hide" : "Show"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyMcpToken()}
                          style={{
                            background: "#0d131a",
                            color: "#fff",
                            border: "1px solid #0d131a",
                            borderRadius: "6px",
                            padding: "4px 9px",
                            fontSize: "11.5px",
                            fontWeight: 500,
                            cursor: "pointer",
                          }}
                        >
                          {copiedToken ? "Copied!" : "Copy"}
                        </button>
                      </div>
                    </div>
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "11px",
                        color: "#5b6470",
                      }}
                    >
                      Scope: mcp-agent · Expires{" "}
                      {new Date(mcpTokenData.expiresAt).toLocaleString()} ·
                      Auto-injected into copy snippets below
                    </span>
                  </div>
                )}
              </div>

              {/* QUICKSTART COPY-PASTE SUB-TABS */}
              <div style={{ display: "grid", gap: "8px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <div
                    role="tablist"
                    aria-label="MCP Quickstart Snippets"
                    style={{
                      display: "inline-flex",
                      flexWrap: "wrap",
                      gap: "6px",
                    }}
                  >
                    {(
                      [
                        ["claude", "Claude Code"],
                        ["cursor", "Cursor / JSON"],
                        ["curl", "curl Smoke Test"],
                      ] as const
                    ).map(([id, label]) => {
                      const active = mcpSnippetTab === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setMcpSnippetTab(id);
                            setCopiedConfig(false);
                          }}
                          style={{
                            background: active ? "#0d131a" : "#f3f4f1",
                            color: active ? "#fff" : "#11161c",
                            border: active
                              ? "1px solid #0d131a"
                              : "1px solid #e4e6e0",
                            borderRadius: "8px",
                            padding: "5px 10px",
                            fontSize: "11.5px",
                            fontWeight: 500,
                            cursor: "pointer",
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyMcpConfig()}
                    style={{
                      background: "#0d131a",
                      color: "#fff",
                      border: "1px solid #0d131a",
                      borderRadius: "8px",
                      padding: "5px 11px",
                      fontSize: "11.5px",
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    {copiedConfig
                      ? "Copied!"
                      : mcpSnippetTab === "claude"
                        ? "Copy Command"
                        : mcpSnippetTab === "cursor"
                          ? "Copy mcp.json"
                          : "Copy curl"}
                  </button>
                </div>
                {mcpSnippetTab === "curl" && (
                  <span style={{ fontSize: "11.5px", color: "#0b6b4f" }}>
                    Zero auth required — calls{" "}
                    <code>earmark_list_rails</code> live right now.
                  </span>
                )}
                {mcpSnippetTab !== "curl" && mcpTokenData && !mcpTokenVisible && (
                  <span style={{ fontSize: "11px", color: "#5b6470" }}>
                    Token masked on screen; clicking Copy copies your active
                    24h token.
                  </span>
                )}
                <pre
                  style={{
                    margin: 0,
                    padding: "12px",
                    borderRadius: "10px",
                    border: "1px solid #e4e6e0",
                    background: "#f9f9f7",
                    fontFamily: "var(--font-mono)",
                    fontSize: "11.5px",
                    lineHeight: 1.45,
                    overflowX: "auto",
                    color: "#11161c",
                  }}
                >
                  {activeSnippetDisplay}
                </pre>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <strong style={{ fontSize: "12.5px" }}>
                  Registered Tools ({mcpManifest?.tools.length ?? 0})
                </strong>
                <div style={{ display: "grid", gap: "6px" }}>
                  {(mcpManifest?.tools ?? []).map((tool) => (
                    <div
                      key={tool.name}
                      style={{
                        padding: "9px 12px",
                        borderRadius: "10px",
                        border: "1px solid #e4e6e0",
                        background: "#fff",
                        display: "grid",
                        gap: "2px",
                      }}
                    >
                      <code
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "12px",
                          fontWeight: 600,
                          color: "#0d131a",
                        }}
                      >
                        {tool.name}
                      </code>
                      <span
                        style={{
                          fontSize: "12px",
                          color: "#5b6470",
                          lineHeight: 1.4,
                        }}
                      >
                        {tool.description}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
