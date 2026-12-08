import { NextRequest, NextResponse } from "next/server";
import { runCypher } from "@/lib/neo4j";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import { getCatalogStats } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "catalog_stats", 30, 60);
    if (!rl.allowed) return rateLimitResponse(rl);
    const [tursoStats, neoStats] = await Promise.all([
      getCatalogStats(),
      runCypher<{ label: string; count: number }>(
        "MATCH (n) WHERE NOT n:SystemKeepalive RETURN labels(n)[0] AS label, count(n) AS count"
      ).catch(() => []),
    ]);

    const graphNodes: Record<string, number> = {};
    let totalGraphNodes = 0;
    for (const row of neoStats) {
      const c = Number(row.count ?? 0);
      if (row.label) graphNodes[row.label] = c;
      totalGraphNodes += c;
    }

    return NextResponse.json({
      turso: tursoStats,
      neo4j: {
        connected: neoStats.length > 0,
        totalNodes: totalGraphNodes,
        breakdown: graphNodes,
      },
    });
  } catch (err) {
    console.error("Stats API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load catalog stats" },
      { status: 500 }
    );
  }
}
