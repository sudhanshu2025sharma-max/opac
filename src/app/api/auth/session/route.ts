import { NextRequest, NextResponse } from "next/server";
import {
  getAdminSession,
  getGoogleOAuthConfig,
  hasAnyPasskeyConfigured,
  resolveGoogleRedirectUri,
} from "@/lib/admin-auth";
import { checkIpLoginBlocked, checkRateLimit, rateLimitResponse } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "auth_session", 60, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const [session, uriInfo, lockStatus, passkeyConfigured] = await Promise.all([
    getAdminSession(),
    resolveGoogleRedirectUri(req),
    checkIpLoginBlocked(req),
    hasAnyPasskeyConfigured(),
  ]);
  const oauth = getGoogleOAuthConfig();

  return NextResponse.json({
    authenticated: Boolean(session),
    user: session,
    googleSsoConfigured: oauth.configured,
    passkeyConfigured,
    callbackUrl: uriInfo.redirectUri,
    callbackIsPrivateIp: uriInfo.isPrivateIp,
    callbackSource: uriInfo.source,
    detectedOriginUri: uriInfo.detectedOriginUri,
    ipLockout: {
      blocked: lockStatus.blocked,
      failedAttempts: lockStatus.failedAttempts,
      remainingAttempts: lockStatus.remainingAttempts,
      retryAfterSec: lockStatus.retryAfterSec,
    },
  });
}
