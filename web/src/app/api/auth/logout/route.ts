import { NextResponse } from "next/server";
import { sessionCookieOptions } from "../../../../lib/concordium-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const response = NextResponse.json(
    { ok: true },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set({
    ...sessionCookieOptions(0),
    value: "",
  });
  return response;
}
