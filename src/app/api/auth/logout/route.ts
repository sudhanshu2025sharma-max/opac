import { NextResponse } from "next/server";
import { ADMIN_COOKIE_NAME, getAdminSession, revokeAdminSession } from "@/lib/admin-auth";

export const runtime = "nodejs";

export async function POST() {
  const session = await getAdminSession().catch(() => null);
  if (session?.sessionId) {
    await revokeAdminSession(session.sessionId).catch(() => {});
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(ADMIN_COOKIE_NAME);
  return res;
}
