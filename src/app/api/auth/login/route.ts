import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE_NAME,
  createAdminSessionRecord,
  getRequestOrigin,
  verifyUserPasskeyCredentials,
} from "@/lib/admin-auth";
import { logBackendEvent } from "@/lib/admin-telemetry";
import {
  checkIpLoginBlocked,
  checkRateLimit,
  clearIpLoginFailuresOnSuccess,
  getLoginSecurityPolicy,
  ipLockoutResponse,
  rateLimitResponse,
  recordFailedLoginAttempt,
} from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    // 1. Check whole-IP lockout first: blocks ALL account logins from banned IPs
    const [lockStatus, policy] = await Promise.all([
      checkIpLoginBlocked(req),
      getLoginSecurityPolicy(),
    ]);
    if (lockStatus.blocked) {
      return ipLockoutResponse(lockStatus);
    }

    // 2. General short-window rate limit on auth endpoint
    const rl = await checkRateLimit(req, "auth_login", 15, 900);
    if (!rl.allowed) {
      return rateLimitResponse(rl, "Too many login requests. Please wait before trying again.");
    }

    const body = (await req.json()) as { email?: string; passcode?: string };
    const email = (body.email || "").trim().toLowerCase();
    const passcode = (body.passcode || "").trim();

    if (!email || !passcode) {
      return NextResponse.json(
        { error: "Authorized email and password/passkey are required" },
        { status: 400 }
      );
    }

    const authResult = await verifyUserPasskeyCredentials(email, passcode);

    if (!authResult.ok || !authResult.user) {
      const failStatus = await recordFailedLoginAttempt(req, authResult.reason, email);
      const lockoutHours = Math.round(policy.lockoutSeconds / 3600);

      await logBackendEvent(
        "warn",
        "auth:passkey",
        `${authResult.reason} for ${email} from ${failStatus.ip} (attempt ${failStatus.failedAttempts}/${policy.maxFailures}${failStatus.blocked ? ` -> IP BLOCKED ${lockoutHours}H` : ""})`
      );

      if (failStatus.blocked) {
        return ipLockoutResponse(failStatus);
      }

      return NextResponse.json(
        {
          error: `Invalid credentials (${failStatus.remainingAttempts} attempt${failStatus.remainingAttempts === 1 ? "" : "s"} remaining before ${lockoutHours}-hour IP block).`,
          failedAttempts: failStatus.failedAttempts,
          remainingAttempts: failStatus.remainingAttempts,
        },
        { status: 401 }
      );
    }

    const allowed = authResult.user;
    await clearIpLoginFailuresOnSuccess(req);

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
