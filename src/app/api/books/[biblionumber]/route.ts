import { NextRequest, NextResponse } from "next/server";
import { enrichAndCacheBookCovers } from "@/lib/covers";
import { getBookNeighborhood } from "@/lib/neo4j";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ biblionumber: string }> }
) {
  try {
    const rl = await checkRateLimit(req, "book_detail", 60, 60);
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const { biblionumber } = await context.params;
    const id = Number(biblionumber);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Invalid biblionumber" }, { status: 400 });
    }

    const data = await getBookNeighborhood(id);
    if (!data) {
      return NextResponse.json({ error: "Book not found" }, { status: 404 });
    }

    const [enrichedBook] = await enrichAndCacheBookCovers([data.book], 1);
    data.book = enrichedBook;

    return NextResponse.json(data);
  } catch (err) {
    console.error("Book detail API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to fetch book graph" },
      { status: 500 }
    );
  }
}
