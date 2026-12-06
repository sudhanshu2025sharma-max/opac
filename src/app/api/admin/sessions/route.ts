import { NextRequest, NextResponse } from "next/server";
import {
  listAdminSessions,
  requireAdminApiSession,
  revokeAdminSession,
  revokeOtherAdminSessions,
} from "@/lib/admin-auth";
import { logBackendEvent } from "@/lib/admin-telemetry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sessions = await listAdminSessions();
  return NextResponse.json({
    currentSessionId: session.sessionId,
    sessions,
  });
}

export async function DELETE(req: NextRequest) {
  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const targetId = (req.nextUrl.searchParams.get("sessionId") || "").trim();
  const mode = (req.nextUrl.searchParams.get("mode") || "").trim();

  if (mode === "others") {
    await revokeOtherAdminSessions(session.email, session.sessionId);
    await logBackendEvent("warn", "admin:sessions", `Revoked all other sessions for ${session.email}`);
  } else if (targetId) {
    await revokeAdminSession(targetId);
    await logBackendEvent("warn", "admin:sessions", `Revoked session ${targetId.slice(0, 8)} by ${session.email}`);
  } else {
    return NextResponse.json({ error: "sessionId or mode=others required" }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    currentSessionId: session.sessionId,
    sessions: await listAdminSessions(),
  });
}
