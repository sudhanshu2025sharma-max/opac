import { NextRequest, NextResponse } from "next/server";
import {
  listAdminSessions,
  requireAdminApiSession,
  revokeAdminSession,
  revokeOtherAdminSessions,
} from "@/lib/admin-auth";
import { logBackendEvent } from "@/lib/admin-telemetry";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_read", 60, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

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
  const rl = await checkRateLimit(req, "admin_write", 30, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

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
    const allSessions = await listAdminSessions();
    const targetSession = allSessions.find((s) => s.session_id === targetId);
    if (
      targetSession &&
      targetSession.email.toLowerCase() !== session.email.toLowerCase() &&
      session.role !== "admin"
    ) {
      return NextResponse.json(
        { error: "Only administrators can revoke another staff member's session" },
        { status: 403 }
      );
    }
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
