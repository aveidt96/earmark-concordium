const CANONICAL_CONCORDIUM_EXPLORER = "https://ccdexplorer.io/testnet";

export interface AuditExportInput {
  id?: string | undefined;
  requestId?: string | undefined;
  policyVersion?: string | undefined;
  mandateId?: string | undefined;
  cis8004AgentId: string;
  agentAddress?: string | undefined;
  network?: string | undefined;
  merchantId?: string | undefined;
  amountMinor: string;
  consumedMinor?: string | undefined;
  capMinor?: string | undefined;
  txHash?: string | undefined;
  explorerUrl?: string | undefined;
  timestamp?: string | undefined;
  decisionSummary?: string | undefined;
  toolId?: string | undefined;
  category?: string | undefined;
  decision?: "PASS" | "BLOCKED" | undefined;
  reason?: string | undefined;
  toolSummary?: string | undefined;
}

export interface Article12AuditBundle {
  metadata: {
    schema: "eu-ai-act-article-12-audit-v1";
    regulation: "EU AI Act — Article 12 (Record-keeping)";
    exportedAt: string;
    application: "Earmark";
    requestId: string | null;
    policyVersion: string;
  };
  identity: {
    cis8004AgentId: string;
    registry: "Concordium CIS-8004 Agent Registry";
    registryUrl: string | null;
    rail: "concordium-testnet" | "evm";
    network: string;
  };
  mandate: {
    mandateId: string | null;
    capMinor: string | null;
    consumedMinor: string | null;
    unit: "microCCD";
    allowedMerchants: string[];
    policyRules: string[];
  };
  decisionTrace: {
    discoverySummary: string;
    policyEngine: "Neon PostgreSQL deterministic policy engine";
    policyVersion: string;
    decision: "PASS" | "BLOCKED";
    reason: string;
    toolId: string | null;
    category: string | null;
    toolSummary: string | null;
    checks: {
      capCheck: "PASS" | "BLOCKED";
      merchantCheck: "ALLOWLISTED" | "BLOCKED";
      categoryCheck: "ALLOWLISTED" | "BLOCKED";
      gasSponsorship: "0 CCD user gas (feePayer)";
    };
  };
  settlement: {
    protocol: "x402";
    status: "SETTLED" | "BLOCKED_BEFORE_SETTLEMENT";
    requestId: string | null;
    txHash: string | null;
    amountMinor: string;
    unit: "microCCD";
    timestamp: string;
    explorerUrl: string | null;
  };
}

function extractRawConcordiumAddress(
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

function detectRail(network?: string): "concordium-testnet" | "evm" {
  if (network && network.trim().toLowerCase().startsWith("eip155:")) {
    return "evm";
  }
  return "concordium-testnet";
}

export function buildArticle12AuditBundle(
  input: AuditExportInput,
): Article12AuditBundle {
  const network = input.network?.trim() || "concordium-testnet";
  const rail = detectRail(network);
  const rawAddress = extractRawConcordiumAddress(
    input.agentAddress,
    input.cis8004AgentId,
  );
  const registryUrl = rawAddress
    ? `${CANONICAL_CONCORDIUM_EXPLORER}/account/${encodeURIComponent(rawAddress)}`
    : null;
  const decision: "PASS" | "BLOCKED" = input.decision ?? "PASS";
  const reason =
    input.reason ||
    (decision === "BLOCKED"
      ? "SPENDING_POLICY_REJECTED"
      : "ALL_POLICY_CHECKS_PASSED");
  const isBlocked = decision === "BLOCKED";
  const requestId = input.requestId?.trim() || null;
  const policyVersion = input.policyVersion?.trim() || "neon-policy-v1";

  return {
    metadata: {
      schema: "eu-ai-act-article-12-audit-v1",
      regulation: "EU AI Act — Article 12 (Record-keeping)",
      exportedAt: new Date().toISOString(),
      application: "Earmark",
      requestId,
      policyVersion,
    },
    identity: {
      cis8004AgentId: input.cis8004AgentId || rawAddress || "unconfigured",
      registry: "Concordium CIS-8004 Agent Registry",
      registryUrl,
      rail,
      network,
    },
    mandate: {
      mandateId: input.mandateId ?? null,
      capMinor: input.capMinor ?? null,
      consumedMinor: input.consumedMinor ?? null,
      unit: "microCCD",
      allowedMerchants: input.merchantId ? [input.merchantId] : [],
      policyRules: [
        "CIS-8004 agent identity verified",
        "Deterministic spending cap enforced in PostgreSQL (protect_mandate / check_ledger)",
        "Merchant allowlist verified prior to x402 signing",
        "Sponsored x402 settlement (0 CCD user gas)",
      ],
    },
    decisionTrace: {
      discoverySummary:
        input.decisionSummary ||
        "Merchant offer evaluated and matched against active Earmark spending mandate.",
      policyEngine: "Neon PostgreSQL deterministic policy engine",
      policyVersion,
      decision,
      reason,
      toolId: input.toolId ?? null,
      category: input.category ?? null,
      toolSummary: input.toolSummary ?? null,
      checks: {
        capCheck:
          isBlocked &&
          (reason.includes("BUDGET") || reason.includes("LIMIT") || reason.includes("CAP"))
            ? "BLOCKED"
            : isBlocked && !reason.includes("MERCHANT") && !reason.includes("CATEGORY")
              ? "BLOCKED"
              : "PASS",
        merchantCheck:
          isBlocked && reason.includes("MERCHANT") ? "BLOCKED" : "ALLOWLISTED",
        categoryCheck:
          isBlocked && reason.includes("CATEGORY") ? "BLOCKED" : "ALLOWLISTED",
        gasSponsorship: "0 CCD user gas (feePayer)",
      },
    },
    settlement: {
      protocol: "x402",
      status: isBlocked ? "BLOCKED_BEFORE_SETTLEMENT" : "SETTLED",
      requestId,
      txHash: input.txHash?.trim() ? input.txHash : null,
      amountMinor: input.amountMinor,
      unit: "microCCD",
      timestamp: input.timestamp || new Date().toISOString(),
      explorerUrl: input.explorerUrl?.trim() ? input.explorerUrl : null,
    },
  };
}

export function downloadArticle12AuditJson(input: AuditExportInput): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const bundle = buildArticle12AuditBundle(input);
  const json = JSON.stringify(bundle, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const shortId = (input.id || input.txHash || input.toolId || "receipt")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 14);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `earmark-audit-${shortId || "receipt"}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}
