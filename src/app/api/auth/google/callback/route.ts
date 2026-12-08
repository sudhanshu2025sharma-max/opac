import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE_NAME,
  createAdminSessionRecord,
  findAllowedAdmin,
  getGoogleOAuthConfig,
  getRequestOrigin,
  OAUTH_STATE_COOKIE,
  resolveGoogleRedirectUri,
} from "@/lib/admin-auth";
import { logBackendEvent } from "@/lib/admin-telemetry";
import {
  checkIpLoginBlocked,
  checkRateLimit,
  clearIpLoginFailuresOnSuccess,
  MAX_LOGIN_FAILURES,
  recordFailedLoginAttempt,
} from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const origin = getRequestOrigin(req);

  const lockStatus = await checkIpLoginBlocked(req);
  if (lockStatus.blocked) {
    return NextResponse.redirect(
      `${origin}/admin?error=ip_blocked&retry_after=${lockStatus.retryAfterSec}`
    );
  }

  const rl = await checkRateLimit(req, "auth_oauth_cb", 25, 900);
  if (!rl.allowed) {
    return NextResponse.redirect(
      `${origin}/admin?error=rate_limited&retry_after=${rl.retryAfterSec}`
    );
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const oauthErr = req.nextUrl.searchParams.get("error");
  const savedState = req.cookies.get(OAUTH_STATE_COOKIE)?.value;

  if (oauthErr) {
    return NextResponse.redirect(`${origin}/admin?error=${encodeURIComponent(oauthErr)}`);
  }
  if (!code || !state || !savedState || state !== savedState) {
    return NextResponse.redirect(`${origin}/admin?error=invalid_oauth_state`);
  }

  const oauth = getGoogleOAuthConfig();
  if (!oauth.configured) {
    return NextResponse.redirect(`${origin}/admin?error=google_not_configured`);
  }

  try {
    const { redirectUri } = await resolveGoogleRedirectUri(req);
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });

    const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenRes.ok || !tokenJson.access_token) {
      await logBackendEvent("error", "auth:google", "Google token exchange failed", {
        error: tokenJson.error,
        redirectUri,
      });
      return NextResponse.redirect(`${origin}/admin?error=token_exchange_failed`);
    }

    const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const profile = (await userRes.json()) as {
      email?: string;
      verified_email?: boolean;
      name?: string;
    };

    const email = (profile.email || "").trim().toLowerCase();
    if (!email || !profile.verified_email) {
      const failStatus = await recordFailedLoginAttempt(
        req,
        "Google OAuth unverified email",
        email || undefined
      );
      if (failStatus.blocked) {
        return NextResponse.redirect(
          `${origin}/admin?error=ip_blocked&retry_after=${failStatus.retryAfterSec}`
        );
      }
      return NextResponse.redirect(`${origin}/admin?error=email_unverified`);
    }

    const allowed = await findAllowedAdmin(email);
    if (!allowed) {
      const failStatus = await recordFailedLoginAttempt(
        req,
        "Google SSO account not on allowlist",
        email
      );
      await logBackendEvent(
        "warn",
        "auth:google",
        `Blocked unauthorized Google SSO login: ${email} from ${failStatus.ip} (attempt ${failStatus.failedAttempts}/${MAX_LOGIN_FAILURES}${failStatus.blocked ? " -> IP BLOCKED 24H" : ""})`,
        { email }
      );
      if (failStatus.blocked) {
        return NextResponse.redirect(
          `${origin}/admin?error=ip_blocked&retry_after=${failStatus.retryAfterSec}`
        );
      }
      return NextResponse.redirect(
        `${origin}/admin?error=not_authorized&email=${encodeURIComponent(email)}&remaining=${failStatus.remainingAttempts}`
      );
    }

    await clearIpLoginFailuresOnSuccess(req);

    await logBackendEvent("info", "auth:google", `Admin signed in via Google SSO: ${email}`, {
      role: allowed.role,
    });

    const { token: sessionToken } = await createAdminSessionRecord(
      {
        email: allowed.email,
        name: profile.name || allowed.name || allowed.email,
        role: allowed.role,
        provider: "google",
      },
      req
    );

    const res = NextResponse.redirect(`${origin}/admin`);
    res.cookies.delete(OAUTH_STATE_COOKIE);
    res.cookies.set(ADMIN_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: origin.startsWith("https://"),
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
    return res;
  } catch (err) {
    console.error("Google OAuth callback error:", err);
    return NextResponse.redirect(`${origin}/admin?error=oauth_exception`);
  }
}
