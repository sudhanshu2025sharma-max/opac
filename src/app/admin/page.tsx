import { headers } from "next/headers";
import { AdminDashboardClient } from "@/components/AdminDashboardClient";
import {
  getAdminSession,
  getGoogleOAuthConfig,
  isPrivateLanHost,
} from "@/lib/admin-auth";
import { getRuntimeSystemConfig } from "@/lib/admin-telemetry";

export const dynamic = "force-dynamic";

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; email?: string }>;
}) {
  const [session, sp, hdrs, cfg] = await Promise.all([
    getAdminSession(),
    searchParams,
    headers(),
    getRuntimeSystemConfig().catch(() => null),
  ]);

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
        passkeyConfigured: Boolean((process.env.ADMIN_PASSCODE || "").trim()),
        callbackUrl: effectiveCallback,
        callbackIsPrivateIp: isPrivateLanHost(effectiveCallback),
      }}
      authError={sp.error ?? null}
      deniedEmail={sp.email ?? null}
    />
  );
}
