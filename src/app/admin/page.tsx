import { headers } from "next/headers";
import { AdminDashboardClient } from "@/components/AdminDashboardClient";
import {
  getAdminSession,
  getGoogleOAuthConfig,
  hasAnyPasskeyConfigured,
  isPrivateLanHost,
} from "@/lib/admin-auth";
import { getRuntimeSystemConfig } from "@/lib/admin-telemetry";
import { checkIpLoginBlocked, normalizeIp } from "@/lib/security";

export const dynamic = "force-dynamic";

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; email?: string; retry_after?: string }>;
}) {
  const [session, sp, hdrs, cfg, passkeyConfigured] = await Promise.all([
    getAdminSession(),
    searchParams,
    headers(),
    getRuntimeSystemConfig().catch(() => null),
    hasAnyPasskeyConfigured().catch(() => false),
  ]);

  const clientIp = normalizeIp(
    hdrs.get("x-vercel-forwarded-for") ||
      hdrs.get("x-real-ip") ||
      hdrs.get("x-forwarded-for") ||
      hdrs.get("cf-connecting-ip")
  );
  const ipLockStatus = session
    ? null
    : await checkIpLoginBlocked(clientIp).catch(() => null);

  const oauth = getGoogleOAuthConfig();
  const host = hdrs.get("x-forwarded-host") || hdrs.get("host") || "localhost:3000";
  const proto =
    hdrs.get("x-forwarded-proto") ||
    (host.includes("localhost") || host.includes("127.0.0.1") ? "http" : "https");
  const detectedOriginUri = `${proto}://${host}/api/auth/google/callback`;
  const savedUri = (cfg?.googleRedirectUri || "").trim();
  const effectiveCallback = savedUri || detectedOriginUri;

  return (
    <AdminDashboardClient
      initialSession={{
        authenticated: Boolean(session),
        user: session
          ? {
              email: session.email,
              name: session.name,
              role: session.role,
              provider: session.provider,
            }
          : null,
        googleSsoConfigured: oauth.configured,
        passkeyConfigured,
        callbackUrl: effectiveCallback,
        callbackIsPrivateIp: isPrivateLanHost(effectiveCallback),
      }}
      authError={sp.error ?? null}
      deniedEmail={sp.email ?? null}
      initialIpLockout={
        ipLockStatus
          ? {
              blocked: ipLockStatus.blocked,
              failedAttempts: ipLockStatus.failedAttempts,
              retryAfterSec: ipLockStatus.retryAfterSec,
            }
          : sp.error === "ip_blocked"
            ? {
                blocked: true,
                failedAttempts: 5,
                retryAfterSec: Number(sp.retry_after || 86400),
              }
            : null
      }
    />
  );
}
