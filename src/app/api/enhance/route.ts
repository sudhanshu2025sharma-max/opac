import { NextRequest, NextResponse } from "next/server";
import { planLibraryQuery } from "@/lib/gemini";
import { getCatalogVocabulary } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ABBR_MAP: Record<string, string> = {
  cs: "computer science",
  cse: "computer science and engineering",
  ds: "data structures",
  dsa: "data structures and algorithms",
  algo: "algorithms",
  algos: "algorithms",
  ml: "machine learning",
  ai: "artificial intelligence",
  dl: "deep learning",
  dbms: "database management systems",
  os: "operating systems",
  cn: "computer networks",
  py: "python programming",
  cpp: "c++ programming",
  oop: "object oriented programming",
  btech: "BTech undergraduate",
  mtech: "MTech graduate",
  mech: "mechanical engineering",
  eee: "electrical engineering",
  ece: "electronics and communication engineering",
  chem: "chemistry",
  math: "mathematics",
  stats: "statistics",
  fem: "finite element method",
};

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { query?: string };
    const rawQuery = (body.query ?? "").trim();
    if (!rawQuery) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }

    // Check abbreviation expansion + planner clarification
    const plan = await planLibraryQuery(rawQuery);
    const vocab = await getCatalogVocabulary().catch(() => new Map<string, number>());

    const tokens = rawQuery
      .toLowerCase()
      .replace(/[^a-z0-9+\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean);

    const expanded = tokens.map((t) => ABBR_MAP[t] || t).join(" ");
    const enhancedQuery =
      plan.enhancedQuery ||
      plan.didYouMean ||
      (expanded !== rawQuery.toLowerCase() ? expanded : null) ||
      (plan.topicKeywords.length > 1
        ? Array.from(new Set(plan.topicKeywords)).slice(0, 5).join(" ")
        : rawQuery);

    // Ensure clean casing if vocabulary check didn't change anything
    void vocab;

    return NextResponse.json({
      originalQuery: rawQuery,
      enhancedQuery,
      reason: plan.enhancementReason || null,
    });
  } catch (err) {
    console.error("Enhance API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Query enhancement failed" },
      { status: 500 }
    );
  }
}
