import { z } from "zod";
import { POLICY_VERSION } from "../../../../../lib/concordium-settle-engine";
import { resolveOperatorSessionClaims } from "../../../../../lib/payment-adapters/approvals";
import { createSignedSwapQuote } from "../../../../../lib/payment-adapters/evm-swap-base-sepolia";
import { PaymentAdapterError } from "../../../../../lib/payment-adapters/types";
import { minorSchema } from "../../../../../server/paypal/domain";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const swapQuoteRequestSchema = z.strictObject({
  routerAddress: z.string().trim().min(1).max(120),
  tokenIn: z.string().trim().min(1).max(120),
  tokenOut: z.string().trim().min(1).max(120),
  amountIn: minorSchema,
  slippageBps: z.number().int().min(1).max(10_000),
  deadlineSeconds: z.number().int().min(30).max(900).optional(),
  poolFee: z.union([
    z.literal(100),
    z.literal(500),
    z.literal(3000),
    z.literal(10000),
  ]).optional(),
});

export async function POST(request: Request) {
  const session = await resolveOperatorSessionClaims(request);
  if (!session) {
    return Response.json(
      { error: "UNAUTHORIZED", policyVersion: POLICY_VERSION },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { error: "INVALID_JSON", policyVersion: POLICY_VERSION },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = swapQuoteRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      {
        error: "INVALID_SWAP_QUOTE_REQUEST",
        details: parsed.error.issues.map((issue) => issue.message),
        policyVersion: POLICY_VERSION,
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const { quote, quoteToken } = await createSignedSwapQuote({
      ownerAddress: session.ownerAddress,
      routerAddress: parsed.data.routerAddress,
      tokenIn: parsed.data.tokenIn,
      tokenOut: parsed.data.tokenOut,
      amountIn: parsed.data.amountIn,
      slippageBps: parsed.data.slippageBps,
      ...(parsed.data.deadlineSeconds !== undefined
        ? { deadlineSeconds: parsed.data.deadlineSeconds }
        : {}),
      ...(parsed.data.poolFee !== undefined
        ? { poolFee: parsed.data.poolFee }
        : {}),
    });

    return Response.json(
      {
        ok: true,
        policyVersion: POLICY_VERSION,
        quote,
        quoteToken,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof PaymentAdapterError) {
      return Response.json(
        {
          error: error.code,
          ...(error.detail ? { detail: error.detail } : {}),
          policyVersion: POLICY_VERSION,
        },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const message =
      error instanceof Error && !/postgres(ql)?:\/\//i.test(error.message)
        ? error.message.split("\n")[0]?.slice(0, 120) || "SWAP_QUOTE_FAILED"
        : "SWAP_QUOTE_FAILED";
    return Response.json(
      { error: message, policyVersion: POLICY_VERSION },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
