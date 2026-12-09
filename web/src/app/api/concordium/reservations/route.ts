import { randomUUID } from "node:crypto";
import {
  createHierarchicalReservation,
  getHierarchicalBudgetStatus,
  parseMicroCcdAmount,
  releaseHierarchicalReservation,
  seedHierarchicalBudget,
  settleHierarchicalReservation,
} from "../../../../lib/reservations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function asTrimmedString(value: unknown, maxLen = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return undefined;
  return trimmed;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const parentId = asTrimmedString(
      url.searchParams.get("parentId") ?? url.searchParams.get("parent_id"),
    );
    if (!parentId) {
      return jsonResponse({ ok: false, error: "PARENT_ID_REQUIRED" }, 400);
    }
    const result = await getHierarchicalBudgetStatus(parentId);
    return jsonResponse(result.body, result.status);
  } catch (error) {
    const detail =
      error instanceof Error ? error.message.slice(0, 160) : "RESERVATION_STATUS_ERROR";
    return jsonResponse(
      { ok: false, error: "RESERVATION_STATUS_ERROR", detail },
      500,
    );
  }
}

export async function POST(request: Request) {
  try {
    const raw = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return jsonResponse({ ok: false, error: "INVALID_JSON_BODY" }, 400);
    }

    const action = asTrimmedString(raw.action, 32)?.toLowerCase();
    if (!action) {
      return jsonResponse({ ok: false, error: "ACTION_REQUIRED" }, 400);
    }

    const headerRequestId =
      asTrimmedString(request.headers.get("idempotency-key"), 128) ??
      asTrimmedString(request.headers.get("x-request-id"), 128);
    const bodyRequestId =
      asTrimmedString(raw.requestId, 128) ??
      asTrimmedString(raw.request_id, 128);
    const requestId = headerRequestId ?? bodyRequestId;

    if (action === "seed") {
      const parentId = asTrimmedString(raw.parentId ?? raw.parent_id);
      const parentCapMinor = parseMicroCcdAmount(
        raw.parentCapMinor ?? raw.parent_cap_minor,
        raw.parentCapCcd ?? raw.parent_cap_ccd,
        { allowZero: true },
      );
      if (!parentId || parentCapMinor === null) {
        return jsonResponse({ ok: false, error: "INVALID_SEED_INPUT" }, 400);
      }

      const rawChildren = Array.isArray(raw.children) ? raw.children : [];
      const children: Array<{
        childAgentId: string;
        individualCapMinor: bigint;
      }> = [];
      for (const entry of rawChildren) {
        if (!entry || typeof entry !== "object") {
          return jsonResponse({ ok: false, error: "INVALID_CHILD_ENTRY" }, 400);
        }
        const childObj = entry as Record<string, unknown>;
        const childAgentId = asTrimmedString(
          childObj.childAgentId ?? childObj.child_agent_id,
        );
        const individualCapMinor = parseMicroCcdAmount(
          childObj.individualCapMinor ?? childObj.individual_cap_minor,
          childObj.individualCapCcd ?? childObj.individual_cap_ccd,
          { allowZero: true },
        );
        if (!childAgentId || individualCapMinor === null) {
          return jsonResponse({ ok: false, error: "INVALID_CHILD_ENTRY" }, 400);
        }
        children.push({ childAgentId, individualCapMinor });
      }

      const result = await seedHierarchicalBudget({
        parentId,
        parentCapMinor,
        children,
        reset: raw.reset === true,
      });
      return jsonResponse(result.body, result.status);
    }

    if (action === "reserve") {
      const parentId = asTrimmedString(raw.parentId ?? raw.parent_id);
      const childAgentId = asTrimmedString(
        raw.childAgentId ?? raw.child_agent_id,
      );
      const amountMinor = parseMicroCcdAmount(
        raw.amountMinor ?? raw.amount_minor,
        raw.amountCcd ?? raw.amount_ccd,
      );
      if (!parentId || !childAgentId || amountMinor === null) {
        return jsonResponse({ ok: false, error: "INVALID_RESERVE_INPUT" }, 400);
      }

      const ttlRaw = raw.ttlSeconds ?? raw.ttl_seconds;
      const ttlSeconds =
        typeof ttlRaw === "number"
          ? ttlRaw
          : typeof ttlRaw === "string" && ttlRaw.trim()
            ? Number(ttlRaw.trim())
            : undefined;
      if (
        ttlSeconds !== undefined &&
        (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
      ) {
        return jsonResponse({ ok: false, error: "INVALID_TTL_SECONDS" }, 400);
      }

      const result = await createHierarchicalReservation({
        parentId,
        childAgentId,
        amountMinor,
        ttlSeconds,
        requestId: requestId ?? randomUUID(),
      });
      return jsonResponse(result.body, result.status);
    }

    if (action === "settle") {
      const reservationId = asTrimmedString(
        raw.reservationId ?? raw.reservation_id,
      );
      const txHash = asTrimmedString(raw.txHash ?? raw.tx_hash, 256);
      const result = await settleHierarchicalReservation({
        reservationId,
        requestId,
        txHash,
      });
      return jsonResponse(result.body, result.status);
    }

    if (action === "release") {
      const reservationId = asTrimmedString(
        raw.reservationId ?? raw.reservation_id,
      );
      const result = await releaseHierarchicalReservation({
        reservationId,
        requestId,
      });
      return jsonResponse(result.body, result.status);
    }

    if (action === "status") {
      const parentId = asTrimmedString(raw.parentId ?? raw.parent_id);
      if (!parentId) {
        return jsonResponse({ ok: false, error: "PARENT_ID_REQUIRED" }, 400);
      }
      const result = await getHierarchicalBudgetStatus(parentId);
      return jsonResponse(result.body, result.status);
    }

    return jsonResponse(
      { ok: false, error: "UNSUPPORTED_ACTION", action },
      400,
    );
  } catch (error) {
    const detail =
      error instanceof Error
        ? error.message.slice(0, 160)
        : "RESERVATION_REQUEST_ERROR";
    return jsonResponse(
      { ok: false, error: "RESERVATION_REQUEST_ERROR", detail },
      500,
    );
  }
}
