import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getTursoClient } from "./turso";

export const MAX_LOGIN_FAILURES = 5;
export const IP_LOCKOUT_SECONDS = 86_400; // 24 hours (1 full day)

const SECRET_PREFIX = "enc:v1:";

let securityTablesReady: Promise<void> | null = null;
let cachedLoginPolicy: { maxFailures: number; lockoutSeconds: number; at: number } | null = null;

export function invalidateSecurityPolicyCache(): void {
  cachedLoginPolicy = null;
}

export async function getLoginSecurityPolicy(): Promise<{
  maxFailures: number;
  lockoutSeconds: number;
}> {
  const now = Date.now();
  if (cachedLoginPolicy && now - cachedLoginPolicy.at < 15_000) {
    return {
      maxFailures: cachedLoginPolicy.maxFailures,
      lockoutSeconds: cachedLoginPolicy.lockoutSeconds,
    };
  }
  try {
    const db = getTursoClient();
    const res = await db.execute({
      sql: "SELECT key, value FROM system_config WHERE key IN ('loginMaxFailures', 'loginLockoutHours')",
      args: [],
    });
    let maxFailures = MAX_LOGIN_FAILURES;
    let lockoutHours = 24;
    for (const r of res.rows) {
      if (String(r.key) === "loginMaxFailures") {
        const parsed = Number(r.value);
        if (Number.isFinite(parsed)) {
          maxFailures = Math.min(20, Math.max(3, Math.round(parsed)));
        }
      } else if (String(r.key) === "loginLockoutHours") {
        const parsed = Number(r.value);
        if (Number.isFinite(parsed)) {
          lockoutHours = Math.min(168, Math.max(1, Math.round(parsed)));
        }
      }
    }
    const lockoutSeconds = lockoutHours * 3600;
    cachedLoginPolicy = { maxFailures, lockoutSeconds, at: now };
    return { maxFailures, lockoutSeconds };
  } catch {
    return { maxFailures: MAX_LOGIN_FAILURES, lockoutSeconds: IP_LOCKOUT_SECONDS };
  }
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function getEncryptionKey(): Buffer {
  const material =
    process.env.AUTH_SECRET ||
    process.env.ADMIN_SESSION_SECRET ||
    process.env.TURSO_AUTH_TOKEN ||
    process.env.token;

  if (!material) {
    throw new Error(
      "Missing AUTH_SECRET or TURSO_AUTH_TOKEN required for secret encryption"
    );
  }

  return createHash("sha256").update(`scholarsearch:sec:${material}`).digest();
}

export function encryptSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith(SECRET_PREFIX)) return trimmed;

  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(trimmed, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `${SECRET_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return "";
  const value = stored.trim();
  if (!value) return "";

  if (!value.startsWith(SECRET_PREFIX)) {
    return value;
  }

  try {
    const payload = value.slice(SECRET_PREFIX.length);
    const parts = payload.split(":");
    if (parts.length !== 3) return "";
    const [ivHex, tagHex, dataHex] = parts;
    const key = getEncryptionKey();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8").trim();
  } catch {
    return "";
  }
}

export function maskSecret(raw: string | null | undefined): string {
  if (!raw) return "";
  const s = raw.trim();
  if (!s) return "";
  if (s.length <= 8) return "********";
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

export function normalizeIp(rawIp: string | null | undefined): string {
  if (!rawIp) return "local";
  let ip = rawIp.split(",")[0]?.trim() || "local";
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7);
  }
  if (ip === "::1") {
    ip = "127.0.0.1";
  }
  ip = ip.replace(/[^a-fA-F0-9.:_-]/g, "").slice(0, 64);
  return ip || "local";
}

export function getClientIp(req: NextRequest): string {
  const candidate =
    req.headers.get("x-vercel-forwarded-for") ||
    req.headers.get("x-real-ip") ||
    req.headers.get("x-forwarded-for") ||
    req.headers.get("cf-connecting-ip");
  return normalizeIp(candidate);
}

export async function ensureSecurityTables(): Promise<void> {
  if (!securityTablesReady) {
    securityTablesReady = (async () => {
      const db = getTursoClient();
      await db.executeMultiple(`
        CREATE TABLE IF NOT EXISTS rate_limits (
          rate_key TEXT PRIMARY KEY,
          hits INTEGER NOT NULL DEFAULT 1,
          window_start INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rate_limits_expires
          ON rate_limits(expires_at);

        CREATE TABLE IF NOT EXISTS login_ip_blocks (
          ip TEXT PRIMARY KEY,
          failed_attempts INTEGER NOT NULL DEFAULT 0,
          first_failed_at INTEGER NOT NULL,
          last_failed_at INTEGER NOT NULL,
          blocked_until INTEGER NOT NULL DEFAULT 0,
          last_reason TEXT,
          last_email TEXT,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_login_ip_blocks_until
          ON login_ip_blocks(blocked_until);
      `);
    })();
  }
  return securityTablesReady;
}

export interface RateLimitResult {
  allowed: boolean;
  bucket: string;
  ip: string;
  limit: number;
  remaining: number;
  currentHits: number;
  resetAtSec: number;
  retryAfterSec: number;
}

export async function checkRateLimit(
  req: NextRequest,
  bucket: string,
  limit: number,
  windowSec: number,
  subjectSuffix?: string
): Promise<RateLimitResult> {
  await ensureSecurityTables();
  const db = getTursoClient();
  const ip = getClientIp(req);
  const now = nowSec();
  const suffix = subjectSuffix
    ? `:${subjectSuffix.replace(/[^a-zA-Z0-9@._:-]/g, "").slice(0, 64)}`
    : "";
  const rateKey = `${bucket}:${ip}${suffix}`;
  const nextExpiry = now + windowSec;

  try {
    const res = await db.execute({
      sql: `INSERT INTO rate_limits (rate_key, hits, window_start, expires_at, updated_at)
            VALUES (?, 1, ?, ?, ?)
            ON CONFLICT(rate_key) DO UPDATE SET
              hits = CASE WHEN rate_limits.expires_at <= excluded.updated_at THEN 1 ELSE rate_limits.hits + 1 END,
              window_start = CASE WHEN rate_limits.expires_at <= excluded.updated_at THEN excluded.window_start ELSE rate_limits.window_start END,
              expires_at = CASE WHEN rate_limits.expires_at <= excluded.updated_at THEN excluded.expires_at ELSE rate_limits.expires_at END,
              updated_at = excluded.updated_at
            RETURNING hits, expires_at`,
      args: [rateKey, now, nextExpiry, now],
    });

    const row = res.rows[0];
    const hits = Number(row?.hits ?? 1);
    const expiresAt = Number(row?.expires_at ?? nextExpiry);
    const allowed = hits <= limit;
    const retryAfterSec = Math.max(1, expiresAt - now);

    // Occasional cleanup of expired rate limit entries
    if (Math.random() < 0.04) {
      void db
        .execute({
          sql: "DELETE FROM rate_limits WHERE expires_at < ?",
          args: [now - 60],
        })
        .catch(() => {});
    }

    return {
      allowed,
      bucket,
      ip,
      limit,
      remaining: Math.max(0, limit - hits),
      currentHits: hits,
      resetAtSec: expiresAt,
      retryAfterSec,
    };
  } catch (err) {
    console.warn("Rate limit fallback triggered:", err);
    return {
      allowed: true,
      bucket,
      ip,
      limit,
      remaining: limit,
      currentHits: 0,
      resetAtSec: nextExpiry,
      retryAfterSec: 0,
    };
  }
}

export function rateLimitResponse(
  result: RateLimitResult,
  message?: string
): NextResponse {
  return NextResponse.json(
    {
      error:
        message ||
        `Too many requests. Please wait ${result.retryAfterSec} seconds before trying again.`,
      code: "RATE_LIMITED",
      bucket: result.bucket,
      retryAfterSec: result.retryAfterSec,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(result.retryAfterSec),
        "X-RateLimit-Limit": String(result.limit),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(result.resetAtSec),
      },
    }
  );
}

export interface IpLockoutStatus {
  blocked: boolean;
  ip: string;
  failedAttempts: number;
  remainingAttempts: number;
  blockedUntilSec: number;
  retryAfterSec: number;
  lastReason: string | null;
}

export async function checkIpLoginBlocked(
  reqOrIp: NextRequest | string
): Promise<IpLockoutStatus> {
  await ensureSecurityTables();
  const [{ maxFailures, lockoutSeconds }, db] = await Promise.all([
    getLoginSecurityPolicy(),
    Promise.resolve(getTursoClient()),
  ]);
  const ip = typeof reqOrIp === "string" ? normalizeIp(reqOrIp) : getClientIp(reqOrIp);
  const now = nowSec();

  const res = await db.execute({
    sql: `SELECT failed_attempts, first_failed_at, blocked_until, last_reason
          FROM login_ip_blocks WHERE ip = ? LIMIT 1`,
    args: [ip],
  });

  if (res.rows.length === 0) {
    return {
      blocked: false,
      ip,
      failedAttempts: 0,
      remainingAttempts: maxFailures,
      blockedUntilSec: 0,
      retryAfterSec: 0,
      lastReason: null,
    };
  }

  const row = res.rows[0];
  const blockedUntil = Number(row.blocked_until ?? 0);
  const failedAttempts = Number(row.failed_attempts ?? 0);
  const firstFailedAt = Number(row.first_failed_at ?? 0);
  const lastReason = row.last_reason ? String(row.last_reason) : null;

  if (blockedUntil > now) {
    return {
      blocked: true,
      ip,
      failedAttempts,
      remainingAttempts: 0,
      blockedUntilSec: blockedUntil,
      retryAfterSec: Math.max(1, blockedUntil - now),
      lastReason,
    };
  }

  // Expired block or stale attempt window: treat as reset cleanly
  if (
    (blockedUntil > 0 && blockedUntil <= now) ||
    (firstFailedAt > 0 && now - firstFailedAt >= lockoutSeconds)
  ) {
    await db.execute({
      sql: "DELETE FROM login_ip_blocks WHERE ip = ?",
      args: [ip],
    });
    return {
      blocked: false,
      ip,
      failedAttempts: 0,
      remainingAttempts: maxFailures,
      blockedUntilSec: 0,
      retryAfterSec: 0,
      lastReason: null,
    };
  }

  return {
    blocked: false,
    ip,
    failedAttempts,
    remainingAttempts: Math.max(0, maxFailures - failedAttempts),
    blockedUntilSec: 0,
    retryAfterSec: 0,
    lastReason,
  };
}

export async function recordFailedLoginAttempt(
  reqOrIp: NextRequest | string,
  reason: string,
  attemptedEmail?: string
): Promise<IpLockoutStatus> {
  await ensureSecurityTables();
  const { maxFailures, lockoutSeconds } = await getLoginSecurityPolicy();
  const db = getTursoClient();
  const ip = typeof reqOrIp === "string" ? normalizeIp(reqOrIp) : getClientIp(reqOrIp);
  const now = nowSec();
  const cleanEmail = attemptedEmail
    ? attemptedEmail.trim().toLowerCase().slice(0, 120)
    : null;
  const cleanReason = reason.slice(0, 180);

  const res = await db.execute({
    sql: `INSERT INTO login_ip_blocks (
            ip, failed_attempts, first_failed_at, last_failed_at,
            blocked_until, last_reason, last_email, updated_at
          )
          VALUES (?, 1, ?, ?, 0, ?, ?, ?)
          ON CONFLICT(ip) DO UPDATE SET
            failed_attempts = CASE
              WHEN login_ip_blocks.blocked_until > excluded.updated_at THEN login_ip_blocks.failed_attempts + 1
              WHEN login_ip_blocks.blocked_until > 0 AND login_ip_blocks.blocked_until <= excluded.updated_at THEN 1
              WHEN excluded.updated_at - login_ip_blocks.first_failed_at >= ${lockoutSeconds} THEN 1
              ELSE login_ip_blocks.failed_attempts + 1
            END,
            first_failed_at = CASE
              WHEN login_ip_blocks.blocked_until > excluded.updated_at THEN login_ip_blocks.first_failed_at
              WHEN login_ip_blocks.blocked_until > 0 AND login_ip_blocks.blocked_until <= excluded.updated_at THEN excluded.updated_at
              WHEN excluded.updated_at - login_ip_blocks.first_failed_at >= ${lockoutSeconds} THEN excluded.updated_at
              ELSE login_ip_blocks.first_failed_at
            END,
            last_failed_at = excluded.updated_at,
            blocked_until = CASE
              WHEN login_ip_blocks.blocked_until > excluded.updated_at THEN login_ip_blocks.blocked_until
              WHEN (
                CASE
                  WHEN login_ip_blocks.blocked_until > 0 AND login_ip_blocks.blocked_until <= excluded.updated_at THEN 1
                  WHEN excluded.updated_at - login_ip_blocks.first_failed_at >= ${lockoutSeconds} THEN 1
                  ELSE login_ip_blocks.failed_attempts + 1
                END
              ) >= ${maxFailures} THEN excluded.updated_at + ${lockoutSeconds}
              ELSE 0
            END,
            last_reason = excluded.last_reason,
            last_email = COALESCE(excluded.last_email, login_ip_blocks.last_email),
            updated_at = excluded.updated_at
          RETURNING failed_attempts, blocked_until, last_reason`,
    args: [ip, now, now, cleanReason, cleanEmail, now],
  });

  const row = res.rows[0];
  const failedAttempts = Number(row?.failed_attempts ?? 1);
  const blockedUntilSec = Number(row?.blocked_until ?? 0);
  const blocked = blockedUntilSec > now;

  return {
    blocked,
    ip,
    failedAttempts,
    remainingAttempts: blocked ? 0 : Math.max(0, maxFailures - failedAttempts),
    blockedUntilSec,
    retryAfterSec: blocked ? Math.max(1, blockedUntilSec - now) : 0,
    lastReason: row?.last_reason ? String(row.last_reason) : cleanReason,
  };
}

export async function clearIpLoginFailuresOnSuccess(
  reqOrIp: NextRequest | string
): Promise<void> {
  await ensureSecurityTables();
  const db = getTursoClient();
  const ip = typeof reqOrIp === "string" ? normalizeIp(reqOrIp) : getClientIp(reqOrIp);
  const now = nowSec();
  await db.execute({
    sql: "DELETE FROM login_ip_blocks WHERE ip = ? AND blocked_until <= ?",
    args: [ip, now],
  });
}

export function ipLockoutResponse(
  status: IpLockoutStatus,
  message?: string
): NextResponse {
  const hoursLeft = Math.max(1, Math.ceil(status.retryAfterSec / 3600));
  return NextResponse.json(
    {
      error:
        message ||
        `This IP address is blocked for 24 hours due to ${MAX_LOGIN_FAILURES} failed login attempts. No account login is permitted from this IP for ~${hoursLeft}h.`,
      code: "IP_BLOCKED",
      blocked: true,
      failedAttempts: status.failedAttempts,
      blockedUntilSec: status.blockedUntilSec,
      retryAfterSec: status.retryAfterSec,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, status.retryAfterSec)),
      },
    }
  );
}

export interface BlockedIpRow {
  ip: string;
  failedAttempts: number;
  firstFailedAt: number;
  lastFailedAt: number;
  blockedUntil: number;
  isCurrentlyBlocked: boolean;
  lastReason: string | null;
  lastEmail: string | null;
}

export async function listLoginIpLockouts(
  includeWatchlist = true
): Promise<BlockedIpRow[]> {
  await ensureSecurityTables();
  const db = getTursoClient();
  const now = nowSec();
  const where = includeWatchlist ? "" : "WHERE blocked_until > ?";
  const res = await db.execute({
    sql: `SELECT ip, failed_attempts, first_failed_at, last_failed_at, blocked_until, last_reason, last_email
          FROM login_ip_blocks
          ${where}
          ORDER BY blocked_until DESC, last_failed_at DESC
          LIMIT 100`,
    args: includeWatchlist ? [] : [now],
  });

  return res.rows.map((row) => {
    const blockedUntil = Number(row.blocked_until ?? 0);
    return {
      ip: String(row.ip),
      failedAttempts: Number(row.failed_attempts ?? 0),
      firstFailedAt: Number(row.first_failed_at ?? 0),
      lastFailedAt: Number(row.last_failed_at ?? 0),
      blockedUntil,
      isCurrentlyBlocked: blockedUntil > now,
      lastReason: row.last_reason ? String(row.last_reason) : null,
      lastEmail: row.last_email ? String(row.last_email) : null,
    };
  });
}

export async function unblockIp(rawIp: string): Promise<boolean> {
  await ensureSecurityTables();
  const db = getTursoClient();
  const ip = normalizeIp(rawIp);
  const res = await db.execute({
    sql: "DELETE FROM login_ip_blocks WHERE ip = ?",
    args: [ip],
  });
  return (res.rowsAffected ?? 0) > 0;
}

export async function unblockAllIps(): Promise<number> {
  await ensureSecurityTables();
  const db = getTursoClient();
  const res = await db.execute("DELETE FROM login_ip_blocks");
  return res.rowsAffected ?? 0;
}
