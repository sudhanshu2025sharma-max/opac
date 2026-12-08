import { NextRequest, NextResponse } from "next/server";
import {
  changeOwnPassword,
  clearMasterPasskey,
  getMasterPasskeyStatus,
  listAdminUsers,
  requireAdminApiSession,
  setMasterPasskey,
  setUserPasswordByAdmin,
} from "@/lib/admin-auth";
import { logBackendEvent } from "@/lib/admin-telemetry";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_password", 15, 300);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json()) as {
    action?: "change_own" | "set_user_password" | "set_master_passkey" | "clear_master_passkey";
    currentPassword?: string;
    newPassword?: string;
    userId?: number;
    clearPassword?: boolean;
    revokeSessions?: boolean;
    revokeOthers?: boolean;
    newPasskey?: string;
  };

  const action = body.action || "change_own";

  // 1. Self-service password change (available to both admin AND other staff users)
  if (action === "change_own") {
    const currentPassword = body.currentPassword || "";
    const newPassword = body.newPassword || "";
    if (!currentPassword || !newPassword) {
      return NextResponse.json(
        { error: "Current password and new password are required" },
        { status: 400 }
      );
    }

    const res = await changeOwnPassword({
      email: session.email,
      currentPassword,
      newPassword,
      keepSessionId: session.sessionId,
      revokeOthers: body.revokeOthers !== false,
    });

    if (!res.ok) {
      await logBackendEvent(
        "warn",
        "admin:password",
        `Failed self-password change attempt for ${session.email}`
      );
      return NextResponse.json({ error: res.error || "Password update failed" }, { status: 400 });
    }

    await logBackendEvent(
      "info",
      "admin:password",
      `User updated their own login password: ${session.email}`
    );
    return NextResponse.json({
      ok: true,
      message: "Your password has been updated.",
      allowlist: await listAdminUsers(),
    });
  }

  // All other password actions require full administrator role
  if (session.role !== "admin") {
    return NextResponse.json(
      { error: "Only administrators can manage other users' passwords or master passkey" },
      { status: 403 }
    );
  }

  if (action === "set_user_password") {
    const userId = Number(body.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return NextResponse.json({ error: "Valid userId is required" }, { status: 400 });
    }

    try {
      const res = await setUserPasswordByAdmin(
        userId,
        body.clearPassword ? null : body.newPassword || "",
        body.revokeSessions !== false
      );
      await logBackendEvent(
        "warn",
        "admin:password",
        res.cleared
          ? `Cleared personal password for ${res.email} (reverted to Master Passkey) by ${session.email}`
          : `Administrator ${session.email} updated login password for ${res.email}`
      );
      return NextResponse.json({
        ok: true,
        message: res.cleared
          ? `Reverted ${res.email} to Master Passkey login.`
          : `Password updated for ${res.email}.`,
        allowlist: await listAdminUsers(),
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to update user password" },
        { status: 400 }
      );
    }
  }

  if (action === "set_master_passkey") {
    try {
      await setMasterPasskey(body.newPasskey || "", session.email);
      await logBackendEvent(
        "warn",
        "admin:password",
        `Global Master Passkey updated in database by ${session.email}`
      );
      return NextResponse.json({
        ok: true,
        message: "Global Master Passkey updated in database (overrides .env).",
        masterPasskey: await getMasterPasskeyStatus(),
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to update Master Passkey" },
        { status: 400 }
      );
    }
  }

  if (action === "clear_master_passkey") {
    await clearMasterPasskey();
    await logBackendEvent(
      "warn",
      "admin:password",
      `Cleared database Master Passkey override by ${session.email}`
    );
    return NextResponse.json({
      ok: true,
      message: "Cleared database Master Passkey override (using .env ADMIN_PASSCODE fallback).",
      masterPasskey: await getMasterPasskeyStatus(),
    });
  }

  return NextResponse.json({ error: "Unknown password action" }, { status: 400 });
}
