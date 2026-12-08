import { NextRequest, NextResponse } from "next/server";
import { synthesizeLibraryAnswer } from "@/lib/gemini";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import type { AggregationResult, QueryPlan, ScoredBook } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "summarize", 15, 60);
    if (!rl.allowed) {
      return rateLimitResponse(rl, "Too many AI summary requests. Please wait a moment.");
    }

    const body = (await req.json()) as {
      query?: string;
      plan?: QueryPlan;
      books?: ScoredBook[];
      aggregation?: AggregationResult | null;
    };

    if (!body.query || !body.plan) {
      return NextResponse.json(
        { error: "query and plan are required" },
        { status: 400 }
      );
    }

    const t0 = Date.now();
    const answer = await synthesizeLibraryAnswer({
      userQuery: body.query,
      plan: body.plan,
      books: body.books ?? [],
      aggregation: body.aggregation ?? null,
    });

    return NextResponse.json({
      answer,
      tookMs: Date.now() - t0,
    });
  } catch (err) {
    console.error("Summarize API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "AI summary failed" },
      { status: 500 }
    );
  }
}
