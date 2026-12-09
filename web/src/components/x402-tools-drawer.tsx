"use client";

import { useRef, useState } from "react";
import { downloadArticle12AuditJson } from "../lib/audit-export";
import {
  DUE_DILIGENCE_CHAIN_IDS,
  DUE_DILIGENCE_SAMPLE_PROMPT,
  FULL_STRESS_CHAIN_IDS,
  FULL_STRESS_SAMPLE_PROMPT,
  X402_TOOLS,
  formatMicroCcd,
  type X402ToolCategory,
  type X402ToolId,
} from "../lib/x402-tools";
import {
  ConcordiumPolicyReceiptStrip,
  shortConcordium,
} from "./concordium-settle";

function generateChainIntentId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `chain-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ChainStepResult {
  stepIndex: number;
  requestId?: string;
  policyVersion?: string;
  idempotentReplay?: boolean;
  toolId: X402ToolId;
  toolName: string;
  category: X402ToolCategory;
  priceMicroCcd: string;
  priceCcdLabel: string;
  dataSource: string;
  status: "SETTLED" | "BLOCKED";
  decision: "PASS" | "BLOCKED";
  reason: string;
  attemptId?: string;
  mandateId?: string;
  txHash?: string;
  explorerUrl?: string;
  network: string;
  rail?: string;
  remainingMicroCcd: string;
  consumedMicroCcd: string;
  capMicroCcd: string;
  fetchedAt: string;
  summary?: string;
  liveData?: Record<string, unknown>;
  fallbackUsed?: boolean;
}

export interface ChainExecutionResult {
  ok: boolean;
  requestId?: string;
  policyVersion?: string;
  concordiumAgentId?: string;
  agentAddress?: string;
  plannerSource: "gemini" | "deterministic";
  plannerSummary: string;
  instruction: string;
  plannedTools: X402ToolId[];
  steps: ChainStepResult[];
  settledCount: number;
  blockedAtStep: number | null;
  blockedReason?: string;
  mandateId?: string;
  consumedMicroCcd: string;
  capMicroCcd: string;
  remainingMicroCcd: string;
  totalSpentMicroCcd: string;
}

const CATEGORY_COLORS: Record<
  X402ToolCategory,
  { bg: string; border: string; text: string }
> = {
  "market-data": { bg: "#eef5fb", border: "#d2e3f4", text: "#1a4d7c" },
  security: { bg: "#fdf3eb", border: "#f1d7bf", text: "#8a4615" },
  compliance: { bg: "#edf7f2", border: "#cce7d7", text: "#1a6140" },
  compute: { bg: "#f4effb", border: "#dfd3f2", text: "#523285" },
};

export function X402ToolsDrawer({
  busy,
  onRunChain,
  onSelectPrompt,
}: {
  busy: boolean;
  onRunChain: (opts: {
    instruction: string;
    toolIds?: X402ToolId[];
    requestId?: string;
  }) => Promise<boolean> | void;
  onSelectPrompt: (prompt: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [chainIntentId, setChainIntentId] = useState<string>(() =>
    generateChainIntentId(),
  );
  const lastToolsKeyRef = useRef<string>(DUE_DILIGENCE_CHAIN_IDS.join(","));

  async function triggerChain(opts: {
    instruction: string;
    toolIds: X402ToolId[];
  }) {
    const toolsKey = opts.toolIds.join(",");
    let activeIntentId = chainIntentId;
    if (lastToolsKeyRef.current !== toolsKey) {
      lastToolsKeyRef.current = toolsKey;
      activeIntentId = generateChainIntentId();
      setChainIntentId(activeIntentId);
    }
    const completed = await onRunChain({
      ...opts,
      requestId: activeIntentId,
    });
    if (completed === true) {
      // Rotate chainIntentId after a completed run so the next distinct run gets a fresh ID.
      setChainIntentId(generateChainIntentId());
    }
  }

  return (
    <div
      style={{
        borderRadius: "14px",
        border: "1px solid #e4e6e0",
        background: "#f8f9f6",
        padding: "10px 12px",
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
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "8px",
            background: "transparent",
            border: 0,
            padding: 0,
            cursor: "pointer",
            color: "#11161c",
            fontSize: "12.5px",
            fontWeight: 600,
          }}
        >
          <span>Available x402 Tools (4)</span>
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              fontWeight: 500,
              color: "#5b6470",
              background: "#fff",
              border: "1px solid #e0e3dc",
              borderRadius: "999px",
              padding: "2px 8px",
            }}
          >
            {expanded ? "Hide ↑" : "Inspect ↓"}
          </span>
        </button>

        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "6px",
          }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void triggerChain({
                instruction: DUE_DILIGENCE_SAMPLE_PROMPT,
                toolIds: [...DUE_DILIGENCE_CHAIN_IDS],
              })
            }
            style={{
              borderRadius: "999px",
              border: "1px solid #1f5c3a",
              background: "#1f5c3a",
              color: "#fff",
              padding: "5px 11px",
              fontSize: "11.5px",
              fontWeight: 600,
              cursor: busy ? "not-allowed" : "pointer",
              opacity: busy ? 0.6 : 1,
            }}
          >
            Run Due Diligence Chain (3 live tools · 0.30 CCD)
          </button>
        </div>
      </div>

      {expanded ? (
        <div style={{ display: "grid", gap: "8px" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: "8px",
            }}
          >
            {X402_TOOLS.map((tool) => {
              const badge = CATEGORY_COLORS[tool.category];
              return (
                <div
                  key={tool.id}
                  style={{
                    borderRadius: "10px",
                    border: "1px solid #e4e6e0",
                    background: "#fff",
                    padding: "9px 10px",
                    display: "grid",
                    gap: "5px",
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
                      {tool.name}
                    </strong>
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "11px",
                        fontWeight: 600,
                        color: "#11161c",
                      }}
                    >
                      {tool.priceCcdLabel}
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "5px",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "10.5px",
                        padding: "1px 7px",
                        borderRadius: "999px",
                        background: badge.bg,
                        border: `1px solid ${badge.border}`,
                        color: badge.text,
                      }}
                    >
                      {tool.category}
                    </span>
                    <span style={{ fontSize: "11px", color: "#5b6470" }}>
                      {tool.dataSourceLabel}
                    </span>
                  </div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: "11px",
                      lineHeight: 1.4,
                      color: "#4a535e",
                    }}
                  >
                    {tool.description}
                  </p>
                </div>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
              paddingTop: "4px",
              borderTop: "1px dashed #dde0d8",
            }}
          >
            <span style={{ fontSize: "11px", color: "#5b6470" }}>
              Every step runs HTTP 402 → Neon deterministic policy → sponsored
              Concordium Testnet settlement.
            </span>
            <div style={{ display: "inline-flex", gap: "6px", flexWrap: "wrap" }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onSelectPrompt(DUE_DILIGENCE_SAMPLE_PROMPT)}
                style={{
                  borderRadius: "999px",
                  border: "1px solid #d5d8d0",
                  background: "#fff",
                  color: "#11161c",
                  padding: "4px 10px",
                  fontSize: "11px",
                  fontWeight: 500,
                  cursor: busy ? "not-allowed" : "pointer",
                }}
              >
                Fill 3-tool prompt
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void triggerChain({
                    instruction: FULL_STRESS_SAMPLE_PROMPT,
                    toolIds: [...FULL_STRESS_CHAIN_IDS],
                  })
                }
                style={{
                  borderRadius: "999px",
                  border: "1px solid #d5a34e",
                  background: "#fff9ef",
                  color: "#7a4e0c",
                  padding: "4px 10px",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: busy ? "not-allowed" : "pointer",
                }}
              >
                Test 4-Tool Cap Block (0.65 CCD)
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function X402ChainResultView({
  result,
  concordiumAgentId,
}: {
  result: ChainExecutionResult;
  concordiumAgentId?: string | undefined;
}) {
  const agentIdForExport =
    concordiumAgentId || result.concordiumAgentId || "concordium-agent";
  const totalPlannedSteps =
    result.plannedTools.length > 0
      ? result.plannedTools.length
      : result.steps.length;

  return (
    <div
      style={{
        display: "grid",
        gap: "10px",
        borderRadius: "14px",
        border: "1px solid #e1e4dc",
        background: "#fff",
        padding: "12px 14px",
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
          <strong style={{ fontSize: "13px", color: "#11161c" }}>
            Sequential x402 Tool Chain ({result.settledCount}/{totalPlannedSteps} settled)
          </strong>
          <span style={{ fontSize: "11.5px", color: "#5b6470" }}>
            Planner: {result.plannerSource === "gemini" ? "Gemini tool calling" : "Deterministic"} ·{" "}
            {result.plannerSummary}
          </span>
        </div>
        <div style={{ display: "inline-flex", gap: "6px", flexWrap: "wrap" }}>
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              padding: "3px 9px",
              borderRadius: "999px",
              background: result.blockedAtStep ? "#fdf0ed" : "#edf7f2",
              border: result.blockedAtStep
                ? "1px solid #f0c2ba"
                : "1px solid #bfe2cd",
              color: result.blockedAtStep ? "#9c2f24" : "#1a6140",
              fontWeight: 600,
            }}
          >
            {result.blockedAtStep
              ? `Halted at Step ${result.blockedAtStep} (${result.blockedReason ?? "BLOCKED"})`
              : "All steps settled"}
          </span>
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "11px",
              padding: "3px 9px",
              borderRadius: "999px",
              background: "#f5f6f2",
              border: "1px solid #e0e3dc",
              color: "#11161c",
            }}
          >
            Remaining: {formatMicroCcd(result.remainingMicroCcd)}
          </span>
        </div>
      </div>

      <div style={{ display: "grid", gap: "8px" }}>
        {result.steps.map((step) => {
          const badge = CATEGORY_COLORS[step.category];
          const isSettled = step.status === "SETTLED";
          return (
            <div
              key={`${step.stepIndex}-${step.toolId}`}
              style={{
                borderRadius: "11px",
                border: isSettled ? "1px solid #e4e6e0" : "1px solid #efb9b1",
                background: isSettled ? "#fafbf9" : "#fff7f6",
                padding: "10px 12px",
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
                    flexWrap: "wrap",
                    gap: "6px",
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "11px",
                      fontWeight: 600,
                      color: "#5b6470",
                    }}
                  >
                    Step {step.stepIndex}
                  </span>
                  <strong style={{ fontSize: "12.5px", color: "#11161c" }}>
                    {step.toolName}
                  </strong>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "10.5px",
                      padding: "1px 7px",
                      borderRadius: "999px",
                      background: badge.bg,
                      border: `1px solid ${badge.border}`,
                      color: badge.text,
                    }}
                  >
                    {step.category}
                  </span>
                  <span style={{ fontSize: "11px", color: "#5b6470" }}>
                    {step.dataSource}
                  </span>
                </div>

                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      color: "#11161c",
                    }}
                  >
                    {step.priceCcdLabel}
                  </span>
                  <span
                    style={{
                      fontSize: "11px",
                      fontWeight: 600,
                      padding: "2px 8px",
                      borderRadius: "999px",
                      background: isSettled ? "#dff4e8" : "#fbe3e0",
                      color: isSettled ? "#165c38" : "#9c2f24",
                    }}
                  >
                    {isSettled ? "Settled" : "Blocked"}
                  </span>
                </div>
              </div>

              <ConcordiumPolicyReceiptStrip
                settled={isSettled}
                {...(!isSettled ? { errorCode: step.reason } : {})}
              />

              {step.summary ? (
                <p
                  style={{
                    margin: 0,
                    fontSize: "12px",
                    lineHeight: 1.45,
                    color: isSettled ? "#232a32" : "#8f271d",
                  }}
                >
                  {step.summary}
                </p>
              ) : null}

              {step.liveData ? (
                <details style={{ fontSize: "11.5px", color: "#4a535e" }}>
                  <summary style={{ cursor: "pointer", fontWeight: 500 }}>
                    Live data snapshot ({step.dataSource}
                    {step.fallbackUsed ? " · structured fallback" : ""})
                  </summary>
                  <pre
                    style={{
                      margin: "6px 0 0",
                      padding: "8px",
                      borderRadius: "8px",
                      background: "#f2f4ef",
                      overflowX: "auto",
                      fontSize: "11px",
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {JSON.stringify(step.liveData, null, 2)}
                  </pre>
                </details>
              ) : null}

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: "8px",
                  paddingTop: "4px",
                  borderTop: "1px solid #eceee8",
                }}
              >
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "11px",
                    color: "#5b6470",
                  }}
                >
                  Remaining balance: {formatMicroCcd(step.remainingMicroCcd)}
                </span>
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  {step.explorerUrl && step.txHash ? (
                    <a
                      href={step.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hash"
                      style={{ fontSize: "12px", fontWeight: 500 }}
                    >
                      Tx {shortConcordium(step.txHash, 8, 6)} ↗
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() =>
                      downloadArticle12AuditJson({
                        id: step.attemptId || `step-${step.stepIndex}-${step.toolId}`,
                        ...(step.requestId || result.requestId
                          ? { requestId: step.requestId ?? result.requestId }
                          : {}),
                        ...(step.policyVersion || result.policyVersion
                          ? {
                              policyVersion:
                                step.policyVersion ?? result.policyVersion,
                            }
                          : {}),
                        mandateId: step.mandateId ?? result.mandateId,
                        cis8004AgentId: agentIdForExport,
                        ...(result.agentAddress
                          ? { agentAddress: result.agentAddress }
                          : {}),
                        network: step.network,
                        amountMinor: step.priceMicroCcd,
                        consumedMinor: step.consumedMicroCcd,
                        capMinor: step.capMicroCcd,
                        ...(step.txHash ? { txHash: step.txHash } : {}),
                        ...(step.explorerUrl
                          ? { explorerUrl: step.explorerUrl }
                          : {}),
                        timestamp: step.fetchedAt,
                        toolId: step.toolId,
                        category: step.category,
                        decision: step.decision,
                        reason: step.reason,
                        decisionSummary: `${result.plannerSummary} (${step.reason})`,
                        ...(step.summary ? { toolSummary: step.summary } : {}),
                      })
                    }
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      borderRadius: "999px",
                      padding: "3px 9px",
                      fontSize: "11px",
                      fontWeight: 500,
                      background: "#fff",
                      border: "1px solid #d5d8d0",
                      color: "#11161c",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    Download Audit Log (JSON)
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
