import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/admin-auth";
import { ensureTelemetryTables, getRuntimeSystemConfig } from "@/lib/admin-telemetry";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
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

  await ensureTelemetryTables();
  const db = getTursoClient();

  const kind = (req.nextUrl.searchParams.get("kind") || "all").trim();
  const q = (req.nextUrl.searchParams.get("q") || "").trim().toLowerCase();
  const level = (req.nextUrl.searchParams.get("level") || "all").trim().toLowerCase();
  const maxRating = Number(req.nextUrl.searchParams.get("maxRating") || 5);

  const searchLogsPromise =
    kind === "all" || kind === "search"
      ? db.execute({
          sql: q
            ? "SELECT * FROM search_logs WHERE LOWER(query) LIKE ? OR LOWER(top_title) LIKE ? ORDER BY id DESC LIMIT 100"
            : "SELECT * FROM search_logs ORDER BY id DESC LIMIT 100",
          args: q ? [`%${q}%`, `%${q}%`] : [],
        })
      : Promise.resolve(null);

  const ratingsPromise =
    kind === "all" || kind === "ratings"
      ? db.execute({
          sql: q
            ? "SELECT * FROM result_ratings WHERE biblionumber = 0 AND rating <= ? AND (LOWER(query) LIKE ? OR LOWER(feedback_note) LIKE ?) ORDER BY id DESC LIMIT 100"
            : "SELECT * FROM result_ratings WHERE biblionumber = 0 AND rating <= ? ORDER BY id DESC LIMIT 100",
          args: q ? [maxRating, `%${q}%`, `%${q}%`] : [maxRating],
        })
      : Promise.resolve(null);

  const backendLogsPromise =
    kind === "all" || kind === "backend"
      ? db.execute({
          sql:
            level !== "all"
              ? q
                ? "SELECT * FROM backend_logs WHERE LOWER(level) = ? AND (LOWER(message) LIKE ? OR LOWER(source) LIKE ?) ORDER BY id DESC LIMIT 100"
                : "SELECT * FROM backend_logs WHERE LOWER(level) = ? ORDER BY id DESC LIMIT 100"
              : q
              ? "SELECT * FROM backend_logs WHERE LOWER(message) LIKE ? OR LOWER(source) LIKE ? ORDER BY id DESC LIMIT 100"
              : "SELECT * FROM backend_logs ORDER BY id DESC LIMIT 100",
          args:
            level !== "all"
              ? q
                ? [level, `%${q}%`, `%${q}%`]
                : [level]
              : q
              ? [`%${q}%`, `%${q}%`]
              : [],
        })
      : Promise.resolve(null);

  const pythonLogsPromise =
    kind === "all" || kind === "backend"
      ? (async () => {
          const cfg = await getRuntimeSystemConfig().catch(() => null);
          const pyUrl = (
            cfg?.pythonEngineUrl?.trim() ||
            process.env.PYTHON_ENGINE_URL ||
            (process.env.VERCEL ? "" : "http://127.0.0.1:8001")
          ).trim();
          if (!pyUrl) return [];
          try {
            const res = await fetch(`${pyUrl.replace(/\/+$/, "")}/logs`, {
              signal: AbortSignal.timeout(1500),
              cache: "no-store",
            });
            if (!res.ok) return [];
            const d = (await res.json()) as { logs?: unknown[] };
            return d.logs ?? [];
          } catch {
            return [];
          }
        })()
      : Promise.resolve([]);

  const [searchRows, ratingRows, backendRows, pythonLogs] = await Promise.all([
    searchLogsPromise,
    ratingsPromise,
    backendLogsPromise,
    pythonLogsPromise,
  ]);

  return NextResponse.json({
    searchLogs: searchRows?.rows ?? [],
    ratings: ratingRows?.rows ?? [],
    backendLogs: backendRows?.rows ?? [],
    pythonLogs,
  });
}

export async function PATCH(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_write", 30, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json()) as { ratingId?: number; status?: string };
  const id = Number(body.ratingId);
  const status = body.status === "resolved" ? "resolved" : "open";
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "Invalid ratingId" }, { status: 400 });
  }

  await ensureTelemetryTables();
  const db = getTursoClient();
  await db.execute({
    sql: "UPDATE result_ratings SET status = ? WHERE id = ?",
    args: [status, id],
  });
  return NextResponse.json({ ok: true, ratingId: id, status });
}
