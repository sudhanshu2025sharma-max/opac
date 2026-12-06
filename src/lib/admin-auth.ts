import crypto from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest } from "next/server";
import { getRuntimeSystemConfig } from "./admin-telemetry";
import { getTursoClient } from "./turso";

export const ADMIN_COOKIE_NAME = "scholar_admin_session";
export const OAUTH_STATE_COOKIE = "scholar_oauth_state";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export interface AdminSessionUser {
  sessionId: string;
  email: string;
  name: string;
  role: "admin" | "staff";
  provider: "google" | "passkey";
  exp: number;
}

export interface AdminSessionRecord {
  session_id: string;
  email: string;
  name: string;
  role: "admin" | "staff";
  provider: string;
  user_agent: string;
  ip_address: string;
  created_at: string;
  last_seen_at: string;
  expires_at: number;
  revoked: number;
}

export interface AdminAllowlistEntry {
  id: number;
  email: string;
  name: string;
  role: "admin" | "staff";
  added_by: string;
  active: number;
  created_at: string;
}

function getSigningSecret(): string {
  const secret =
    process.env.AUTH_SECRET ||
    process.env.TURSO_AUTH_TOKEN ||
    "scholarsearch-fallback-signing-key";
  return crypto.createHash("sha256").update(secret).digest("hex");
}

export function getGoogleOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  configured: boolean;
} {
  const clientId = (
    process.env.GOOGLE_CLIENT_ID ||
    process.env.AUTH_GOOGLE_ID ||
    ""
  ).trim();
  const clientSecret = (
    process.env.GOOGLE_CLIENT_SECRET ||
    process.env.AUTH_GOOGLE_SECRET ||
    ""
  ).trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

export function getRequestOrigin(req: NextRequest): string {
  const forwardedProto = req.headers.get("x-forwarded-proto");
  const forwardedHost = req.headers.get("x-forwarded-host");
  const host = forwardedHost || req.headers.get("host");
  if (host) {
    const proto =
      forwardedProto || (host.includes("localhost") || host.includes("127.0.0.1") ? "http" : "https");
    return `${proto}://${host}`;
  }
  return req.nextUrl.origin;
}

export function isPrivateLanHost(urlOrHost: string): boolean {
  try {
    const u = urlOrHost.includes("://") ? new URL(urlOrHost) : new URL(`http://${urlOrHost}`);
    const h = u.hostname;
    return (
      /^192\.168\./.test(h) ||
      /^10\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
    );
  } catch {
    return false;
  }
}

export async function resolveGoogleRedirectUri(req: NextRequest): Promise<{
  redirectUri: string;
  source: "admin-saved" | "env" | "request-origin";
  isPrivateIp: boolean;
  detectedOriginUri: string;
}> {
  const origin = getRequestOrigin(req);
  const detectedOriginUri = `${origin}/api/auth/google/callback`;
  const cfg = await getRuntimeSystemConfig().catch(() => null);
  const saved = (cfg?.googleRedirectUri || "").trim();
  if (saved && /^https?:\/\/.+/.test(saved)) {
    const normalized = saved.endsWith("/api/auth/google/callback")
      ? saved
      : `${saved.replace(/\/+$/, "")}/api/auth/google/callback`;
    return {
      redirectUri: normalized,
      source: "admin-saved",
      isPrivateIp: isPrivateLanHost(normalized),
      detectedOriginUri,
    };
  }

  const envUri = (process.env.GOOGLE_REDIRECT_URI || "").trim();
  if (envUri && /^https?:\/\/.+/.test(envUri)) {
    return {
      redirectUri: envUri,
      source: "env",
      isPrivateIp: isPrivateLanHost(envUri),
      detectedOriginUri,
    };
  }

  return {
    redirectUri: detectedOriginUri,
    source: "request-origin",
    isPrivateIp: isPrivateLanHost(detectedOriginUri),
    detectedOriginUri,
  };
}

let adminTablesInitialized = false;

export async function ensureAdminTables(): Promise<void> {
  const db = getTursoClient();
  if (!adminTablesInitialized) {
    await db.batch(
      [
        {
          sql: `CREATE TABLE IF NOT EXISTS admin_users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT UNIQUE NOT NULL,
            name TEXT DEFAULT '',
            role TEXT DEFAULT 'admin',
            added_by TEXT DEFAULT 'system',
            active INTEGER DEFAULT 1,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
          )`,
          args: [],
        },
        {
          sql: `CREATE TABLE IF NOT EXISTS admin_sessions (
            session_id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            name TEXT DEFAULT '',
            role TEXT DEFAULT 'admin',
            provider TEXT DEFAULT 'passkey',
            user_agent TEXT DEFAULT '',
            ip_address TEXT DEFAULT '',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
            expires_at INTEGER NOT NULL,
            revoked INTEGER DEFAULT 0
          )`,
          args: [],
        },
      ],
      "write"
    );
    adminTablesInitialized = true;
  }

  const countRes = await db.execute("SELECT COUNT(*) AS cnt FROM admin_users");
  const count = Number(countRes.rows[0]?.cnt ?? 0);
  if (count === 0) {
    const bootstrapEmail = (
      process.env.ADMIN_EMAIL ||
      process.env.mail ||
      ""
    )
      .trim()
      .toLowerCase();
    if (bootstrapEmail && bootstrapEmail.includes("@")) {
      await db.execute({
        sql: "INSERT OR IGNORE INTO admin_users (email, name, role, added_by, active) VALUES (?, ?, 'admin', 'bootstrap-env', 1)",
        args: [bootstrapEmail, "Primary Administrator"],
      });
    }
  }
}

export async function listAdminUsers(): Promise<AdminAllowlistEntry[]> {
  await ensureAdminTables();
  const db = getTursoClient();
  const res = await db.execute(
    "SELECT id, email, name, role, added_by, active, created_at FROM admin_users ORDER BY id ASC"
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    email: String(r.email),
    name: String(r.name ?? ""),
    role: String(r.role) === "staff" ? "staff" : "admin",
    added_by: String(r.added_by ?? "system"),
    active: Number(r.active ?? 1),
    created_at: String(r.created_at ?? ""),
  }));
}

export async function findAllowedAdmin(email: string): Promise<AdminAllowlistEntry | null> {
  const norm = email.trim().toLowerCase();
  if (!norm) return null;
  await ensureAdminTables();
  const db = getTursoClient();
  const res = await db.execute({
    sql: "SELECT id, email, name, role, added_by, active, created_at FROM admin_users WHERE LOWER(email) = ? AND active = 1 LIMIT 1",
    args: [norm],
  });
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    email: String(r.email),
    name: String(r.name ?? ""),
    role: String(r.role) === "staff" ? "staff" : "admin",
    added_by: String(r.added_by ?? "system"),
    active: Number(r.active ?? 1),
    created_at: String(r.created_at ?? ""),
  };
}

export function signSessionToken(user: AdminSessionUser): string {
  const encoded = Buffer.from(JSON.stringify(user), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined): AdminSessionUser | null {
  if (!token || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".", 2);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as AdminSessionUser;
    if (!parsed.sessionId || !parsed.email || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function createAdminSessionRecord(
  user: Omit<AdminSessionUser, "sessionId" | "exp">,
  req: NextRequest
): Promise<{ token: string; session: AdminSessionUser }> {
  await ensureAdminTables();
  const db = getTursoClient();
  const sessionId = crypto.randomUUID();
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const ua = (req.headers.get("user-agent") || "unknown").slice(0, 220);
  const ip = (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "local"
  ).slice(0, 64);

  await db.execute({
    sql: `INSERT INTO admin_sessions (session_id, email, name, role, provider, user_agent, ip_address, expires_at, revoked)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    args: [sessionId, user.email, user.name, user.role, user.provider, ua, ip, exp],
  });

  const session: AdminSessionUser = { ...user, sessionId, exp };
  return { token: signSessionToken(session), session };
}

export async function revokeAdminSession(sessionId: string): Promise<void> {
  if (!sessionId) return;
  await ensureAdminTables();
  const db = getTursoClient();
  await db.execute({
    sql: "UPDATE admin_sessions SET revoked = 1 WHERE session_id = ?",
    args: [sessionId],
  });
}

export async function revokeOtherAdminSessions(email: string, keepSessionId: string): Promise<void> {
  await ensureAdminTables();
  const db = getTursoClient();
  await db.execute({
    sql: "UPDATE admin_sessions SET revoked = 1 WHERE LOWER(email) = LOWER(?) AND session_id != ?",
    args: [email, keepSessionId],
  });
}

export async function listAdminSessions(): Promise<AdminSessionRecord[]> {
  await ensureAdminTables();
  const db = getTursoClient();
  const res = await db.execute(
    "SELECT session_id, email, name, role, provider, user_agent, ip_address, created_at, last_seen_at, expires_at, revoked FROM admin_sessions ORDER BY created_at DESC LIMIT 40"
  );
  return res.rows.map((r) => ({
    session_id: String(r.session_id),
    email: String(r.email),
    name: String(r.name ?? ""),
    role: String(r.role) === "staff" ? "staff" : "admin",
    provider: String(r.provider ?? "passkey"),
    user_agent: String(r.user_agent ?? ""),
    ip_address: String(r.ip_address ?? ""),
    created_at: String(r.created_at ?? ""),
    last_seen_at: String(r.last_seen_at ?? ""),
    expires_at: Number(r.expires_at ?? 0),
    revoked: Number(r.revoked ?? 0),
  }));
}

export async function getAdminSession(): Promise<AdminSessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_COOKIE_NAME)?.value;
  const parsed = verifySessionToken(token);
  if (!parsed) return null;

  await ensureAdminTables();
  const db = getTursoClient();
  const nowSec = Math.floor(Date.now() / 1000);

  const [sessionRow, allowed] = await Promise.all([
    db
      .execute({
        sql: "SELECT session_id, revoked, expires_at FROM admin_sessions WHERE session_id = ? LIMIT 1",
        args: [parsed.sessionId],
      })
      .then((r) => r.rows[0])
      .catch(() => null),
    findAllowedAdmin(parsed.email).catch(() => null),
  ]);

  if (!allowed) return null;
  if (!sessionRow || Number(sessionRow.revoked ?? 0) !== 0 || Number(sessionRow.expires_at ?? 0) < nowSec) {
    return null;
  }

  // Update last_seen timestamp asynchronously without adding latency
  void db
    .execute({
      sql: "UPDATE admin_sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE session_id = ?",
      args: [parsed.sessionId],
    })
    .catch(() => {});

  return {
    ...parsed,
    role: allowed.role,
    name: parsed.name || allowed.name || parsed.email,
  };
}

export async function requireAdminApiSession(): Promise<AdminSessionUser | null> {
  return getAdminSession();
}

export function verifyPasscode(input: string): boolean {
  const configured = (process.env.ADMIN_PASSCODE || "").trim();
  if (!configured || !input) return false;
  const a = Buffer.from(input);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
