import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/admin-auth";
import { ensureTelemetryTables, getRuntimeSystemConfig } from "@/lib/admin-telemetry";
import { runCypher } from "@/lib/neo4j";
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

  const [
    booksCount,
    termCount,
    qEmbCount,
    searchCount,
    ratingStats,
    ratingDist,
    lowRatingsCount,
    logCounts,
    cfg,
    neoLabels,
    neoRels,
    pyHealth,
  ] = await Promise.all([
    db.execute("SELECT COUNT(*) AS c, SUM(available_holdings_count) AS avail, SUM(holdings_count) AS total_copies, SUM(CASE WHEN cover_fetched = 1 AND cover_url != '' THEN 1 ELSE 0 END) AS covers FROM books").catch(() => null),
    db.execute("SELECT COUNT(*) AS c FROM term_vectors").catch(() => null),
    db.execute("SELECT COUNT(*) AS c FROM query_embeddings").catch(() => null),
    db.execute("SELECT COUNT(*) AS c, AVG(latency_ms) AS avg_ms FROM search_logs").catch(() => null),
    db.execute("SELECT COUNT(*) AS total, AVG(rating) AS avg_r FROM result_ratings WHERE biblionumber = 0").catch(() => null),
    db.execute("SELECT rating, COUNT(*) AS c FROM result_ratings WHERE biblionumber = 0 GROUP BY rating ORDER BY rating DESC").catch(() => null),
    db.execute("SELECT COUNT(*) AS c FROM result_ratings WHERE biblionumber = 0 AND rating <= 3").catch(() => null),
    db.execute("SELECT level, COUNT(*) AS c FROM backend_logs GROUP BY level").catch(() => null),
    getRuntimeSystemConfig(),
    runCypher<{ label: string; count: number }>(
      "CALL db.labels() YIELD label CALL { WITH label MATCH (n) WHERE label IN labels(n) RETURN count(n) AS count } RETURN label, count ORDER BY count DESC"
    ).catch(async () => {
      // Fallback query compatible with all AuraDB tiers
      return runCypher<{ label: string; count: number }>(
        "MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS count ORDER BY count DESC"
      ).catch(() => []);
    }),
    runCypher<{ type: string; count: number }>(
      "MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS count ORDER BY count DESC"
    ).catch(() => []),
    (async () => {
      const runtimeCfg = await getRuntimeSystemConfig().catch(() => null);
      const pyUrl = (
        runtimeCfg?.pythonEngineUrl?.trim() ||
        process.env.PYTHON_ENGINE_URL ||
        (process.env.VERCEL ? "" : "http://127.0.0.1:8001")
      ).trim();
      if (!pyUrl) return { ok: false, configured: false };
      try {
        const res = await fetch(`${pyUrl.replace(/\/+$/, "")}/health`, {
          signal: AbortSignal.timeout(1500),
          cache: "no-store",
        });
        if (!res.ok) return { ok: false, configured: true, status: res.status };
        const data = await res.json();
        return { ok: true, configured: true, ...data };
      } catch {
        return { ok: false, configured: true };
      }
    })(),
  ]);

  const bRow = booksCount?.rows[0];
  const rRow = ratingStats?.rows[0];
  const sRow = searchCount?.rows[0];

  const logBreakdown: Record<string, number> = { info: 0, warn: 0, error: 0 };
  for (const r of logCounts?.rows ?? []) {
    logBreakdown[String(r.level)] = Number(r.c ?? 0);
  }

  return NextResponse.json({
    session,
    turso: {
      books: Number(bRow?.c ?? 0),
      availableCopies: Number(bRow?.avail ?? 0),
      totalCopies: Number(bRow?.total_copies ?? 0),
      booksWithCovers: Number(bRow?.covers ?? 0),
      termVectors: Number(termCount?.rows[0]?.c ?? 0),
      cachedQueryEmbeddings: Number(qEmbCount?.rows[0]?.c ?? 0),
      totalSearchesLogged: Number(sRow?.c ?? 0),
      avgSearchLatencyMs: Math.round(Number(sRow?.avg_ms ?? 0)),
    },
    ratings: {
      totalOverallRatings: Number(rRow?.total ?? 0),
      averageOverallRating: Math.round(Number(rRow?.avg_r ?? 0) * 10) / 10,
      lowRatingsCount: Number(lowRatingsCount?.rows[0]?.c ?? 0),
      distribution: (ratingDist?.rows ?? []).map((r) => ({
        rating: Number(r.rating),
        count: Number(r.c),
      })),
    },
    neo4j: {
      connected: neoLabels.length > 0 || neoRels.length > 0,
      totalNodes: neoLabels.reduce((s, x) => s + Number(x.count), 0),
      totalRelationships: neoRels.reduce((s, x) => s + Number(x.count), 0),
      labels: neoLabels.map((l) => ({ label: String(l.label), count: Number(l.count) })),
      relationships: neoRels.map((r) => ({ type: String(r.type), count: Number(r.count) })),
    },
    pythonEngine: pyHealth,
    logs: logBreakdown,
    config: cfg,
  });
}
