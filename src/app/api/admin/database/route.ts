import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/admin-auth";
import { ensureTelemetryTables, logBackendEvent } from "@/lib/admin-telemetry";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import { getTursoClient } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface TableSpec {
  name: string;
  label: string;
  selectSql: string;
  searchCol: string;
  orderBy: string;
}

const ALLOWED_TABLES: Record<string, TableSpec> = {
  books: {
    name: "books",
    label: "Catalog Volumes (books)",
    selectSql:
      "SELECT biblionumber, title, author, isbn, publishercode, publicationyear, discipline, available_holdings_count, holdings_count, cover_fetched FROM books",
    searchCol: "title || ' ' || author || ' ' || isbn || ' ' || coalesce(discipline, '')",
    orderBy: "biblionumber DESC",
  },
  term_vectors: {
    name: "term_vectors",
    label: "Semantic Term Index (term_vectors)",
    selectSql: "SELECT term, df, ROUND(idf, 4) AS idf FROM term_vectors",
    searchCol: "term",
    orderBy: "df DESC",
  },
  query_embeddings: {
    name: "query_embeddings",
    label: "Cached Query Vectors (query_embeddings)",
    selectSql: "SELECT query_norm, created_at FROM query_embeddings",
    searchCol: "query_norm",
    orderBy: "created_at DESC",
  },
  search_logs: {
    name: "search_logs",
    label: "Search History Logs (search_logs)",
    selectSql:
      "SELECT id, query, intent, strategy, enhanced_query, results_count, top_title, engine_used, vector_source, latency_ms, created_at FROM search_logs",
    searchCol: "query || ' ' || coalesce(top_title, '') || ' ' || coalesce(intent, '')",
    orderBy: "id DESC",
  },
  result_ratings: {
    name: "result_ratings",
    label: "User Ratings & Feedback (result_ratings)",
    selectSql:
      "SELECT id, query, biblionumber, rating, feedback_note, results_count, status, created_at FROM result_ratings",
    searchCol: "query || ' ' || coalesce(feedback_note, '')",
    orderBy: "id DESC",
  },
  backend_logs: {
    name: "backend_logs",
    label: "Backend Event Logs (backend_logs)",
    selectSql: "SELECT id, level, source, message, details, created_at FROM backend_logs",
    searchCol: "message || ' ' || source || ' ' || level",
    orderBy: "id DESC",
  },
  admin_users: {
    name: "admin_users",
    label: "Admin Allowlist (admin_users)",
    selectSql: "SELECT id, email, name, role, added_by, active, created_at FROM admin_users",
    searchCol: "email || ' ' || name",
    orderBy: "id ASC",
  },
  system_config: {
    name: "system_config",
    label: "Runtime Configuration (system_config)",
    selectSql:
      "SELECT key, CASE WHEN key IN ('geminiApiKeyEnc', 'adminMasterPasscodeHash') OR key LIKE 'vault:%' THEN '[ENCRYPTED SECRET]' ELSE value END AS value, updated_by, updated_at FROM system_config",
    searchCol: "key",
    orderBy: "key ASC",
  },
};

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_read", 60, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureTelemetryTables();
  const db = getTursoClient();

  const tableParam = (req.nextUrl.searchParams.get("table") || "books").trim();
  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  const page = Math.max(1, Number(req.nextUrl.searchParams.get("page") || 1));
  const pageSize = Math.min(50, Math.max(10, Number(req.nextUrl.searchParams.get("limit") || 25)));
  const offset = (page - 1) * pageSize;

  const spec = ALLOWED_TABLES[tableParam] ?? ALLOWED_TABLES.books;

  const tableSummaries = await Promise.all(
    Object.values(ALLOWED_TABLES).map(async (t) => {
      const cnt = await db
        .execute(`SELECT COUNT(*) AS c FROM ${t.name}`)
        .then((r) => Number(r.rows[0]?.c ?? 0))
        .catch(() => 0);
      return { name: t.name, label: t.label, count: cnt };
    })
  );

  const whereClause = q ? `WHERE LOWER(${spec.searchCol}) LIKE ?` : "";
  const args = q ? [`%${q.toLowerCase()}%`] : [];

  const [countRes, rowsRes] = await Promise.all([
    db.execute({
      sql: `SELECT COUNT(*) AS c FROM ${spec.name} ${whereClause}`,
      args,
    }),
    db.execute({
      sql: `${spec.selectSql} ${whereClause} ORDER BY ${spec.orderBy} LIMIT ? OFFSET ?`,
      args: [...args, pageSize, offset],
    }),
  ]);

  return NextResponse.json({
    table: spec.name,
    label: spec.label,
    tables: tableSummaries,
    columns: rowsRes.columns,
    rows: rowsRes.rows,
    totalRows: Number(countRes.rows[0]?.c ?? 0),
    page,
    pageSize,
  });
}

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_db_write", 15, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can run database maintenance actions" }, { status: 403 });
  }

  const body = (await req.json()) as { action?: string };
  const db = getTursoClient();

  if (body.action === "clear_query_embeddings") {
    await db.execute("DELETE FROM query_embeddings");
    await logBackendEvent("info", "admin:db", `Cleared query_embeddings cache by ${session.email}`);
    return NextResponse.json({ ok: true, message: "Cleared cached query embeddings." });
  }

  if (body.action === "clear_old_backend_logs") {
    await db.execute("DELETE FROM backend_logs WHERE id NOT IN (SELECT id FROM backend_logs ORDER BY id DESC LIMIT 100)");
    await logBackendEvent("info", "admin:db", `Trimmed backend logs (kept latest 100) by ${session.email}`);
    return NextResponse.json({ ok: true, message: "Trimmed older backend logs." });
  }

  return NextResponse.json({ error: "Unknown maintenance action" }, { status: 400 });
}
