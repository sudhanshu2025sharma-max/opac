import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/admin-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import { computeTermVectorFromTurso, getTursoClient, vectorSearch } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_read", 60, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getTursoClient();
  const q = (req.nextUrl.searchParams.get("q") || "").trim().toLowerCase();

  const [
    bookVecStats,
    termVecStats,
    topTerms,
    cachedQueries,
  ] = await Promise.all([
    db.execute("SELECT COUNT(*) AS total, SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS with_vec FROM books").catch(() => null),
    db.execute("SELECT COUNT(*) AS c, AVG(df) AS avg_df, MAX(idf) AS max_idf FROM term_vectors").catch(() => null),
    db.execute({
      sql: q
        ? "SELECT term, df, ROUND(idf, 4) AS idf FROM term_vectors WHERE term LIKE ? ORDER BY df DESC LIMIT 30"
        : "SELECT term, df, ROUND(idf, 4) AS idf FROM term_vectors ORDER BY df DESC LIMIT 30",
      args: q ? [`%${q}%`] : [],
    }).catch(() => null),
    db.execute("SELECT query_norm, created_at FROM query_embeddings ORDER BY created_at DESC LIMIT 25").catch(() => null),
  ]);

  return NextResponse.json({
    dimensions: 768,
    indexName: "books_vec_idx",
    bookVectors: {
      totalBooks: Number(bookVecStats?.rows[0]?.total ?? 0),
      embeddedBooks: Number(bookVecStats?.rows[0]?.with_vec ?? 0),
    },
    termVectors: {
      totalTerms: Number(termVecStats?.rows[0]?.c ?? 0),
      avgDocumentFrequency: Math.round(Number(termVecStats?.rows[0]?.avg_df ?? 0) * 10) / 10,
      maxIdf: Math.round(Number(termVecStats?.rows[0]?.max_idf ?? 0) * 100) / 100,
      terms: topTerms?.rows ?? [],
    },
    cachedQueryEmbeddings: cachedQueries?.rows ?? [],
  });
}

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_vectors_test", 25, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json()) as { query?: string; limit?: number };
  const query = (body.query || "").trim();
  const limit = Math.min(20, Math.max(1, Number(body.limit || 8)));

  if (!query) {
    return NextResponse.json({ error: "Test query is required" }, { status: 400 });
  }

  const t0 = Date.now();
  const qVec = await computeTermVectorFromTurso(query);
  if (!qVec) {
    return NextResponse.json({
      query,
      vectorBuilt: false,
      hits: [],
      tookMs: Date.now() - t0,
    });
  }

  const hits = await vectorSearch(qVec, undefined, limit);
  const tookMs = Date.now() - t0;

  return NextResponse.json({
    query,
    vectorBuilt: true,
    dimensions: qVec.length,
    tookMs,
    hits: hits.map((h) => ({
      biblionumber: h.book.biblionumber,
      title: h.book.title,
      author: h.book.author,
      subjects: h.book.subjects,
      similarity: Math.round(h.similarity * 10000) / 10000,
      similarityPercent: Math.round(h.similarity * 100),
    })),
  });
}
