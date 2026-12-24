"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  onDemoModeChange,
}: {
  authenticated: boolean;
  isJudgeSandbox: boolean;
  onPaymentSettled?: () => void;
  onRequestConnect?: () => void;
  onDemoModeChange?: (active: boolean) => void;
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
  const [demoSequenceRunning, setDemoSequenceRunning] = useState(false);
  const [demoSequenceSteps, setDemoSequenceSteps] = useState<
    Array<{
      step: 1 | 2 | 3;
      title: string;
      status: "allowed" | "blocked" | "held";
      httpStatus: number;
      summary: string;
      code: string;
    }>
  >([]);
  const demoTimersRef = useRef<number[]>([]);
  const [judgePanelOpen, setJudgePanelOpen] = useState(false);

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
  const [lastCcdRail, setLastCcdRail] = useState<
    "x402-concordium" | "direct-transfer-concordium"
  >("x402-concordium");
  const [toolId, setToolId] = useState<string>("market-pulse");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [amountCcdInput, setAmountCcdInput] = useState("0.01");
  const [amountUsdcInput, setAmountUsdcInput] = useState("0.10");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  const [memoOpen, setMemoOpen] = useState(false);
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
    const handleStartDemo = () => {
      enterDemoMode();
      document
        .getElementById("demo-section")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const handleOpenJudgePanel = () => {
      setJudgePanelOpen(true);
      setTimeout(() => {
        document
          .getElementById("judge-panel")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 40);
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    window.addEventListener("earmark:open-firewall-tab", handleOpenTab);
    window.addEventListener("earmark:start-demo", handleStartDemo);
    window.addEventListener("earmark:open-judge-panel", handleOpenJudgePanel);
    return () => {
      window.removeEventListener("hashchange", syncFromHash);
      window.removeEventListener("earmark:open-firewall-tab", handleOpenTab);
      window.removeEventListener("earmark:start-demo", handleStartDemo);
      window.removeEventListener(
        "earmark:open-judge-panel",
        handleOpenJudgePanel,
      );
      for (const timerId of demoTimersRef.current) {
        window.clearTimeout(timerId);
      }
      demoTimersRef.current = [];
    };
  }, []);

  useEffect(() => {
    onDemoModeChange?.(demoMode);
  }, [demoMode, onDemoModeChange]);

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
  const usdcMandate =
    effectiveMandates.find((m) => m.currency === "USDC") ?? null;
  const ccdMandate =
    effectiveMandates.find((m) => m.currency === "CCD") ?? null;
  const selectedRailCurrency = currencyForRail(selectedRail);
  const activeAmountInput =
    selectedRail === "evm-erc20-base-sepolia"
      ? amountUsdcInput
      : amountCcdInput;
  const parsedAmountMicro = parseDecimalToMicroUnits(activeAmountInput);
  const trimmedRecipient = recipientAddress.trim();
  const isRecipientValid =
    selectedRail === "evm-erc20-base-sepolia"
      ? /^0x[0-9a-fA-F]{40}$/.test(trimmedRecipient) &&
        trimmedRecipient.toLowerCase() !==
          "0x0000000000000000000000000000000000000000"
      : /^[1-9A-HJ-NP-Za-km-z]{50}$/.test(trimmedRecipient);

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

  function clearDemoTimers() {
    if (typeof window === "undefined") return;
    for (const timerId of demoTimersRef.current) {
      window.clearTimeout(timerId);
    }
    demoTimersRef.current = [];
  }

  function resetDemoMode() {
    clearDemoTimers();
    setDemoSequenceRunning(false);
    setDemoSequenceSteps([]);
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
    clearDemoTimers();
    setDemoSequenceRunning(false);
    setDemoSequenceSteps([]);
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

  function runDemoSequence() {
    clearDemoTimers();
    const baseState = createDemoFirewallState();
    setDemoMode(true);
    setDemoSelectedMandateId(baseState.mandates[0]?.id ?? "sim-demo-usdc");
    setSelectedRail("evm-erc20-base-sepolia");
    setRecipientAddress(DEMO_USDC_RECIPIENT);
    setAmountUsdcInput("0.10");
    setAllowMismatch(false);
    setRequireApproval(false);
    setExecFeedback(null);
    setAmountError(null);
    setRowFeedback({});
    setActiveTab("rails");
    setDemoState(baseState);
    setDemoSequenceSteps([]);
    setDemoSequenceRunning(true);

    const step1Out = simulateDemoExecute(baseState, {
      rail: "evm-erc20-base-sepolia",
      requestId: `demo-seq-1-${generateIntentKey().slice(0, 8)}`,
      mandateId: "sim-demo-usdc",
      recipientAddress: DEMO_USDC_RECIPIENT,
      amountMinor: "100000",
      memo: "Approved vendor invoice ($0.10 USDC)",
    });

    const step2Out = simulateDemoExecute(step1Out.state, {
      rail: "evm-erc20-base-sepolia",
      requestId: `demo-seq-2-${generateIntentKey().slice(0, 8)}`,
      mandateId: "sim-demo-usdc",
      recipientAddress: DEMO_USDC_UNAPPROVED_RECIPIENT,
      amountMinor: "250000",
      memo: "Prompt-injected attacker address ($0.25 USDC)",
    });

    const step3Out = simulateDemoExecute(step2Out.state, {
      rail: "evm-erc20-base-sepolia",
      requestId: `demo-seq-3-${generateIntentKey().slice(0, 8)}`,
      mandateId: "sim-demo-usdc",
      recipientAddress: DEMO_USDC_RECIPIENT,
      amountMinor: "1500000",
      memo: "High-value transfer ($1.50 USDC)",
      requireApproval: true,
    });

    const s1Card = {
      step: 1 as const,
      title: "1. Payment allowed",
      status: "allowed" as const,
      httpStatus: step1Out.result.httpStatus,
      summary: `0.10 USDC within budget & allowlist · simulated receipt ${step1Out.result.txHash ?? "sim_tx_0001"}`,
      code: "SETTLED (200)",
    };

    const s2Card = {
      step: 2 as const,
      title: "2. Payment blocked",
      status: "blocked" as const,
      httpStatus: step2Out.result.httpStatus,
      summary:
        step2Out.result.detail ||
        "Unapproved recipient rejected before signing — $0.00 deducted.",
      code: `${step2Out.result.error ?? "UNAPPROVED_MERCHANT"} (${step2Out.result.httpStatus})`,
    };

    const s3Card = {
      step: 3 as const,
      title: "3. Payment held for approval",
      status: "held" as const,
      httpStatus: step3Out.result.httpStatus,
      summary: `1.50 USDC paused in Human-in-the-loop approval queue (${step3Out.result.approvalId ?? "sim_apr_0001"}) — zero funds moved until approved.`,
      code: `PENDING_APPROVAL (${step3Out.result.httpStatus})`,
    };

    // Reveal step 1 immediately, then step 2 and step 3 sequentially
    setDemoState(step1Out.state);
    setDemoSequenceSteps([s1Card]);

    if (typeof window !== "undefined") {
      const t2 = window.setTimeout(() => {
        setDemoState(step2Out.state);
        setDemoSequenceSteps([s1Card, s2Card]);
      }, 650);
      const t3 = window.setTimeout(() => {
        setDemoState(step3Out.state);
        setDemoSequenceSteps([s1Card, s2Card, s3Card]);
        setDemoSequenceRunning(false);
        setIdempotencyKey(generateIntentKey());
      }, 1300);
      demoTimersRef.current = [t2, t3];
    } else {
      setDemoState(step3Out.state);
      setDemoSequenceSteps([s1Card, s2Card, s3Card]);
      setDemoSequenceRunning(false);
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
            {demoMode
              ? "Interactive Demo · Simulation (runs in your browser)"
              : "Spend Control Firewall"}
          </h3>
          <p
            style={{
              margin: "3px 0 0",
              fontSize: "12.5px",
              color: "#5b6470",
            }}
          >
            Test budgets, merchant allowlists, and Human-in-the-loop approval
            enforced outside the AI.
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
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              color: demoMode ? "#7a4e0c" : "#5b6470",
              background: demoMode ? "#fff4db" : "#f3f4f1",
              border: demoMode ? "1px solid #e0b45c" : "1px solid #e4e6e0",
              borderRadius: "999px",
              padding: "3px 10px",
            }}
          >
            {demoMode
              ? "Simulation (runs in your browser)"
              : authenticated
                ? "Live server enforcement"
                : "Ready"}
          </span>
        </div>
      </div>

      {demoMode ? (
        <div
          role="status"
          style={{
            display: "grid",
            gap: "10px",
            padding: "12px 14px",
            marginBottom: "14px",
            borderRadius: "14px",
            background: "#fff4db",
            border: "1px solid #e0b45c",
            color: "#3b2705",
            fontSize: "12px",
            lineHeight: 1.4,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px 12px",
            }}
          >
            <span>
              <strong>Demo mode:</strong> no real funds or on-chain
              transactions.
            </span>
            <div style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
              <button
                type="button"
                disabled={demoSequenceRunning}
                onClick={runDemoSequence}
                style={{
                  background: "#0d131a",
                  color: "#fff",
                  border: "1px solid #0d131a",
                  borderRadius: "8px",
                  padding: "5px 11px",
                  fontSize: "11.5px",
                  fontWeight: 600,
                  cursor: demoSequenceRunning ? "not-allowed" : "pointer",
                  opacity: demoSequenceRunning ? 0.65 : 1,
                }}
              >
                {demoSequenceRunning
                  ? "Running 3-step demo…"
                  : demoSequenceSteps.length === 3
                    ? "Re-run 30s Demo Sequence"
                    : "Run 30s Demo Sequence"}
              </button>
              <button
                type="button"
                onClick={resetDemoMode}
                style={{
                  background: "#fff",
                  color: "#11161c",
                  border: "1px solid #d5b473",
                  borderRadius: "8px",
                  padding: "5px 10px",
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
                  background: "#fff",
                  color: "#3b2705",
                  border: "1px solid #d5b473",
                  borderRadius: "8px",
                  padding: "5px 10px",
                  fontSize: "11.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Exit Demo
              </button>
            </div>
          </div>

          {demoSequenceSteps.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {demoSequenceSteps.map((s) => {
                const bg =
                  s.status === "allowed"
                    ? "#ddf3ea"
                    : s.status === "blocked"
                      ? "#ffebe9"
                      : "#fff";
                const border =
                  s.status === "allowed"
                    ? "#a8dfc8"
                    : s.status === "blocked"
                      ? "#f5b5b0"
                      : "#e6c68a";
                const accent =
                  s.status === "allowed"
                    ? "#0b6b4f"
                    : s.status === "blocked"
                      ? "#b3261e"
                      : "#7a4e0c";
                return (
                  <div
                    key={s.step}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "10px",
                      background: bg,
                      border: `1px solid ${border}`,
                      color: "#11161c",
                      display: "grid",
                      gap: "4px",
                      alignContent: "start",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                        flexWrap: "wrap",
                      }}
                    >
                      <strong style={{ fontSize: "12px", color: accent }}>
                        {s.title}
                      </strong>
                      <code
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "10.5px",
                          fontWeight: 600,
                          color: accent,
                        }}
                      >
                        {s.code}
                      </code>
                    </div>
                    <span style={{ fontSize: "11.5px", lineHeight: 1.4, color: "#11161c" }}>
                      {s.summary}
                    </span>
                    {s.status === "held" && (
                      <div style={{ marginTop: "2px" }}>
                        <button
                          type="button"
                          onClick={() => setActiveTab("approvals")}
                          style={{
                            background: "#fff9ec",
                            color: "#7a4e0c",
                            border: "1px solid #e6c68a",
                            borderRadius: "7px",
                            padding: "3px 8px",
                            fontSize: "11px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Open Human-in-the-loop queue →
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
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
              Simulation (runs in your browser) — try it without a wallet
            </strong>
            <span style={{ fontSize: "12px", color: "#5b6470" }}>
              Test allowed payments, blocked recipients, and Human-in-the-loop
              approval locally in your browser.
            </span>
          </div>
          <button
            type="button"
            onClick={enterDemoMode}
            style={{
              background: "#fff",
              color: "#11161c",
              border: "1px solid #d5d8d0",
              borderRadius: "10px",
              padding: "7px 13px",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Start Browser Simulation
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
            Want to test budget blocks and Human-in-the-loop approval without
            sandbox read-only locks?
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
            Start Browser Simulation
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
        <div style={{ display: "grid", gap: "18px" }}>
          {/* 2-COLUMN SELECTABLE BALANCE CARDS (USDC & CCD) */}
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
              <strong
                style={{
                  fontSize: "11.5px",
                  fontFamily: "var(--font-mono)",
                  letterSpacing: "0.05em",
                  textTransform: "uppercase",
                  color: "#5b6470",
                }}
              >
                Select Asset &amp; Budget
              </strong>
              <div style={{ display: "inline-flex", alignItems: "center", gap: "10px" }}>
                <button
                  type="button"
                  disabled={mutationsLocked || !effectiveAuthenticated}
                  title={
                    mutationsLocked
                      ? "Read-only Judge Sandbox"
                      : "Create or rotate spending mandate"
                  }
                  onClick={() => {
                    setUsdcFormOpen((open) => !open);
                    setUsdcFormFeedback(null);
                  }}
                  style={{
                    background: "transparent",
                    color:
                      mutationsLocked || !effectiveAuthenticated
                        ? "#8a94a0"
                        : "#5b6470",
                    border: "none",
                    padding: 0,
                    fontSize: "12px",
                    fontWeight: 500,
                    textDecoration: "underline",
                    textUnderlineOffset: "3px",
                    cursor:
                      mutationsLocked || !effectiveAuthenticated
                        ? "not-allowed"
                        : "pointer",
                  }}
                >
                  {usdcFormOpen ? "Close mandate form" : "Create / Rotate mandate"}
                </button>
                {mutationsLocked && (
                  <span style={{ fontSize: "11px", color: "#7a4e0c" }}>
                    Read-only sandbox
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(
                [
                  {
                    currency: "USDC" as const,
                    networkLabel: "Base Sepolia",
                    mandate: usdcMandate,
                    active: selectedRailCurrency === "USDC",
                    onSelect: () => {
                      handleRailChange("evm-erc20-base-sepolia");
                    },
                  },
                  {
                    currency: "CCD" as const,
                    networkLabel: "Concordium Testnet",
                    mandate: ccdMandate,
                    active: selectedRailCurrency === "CCD",
                    onSelect: () => {
                      handleRailChange(lastCcdRail);
                    },
                  },
                ] as const
              ).map((card) => (
                <button
                  key={card.currency}
                  type="button"
                  aria-pressed={card.active}
                  onClick={card.onSelect}
                  style={{
                    textAlign: "left",
                    padding: "14px 16px",
                    borderRadius: "14px",
                    border: card.active
                      ? "1.5px solid #0d131a"
                      : "1px solid #e4e6e0",
                    background: card.active ? "#f9f9f7" : "#fff",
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
                      gap: "8px",
                    }}
                  >
                    <strong style={{ fontSize: "14px", color: "#11161c" }}>
                      {card.currency}
                    </strong>
                    <span
                      style={{
                        fontSize: "11px",
                        color: "#5b6470",
                      }}
                    >
                      {card.networkLabel}
                    </span>
                  </div>
                  <div
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "18px",
                      fontWeight: 600,
                      color: "#11161c",
                      lineHeight: 1.2,
                    }}
                  >
                    {!effectiveAuthenticated
                      ? "—"
                      : !demoMode && mandatesLoading && !card.mandate
                        ? "Loading…"
                        : card.mandate
                          ? formatAllowanceCompact(
                              card.mandate.availableMinor,
                              card.currency,
                            )
                          : "No active mandate"}
                  </div>
                  <span style={{ fontSize: "11.5px", color: "#5b6470" }}>
                    {card.active
                      ? card.currency === "CCD"
                        ? selectedRail === "x402-concordium"
                          ? "Active · x402 tools"
                          : "Active · Direct transfer"
                        : "Active · ERC-20 transfer"
                      : `Click to pay with ${card.currency}`}
                  </span>
                </button>
              ))}
            </div>

            {/* COMPACT x402 / DIRECT TRANSFER TOGGLE WHEN CCD IS SELECTED */}
            {selectedRailCurrency === "CCD" && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: "8px",
                }}
              >
                <span style={{ fontSize: "12px", color: "#5b6470" }}>
                  CCD mode
                </span>
                <div
                  role="group"
                  aria-label="CCD payment mode"
                  style={{
                    display: "inline-flex",
                    padding: "3px",
                    borderRadius: "10px",
                    background: "#f3f4f1",
                    border: "1px solid #e4e6e0",
                    gap: "3px",
                  }}
                >
                  {(
                    [
                      ["x402-concordium", "x402"],
                      ["direct-transfer-concordium", "Direct transfer"],
                    ] as const
                  ).map(([railId, label]) => {
                    const isModeActive = selectedRail === railId;
                    return (
                      <button
                        key={railId}
                        type="button"
                        aria-pressed={isModeActive}
                        onClick={() => {
                          setLastCcdRail(railId);
                          handleRailChange(railId);
                        }}
                        style={{
                          background: isModeActive ? "#0d131a" : "transparent",
                          color: isModeActive ? "#fff" : "#5b6470",
                          border: "none",
                          borderRadius: "7px",
                          padding: "4px 10px",
                          fontSize: "12px",
                          fontWeight: 500,
                          cursor: "pointer",
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* MANDATE STATUS MESSAGE: ONLY SHOWN ON CURRENCY MISMATCH */}
            {selectedMandate &&
              selectedMandate.currency !== selectedRailCurrency && (
                <div
                  role="status"
                  style={{
                    padding: "8px 12px",
                    borderRadius: "10px",
                    background: "#fff9ec",
                    border: "1px solid #e6c68a",
                    color: "#7a4e0c",
                    fontSize: "12px",
                    lineHeight: 1.4,
                  }}
                >
                  Currency mismatch: <strong>{selectedMandate.currency}</strong>{" "}
                  mandate active on <strong>{selectedRailCurrency}</strong> rail
                  (will block with <code>403 CURRENCY_MISMATCH</code>).
                </div>
              )}

            {usdcFormOpen && effectiveAuthenticated && !mutationsLocked && (
              <div
                style={{
                  padding: "12px",
                  borderRadius: "12px",
                  border: "1px solid #d5d8d0",
                  background: "#f9f9f7",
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
                    Approved Recipients (optional, comma or newline separated)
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
                    {usdcFormBusy ? "Saving…" : "Save USDC Mandate"}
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

          {/* CLEAN FLAT EXECUTE FORM (NO BOX-INSIDE-BOX FRAMING) */}
          <div
            style={{
              paddingTop: "14px",
              borderTop: "1px solid #eceee8",
              display: "grid",
              gap: "12px",
            }}
          >
            {selectedRail === "x402-concordium" ? (
              <label
                style={{
                  display: "grid",
                  gap: "4px",
                  fontSize: "12px",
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
                    borderRadius: "10px",
                    padding: "8px 10px",
                    fontSize: "13px",
                    color: "#11161c",
                  }}
                >
                  {X402_TOOL_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {ccdMandate && (
                  <span style={{ fontSize: "11.5px", color: "#5b6470" }}>
                    Available{" "}
                    {formatAllowanceCompact(ccdMandate.availableMinor, "CCD")}
                  </span>
                )}
              </label>
            ) : (
              <div style={{ display: "grid", gap: "10px" }}>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "12px",
                      color: "#5b6470",
                      alignContent: "start",
                    }}
                  >
                    <span>Recipient</span>
                    <div style={{ position: "relative" }}>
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
                          width: "100%",
                          background: "#fff",
                          border: "1px solid #d5d8d0",
                          borderRadius: "10px",
                          padding: "8px 32px 8px 10px",
                          fontSize: "12.5px",
                          fontFamily: "var(--font-mono)",
                          color: "#11161c",
                        }}
                      />
                      {isRecipientValid && (
                        <span
                          aria-label="Valid recipient address"
                          title="Valid recipient address"
                          style={{
                            position: "absolute",
                            right: "10px",
                            top: "50%",
                            transform: "translateY(-50%)",
                            color: "#0b6b4f",
                            fontSize: "14px",
                            fontWeight: 700,
                            pointerEvents: "none",
                            lineHeight: 1,
                          }}
                        >
                          ✓
                        </span>
                      )}
                    </div>
                  </label>

                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "12px",
                      color: "#5b6470",
                      alignContent: "start",
                    }}
                  >
                    <span>Amount ({selectedRailCurrency})</span>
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
                        width: "100%",
                        background: "#fff",
                        border: amountError
                          ? "1px solid #d92d20"
                          : "1px solid #d5d8d0",
                        borderRadius: "10px",
                        padding: "8px 10px",
                        fontSize: "12.5px",
                        fontFamily: "var(--font-mono)",
                        color: "#11161c",
                      }}
                    />
                    <span
                      style={{
                        fontSize: "11.5px",
                        color: amountError
                          ? "#b3261e"
                          : parsedAmountMicro
                            ? "#5b6470"
                            : "#7a4e0c",
                      }}
                    >
                      {amountError
                        ? amountError
                        : !parsedAmountMicro
                          ? `Enter a valid ${selectedRailCurrency} amount`
                          : selectedRailCurrency === "USDC" && usdcMandate
                            ? `Available ${formatAllowanceCompact(usdcMandate.availableMinor, "USDC")}`
                            : selectedRailCurrency === "CCD" && ccdMandate
                              ? `Available ${formatAllowanceCompact(ccdMandate.availableMinor, "CCD")}`
                              : `Available 0.00 ${selectedRailCurrency}`}
                    </span>
                  </label>
                </div>

                {/* COLLAPSIBLE + ADD MEMO */}
                {!memoOpen && !memo ? (
                  <div>
                    <button
                      type="button"
                      onClick={() => setMemoOpen(true)}
                      style={{
                        background: "transparent",
                        border: "none",
                        padding: 0,
                        fontSize: "12px",
                        fontWeight: 500,
                        color: "#5b6470",
                        cursor: "pointer",
                      }}
                    >
                      + Add memo
                    </button>
                  </div>
                ) : (
                  <label
                    style={{
                      display: "grid",
                      gap: "4px",
                      fontSize: "12px",
                      color: "#5b6470",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                      }}
                    >
                      <span>Memo (optional)</span>
                      <button
                        type="button"
                        onClick={() => {
                          setMemo("");
                          setMemoOpen(false);
                        }}
                        style={{
                          background: "transparent",
                          border: "none",
                          padding: 0,
                          fontSize: "11.5px",
                          color: "#5b6470",
                          cursor: "pointer",
                        }}
                      >
                        Hide
                      </button>
                    </div>
                    <input
                      type="text"
                      value={memo}
                      onChange={(e) => setMemo(e.target.value)}
                      placeholder="Invoice or purpose"
                      style={{
                        background: "#fff",
                        border: "1px solid #d5d8d0",
                        borderRadius: "10px",
                        padding: "8px 10px",
                        fontSize: "12.5px",
                        color: "#11161c",
                      }}
                    />
                  </label>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <label
                className="flex items-center gap-2 min-w-0"
                style={{
                  fontSize: "12.5px",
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
                  Require human approval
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
                        PENDING_APPROVAL (202) · Held for Human-in-the-loop approval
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
                        Review in Human-in-the-loop approval queue →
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

          {/* COLLAPSED RAIL DETAILS DISCLOSURE */}
          <details
            style={{
              paddingTop: "12px",
              borderTop: "1px solid #eceee8",
              fontSize: "12px",
              color: "#5b6470",
            }}
          >
            <summary
              style={{
                cursor: "pointer",
                fontWeight: 600,
                color: "#5b6470",
                userSelect: "none",
              }}
            >
              Rail details
            </summary>
            <div style={{ marginTop: "10px", display: "grid", gap: "8px" }}>
              {railsLoading && rails.length === 0 ? (
                <span>Loading registered rails…</span>
              ) : (
                rails.map((rail) => (
                  <div
                    key={rail.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "10px",
                      border: "1px solid #e4e6e0",
                      background: "#f9f9f7",
                      display: "grid",
                      gap: "4px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "6px",
                      }}
                    >
                      <strong style={{ color: "#11161c", fontSize: "12px" }}>
                        {rail.name}
                      </strong>
                      <code
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontSize: "11px",
                          color: "#5b6470",
                        }}
                      >
                        {rail.id} · {rail.network}
                      </code>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "6px",
                        fontSize: "11px",
                      }}
                    >
                      <span>{rail.asset}</span>
                      <span>·</span>
                      <span>
                        {rail.gasSponsored ? "Gas Sponsored" : "Self-Funded Gas"}
                      </span>
                      {rail.requiresAllowlist && (
                        <>
                          <span>·</span>
                          <span>Allowlist</span>
                        </>
                      )}
                      {rail.supportsMemo && (
                        <>
                          <span>·</span>
                          <span>Memo</span>
                        </>
                      )}
                      {rail.agentAddress && (
                        <>
                          <span>·</span>
                          {rail.agentExplorerUrl ? (
                            <a
                              href={rail.agentExplorerUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                fontFamily: "var(--font-mono)",
                                color: "#11161c",
                                textDecoration: "underline",
                              }}
                            >
                              {shortValue(rail.agentAddress, 8, 6)} ↗
                            </a>
                          ) : (
                            <code style={{ fontFamily: "var(--font-mono)" }}>
                              {shortValue(rail.agentAddress, 8, 6)}
                            </code>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </details>
        </div>
      )}

      {/* TAB 2: HUMAN-IN-THE-LOOP APPROVALS QUEUE */}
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
                ? "Simulation (runs in your browser) — Human-in-the-loop approval queue."
                : "Human-in-the-loop approval queue (15-min default TTL)."}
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

      {/* COLLAPSED TEST TOOLS DISCLOSURE */}
      <details
        id="judge-panel"
        open={judgePanelOpen}
        onToggle={(e) => setJudgePanelOpen(e.currentTarget.open)}
        style={{
          marginTop: "16px",
          paddingTop: "12px",
          borderTop: "1px solid #eceee8",
          fontSize: "12px",
          color: "#5b6470",
        }}
      >
        <summary
          style={{
            cursor: "pointer",
            fontWeight: 600,
            color: "#5b6470",
            userSelect: "none",
          }}
        >
          Test tools
        </summary>

        <div
          style={{
            marginTop: "10px",
            padding: "12px 14px",
            borderRadius: "12px",
            border: "1px solid #e4e6e0",
            background: "#f9f9f7",
            display: "grid",
            gap: "12px",
            fontSize: "12px",
            color: "#11161c",
          }}
        >
          <div style={{ display: "grid", gap: "8px" }}>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <label
                className="flex items-center gap-2 min-w-0"
                style={{ cursor: "pointer", color: "#11161c" }}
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
                <span>
                  Allow mismatch (test <code>403 CURRENCY_MISMATCH</code>{" "}
                  pre-sign blocks)
                </span>
              </label>
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "11px",
                  color: allowMismatch ? "#7a4e0c" : "#5b6470",
                }}
              >
                {allowMismatch ? "Mismatch ON" : "Auto-sync ON"}
              </span>
            </div>

            {allowMismatch && effectiveMandates.length > 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "6px",
                }}
              >
                <span style={{ fontSize: "11.5px", color: "#5b6470" }}>
                  Override mandate:
                </span>
                {effectiveMandates.map((m) => {
                  const isActive = m.id === effectiveSelectedMandateId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleMandateSelect(m)}
                      style={{
                        background: isActive ? "#0d131a" : "#fff",
                        color: isActive ? "#fff" : "#11161c",
                        border: isActive
                          ? "1px solid #0d131a"
                          : "1px solid #d5d8d0",
                        borderRadius: "8px",
                        padding: "3px 9px",
                        fontSize: "11.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {m.currency} ({formatAllowanceCompact(m.availableMinor, m.currency)})
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div
            style={{
              paddingTop: "8px",
              borderTop: "1px solid #e4e6e0",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
            }}
          >
            <span style={{ color: "#5b6470" }}>
              Recipient presets ({selectedRailCurrency}):
            </span>
            <div style={{ display: "inline-flex", flexWrap: "wrap", gap: "6px" }}>
              <button
                type="button"
                onClick={() => {
                  setActiveTab("rails");
                  if (selectedRail === "x402-concordium") {
                    setSelectedRail("direct-transfer-concordium");
                    setLastCcdRail("direct-transfer-concordium");
                  }
                  setRecipientAddress(
                    selectedRailCurrency === "USDC"
                      ? DEMO_USDC_UNAPPROVED_RECIPIENT
                      : DEMO_CCD_UNAPPROVED_RECIPIENT,
                  );
                  setIdempotencyKey(generateIntentKey());
                  setExecFeedback(null);
                }}
                style={{
                  background: "#fff",
                  border: "1px solid #f5b5b0",
                  borderRadius: "8px",
                  padding: "4px 10px",
                  fontSize: "11.5px",
                  fontWeight: 500,
                  color: "#b3261e",
                  cursor: "pointer",
                }}
              >
                Test unapproved recipient
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab("rails");
                  if (selectedRail === "x402-concordium") {
                    setSelectedRail("direct-transfer-concordium");
                    setLastCcdRail("direct-transfer-concordium");
                  }
                  setRecipientAddress(
                    selectedRailCurrency === "USDC"
                      ? DEMO_USDC_RECIPIENT
                      : DEMO_CCD_RECIPIENT,
                  );
                  setIdempotencyKey(generateIntentKey());
                  setExecFeedback(null);
                }}
                style={{
                  background: "#fff",
                  border: "1px solid #d5d8d0",
                  borderRadius: "8px",
                  padding: "4px 10px",
                  fontSize: "11.5px",
                  fontWeight: 500,
                  color: "#11161c",
                  cursor: "pointer",
                }}
              >
                Valid demo recipient
              </button>
            </div>
          </div>

          <div
            style={{
              paddingTop: "8px",
              borderTop: "1px solid #e4e6e0",
            }}
            className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
          >
            <span style={{ color: "#5b6470" }}>
              Idempotency key:{" "}
              <code
                style={{
                  fontFamily: "var(--font-mono)",
                  color: "#11161c",
                }}
              >
                {shortValue(idempotencyKey, 10, 6)}
              </code>
            </span>
            <button
              type="button"
              className="shrink-0 whitespace-nowrap"
              onClick={() => {
                setIdempotencyKey(generateIntentKey());
                setExecFeedback((prev) =>
                  prev?.kind === "pending" ? null : prev,
                );
              }}
              style={{
                background: "#fff",
                border: "1px solid #d5d8d0",
                borderRadius: "8px",
                padding: "4px 10px",
                fontSize: "11.5px",
                fontWeight: 500,
                color: "#11161c",
                cursor: "pointer",
              }}
            >
              New key
            </button>
          </div>

          <div
            style={{
              paddingTop: "8px",
              borderTop: "1px solid #e4e6e0",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
            }}
          >
            <span style={{ color: "#5b6470", lineHeight: 1.45 }}>
              Reviewing without a wallet? Open the pre-funded read-only{" "}
              <code>/judge</code> sandbox to inspect server-backed balances and
              verify fail-closed read-only locks.
            </span>
            <a
              href="/judge"
              style={{
                background: "#fff",
                color: "#11161c",
                border: "1px solid #d5d8d0",
                borderRadius: "8px",
                padding: "5px 11px",
                fontSize: "11.5px",
                fontWeight: 600,
                textDecoration: "none",
                whiteSpace: "nowrap",
              }}
            >
              Open /judge Sandbox →
            </a>
          </div>
        </div>
      </details>
    </section>
  );
}
