import "server-only";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import {
  ensureOwnerAddressColumns,
  getConcordiumAccountBalanceMicroCcd,
  getDatabaseUrl,
  getPublicConcordiumAgentInfo,
  getPublicConcordiumSponsorAddress,
  isSponsorLowGas,
} from "../concordium";
import { isJudgeSandbox } from "../concordium-session";
import { POLICY_VERSION } from "../concordium-settle-engine";
import { listOwnerApprovals } from "../payment-adapters/approvals";
import {
  executeUnifiedPayment,
  resolveMandateCurrency,
} from "../payment-adapters/executor";
import { listEnrichedPaymentRails } from "../payment-adapters/registry";
import { buildMultichainTxUrl } from "../x402-router";

export const MCP_PROTOCOL_VERSION = "2025-03-26" as const;

export const MCP_SERVER_INFO = {
  name: "earmark-mcp",
  version: "2.0.0",
} as const;

export interface McpToolDefinition {
  name:
    | "earmark_list_rails"
    | "earmark_balance"
    | "earmark_pay"
    | "earmark_audit_log"
    | "earmark_list_approvals";
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  isError: boolean;
  content: Array<{ type: "text"; text: string }>;
}

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "earmark_list_rails",
    description:
      "Discover all registered Earmark payment rails and their capabilities (gas sponsorship, allowlist enforcement, memo and tool catalog support). No authentication required.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "earmark_balance",
    description:
      "Inspect the authenticated session's active Neon spending mandate allowance, live Concordium agent wallet balance, and sponsor gas health (sponsorLowGas threshold < 5 CCD).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "earmark_pay",
    description:
      "Execute a policy-gated, idempotent payment or swap through Earmark's fail-closed Neon firewall on 'x402-concordium', 'direct-transfer-concordium', 'evm-erc20-base-sepolia', or 'evm-swap-base-sepolia'. Blocked requests halt pre-sign with isError=true and structured policy reason. Step-up human approvals return non-error status='PENDING_APPROVAL' with an approvalId to poll via earmark_list_approvals.",
    inputSchema: {
      type: "object",
      required: ["rail", "requestId"],
      properties: {
        rail: {
          type: "string",
          enum: [
            "x402-concordium",
            "direct-transfer-concordium",
            "evm-erc20-base-sepolia",
            "evm-swap-base-sepolia",
          ],
          description: "Target payment adapter rail.",
        },
        requestId: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description:
            "Per-intent idempotency key. Replaying the same requestId returns the original settled receipt without double-charging.",
        },
        toolId: {
          type: "string",
          enum: [
            "market-pulse",
            "contract-audit",
            "entity-kyb",
            "risk-simulation",
          ],
          description: "Approved x402 tool ID (for rail='x402-concordium').",
        },
        amountMinor: {
          type: "string",
          pattern: "^[1-9][0-9]{0,17}$",
          description:
            "Optional microCCD amount string for custom x402-concordium challenges.",
        },
        merchantUrl: {
          type: "string",
          format: "uri",
          description:
            "Optional HTTPS merchant URL for rail='x402-concordium'.",
        },
        category: {
          type: "string",
          description: "Optional spend category label.",
        },
        allowedCategories: {
          type: "array",
          items: { type: "string" },
          description: "Optional category allowlist restriction.",
        },
        recipientAddress: {
          type: "string",
          minLength: 42,
          maxLength: 50,
          description:
            "Bare 50-character Base58 Concordium address without ccd:<chain-id>: prefix (for rail='direct-transfer-concordium') OR bare 42-character 0x EVM address without eip155: prefix (for rail='evm-erc20-base-sepolia').",
        },
        amountMicroCcd: {
          type: "string",
          pattern: "^[1-9][0-9]{0,17}$",
          description:
            "Positive integer microCCD amount string (required for rail='direct-transfer-concordium').",
        },
        amountMicroUsdc: {
          type: "string",
          pattern: "^[1-9][0-9]{0,17}$",
          description:
            "Positive integer microUSDC amount string with 6 decimals, e.g. '1000000' = 1.00 USDC (required for rail='evm-erc20-base-sepolia').",
        },
        quoteToken: {
          type: "string",
          minLength: 1,
          maxLength: 4096,
          description:
            "HMAC-signed short-lived quote token issued by POST /api/payments/swap/quote (required for rail='evm-swap-base-sepolia').",
        },
        quoteId: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description:
            "Optional quoteId matching the signed swap quote (for rail='evm-swap-base-sepolia').",
        },
        routerAddress: {
          type: "string",
          minLength: 42,
          maxLength: 42,
          description:
            "Bare EIP-55 checksummed Base Sepolia swap router address present in both the server allowlist and mandate approved_merchants (required for rail='evm-swap-base-sepolia').",
        },
        tokenIn: {
          type: "string",
          minLength: 42,
          maxLength: 42,
          description:
            "Bare EIP-55 ERC-20 input token address (required for rail='evm-swap-base-sepolia').",
        },
        tokenOut: {
          type: "string",
          minLength: 42,
          maxLength: 42,
          description:
            "Bare EIP-55 ERC-20 output token address (required for rail='evm-swap-base-sepolia').",
        },
        amountIn: {
          type: "string",
          pattern: "^[1-9][0-9]{0,17}$",
          description:
            "Positive integer input token amount in minor units matching the signed quote (required for rail='evm-swap-base-sepolia').",
        },
        amountOutMin: {
          type: "string",
          pattern: "^[1-9][0-9]{0,17}$",
          description:
            "Positive integer minimum output token amount matching the signed quote (required for rail='evm-swap-base-sepolia').",
        },
        slippageBps: {
          type: "integer",
          minimum: 1,
          maximum: 10000,
          description:
            "Slippage tolerance in basis points (must not exceed server MAX_SWAP_SLIPPAGE_BPS; required for rail='evm-swap-base-sepolia').",
        },
        deadline: {
          type: "integer",
          minimum: 1,
          description:
            "Unix timestamp deadline in seconds matching the signed quote (required for rail='evm-swap-base-sepolia').",
        },
        poolFee: {
          type: "integer",
          enum: [100, 500, 3000, 10000],
          description:
            "Optional Uniswap V3 pool fee tier matching the signed quote (for rail='evm-swap-base-sepolia').",
        },
        memo: {
          type: "string",
          maxLength: 256,
          description:
            "Optional human-readable memo recorded in the audit trail (supported on 'direct-transfer-concordium', 'evm-erc20-base-sepolia', and 'evm-swap-base-sepolia').",
        },
        decisionSummary: {
          type: "string",
          maxLength: 500,
          description:
            "Optional agent decision rationale recorded in the EU AI Act Article 12 audit log.",
        },
        requireApproval: {
          type: "boolean",
          description:
            "When true, explicitly queues this payment for EU AI Act Article 14 human-in-the-loop operator approval instead of executing immediately.",
        },
        mandateId: {
          type: "string",
          format: "uuid",
          description:
            "Optional active mandate UUID to target explicitly (e.g. selecting a USDC mandate for rail='evm-erc20-base-sepolia' or 'evm-swap-base-sepolia'). Defaults to the caller's active CCD mandate if omitted.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "earmark_audit_log",
    description:
      "Read recent neon-policy-v1 settlement receipts and policy-blocked audit entries scoped to the authenticated session/mandate.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 10,
          description: "Maximum number of recent records to return (1-50).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "earmark_list_approvals",
    description:
      "Check pending or resolved step-up human-in-the-loop payment approval requests scoped to the authenticated session/mandate (auto-expiring stale pending approvals).",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["PENDING", "ALL"],
          default: "ALL",
          description: "Filter approvals by PENDING or ALL statuses.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 20,
          description: "Maximum number of approval records to return (1-50).",
        },
      },
      additionalProperties: false,
    },
  },
];

export const MCP_TOOL_NAMES = new Set<string>(
  MCP_TOOL_DEFINITIONS.map((tool) => tool.name),
);

function textResult(
  payload: Record<string, unknown>,
  isError = false,
): McpToolCallResult {
  return {
    isError,
    content: [{ type: "text", text: JSON.stringify(payload) }],
  };
}

function computeAvailableAllowance(
  capMinor: string,
  consumedMinor: string,
  reservedMinor = "0",
): string {
  const diff =
    BigInt(capMinor) - BigInt(consumedMinor) - BigInt(reservedMinor);
  return (diff > 0n ? diff : 0n).toString();
}

async function handleBalanceTool(
  ownerAddress: string,
): Promise<McpToolCallResult> {
  const judgeSandbox = isJudgeSandbox(ownerAddress);
  const { concordiumAgentId, agentAddress } = getPublicConcordiumAgentInfo();
  const sponsorAddress = getPublicConcordiumSponsorAddress();

  let agentBalanceMicroCcd: string | null = null;
  let sponsorBalanceMicroCcd = "0";
  let sponsorLowGas = false;

  const [agentResult, sponsorResult] = await Promise.allSettled([
    agentAddress && CONCORDIUM_ADDRESS_REGEX.test(agentAddress)
      ? getConcordiumAccountBalanceMicroCcd(agentAddress)
      : Promise.resolve(null),
    sponsorAddress && CONCORDIUM_ADDRESS_REGEX.test(sponsorAddress)
      ? getConcordiumAccountBalanceMicroCcd(sponsorAddress)
      : Promise.resolve(null),
  ]);

  if (agentResult.status === "fulfilled") {
    agentBalanceMicroCcd = agentResult.value;
  }
  if (sponsorResult.status === "fulfilled" && sponsorResult.value !== null) {
    sponsorBalanceMicroCcd = sponsorResult.value;
    sponsorLowGas = isSponsorLowGas(sponsorBalanceMicroCcd);
  }

  let pool: pg.Pool | undefined;
  let mandateId: string | null = null;
  let mandateCurrency: string | null = null;
  let capMinor = "0";
  let consumedMinor = "0";
  let reservedMinor = "0";
  let perTransactionMinor: string | null = null;
  let expiresAt: string | null = null;

  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);
    const res = await pool.query<{
      id: string;
      status: string;
      currency: string;
      cap_minor: string;
      consumed_minor: string;
      reserved_minor: string;
      per_transaction_minor: string;
      expires_at: Date;
    }>(
      `SELECT id::text, status, currency, cap_minor::text, consumed_minor::text,
              reserved_minor::text, per_transaction_minor::text, expires_at
       FROM earmark_paypal.mandates
       WHERE owner_address = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [ownerAddress],
    );
    const row = res.rows[0];
    if (row && row.status === "ACTIVE") {
      mandateId = row.id;
      mandateCurrency = resolveMandateCurrency(row.currency, ownerAddress);
      capMinor = row.cap_minor;
      consumedMinor = row.consumed_minor;
      reservedMinor = row.reserved_minor;
      perTransactionMinor = row.per_transaction_minor;
      expiresAt = row.expires_at.toISOString();
    }
  } catch (error) {
    return textResult(
      {
        error: "BALANCE_LOOKUP_FAILED",
        detail:
          error instanceof Error &&
          !/postgres(ql)?:\/\//i.test(error.message)
            ? error.message.slice(0, 120)
            : "Unable to query mandate balance.",
        policyVersion: POLICY_VERSION,
      },
      true,
    );
  } finally {
    await pool?.end().catch(() => {});
  }

  const availableAllowanceMicroCcd = computeAvailableAllowance(
    capMinor,
    consumedMinor,
    reservedMinor,
  );

  return textResult({
    ok: true,
    policyVersion: POLICY_VERSION,
    ownerAddress,
    isJudgeSandbox: judgeSandbox,
    concordiumAgentId,
    agentAddress,
    agentBalanceMicroCcd,
    sponsorAddress,
    sponsorBalanceMicroCcd,
    sponsorLowGas,
    availableAllowanceMicroCcd,
    mandate: {
      ...(mandateId ? { id: mandateId } : {}),
      ...(mandateCurrency ? { currency: mandateCurrency } : {}),
      capMinor,
      consumedMinor,
      reservedMinor,
      ...(perTransactionMinor ? { perTransactionMinor } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    },
  });
}

async function handleAuditLogTool(
  ownerAddress: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult> {
  let limit = 10;
  if (args.limit !== undefined) {
    if (
      typeof args.limit !== "number" ||
      !Number.isInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > 50
    ) {
      return textResult(
        {
          error: "INVALID_LIMIT",
          detail: "limit must be an integer between 1 and 50.",
          policyVersion: POLICY_VERSION,
        },
        true,
      );
    }
    limit = args.limit;
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    await ensureOwnerAddressColumns(pool);

    const [attemptsRes, auditRes] = await Promise.all([
      pool.query<{
        attempt_id: string;
        mandate_id: string;
        merchant_id: string;
        amount_minor: string;
        state: string;
        budget_state: string;
        network: string | null;
        tool_id: string | null;
        category: string | null;
        request_id: string | null;
        policy_version: string | null;
        concordium_tx_hash: string | null;
        record: { rail?: string; memo?: string } | null;
        created_at: Date;
      }>(
        `SELECT id::text AS attempt_id, mandate_id::text, merchant_id,
                amount_minor::text, state, budget_state, network, tool_id,
                category, request_id, policy_version, concordium_tx_hash,
                record, created_at
         FROM earmark_paypal.attempts
         WHERE owner_address = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [ownerAddress, limit],
      ),
      pool.query<{
        id: string;
        mandate_id: string | null;
        attempt_id: string | null;
        action: string;
        detail: string | null;
        created_at: Date;
      }>(
        `SELECT id::text, mandate_id::text, attempt_id::text, action, detail, created_at
         FROM earmark_paypal.audit
         WHERE owner_address = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [ownerAddress, limit],
      ),
    ]);

    const settlements = attemptsRes.rows.map((row) => ({
      attemptId: row.attempt_id,
      mandateId: row.mandate_id,
      destination: row.merchant_id,
      amountMinor: row.amount_minor,
      state: row.state,
      budgetState: row.budget_state,
      rail: row.record?.rail ?? "x402-concordium",
      network: row.network ?? "ccd:4221332d34e1694168c2a0c0b3fd0f27",
      requestId: row.request_id,
      policyVersion: row.policy_version ?? POLICY_VERSION,
      txHash: row.concordium_tx_hash,
      explorerUrl: row.concordium_tx_hash
        ? buildMultichainTxUrl(row.concordium_tx_hash, row.network)
        : null,
      ...(row.tool_id ? { toolId: row.tool_id } : {}),
      ...(row.category ? { category: row.category } : {}),
      ...(row.record?.memo ? { memo: row.record.memo } : {}),
      createdAt: row.created_at.toISOString(),
    }));

    const auditEvents = auditRes.rows.map((row) => {
      let parsedDetail: unknown = row.detail;
      if (row.detail && row.detail.trim().startsWith("{")) {
        try {
          parsedDetail = JSON.parse(row.detail);
        } catch {
          parsedDetail = row.detail;
        }
      }
      return {
        id: row.id,
        mandateId: row.mandate_id,
        attemptId: row.attempt_id,
        action: row.action,
        detail: parsedDetail,
        createdAt: row.created_at.toISOString(),
      };
    });

    return textResult({
      ok: true,
      policyVersion: POLICY_VERSION,
      ownerAddress,
      limit,
      settlements,
      auditEvents,
    });
  } catch (error) {
    return textResult(
      {
        error: "AUDIT_LOG_LOOKUP_FAILED",
        detail:
          error instanceof Error &&
          !/postgres(ql)?:\/\//i.test(error.message)
            ? error.message.slice(0, 120)
            : "Unable to query audit log.",
        policyVersion: POLICY_VERSION,
      },
      true,
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}

async function handleListApprovalsTool(
  ownerAddress: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult> {
  let statusFilter: "PENDING" | "ALL" = "ALL";
  if (args.status !== undefined) {
    if (args.status !== "PENDING" && args.status !== "ALL") {
      return textResult(
        {
          error: "INVALID_STATUS_FILTER",
          detail: "status must be 'PENDING' or 'ALL'.",
          policyVersion: POLICY_VERSION,
        },
        true,
      );
    }
    statusFilter = args.status;
  }

  let limit = 20;
  if (args.limit !== undefined) {
    if (
      typeof args.limit !== "number" ||
      !Number.isInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > 50
    ) {
      return textResult(
        {
          error: "INVALID_LIMIT",
          detail: "limit must be an integer between 1 and 50.",
          policyVersion: POLICY_VERSION,
        },
        true,
      );
    }
    limit = args.limit;
  }

  let pool: pg.Pool | undefined;
  try {
    pool = new pg.Pool({ connectionString: getDatabaseUrl() });
    const approvals = await listOwnerApprovals(
      pool,
      ownerAddress,
      statusFilter,
      limit,
    );
    return textResult({
      ok: true,
      policyVersion: POLICY_VERSION,
      ownerAddress,
      filter: statusFilter,
      count: approvals.length,
      approvals,
    });
  } catch (error) {
    return textResult(
      {
        error: "APPROVALS_LOOKUP_FAILED",
        detail:
          error instanceof Error &&
          !/postgres(ql)?:\/\//i.test(error.message)
            ? error.message.slice(0, 120)
            : "Unable to query pending approvals.",
        policyVersion: POLICY_VERSION,
      },
      true,
    );
  } finally {
    await pool?.end().catch(() => {});
  }
}

export async function callMcpTool(params: {
  name: string;
  args: Record<string, unknown>;
  ownerAddress: string | null;
  requestUrl: string;
}): Promise<McpToolCallResult> {
  const { name, args, ownerAddress, requestUrl } = params;

  if (name === "earmark_list_rails") {
    const rails = listEnrichedPaymentRails();
    return textResult({
      ok: true,
      policyVersion: POLICY_VERSION,
      count: rails.length,
      rails,
    });
  }

  if (!ownerAddress) {
    return textResult(
      {
        error: "UNAUTHORIZED",
        detail:
          "Authentication required. Supply Cookie: earmark_session=... or Authorization: Bearer <token>.",
        policyVersion: POLICY_VERSION,
      },
      true,
    );
  }

  if (name === "earmark_balance") {
    return handleBalanceTool(ownerAddress);
  }

  if (name === "earmark_audit_log") {
    return handleAuditLogTool(ownerAddress, args);
  }

  if (name === "earmark_list_approvals") {
    return handleListApprovalsTool(ownerAddress, args);
  }

  if (name === "earmark_pay") {
    const paymentResult = await executeUnifiedPayment({
      ownerAddress,
      requestUrl,
      rawBody: args,
    });
    if (paymentResult.status === 202) {
      return textResult(
        {
          ...paymentResult.body,
          status: "PENDING_APPROVAL",
          message:
            "Human approval required before execution. Poll earmark_list_approvals or wait for operator approval.",
        },
        false,
      );
    }
    const isError = paymentResult.status >= 400;
    return textResult(paymentResult.body, isError);
  }

  return textResult(
    {
      error: "UNKNOWN_TOOL",
      detail: `Unsupported MCP tool: ${name}`,
      policyVersion: POLICY_VERSION,
    },
    true,
  );
}
