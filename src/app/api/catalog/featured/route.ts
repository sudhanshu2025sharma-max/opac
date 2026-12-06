import { NextResponse } from "next/server";
import { enrichAndCacheBookCovers } from "@/lib/covers";
import { getTursoClient } from "@/lib/turso";
import type { BookRecord } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cachedFeatured: {
  data: { books: BookRecord[]; metrics: Record<string, number> };
  expiresAt: number;
} | null = null;

export async function GET() {
  try {
    const now = Date.now();
    if (cachedFeatured && cachedFeatured.expiresAt > now) {
      return NextResponse.json(cachedFeatured.data);
    }

    const db = getTursoClient();

    const [booksRes, countsRes] = await Promise.all([
      db.execute(`
        SELECT
          biblionumber, title, subtitle, author, additional_authors, all_authors,
          isbn, publishercode, publication_place, publicationyear, editionstatement,
          pages, seriestitle, series_volume, language, itemtype,
          ddc_classification, cn_class, subjects, abstract, bibliography_note,
          electronic_url, holdings_count, available_holdings_count, total_checkouts,
          home_branches, shelving_locations, collection_codes, call_numbers, barcodes,
          coalesce(cover_url, '') AS cover_url, coalesce(cover_fetched, 0) AS cover_fetched
        FROM books
        WHERE abstract != '' AND isbn != ''
        ORDER BY
          CASE WHEN cover_url != '' THEN 0 ELSE 1 END,
          total_checkouts DESC,
          publicationyear DESC
        LIMIT 20
      `),
      db.execute(`
        SELECT
          COUNT(*) AS total_books,
          SUM(holdings_count) AS total_copies,
          SUM(available_holdings_count) AS available_copies,
          (SELECT COUNT(DISTINCT author_name) FROM book_authors) AS total_authors
        FROM books
      `),
    ]);

    const mapped: BookRecord[] = booksRes.rows.map((row) => ({
      biblionumber: Number(row.biblionumber ?? 0),
      title: String(row.title ?? ""),
      subtitle: String(row.subtitle ?? ""),
      author: String(row.author ?? ""),
      additional_authors: String(row.additional_authors ?? ""),
      all_authors: String(row.all_authors ?? ""),
      isbn: String(row.isbn ?? ""),
      publishercode: String(row.publishercode ?? ""),
      publication_place: String(row.publication_place ?? ""),
      publicationyear: Number(row.publicationyear ?? 0),
      editionstatement: String(row.editionstatement ?? ""),
      pages: String(row.pages ?? ""),
      seriestitle: String(row.seriestitle ?? ""),
      series_volume: String(row.series_volume ?? ""),
      language: String(row.language ?? ""),
      itemtype: String(row.itemtype ?? ""),
      ddc_classification: String(row.ddc_classification ?? ""),
      cn_class: String(row.cn_class ?? ""),
      subjects: String(row.subjects ?? ""),
      abstract: String(row.abstract ?? ""),
      bibliography_note: String(row.bibliography_note ?? ""),
      electronic_url: String(row.electronic_url ?? ""),
      holdings_count: Number(row.holdings_count ?? 0),
      available_holdings_count: Number(row.available_holdings_count ?? 0),
      total_checkouts: Number(row.total_checkouts ?? 0),
      home_branches: String(row.home_branches ?? ""),
      shelving_locations: String(row.shelving_locations ?? ""),
      collection_codes: String(row.collection_codes ?? ""),
      call_numbers: String(row.call_numbers ?? ""),
      barcodes: String(row.barcodes ?? ""),
      cover_url: String(row.cover_url ?? ""),
      cover_fetched: Number(row.cover_fetched ?? 0),
    }));

    const enriched = await enrichAndCacheBookCovers(mapped, 6);
    const statsRow = countsRes.rows[0] ?? {};

    const payload = {
      books: enriched,
      metrics: {
        totalBooks: Number(statsRow.total_books ?? 0),
        totalCopies: Number(statsRow.total_copies ?? 0),
        availableCopies: Number(statsRow.available_copies ?? 0),
        totalAuthors: Number(statsRow.total_authors ?? 0),
      },
    };

    cachedFeatured = { data: payload, expiresAt: now + 5 * 60 * 1000 };
    return NextResponse.json(payload);
  } catch (err) {
    console.error("Featured catalog API error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load featured books" },
      { status: 500 }
    );
  }
}
