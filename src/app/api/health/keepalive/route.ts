import { NextRequest, NextResponse } from "next/server";
import { pingNeo4j } from "@/lib/neo4j";
import { pingTurso } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = req.headers.get("authorization");
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  const source = req.nextUrl.searchParams.get("source") || "vercel-cron";

  const [tursoRes, neo4jRes] = await Promise.allSettled([
    pingTurso(),
    pingNeo4j(source),
  ]);

  const turso =
    tursoRes.status === "fulfilled"
      ? tursoRes.value
      : { ok: false, error: String(tursoRes.reason) };

  const neo4j =
    neo4jRes.status === "fulfilled"
      ? neo4jRes.value
      : { ok: false, error: String(neo4jRes.reason) };

  const allOk = turso.ok && neo4j.ok;

  return NextResponse.json(
    {
      status: allOk ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      turso,
      neo4j,
    },
    { status: allOk ? 200 : 503 }
  );
}
