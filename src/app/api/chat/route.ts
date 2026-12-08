import { NextRequest, NextResponse } from "next/server";
import { runGraphRagChat } from "@/lib/search-engine";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import type { SearchFilters, SearchStrategy } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "chat", 15, 60);
    if (!rl.allowed) {
      return rateLimitResponse(rl, "Too many GraphRAG chat requests. Please wait a moment.");
    }

    const body = (await req.json()) as {
      query?: string;
      filters?: SearchFilters;
      strategy?: SearchStrategy;
      includeAnswer?: boolean;
    };

    const query = (body.query ?? "").trim();
    if (!query) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }

    const result = await runGraphRagChat({
      query,
      filters: body.filters,
      strategy: body.strategy,
      includeAnswer: body.includeAnswer === true,
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("Chat API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "GraphRAG chat failed" },
      { status: 500 }
    );
  }
}
