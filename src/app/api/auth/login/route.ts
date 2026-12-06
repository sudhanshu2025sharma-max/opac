import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE_NAME,
  createAdminSessionRecord,
  findAllowedAdmin,
  getRequestOrigin,
  verifyPasscode,
} from "@/lib/admin-auth";
import { logBackendEvent } from "@/lib/admin-telemetry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { email?: string; passcode?: string };
    const email = (body.email || "").trim().toLowerCase();
    const passcode = (body.passcode || "").trim();

    if (!email || !passcode) {
      return NextResponse.json(
        { error: "Authorized email and passkey are required" },
        { status: 400 }
      );
    }

    if (!verifyPasscode(passcode)) {
      await logBackendEvent("warn", "auth:passkey", `Invalid passkey attempt for ${email}`);
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }

    const allowed = await findAllowedAdmin(email);
    if (!allowed) {
      await logBackendEvent("warn", "auth:passkey", `Unauthorized email login attempt: ${email}`);
      return NextResponse.json(
        { error: "This email is not on the administrator allowlist" },
        { status: 403 }
      );
    }

    await logBackendEvent("info", "auth:passkey", `Admin signed in via passkey: ${email}`, {
      role: allowed.role,
    });

    const { token, session } = await createAdminSessionRecord(
      {
        email: allowed.email,
        name: allowed.name || allowed.email,
        role: allowed.role,
        provider: "passkey",
      },
      req
    );

    const origin = getRequestOrigin(req);
    const res = NextResponse.json({
      ok: true,
      user: session,
    });
    res.cookies.set(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: origin.startsWith("https://"),
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    return res;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Authentication failed" },
      { status: 500 }
    );
  }
}
