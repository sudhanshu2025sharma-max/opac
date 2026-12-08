import { NextRequest, NextResponse } from "next/server";
import {
  ensureAdminTables,
  getGoogleOAuthConfig,
  getMasterPasskeyStatus,
  listAdminUsers,
  requireAdminApiSession,
  resolveGoogleRedirectUri,
  setUserPasswordByAdmin,
} from "@/lib/admin-auth";
import {
  getDefaultSystemConfig,
  getGeminiSettingsSummary,
  getRuntimeSystemConfig,
  listVaultSecretSummaries,
  logBackendEvent,
  saveEncryptedVaultSecret,
  saveGeminiApiKeySecret,
  saveRuntimeSystemConfig,
  type LlmProvider,
  type RuntimeSystemConfig,
} from "@/lib/admin-telemetry";
import { testLlmConnection } from "@/lib/gemini";
import {
  checkRateLimit,
  getClientIp,
  listLoginIpLockouts,
  rateLimitResponse,
  unblockAllIps,
  unblockIp,
} from "@/lib/security";
import { getTursoClient } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_read", 60, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const isAdmin = session.role === "admin";
  const [config, allowlist, uriInfo, gemini, masterPasskey, vaultSecrets, ipLockouts] =
    await Promise.all([
      getRuntimeSystemConfig(true),
      listAdminUsers(),
      resolveGoogleRedirectUri(req),
      getGeminiSettingsSummary(true),
      getMasterPasskeyStatus(),
      isAdmin ? listVaultSecretSummaries() : Promise.resolve([]),
      isAdmin ? listLoginIpLockouts(true) : Promise.resolve([]),
    ]);
  const oauth = getGoogleOAuthConfig();

  return NextResponse.json({
    config,
    allowlist,
    gemini,
    masterPasskey,
    vaultSecrets,
    ipLockouts,
    currentClientIp: getClientIp(req),
    oauth: {
      configured: oauth.configured,
      clientIdPreview: oauth.clientId ? `${oauth.clientId.slice(0, 16)}...` : "Not set",
      redirectUri: uriInfo.redirectUri,
      redirectSource: uriInfo.source,
      isPrivateIp: uriInfo.isPrivateIp,
      detectedOriginUri: uriInfo.detectedOriginUri,
    },
  });
}

export async function PUT(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_write", 30, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can modify system configuration" }, { status: 403 });
  }

  const body = (await req.json()) as Partial<RuntimeSystemConfig> & {
    geminiApiKey?: string;
    clearGeminiApiKey?: boolean;
    resetDefaults?: boolean;
  };

  const patch = body.resetDefaults ? getDefaultSystemConfig() : body;
  const updated = await saveRuntimeSystemConfig(patch, session.email);

  if (body.clearGeminiApiKey === true) {
    await saveGeminiApiKeySecret(null, session.email);
  } else if (typeof body.geminiApiKey === "string" && body.geminiApiKey.trim().length > 0) {
    await saveGeminiApiKeySecret(body.geminiApiKey, session.email);
  }

  const [gemini, vaultSecrets] = await Promise.all([
    getGeminiSettingsSummary(true),
    listVaultSecretSummaries(),
  ]);
  const sanitizedForLog: Record<string, unknown> = { ...body };
  if ("geminiApiKey" in sanitizedForLog) {
    sanitizedForLog.geminiApiKey = "[REDACTED]";
  }

  await logBackendEvent(
    "info",
    "admin:config",
    `Updated runtime configuration by ${session.email}`,
    sanitizedForLog
  );
  return NextResponse.json({ ok: true, config: updated, gemini, vaultSecrets });
}

export async function POST(req: NextRequest) {
  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can perform this action" }, { status: 403 });
  }

  const body = (await req.json()) as {
    action?: string;
    provider?: LlmProvider;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    secretName?: string;
    secretValue?: string;
    ip?: string;
    email?: string;
    name?: string;
    role?: "admin" | "staff";
    initialPassword?: string;
  };

  if (body.action === "test_gemini") {
    const rl = await checkRateLimit(req, "admin_gemini_test", 15, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    const result = await testLlmConnection({
      provider: body.provider,
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
      model: body.model,
    });
    await logBackendEvent(
      result.ok ? "info" : "warn",
      "admin:llm-test",
      `LLM connection test (${result.provider}:${result.modelUsed}) ${result.ok ? "succeeded" : "failed"} by ${session.email}`,
      {
        ok: result.ok,
        provider: result.provider,
        modelUsed: result.modelUsed,
        source: result.source,
        latencyMs: result.latencyMs,
        error: result.error,
      }
    );
    return NextResponse.json({ ok: result.ok, result });
  }

  if (body.action === "save_vault_secret") {
    const rl = await checkRateLimit(req, "admin_write", 30, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    if (!body.secretName || !body.secretValue?.trim()) {
      return NextResponse.json(
        { error: "Both secret name and value are required" },
        { status: 400 }
      );
    }

    try {
      await saveEncryptedVaultSecret(body.secretName, body.secretValue, session.email);
      await logBackendEvent(
        "info",
        "admin:vault",
        `Saved encrypted secret ${body.secretName.toUpperCase()} by ${session.email}`
      );
      const [vaultSecrets, gemini] = await Promise.all([
        listVaultSecretSummaries(),
        getGeminiSettingsSummary(true),
      ]);
      return NextResponse.json({ ok: true, vaultSecrets, gemini });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to store encrypted secret" },
        { status: 400 }
      );
    }
  }

  if (body.action === "delete_vault_secret") {
    const rl = await checkRateLimit(req, "admin_write", 30, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    if (!body.secretName) {
      return NextResponse.json({ error: "secretName is required" }, { status: 400 });
    }
    await saveEncryptedVaultSecret(body.secretName, null, session.email);
    await logBackendEvent(
      "warn",
      "admin:vault",
      `Cleared stored secret ${body.secretName.toUpperCase()} by ${session.email}`
    );
    const [vaultSecrets, gemini] = await Promise.all([
      listVaultSecretSummaries(),
      getGeminiSettingsSummary(true),
    ]);
    return NextResponse.json({ ok: true, vaultSecrets, gemini });
  }

  if (body.action === "unblock_ip") {
    const rl = await checkRateLimit(req, "admin_write", 30, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    const targetIp = (body.ip || "").trim();
    if (!targetIp) {
      return NextResponse.json({ error: "Valid IP address is required" }, { status: 400 });
    }
    const removed = await unblockIp(targetIp);
    await logBackendEvent(
      "warn",
      "admin:security",
      `IP lockout cleared for ${targetIp} by ${session.email}`
    );
    return NextResponse.json({
      ok: true,
      removed,
      ipLockouts: await listLoginIpLockouts(true),
    });
  }

  if (body.action === "unblock_all_ips") {
    const rl = await checkRateLimit(req, "admin_write", 15, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    const clearedCount = await unblockAllIps();
    await logBackendEvent(
      "warn",
      "admin:security",
      `Cleared all IP lockouts (${clearedCount} records) by ${session.email}`
    );
    return NextResponse.json({
      ok: true,
      clearedCount,
      ipLockouts: [],
    });
  }

  const rl = await checkRateLimit(req, "admin_write", 30, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const email = (body.email || "").trim().toLowerCase();
  const name = (body.name || "").trim().slice(0, 80);
  const role = body.role === "staff" ? "staff" : "admin";

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Valid email address is required" }, { status: 400 });
  }

  await ensureAdminTables();
  const db = getTursoClient();
  await db.execute({
    sql: `INSERT INTO admin_users (email, name, role, added_by, active)
          VALUES (?, ?, ?, ?, 1)
          ON CONFLICT(email) DO UPDATE SET
            name = excluded.name,
            role = excluded.role,
            active = 1`,
    args: [email, name, role, session.email],
  });

  if (body.initialPassword && body.initialPassword.trim().length >= 8) {
    const uRes = await db.execute({
      sql: "SELECT id FROM admin_users WHERE LOWER(email) = ? LIMIT 1",
      args: [email],
    });
    const uid = Number(uRes.rows[0]?.id ?? 0);
    if (uid > 0) {
      await setUserPasswordByAdmin(uid, body.initialPassword.trim(), false);
    }
  }

  await logBackendEvent("info", "admin:access", `Added ${email} (${role}) to admin allowlist by ${session.email}`);
  const allowlist = await listAdminUsers();
  return NextResponse.json({ ok: true, allowlist });
}

export async function PATCH(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_write", 30, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await req.json()) as { id?: number; active?: boolean; role?: "admin" | "staff" };
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
  }

  const users = await listAdminUsers();
  const target = users.find((u) => u.id === id);
  if (!target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (target.email === session.email && body.active === false) {
    return NextResponse.json({ error: "You cannot deactivate your own active session account" }, { status: 400 });
  }

  const db = getTursoClient();
  const nextActive = body.active !== undefined ? (body.active ? 1 : 0) : target.active;
  const nextRole = body.role === "staff" || body.role === "admin" ? body.role : target.role;

  await db.execute({
    sql: "UPDATE admin_users SET active = ?, role = ? WHERE id = ?",
    args: [nextActive, nextRole, id],
  });

  await logBackendEvent("info", "admin:access", `Updated access for ${target.email} (active=${nextActive}, role=${nextRole})`);
  return NextResponse.json({ ok: true, allowlist: await listAdminUsers() });
}

export async function DELETE(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_write", 30, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const id = Number(req.nextUrl.searchParams.get("id") || 0);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "Valid user id is required" }, { status: 400 });
  }

  const users = await listAdminUsers();
  const target = users.find((u) => u.id === id);
  if (!target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (target.email === session.email) {
    return NextResponse.json({ error: "Cannot delete your own active administrator account" }, { status: 400 });
  }

  const db = getTursoClient();
  await db.execute({ sql: "DELETE FROM admin_users WHERE id = ?", args: [id] });
  await logBackendEvent("warn", "admin:access", `Removed ${target.email} from admin allowlist by ${session.email}`);
  return NextResponse.json({ ok: true, allowlist: await listAdminUsers() });
}
