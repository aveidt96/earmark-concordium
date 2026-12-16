import { timingSafeEqual } from "node:crypto";
import {
  getAuthenticatedOwnerAddress,
  JUDGE_SANDBOX_OWNER,
  verifySessionToken,
} from "../../../lib/concordium-session";
import {
  callMcpTool,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  MCP_TOOL_DEFINITIONS,
  MCP_TOOL_NAMES,
} from "../../../lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function jsonRpcResult(id: JsonRpcId, result: unknown, status = 200): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      result,
    },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  status = 200,
  data?: unknown,
): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function resolveMcpOwnerAddress(
  request: Request,
): Promise<string | null> {
  const cookieOwner = await getAuthenticatedOwnerAddress();
  if (cookieOwner) return cookieOwner;

  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  if (!/^Bearer\s+/i.test(authHeader)) {
    return null;
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;

  const sessionOwner = verifySessionToken(token);
  if (sessionOwner) return sessionOwner;

  const configuredApiKey = process.env.EARMARK_MCP_API_KEY?.trim();
  if (configuredApiKey && safeEqualStrings(token, configuredApiKey)) {
    return process.env.EARMARK_MCP_OWNER_ADDRESS?.trim() || JUDGE_SANDBOX_OWNER;
  }

  return null;
}

export async function GET() {
  return Response.json(
    {
      name: MCP_SERVER_INFO.name,
      version: MCP_SERVER_INFO.version,
      protocolVersion: MCP_PROTOCOL_VERSION,
      endpoint: "/api/mcp",
      transport: "streamable-http",
      auth: {
        methods: [
          "Cookie: earmark_session=<token>",
          "Authorization: Bearer <earmark_session_or_EARMARK_MCP_API_KEY>",
        ],
        discoveryRequiresAuth: false,
        unauthenticatedTools: ["earmark_list_rails"],
      },
      tools: MCP_TOOL_DEFINITIONS,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  let payload: JsonRpcRequest;
  try {
    payload = (await request.json()) as JsonRpcRequest;
  } catch {
    return jsonRpcError(null, -32700, "Parse error", 400);
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    payload.jsonrpc !== "2.0" ||
    typeof payload.method !== "string"
  ) {
    return jsonRpcError(null, -32600, "Invalid Request", 400);
  }

  const id: JsonRpcId =
    typeof payload.id === "string" || typeof payload.id === "number"
      ? payload.id
      : null;
  const method = payload.method;

  if (method === "notifications/initialized") {
    return new Response(null, {
      status: 202,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (method === "initialize") {
    return jsonRpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: {},
      },
      serverInfo: MCP_SERVER_INFO,
    });
  }

  if (method === "ping") {
    return jsonRpcResult(id, {});
  }

  if (method === "tools/list") {
    return jsonRpcResult(id, {
      tools: MCP_TOOL_DEFINITIONS,
    });
  }

  if (method === "tools/call") {
    const rawParams = payload.params;
    if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
      return jsonRpcError(id, -32602, "Invalid params: object expected", 200);
    }

    const toolParams = rawParams as { name?: unknown; arguments?: unknown };
    if (typeof toolParams.name !== "string" || !toolParams.name.trim()) {
      return jsonRpcError(id, -32602, "Invalid params: tool name required", 200);
    }

    const toolName = toolParams.name.trim();
    if (!MCP_TOOL_NAMES.has(toolName)) {
      return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`, 200);
    }

    let toolArgs: Record<string, unknown> = {};
    if (toolParams.arguments !== undefined) {
      if (
        !toolParams.arguments ||
        typeof toolParams.arguments !== "object" ||
        Array.isArray(toolParams.arguments)
      ) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: arguments must be an object",
          200,
        );
      }
      toolArgs = toolParams.arguments as Record<string, unknown>;
    }

    const ownerAddress =
      toolName === "earmark_list_rails"
        ? null
        : await resolveMcpOwnerAddress(request);

    const toolResult = await callMcpTool({
      name: toolName,
      args: toolArgs,
      ownerAddress,
      requestUrl: request.url,
    });

    return jsonRpcResult(id, toolResult);
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`, 200);
}
