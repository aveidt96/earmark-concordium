"use client";

import { useState } from "react";
import { Badge, Button } from "./glass";

export interface ConcordiumSettlementRecord {
  attemptId?: string;
  mandateId?: string;
  txHash: string;
  explorerUrl: string;
  concordiumAgentId: string;
  amountMinor: string;
  consumedMinor: string;
  capMinor: string;
  createdAt?: string;
}

export interface ConcordiumAuditSnapshot {
  concordiumAgentId: string;
  settlements: ConcordiumSettlementRecord[];
}

export function shortConcordium(value: string, head = 10, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export async function fetchConcordiumAudit(): Promise<ConcordiumAuditSnapshot | null> {
  try {
    const res = await fetch("/api/concordium/settle", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ConcordiumAuditSnapshot>;
    return {
      concordiumAgentId: data.concordiumAgentId ?? "",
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
    </div>
  );
}

export function ConcordiumSettleControl({
  amountMinor = "1000",
  capMinor = "1000000",
  onSettled,
  onBlocked,
}: {
  amountMinor?: string;
  capMinor?: string;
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

  async function runSettle() {
    setPhase("checking");
    setError("");
    setReceipt(null);
    await Promise.resolve();
    setPhase("settling");
    try {
      const res = await fetch("/api/concordium/settle", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMinor, capMinor }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        txHash?: string;
        explorerUrl?: string;
        concordiumAgentId?: string;
        mandateId?: string;
        attemptId?: string;
        amount?: string;
        consumedMinor?: string;
        capMinor?: string;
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
        ...(body.mandateId ? { mandateId: body.mandateId } : {}),
        txHash: body.txHash,
        explorerUrl: body.explorerUrl,
        concordiumAgentId: body.concordiumAgentId ?? "",
        amountMinor: body.amount ?? "1000",
        consumedMinor: body.consumedMinor ?? body.amount ?? "1000",
        capMinor: body.capMinor ?? "1000000",
      });
      setPhase("settled");
      onSettled?.();
    } catch (err) {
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
        <p className="micro" role="alert">
          Blocked by mandate policy: <code>{error}</code>
        </p>
      )}
      {phase === "settled" && receipt && (
        <ConcordiumReceiptSummary receipt={receipt} />
      )}
    </div>
  );
}
