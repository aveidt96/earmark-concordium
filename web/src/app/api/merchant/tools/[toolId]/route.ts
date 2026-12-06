import { handleX402ToolRequest } from "../../../../../lib/x402-tool-merchant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ toolId: string }> },
) {
  const { toolId } = await context.params;
  return handleX402ToolRequest(request, toolId);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ toolId: string }> },
) {
  const { toolId } = await context.params;
  return handleX402ToolRequest(request, toolId);
}
