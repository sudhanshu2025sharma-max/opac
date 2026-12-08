import { NextRequest, NextResponse } from "next/server";
import { planLibraryQuery } from "@/lib/gemini";
import { runHybridSearch } from "@/lib/search-engine";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";
import type { AccessPointField, SearchFilters, SearchStrategy } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const rl = await checkRateLimit(req, "search", 45, 60);
    if (!rl.allowed) {
      return rateLimitResponse(rl, "Too many searches from your IP. Please slow down briefly.");
    }

    const body = (await req.json()) as {
      query?: string;
      filters?: SearchFilters;
      limit?: number;
      enableGraph?: boolean;
      useQueryPlanner?: boolean;
      strategy?: SearchStrategy;
    };

    const query = (body.query ?? "").trim();
    if (!query) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }

    const t0 = Date.now();
    const plan = body.useQueryPlanner ? await planLibraryQuery(query) : undefined;
    const { books, facets, meta } = await runHybridSearch({
      query,
      filters: body.filters,
      plan,
      limit: Math.min(30, body.limit ?? 20),
      enableGraph: body.enableGraph !== false,
      strategy: body.strategy ?? "hybrid",
    });

    return NextResponse.json({
      query,
      total: books.length,
      books,
      facets,
      meta,
      plan: plan ?? null,
      tookMs: Date.now() - t0,
    });
  } catch (err) {
    console.error("Search API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Search failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "search", 45, 60);
  if (!rl.allowed) {
    return rateLimitResponse(rl, "Too many searches from your IP. Please slow down briefly.");
  }

  const sp = req.nextUrl.searchParams;
  const query = (sp.get("q") ?? "").trim();
  if (!query) {
    return NextResponse.json({ error: "Query parameter q is required" }, { status: 400 });
  }

  const filters: SearchFilters = {
    field: (sp.get("field") as AccessPointField) || "all",
    branch: sp.get("branch") || undefined,
    collection: sp.get("collection") || undefined,
    availableOnly: sp.get("available") === "true",
    yearFrom: sp.get("yearFrom") ? Number(sp.get("yearFrom")) : undefined,
    yearTo: sp.get("yearTo") ? Number(sp.get("yearTo")) : undefined,
  };

  try {
    const t0 = Date.now();
    const strategy = (sp.get("strategy") as SearchStrategy) || "hybrid";
    const { books, facets, meta } = await runHybridSearch({
      query,
      filters,
      limit: Math.min(30, Number(sp.get("limit") || 20)),
      enableGraph: sp.get("graph") !== "false",
      strategy,
    });

    return NextResponse.json({
      query,
      total: books.length,
      books,
      facets,
      meta,
      tookMs: Date.now() - t0,
    });
  } catch (err) {
    console.error("Search GET error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Search failed" },
      { status: 500 }
    );
  }
}
