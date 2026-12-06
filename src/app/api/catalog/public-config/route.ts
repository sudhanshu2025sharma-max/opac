import { NextResponse } from "next/server";
import { getRuntimeSystemConfig } from "@/lib/admin-telemetry";
import { runCypher } from "@/lib/neo4j";
import { getTursoClient } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cachedStats: { totalBooks: number; termVectors: number; graphNodes: number; at: number } | null = null;

async function getLightStats() {
  if (cachedStats && Date.now() - cachedStats.at < 60_000) {
    return cachedStats;
  }
  const db = getTursoClient();
  const [bRes, tRes, nRes] = await Promise.all([
    db.execute("SELECT COUNT(*) AS c FROM books").catch(() => null),
    db.execute("SELECT COUNT(*) AS c FROM term_vectors").catch(() => null),
    runCypher<{ c: number }>("MATCH (n) RETURN count(n) AS c").catch(() => []),
  ]);
  cachedStats = {
    totalBooks: Number(bRes?.rows[0]?.c ?? 0),
    termVectors: Number(tRes?.rows[0]?.c ?? 0),
    graphNodes: Number(nRes[0]?.c ?? 0),
    at: Date.now(),
  };
  return cachedStats;
}

export async function GET() {
  const [cfg, stats] = await Promise.all([getRuntimeSystemConfig(), getLightStats()]);
  return NextResponse.json({
    carouselSpeed: cfg.carouselSpeed,
    lowRatingThreshold: cfg.lowRatingThreshold,
    stats: {
      totalBooks: stats.totalBooks,
      termVectors: stats.termVectors,
      graphNodes: stats.graphNodes,
    },
  });
}
