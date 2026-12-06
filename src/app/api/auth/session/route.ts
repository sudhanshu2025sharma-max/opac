import { NextRequest, NextResponse } from "next/server";
import {
  getAdminSession,
  getGoogleOAuthConfig,
  resolveGoogleRedirectUri,
} from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const [session, uriInfo] = await Promise.all([
    getAdminSession(),
    resolveGoogleRedirectUri(req),
  ]);
  const oauth = getGoogleOAuthConfig();

  return NextResponse.json({
    authenticated: Boolean(session),
    user: session,
    googleSsoConfigured: oauth.configured,
    passkeyConfigured: Boolean((process.env.ADMIN_PASSCODE || "").trim()),
    callbackUrl: uriInfo.redirectUri,
    callbackIsPrivateIp: uriInfo.isPrivateIp,
    callbackSource: uriInfo.source,
    detectedOriginUri: uriInfo.detectedOriginUri,
  });
}
