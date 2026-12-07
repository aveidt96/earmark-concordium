import { randomUUID } from "node:crypto";
import pg from "pg";
import { CONCORDIUM_ADDRESS_REGEX } from "@x402/concordium";
import { z } from "zod";
import {
  ensureOwnerAddressColumns,
  getDatabaseUrl,
  getHalfAgentTestnetBalanceMinor,
  getPublicConcordiumAgentInfo,
} from "../../../../lib/concordium";
import {
  getAuthenticatedOwnerAddress,
  isJudgeSandbox,
  JUDGE_SANDBOX_OWNER,
} from "../../../../lib/concordium-session";
import {
  POLICY_VERSION,
  executeConcordiumSettle,
} from "../../../../lib/concordium-settle-engine";
import {
  CONCORDIUM_TESTNET_NETWORK,
  DUE_DILIGENCE_SAMPLE_PROMPT,
  X402_TOOL_MAP,
  X402_TOOLS,
  isX402ToolId,
  selectToolsFromInstruction,
  type X402ToolCategory,
  type X402ToolId,
} from "../../../../lib/x402-tools";
import { minorSchema } from "../../../../server/paypal/domain";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const chainRequestSchema = z.strictObject({
  instruction: z.string().trim().min(1).max(1000).optional(),
  requestId: z.string().trim().min(1).max(96).optional(),
  toolIds: z
    .array(
      z.enum([
        "market-pulse",
        "contract-audit",
        "entity-kyb",
        "risk-simulation",
      ]),
    )
    .min(1)
    .max(4)
    .optional(),
  allowedCategories: z
    .array(z.enum(["market-data", "security", "compliance", "compute"]))
    .min(1)
    .optional(),
  capMinor: minorSchema.optional(),
  perTransactionMinor: minorSchema.optional(),
});

interface ChainStepReceipt {
  stepIndex: number;
  requestId: string;
  policyVersion: string;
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

interface PlannedToolSelection {
  toolIds: X402ToolId[];
  plannerSource: "gemini" | "deterministic";
  plannerSummary: string;
}

async function planToolsWithGemini(
  instruction: string,
): Promise<PlannedToolSelection | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;

  const model =
    process.env.GEMINI_SEARCH_MODEL?.trim() || "gemini-2.5-flash";
  const catalogSummary = X402_TOOLS.map(
    (t) =>
      `- ${t.id} (category=${t.category}, price=${t.priceCcdLabel}, source=${t.dataSourceLabel}): ${t.description}`,
  ).join("\n");

  const body = JSON.stringify({
    systemInstruction: {
      parts: [
        {
          text: `You are Earmark's read-only x402 payment planner. Given a user instruction, select the minimal ordered sequence of live x402 tools to call via select_x402_tools.\nAvailable tools:\n${catalogSummary}`,
        },
      ],
    },
    contents: [{ role: "user", parts: [{ text: instruction }] }],
    tools: [
      {
        functionDeclarations: [
          {
            name: "select_x402_tools",
            description:
              "Select ordered live x402 tool endpoints to invoke sequentially through Concordium x402 policy enforcement.",
            parameters: {
              type: "OBJECT",
              properties: {
                toolIds: {
                  type: "ARRAY",
                  items: {
                    type: "STRING",
                    enum: X402_TOOLS.map((t) => t.id),
                  },
                },
                reasoning: {
                  type: "STRING",
                  description:
                    "Brief 1-sentence reason explaining the chosen tool sequence.",
                },
              },
              required: ["toolIds", "reasoning"],
            },
          },
        ],
      },
    ],
    toolConfig: {
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: ["select_x402_tools"],
      },
    },
  });

  try {
    const res = await fetch(
      `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body,
      },
    );
    if (!res.ok) return null;

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            functionCall?: {
              name?: string;
              args?: {
                toolIds?: unknown;
                reasoning?: unknown;
              };
            };
          }>;
        };
      }>;
    };

    const parts = json.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (part.functionCall?.name === "select_x402_tools") {
        const rawIds = Array.isArray(part.functionCall.args?.toolIds)
          ? part.functionCall.args.toolIds
          : [];
        const validIds: X402ToolId[] = [];
        const seen = new Set<X402ToolId>();
        for (const candidate of rawIds) {
          if (
            typeof candidate === "string" &&
            isX402ToolId(candidate) &&
            !seen.has(candidate)
          ) {
            seen.add(candidate);
            validIds.push(candidate);
          }
        }
        if (validIds.length > 0) {
          const reasoning =
            typeof part.functionCall.args?.reasoning === "string" &&
            part.functionCall.args.reasoning.trim()
              ? part.functionCall.args.reasoning.trim().slice(0, 220)
              : `Gemini selected ${validIds.length} sequential x402 tool(s).`;
          return {
            toolIds: validIds,
            plannerSource: "gemini",
            plannerSummary: reasoning,
          };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

function safeRemaining(capMinor: string, consumedMinor: string): string {
  try {
    const diff = BigInt(capMinor) - BigInt(consumedMinor);
    return (diff > 0n ? diff : 0n).toString();
  } catch {
    return "0";
  }
}

export async function POST(request: Request) {
  try {
    const ownerAddress = await getAuthenticatedOwnerAddress();
    if (!ownerAddress) {
      return Response.json(
        { error: "WALLET_AUTH_REQUIRED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const rawBody = await request.json().catch(() => ({}));
    const parsed = chainRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return Response.json(
        { error: "INVALID_CHAIN_REQUEST" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const instruction =
      parsed.data.instruction ?? DUE_DILIGENCE_SAMPLE_PROMPT;

    let plan: PlannedToolSelection;
    if (parsed.data.toolIds && parsed.data.toolIds.length > 0) {
      const deduped: X402ToolId[] = [];
      const seen = new Set<X402ToolId>();
      for (const id of parsed.data.toolIds) {
        if (!seen.has(id)) {
          seen.add(id);
          deduped.push(id);
        }
      }
      plan = {
        toolIds: deduped,
        plannerSource: "deterministic",
        plannerSummary: `Selected ${deduped.length} sequential x402 tool(s) from instruction.`,
      };
    } else {
      const geminiPlan = await planToolsWithGemini(instruction);
      if (geminiPlan) {
        plan = geminiPlan;
      } else {
        const deterministicIds = selectToolsFromInstruction(instruction);
        plan = {
          toolIds: deterministicIds,
          plannerSource: "deterministic",
          plannerSummary: `Selected ${deterministicIds.length} sequential x402 tool(s) matching prompt.`,
        };
      }
    }

    const loadOrInitializeMandateBalance = async (): Promise<{
      mandateId?: string;
      capMinor: string;
      consumedMinor: string;
    }> => {
      let pool: pg.Pool | undefined;
      try {
        pool = new pg.Pool({ connectionString: getDatabaseUrl() });
        await ensureOwnerAddressColumns(pool);
        const existingRes = await pool.query<{
          id: string;
          cap_minor: string;
          consumed_minor: string;
        }>(
          `SELECT id::text, cap_minor::text, consumed_minor::text
           FROM earmark_paypal.mandates
           WHERE owner_address = $1 AND status = 'ACTIVE'
           ORDER BY created_at DESC
           LIMIT 1`,
          [ownerAddress],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          return {
            mandateId: existing.id,
            capMinor: existing.cap_minor,
            consumedMinor: existing.consumed_minor,
          };
        }

        if (isJudgeSandbox(ownerAddress)) {
          const { agentAddress } = getPublicConcordiumAgentInfo();
          const policyAgentId = agentAddress || "concordium-agent";
          const halfBalanceMinor = await getHalfAgentTestnetBalanceMinor();
          const now = Date.now();
          const newMandateId = randomUUID();
          await pool.query(
            `INSERT INTO earmark_paypal.mandates
               (id, owner_id, agent_id, currency, cap_minor, per_transaction_minor, reserved_minor, consumed_minor, status, expires_at, created_at, owner_address)
             VALUES ($1, $2, $3, 'USD', $4, $5, 0, 0, 'ACTIVE', $6, $7, $8)`,
            [
              newMandateId,
              JUDGE_SANDBOX_OWNER,
              policyAgentId,
              halfBalanceMinor,
              halfBalanceMinor,
              new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
              new Date(now).toISOString(),
              JUDGE_SANDBOX_OWNER,
            ],
          );
          const merchantAddress =
            process.env.CONCORDIUM_MERCHANT_ADDRESS?.trim();
          if (
            merchantAddress &&
            CONCORDIUM_ADDRESS_REGEX.test(merchantAddress)
          ) {
            await pool.query(
              `INSERT INTO earmark_paypal.approved_merchants (mandate_id, merchant_id)
               VALUES ($1, $2)
               ON CONFLICT DO NOTHING`,
              [newMandateId, merchantAddress],
            );
          }
          return {
            mandateId: newMandateId,
            capMinor: halfBalanceMinor,
            consumedMinor: "0",
          };
        }
      } catch {
        // Non-fatal; individual settlement steps still query Neon authoritatively.
      } finally {
        await pool?.end().catch(() => {});
      }
      return { capMinor: "0", consumedMinor: "0" };
    };

    const initialMandate = await loadOrInitializeMandateBalance();

    const headerRequestId =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-request-id")?.trim();
    const chainRequestId =
      parsed.data.requestId ||
      (headerRequestId && headerRequestId.length <= 96
        ? headerRequestId
        : randomUUID());

    const steps: ChainStepReceipt[] = [];
    let settledCount = 0;
    let blockedAtStep: number | null = null;
    let blockedReason: string | undefined;
    let lastMandateId: string | undefined = initialMandate.mandateId;
    let lastConsumed = initialMandate.consumedMinor;
    let lastCap = initialMandate.capMinor;
    let totalSpent = 0n;

    for (let index = 0; index < plan.toolIds.length; index++) {
      const toolId = plan.toolIds[index]!;
      const tool = X402_TOOL_MAP[toolId];
      const stepNumber = index + 1;
      const stepRequestId = `${chainRequestId}:step-${stepNumber}:${tool.id}`.slice(
        0,
        128,
      );

      const stepRes = await executeConcordiumSettle({
        ownerAddress,
        requestUrl: request.url,
        input: {
          toolId: tool.id,
          amountMinor: tool.priceMicroCcd,
          requestId: stepRequestId,
          ...(parsed.data.allowedCategories
            ? { allowedCategories: parsed.data.allowedCategories }
            : {}),
          ...(parsed.data.capMinor ? { capMinor: parsed.data.capMinor } : {}),
          ...(parsed.data.perTransactionMinor
            ? { perTransactionMinor: parsed.data.perTransactionMinor }
            : {}),
          decisionSummary: `Step ${stepNumber}/${plan.toolIds.length} (${plan.plannerSource}): ${plan.plannerSummary}`,
        },
      });
      const stepJson = (await stepRes.json().catch(() => ({}))) as {
        ok?: boolean;
        idempotentReplay?: boolean;
        requestId?: string;
        policyVersion?: string;
        error?: string;
        rail?: string;
        network?: string;
        txHash?: string;
        explorerUrl?: string;
        mandateId?: string;
        attemptId?: string;
        amount?: string;
        consumedMinor?: string;
        capMinor?: string;
        remainingMinor?: string;
        fetchedAt?: string;
        fallbackUsed?: boolean;
        summary?: string;
        liveData?: Record<string, unknown>;
      };

      if (stepRes.ok && stepJson.ok) {
        const consumed = stepJson.consumedMinor ?? lastConsumed;
        const cap = stepJson.capMinor ?? lastCap;
        const remaining = safeRemaining(cap, consumed);
        lastConsumed = consumed;
        lastCap = cap;
        if (stepJson.mandateId) lastMandateId = stepJson.mandateId;
        totalSpent += BigInt(tool.priceMicroCcd);
        settledCount += 1;

        steps.push({
          stepIndex: stepNumber,
          requestId: stepJson.requestId ?? stepRequestId,
          policyVersion: stepJson.policyVersion ?? POLICY_VERSION,
          ...(stepJson.idempotentReplay ? { idempotentReplay: true } : {}),
          toolId: tool.id,
          toolName: tool.name,
          category: tool.category,
          priceMicroCcd: tool.priceMicroCcd,
          priceCcdLabel: tool.priceCcdLabel,
          dataSource: tool.dataSourceLabel,
          status: "SETTLED",
          decision: "PASS",
          reason: stepJson.idempotentReplay
            ? "Idempotent replay: returned previously settled Concordium receipt."
            : "Neon mandate check passed; HTTP 402 settled on Concordium.",
          ...(stepJson.attemptId ? { attemptId: stepJson.attemptId } : {}),
          ...(stepJson.mandateId ? { mandateId: stepJson.mandateId } : {}),
          ...(stepJson.txHash ? { txHash: stepJson.txHash } : {}),
          ...(stepJson.explorerUrl ? { explorerUrl: stepJson.explorerUrl } : {}),
          network: stepJson.network ?? CONCORDIUM_TESTNET_NETWORK,
          ...(stepJson.rail ? { rail: stepJson.rail } : {}),
          remainingMicroCcd: remaining,
          consumedMicroCcd: consumed,
          capMicroCcd: cap,
          fetchedAt: stepJson.fetchedAt ?? new Date().toISOString(),
          ...(stepJson.summary ? { summary: stepJson.summary } : {}),
          ...(stepJson.liveData ? { liveData: stepJson.liveData } : {}),
          ...(typeof stepJson.fallbackUsed === "boolean"
            ? { fallbackUsed: stepJson.fallbackUsed }
            : {}),
        });
      } else {
        const reason = stepJson.error ?? `HTTP_${stepRes.status}`;
        const consumed = stepJson.consumedMinor ?? lastConsumed;
        const cap = stepJson.capMinor ?? lastCap;
        const remaining =
          stepJson.remainingMinor ?? safeRemaining(cap, consumed);
        lastConsumed = consumed;
        lastCap = cap;
        if (stepJson.mandateId) lastMandateId = stepJson.mandateId;
        blockedAtStep = stepNumber;
        blockedReason = reason;

        steps.push({
          stepIndex: stepNumber,
          requestId: stepJson.requestId ?? stepRequestId,
          policyVersion: stepJson.policyVersion ?? POLICY_VERSION,
          toolId: tool.id,
          toolName: tool.name,
          category: tool.category,
          priceMicroCcd: tool.priceMicroCcd,
          priceCcdLabel: tool.priceCcdLabel,
          dataSource: tool.dataSourceLabel,
          status: "BLOCKED",
          decision: "BLOCKED",
          reason,
          ...(lastMandateId ? { mandateId: lastMandateId } : {}),
          network: stepJson.network ?? CONCORDIUM_TESTNET_NETWORK,
          remainingMicroCcd: remaining,
          consumedMicroCcd: consumed,
          capMicroCcd: cap,
          fetchedAt: new Date().toISOString(),
          summary: `Blocked by deterministic Neon policy (${reason}) before x402 signing.`,
        });
        break;
      }
    }

    const publicAgentInfo = getPublicConcordiumAgentInfo();

    return Response.json(
      {
        ok: settledCount > 0 || blockedAtStep !== null,
        requestId: chainRequestId,
        policyVersion: POLICY_VERSION,
        concordiumAgentId: publicAgentInfo.concordiumAgentId,
        agentAddress: publicAgentInfo.agentAddress,
        plannerSource: plan.plannerSource,
        plannerSummary: plan.plannerSummary,
        instruction,
        plannedTools: plan.toolIds,
        steps,
        settledCount,
        blockedAtStep,
        ...(blockedReason ? { blockedReason } : {}),
        ...(lastMandateId ? { mandateId: lastMandateId } : {}),
        consumedMicroCcd: lastConsumed,
        capMicroCcd: lastCap,
        remainingMicroCcd: safeRemaining(lastCap, lastConsumed),
        totalSpentMicroCcd: totalSpent.toString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message.slice(0, 160) : "CHAIN_EXECUTION_FAILED";
    return Response.json(
      { error: "CHAIN_EXECUTION_FAILED", detail: message },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
