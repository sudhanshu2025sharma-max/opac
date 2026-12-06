import { NextRequest, NextResponse } from "next/server";
import { planLibraryQuery } from "@/lib/gemini";
import { analyzeMultilingualQuery } from "@/lib/multilingual";
import { getCatalogVocabulary } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { query?: string };
    const rawQuery = (body.query ?? "").trim();
    if (!rawQuery) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }

    const ml = analyzeMultilingualQuery(rawQuery);
    const plan = await planLibraryQuery(rawQuery);
    const vocab = await getCatalogVocabulary().catch(() => new Map<string, number>());

    const expanded = ml.semanticQuery;
    const enhancedQuery =
      plan.enhancedQuery ||
      ml.enhancedQuery ||
      plan.didYouMean ||
      (expanded && expanded !== rawQuery.toLowerCase() ? expanded : null) ||
      (plan.topicKeywords.length > 1
        ? Array.from(new Set(plan.topicKeywords)).slice(0, 5).join(" ")
        : rawQuery);

    void vocab;

    return NextResponse.json({
      originalQuery: rawQuery,
      enhancedQuery,
      reason: plan.enhancementReason || ml.enhancementReason || null,
    });
  } catch (err) {
    console.error("Enhance API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Query enhancement failed" },
      { status: 500 }
    );
  }
}
