"use client";

import { useEffect, useRef, useState } from "react";
import { downloadArticle12AuditJson } from "../lib/audit-export";
import { Badge, Button } from "./glass";

const CANONICAL_EXPLORER_BASE = "https://ccdexplorer.io/testnet";

export interface ConcordiumSettlementRecord {
  attemptId?: string;
  requestId?: string;
  policyVersion?: string;
  mandateId?: string;
  merchantId?: string;
  network?: string;
  toolId?: string;
  toolName?: string;
  category?: string;
  summary?: string;
  txHash: string;
  explorerUrl: string;
  concordiumAgentId: string;
  amountMinor: string;
  consumedMinor: string;
  capMinor: string;
  createdAt?: string;
}

export interface ConcordiumRailsStatus {
  concordium: "Primary";
  evm: "Active" | "Standby";
}

export interface ConcordiumAuditSnapshot {
  concordiumAgentId: string;
  rails?: ConcordiumRailsStatus;
  settlements: ConcordiumSettlementRecord[];
}

export function shortConcordium(value: string, head = 10, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function extractConcordiumAccountAddress(
  agentAddress?: string,
  agentId?: string,
): string | null {
  for (const candidate of [agentAddress, agentId]) {
    const raw = candidate?.trim();
    if (!raw) continue;
    const stripped = raw
      .replace(/^(?:did:)?ccd:(?:testnet:|mainnet:)?/i, "")
      .trim();
    if (/^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(stripped)) {
      return stripped;
    }
  }
  return null;
}

export function ConcordiumAgentBadge({
  concordiumAgentId,
  agentAddress,
  rails,
  compactLabel = false,
  className,
}: {
  concordiumAgentId: string;
  agentAddress?: string | undefined;
  rails?: ConcordiumRailsStatus | undefined;
  compactLabel?: boolean | undefined;
  className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    function handleMouseDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [open]);

  const rawAccountAddress = extractConcordiumAccountAddress(
    agentAddress,
    concordiumAgentId,
  );
  const displayIdentifier = concordiumAgentId || rawAccountAddress || "";
  const explorerAccountUrl = rawAccountAddress
    ? `${CANONICAL_EXPLORER_BASE}/account/${encodeURIComponent(rawAccountAddress)}`
    : null;
  const evmStatus = rails?.evm ?? "Standby";

  async function handleCopy() {
    if (!displayIdentifier || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(displayIdentifier);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  const labelText = displayIdentifier
    ? compactLabel
      ? `CIS-8004 · ${shortConcordium(displayIdentifier, 10, 6)}`
      : `Verified by Concordium (CIS-8004) · ${shortConcordium(displayIdentifier, 10, 6)}`
    : compactLabel
      ? "CIS-8004"
      : "Verified by Concordium (CIS-8004)";

  return (
    <div
      ref={containerRef}
      style={{ position: "relative", display: "inline-flex", flex: "none" }}
    >
      <button
        type="button"
        className={`badge success${className ? ` ${className}` : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        style={{
          flex: "none",
          background: "#fff",
          border: "1px solid #e4e6e0",
          padding: "8px 14px",
          fontSize: compactLabel ? "13px" : "13.5px",
          whiteSpace: "nowrap",
          cursor: "pointer",
        }}
      >
        <span
          className="status-dot"
          style={{ background: "#0e8f6a" }}
          aria-hidden="true"
        />
        {labelText}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="CIS-8004 Agent Identity"
          style={{
            position: "absolute",
            top: "calc(100% + 10px)",
            right: 0,
            zIndex: 45,
            width: "320px",
            maxWidth: "calc(100vw - 32px)",
            background: "#fff",
            border: "1px solid #e4e6e0",
            borderRadius: "16px",
            padding: "16px",
            boxShadow: "0 16px 40px rgba(17, 22, 28, 0.12)",
            color: "#11161c",
            textAlign: "left",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "10px",
              marginBottom: "12px",
            }}
          >
            <div>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  fontSize: "13.5px",
                  fontWeight: 600,
                  color: "#0B6B4F",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: "8px",
                    height: "8px",
                    borderRadius: "999px",
                    background: "#0e8f6a",
                    display: "inline-block",
                  }}
                />
                Verified by Concordium
              </div>
              <div style={{ fontSize: "12px", color: "#5b6470", marginTop: "2px" }}>
                CIS-8004 Agent Registry
              </div>
            </div>
            <button
              type="button"
              aria-label="Close agent verification details"
              onClick={() => setOpen(false)}
              style={{
                background: "#f3f4f1",
                border: "1px solid #e4e6e0",
                borderRadius: "999px",
                width: "26px",
                height: "26px",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#5b6470",
                fontSize: "15px",
                lineHeight: 1,
                cursor: "pointer",
              }}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>

          <div
            style={{
              background: "#f9f9f7",
              border: "1px solid #e4e6e0",
              borderRadius: "12px",
              padding: "10px 12px",
              marginBottom: "10px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                marginBottom: "6px",
              }}
            >
              <span
                style={{
                  fontSize: "11px",
                  fontFamily: "var(--font-mono)",
                  letterSpacing: "0.05em",
                  textTransform: "uppercase",
                  color: "#5b6470",
                }}
              >
                Agent Identifier
              </span>
              {displayIdentifier && (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  style={{
                    background: "#fff",
                    border: "1px solid #e4e6e0",
                    borderRadius: "8px",
                    padding: "2px 8px",
                    fontSize: "11.5px",
                    fontWeight: 500,
                    color: "#11161c",
                    cursor: "pointer",
                  }}
                >
                  {copied ? "Copied" : "Copy"}
                </button>
              )}
            </div>
            <code
              style={{
                display: "block",
                fontFamily: "var(--font-mono)",
                fontSize: "11.5px",
                lineHeight: 1.45,
                wordBreak: "break-all",
                color: "#11161c",
                background: "transparent",
                padding: 0,
              }}
            >
              {displayIdentifier || "Not configured"}
            </code>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: "12.5px",
              padding: "4px 2px",
              marginBottom: "10px",
            }}
          >
            <span style={{ color: "#5b6470" }}>Network</span>
            <strong style={{ fontWeight: 500, color: "#11161c" }}>
              Concordium Testnet
            </strong>
          </div>

          <div
            aria-label="Active payment rails"
            style={{
              display: "grid",
              gap: "6px",
              background: "#f9f9f7",
              border: "1px solid #e4e6e0",
              borderRadius: "12px",
              padding: "9px 11px",
              marginBottom: explorerAccountUrl ? "12px" : "0",
              fontSize: "12px",
            }}
          >
            <span
              style={{
                fontSize: "10.5px",
                fontFamily: "var(--font-mono)",
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                color: "#5b6470",
              }}
            >
              Payment Rails
            </span>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  color: "#11161c",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: "7px",
                    height: "7px",
                    borderRadius: "999px",
                    background: "#0e8f6a",
                    display: "inline-block",
                  }}
                />
                Concordium Testnet · Primary
              </span>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  color: evmStatus === "Active" ? "#11161c" : "#5b6470",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: "7px",
                    height: "7px",
                    borderRadius: "999px",
                    background: evmStatus === "Active" ? "#0e8f6a" : "#9aa3af",
                    display: "inline-block",
                  }}
                />
                EVM x402 (eip155:*) · {evmStatus}
              </span>
            </div>
          </div>

          {explorerAccountUrl && (
            <a
              href={explorerAccountUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "100%",
                background: "#0d131a",
                color: "#fff",
                borderRadius: "10px",
                padding: "9px 12px",
                fontSize: "13px",
                fontWeight: 500,
                textDecoration: "none",
              }}
            >
              View Agent on CCDExplorer ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export function ConcordiumPolicyReceiptStrip({
  settled,
  merchantId,
  errorCode,
}: {
  settled: boolean;
  merchantId?: string | undefined;
  errorCode?: string | undefined;
}) {
  const upper = (errorCode ?? "").toUpperCase();
  const isMerchantBlock =
    !settled &&
    (upper.includes("MERCHANT") ||
      upper.includes("PROVIDER") ||
      upper.includes("ALLOWLIST") ||
      upper.includes("UNAPPROVED") ||
      upper.includes("DENIED"));
  const isCapBlock =
    !settled &&
    !isMerchantBlock &&
    (upper.includes("CAP") ||
      upper.includes("BUDGET") ||
      upper.includes("BALANCE") ||
      upper.includes("LIMIT") ||
      upper.includes("INSUFFICIENT") ||
      upper.length > 0);

  const capPassed = settled || !isCapBlock;
  const merchantPassed = settled || !isMerchantBlock;
  const capReason =
    upper === "BUDGET_EXHAUSTED"
      ? "OVER_CAP"
      : errorCode || "OVER_CAP";

  const pillBase = {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    borderRadius: "999px",
    padding: "3px 9px",
    fontSize: "11.5px",
    fontFamily: "var(--font-mono)",
    lineHeight: 1.35,
    whiteSpace: "nowrap" as const,
  };

  return (
    <div
      aria-label="Pre-sign policy checks"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px",
        marginTop: "6px",
      }}
    >
      <span
        style={{
          ...pillBase,
          background: capPassed ? "#DDF3EA" : "#FFEBE9",
          color: capPassed ? "#0B6B4F" : "#B3261E",
        }}
      >
        Cap: {capPassed ? "Pass" : `Blocked (${capReason})`}
      </span>
      <span
        style={{
          ...pillBase,
          background: merchantPassed ? "#DDF3EA" : "#FFEBE9",
          color: merchantPassed ? "#0B6B4F" : "#B3261E",
        }}
      >
        Merchant:{" "}
        {merchantPassed
          ? merchantId
            ? `Allowlisted (${shortConcordium(merchantId, 6, 4)})`
            : "Allowlisted"
          : "Blocked"}
      </span>
      <span
        style={{
          ...pillBase,
          background: settled ? "#EEF6F2" : "#f3f4f1",
          color: settled ? "#0B6B4F" : "#5b6470",
        }}
      >
        Gas: {settled ? "0 CCD user gas (feePayer)" : "Not signed"}
      </span>
    </div>
  );
}

export async function fetchConcordiumAudit(): Promise<ConcordiumAuditSnapshot | null> {
  try {
    const res = await fetch("/api/concordium/settle", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ConcordiumAuditSnapshot>;
    return {
      concordiumAgentId: data.concordiumAgentId ?? "",
      ...(data.rails ? { rails: data.rails } : {}),
      settlements: Array.isArray(data.settlements) ? data.settlements : [],
    };
  } catch {
    return null;
  }
}

export function ConcordiumReceiptSummary({
  receipt,
}: {
  receipt: ConcordiumSettlementRecord;
}) {
  return (
    <div className="concordium-receipt" role="status">
      <p className="micro">
        <strong>Tx:</strong>{" "}
        <a
          href={receipt.explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="hash"
        >
          {shortConcordium(receipt.txHash)}
        </a>{" "}
        · <strong>Agent:</strong>{" "}
        <code className="hash">
          {shortConcordium(receipt.concordiumAgentId, 12, 8)}
        </code>{" "}
        · <strong>Budget:</strong> {receipt.consumedMinor} / {receipt.capMinor}{" "}
        microCCD
      </p>
      {receipt.summary ? (
        <p className="micro" style={{ marginTop: "4px", color: "#232a32" }}>
          {receipt.category ? `[${receipt.category}] ` : ""}
          {receipt.summary}
        </p>
      ) : null}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
        }}
      >
        <ConcordiumPolicyReceiptStrip
          settled
          merchantId={receipt.merchantId}
        />
        <button
          type="button"
          onClick={() =>
            downloadArticle12AuditJson({
              id: receipt.attemptId,
              ...(receipt.requestId ? { requestId: receipt.requestId } : {}),
              ...(receipt.policyVersion
                ? { policyVersion: receipt.policyVersion }
                : {}),
              mandateId: receipt.mandateId,
              cis8004AgentId: receipt.concordiumAgentId,
              network: receipt.network,
              merchantId: receipt.merchantId,
              amountMinor: receipt.amountMinor,
              consumedMinor: receipt.consumedMinor,
              capMinor: receipt.capMinor,
              txHash: receipt.txHash,
              explorerUrl: receipt.explorerUrl,
              timestamp: receipt.createdAt,
              ...(receipt.toolId ? { toolId: receipt.toolId } : {}),
              ...(receipt.category ? { category: receipt.category } : {}),
              ...(receipt.summary ? { toolSummary: receipt.summary } : {}),
            })
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            borderRadius: "999px",
            padding: "4px 10px",
            fontSize: "11.5px",
            fontWeight: 500,
            background: "#fff",
            border: "1px solid #d5d8d0",
            color: "#11161c",
            cursor: "pointer",
            whiteSpace: "nowrap",
            marginTop: "6px",
          }}
        >
          Download Audit Log (JSON)
        </button>
      </div>
    </div>
  );
}

function generateClientIntentId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ConcordiumSettleControl({
  amountMinor = "1000",
  capMinor = "1000000",
  toolId,
  category,
  onSettled,
  onBlocked,
}: {
  amountMinor?: string;
  capMinor?: string;
  toolId?: string;
  category?: string;
  onSettled?: () => void;
  onBlocked?: (errorCode: string, amountMinor: string) => void;
}) {
  const [phase, setPhase] = useState<
    "idle" | "checking" | "settling" | "settled" | "blocked"
  >("idle");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<ConcordiumSettlementRecord | null>(
    null,
  );
  const [intentRequestId, setIntentRequestId] = useState<string>(() =>
    generateClientIntentId(),
  );
  const intentKey = `${amountMinor}|${capMinor}|${toolId ?? ""}|${category ?? ""}`;
  const lastIntentKeyRef = useRef(intentKey);

  useEffect(() => {
    if (lastIntentKeyRef.current !== intentKey) {
      lastIntentKeyRef.current = intentKey;
      setIntentRequestId(generateClientIntentId());
    }
  }, [intentKey]);

  async function runSettle() {
    setPhase("checking");
    setError("");
    setReceipt(null);
    await Promise.resolve();
    setPhase("settling");
    const activeRequestId = intentRequestId;
    try {
      const res = await fetch("/api/concordium/settle", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": activeRequestId,
        },
        body: JSON.stringify({
          amountMinor,
          capMinor,
          requestId: activeRequestId,
          ...(toolId ? { toolId } : {}),
          ...(category ? { category } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        requestId?: string;
        policyVersion?: string;
        network?: string;
        txHash?: string;
        explorerUrl?: string;
        concordiumAgentId?: string;
        mandateId?: string;
        attemptId?: string;
        payTo?: string;
        amount?: string;
        consumedMinor?: string;
        capMinor?: string;
        toolId?: string;
        toolName?: string;
        category?: string;
        summary?: string;
        error?: string;
      };
      if (!res.ok || !body.ok || !body.txHash || !body.explorerUrl) {
        const errCode = body.error || `SETTLE_FAILED_${res.status}`;
        setPhase("blocked");
        setError(errCode);
        onBlocked?.(errCode, amountMinor);
        return;
      }
      setReceipt({
        ...(body.attemptId ? { attemptId: body.attemptId } : {}),
        ...(body.requestId
          ? { requestId: body.requestId }
          : { requestId: activeRequestId }),
        ...(body.policyVersion ? { policyVersion: body.policyVersion } : {}),
        ...(body.mandateId ? { mandateId: body.mandateId } : {}),
        ...(body.payTo ? { merchantId: body.payTo } : {}),
        ...(body.network ? { network: body.network } : {}),
        ...(body.toolId || toolId ? { toolId: body.toolId ?? toolId } : {}),
        ...(body.toolName ? { toolName: body.toolName } : {}),
        ...(body.category || category
          ? { category: body.category ?? category }
          : {}),
        ...(body.summary ? { summary: body.summary } : {}),
        txHash: body.txHash,
        explorerUrl: body.explorerUrl,
        concordiumAgentId: body.concordiumAgentId ?? "",
        amountMinor: body.amount ?? "1000",
        consumedMinor: body.consumedMinor ?? body.amount ?? "1000",
        capMinor: body.capMinor ?? "1000000",
      });
      setPhase("settled");
      // Rotate intentRequestId after confirmed settlement for the next distinct purchase.
      setIntentRequestId(generateClientIntentId());
      onSettled?.();
    } catch (err) {
      // Keep intentRequestId unchanged on network/timeout errors so retries replay safely.
      setPhase("blocked");
      setError(err instanceof Error ? err.message : "CONCORDIUM_SETTLE_ERROR");
    }
  }

  const busy = phase === "checking" || phase === "settling";

  return (
    <div className="concordium-settle-box">
      <div className="norway-card-heading">
        <Button
          type="button"
          disabled={busy}
          onClick={() => void runSettle()}
        >
          {phase === "checking"
            ? "Checking mandate policy…"
            : phase === "settling"
              ? "Settling via x402…"
              : "Settle via Concordium x402"}
        </Button>
        {phase !== "idle" && (
          <Badge
            tone={
              phase === "settled"
                ? "success"
                : phase === "blocked"
                  ? "danger"
                  : "warning"
            }
          >
            {phase === "checking"
              ? "Checking mandate policy"
              : phase === "settling"
                ? "Settling via x402"
                : phase === "settled"
                  ? "Settled"
                  : "Blocked"}
          </Badge>
        )}
      </div>
      {phase === "blocked" && error && (
        <div>
          <p className="micro" role="alert">
            Blocked by mandate policy: <code>{error}</code>
          </p>
          <ConcordiumPolicyReceiptStrip settled={false} errorCode={error} />
        </div>
      )}
      {phase === "settled" && receipt && (
        <ConcordiumReceiptSummary receipt={receipt} />
      )}
    </div>
  );
}
