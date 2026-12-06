import { NextRequest, NextResponse } from "next/server";
import {
  ensureAdminTables,
  getGoogleOAuthConfig,
  listAdminUsers,
  requireAdminApiSession,
  resolveGoogleRedirectUri,
} from "@/lib/admin-auth";
import {
  getRuntimeSystemConfig,
  logBackendEvent,
  saveRuntimeSystemConfig,
  type RuntimeSystemConfig,
} from "@/lib/admin-telemetry";
import { getTursoClient } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [config, allowlist, uriInfo] = await Promise.all([
    getRuntimeSystemConfig(true),
    listAdminUsers(),
    resolveGoogleRedirectUri(req),
  ]);
  const oauth = getGoogleOAuthConfig();

  return NextResponse.json({
    config,
    allowlist,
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
  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can modify system configuration" }, { status: 403 });
  }

  const body = (await req.json()) as Partial<RuntimeSystemConfig>;
  const updated = await saveRuntimeSystemConfig(body, session.email);
  await logBackendEvent("info", "admin:config", `Updated runtime configuration by ${session.email}`, body);
  return NextResponse.json({ ok: true, config: updated });
}

export async function POST(req: NextRequest) {
  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can invite staff" }, { status: 403 });
  }

  const body = (await req.json()) as { email?: string; name?: string; role?: "admin" | "staff" };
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

  await logBackendEvent("info", "admin:access", `Added ${email} (${role}) to admin allowlist by ${session.email}`);
  const allowlist = await listAdminUsers();
  return NextResponse.json({ ok: true, allowlist });
}

export async function PATCH(req: NextRequest) {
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
