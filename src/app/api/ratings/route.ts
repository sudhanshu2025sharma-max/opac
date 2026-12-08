import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import { getTursoClient } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function ensureRatingsTable() {
  const db = getTursoClient();
  await db.execute(`
    CREATE TABLE IF NOT EXISTS result_ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      biblionumber INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      feedback_note TEXT DEFAULT '',
      results_count INTEGER DEFAULT 0,
      status TEXT DEFAULT 'open',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.execute("ALTER TABLE result_ratings ADD COLUMN results_count INTEGER DEFAULT 0").catch(() => {});
  await db.execute("ALTER TABLE result_ratings ADD COLUMN status TEXT DEFAULT 'open'").catch(() => {});
}

export async function POST(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "ratings_write", 12, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    const body = (await req.json()) as {
      query?: string;
      biblionumber?: number;
      rating?: number;
      feedbackNote?: string;
      resultsCount?: number;
    };

    // biblionumber = 0 represents overall search relevancy rating for the query
    const biblionumber = Number(body.biblionumber ?? 0);
    const rating = Number(body.rating);
    const query = (body.query ?? "").trim().slice(0, 300);
    const feedbackNote = (body.feedbackNote ?? "").trim().slice(0, 800);
    const resultsCount = Number.isFinite(Number(body.resultsCount)) ? Number(body.resultsCount) : 0;

    if (!Number.isInteger(biblionumber) || biblionumber < 0) {
      return NextResponse.json({ error: "Valid biblionumber (>= 0) is required" }, { status: 400 });
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return NextResponse.json({ error: "Rating must be between 1 and 5" }, { status: 400 });
    }

    await ensureRatingsTable();
    const db = getTursoClient();

    const insertRes = await db.execute({
      sql: "INSERT INTO result_ratings (query, biblionumber, rating, feedback_note, results_count) VALUES (?, ?, ?, ?, ?)",
      args: [query, biblionumber, rating, feedbackNote, resultsCount],
    });

    const statsRes = await db.execute({
      sql: "SELECT AVG(rating) AS avg_rating, COUNT(*) AS cnt FROM result_ratings WHERE biblionumber = ?",
      args: [biblionumber],
    });

    const avg = Number(statsRes.rows[0]?.avg_rating ?? rating);
    const count = Number(statsRes.rows[0]?.cnt ?? 1);

    return NextResponse.json({
      ok: true,
      ratingId: Number(insertRes.lastInsertRowid ?? 0),
      biblionumber,
      rating,
      avgRating: Math.round(avg * 10) / 10,
      ratingCount: count,
    });
  } catch (err) {
    console.error("Ratings POST error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save rating" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "ratings_write", 12, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    const body = (await req.json()) as {
      ratingId?: number;
      feedbackNote?: string;
    };
    const ratingId = Number(body.ratingId);
    const feedbackNote = (body.feedbackNote ?? "").trim().slice(0, 800);
    if (!Number.isInteger(ratingId) || ratingId <= 0) {
      return NextResponse.json({ error: "Valid ratingId is required" }, { status: 400 });
    }
    await ensureRatingsTable();
    const db = getTursoClient();
    await db.execute({
      sql: "UPDATE result_ratings SET feedback_note = ? WHERE id = ?",
      args: [feedbackNote, ratingId],
    });
    return NextResponse.json({ ok: true, ratingId });
  } catch (err) {
    console.error("Ratings PATCH error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update feedback" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "ratings_read", 45, 60);
    if (!rl.allowed) return rateLimitResponse(rl);

    await ensureRatingsTable();
    const db = getTursoClient();
    const queryParam = (req.nextUrl.searchParams.get("query") || "").trim();

    if (queryParam) {
      const qRes = await db.execute({
        sql: "SELECT AVG(rating) AS avg_rating, COUNT(*) AS cnt FROM result_ratings WHERE biblionumber = 0 AND LOWER(query) = LOWER(?)",
        args: [queryParam],
      });
      return NextResponse.json({
        query: queryParam,
        avgRating: Math.round(Number(qRes.rows[0]?.avg_rating ?? 0) * 10) / 10,
        ratingCount: Number(qRes.rows[0]?.cnt ?? 0),
      });
    }

    const overall = await db.execute(
      "SELECT COUNT(*) AS total, AVG(rating) AS avg_all FROM result_ratings WHERE biblionumber = 0"
    );
    return NextResponse.json({
      totalRatings: Number(overall.rows[0]?.total ?? 0),
      averageRating: Math.round(Number(overall.rows[0]?.avg_all ?? 0) * 10) / 10,
    });
  } catch (err) {
    console.error("Ratings GET error:", err);
    return NextResponse.json({ totalRatings: 0, averageRating: 0 });
  }
}
