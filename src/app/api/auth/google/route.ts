import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  getGoogleOAuthConfig,
  getRequestOrigin,
  OAUTH_STATE_COOKIE,
  resolveGoogleRedirectUri,
} from "@/lib/admin-auth";
import { checkIpLoginBlocked, checkRateLimit } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const oauth = getGoogleOAuthConfig();
  const origin = getRequestOrigin(req);

  const lockStatus = await checkIpLoginBlocked(req);
  if (lockStatus.blocked) {
    return NextResponse.redirect(
      `${origin}/admin?error=ip_blocked&retry_after=${lockStatus.retryAfterSec}`
    );
  }

  const rl = await checkRateLimit(req, "auth_oauth_init", 25, 900);
  if (!rl.allowed) {
    return NextResponse.redirect(
      `${origin}/admin?error=rate_limited&retry_after=${rl.retryAfterSec}`
    );
  }

  if (!oauth.configured) {
    return NextResponse.redirect(`${origin}/admin?error=google_not_configured`);
  }

  const { redirectUri } = await resolveGoogleRedirectUri(req);
  const state = crypto.randomBytes(24).toString("hex");

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", oauth.clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("prompt", "select_account");
  authUrl.searchParams.set("state", state);

  const res = NextResponse.redirect(authUrl.toString());
  res.cookies.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: "/",
    maxAge: 600,
  });
  return res;
}
