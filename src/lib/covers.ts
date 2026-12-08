import { resolveEncryptedVaultSecret } from "./admin-telemetry";
import { getTursoClient } from "./turso";
import type { BookRecord } from "./types";

async function getGoogleBooksApiKey(): Promise<string | null> {
  const sec = await resolveEncryptedVaultSecret("GOOGLE_BOOKS_API_KEY");
  return sec.value || null;
}

function normalizeCoverUrl(url: string | undefined): string {
  if (!url) return "";
  return url
    .replace(/^http:\/\//i, "https://")
    .replace(/&edge=curl/gi, "");
}

async function queryGoogleBooks(q: string, apiKey: string): Promise<string> {
  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", q);
  url.searchParams.set("maxResults", "1");
  url.searchParams.set("fields", "items(volumeInfo/imageLinks)");
  url.searchParams.set("key", apiKey);

  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(1500),
    cache: "no-store",
  });
  if (!res.ok) return "";

  const json = (await res.json()) as {
    items?: {
      volumeInfo?: {
        imageLinks?: {
          thumbnail?: string;
          smallThumbnail?: string;
          medium?: string;
        };
      };
    }[];
  };

  const links = json.items?.[0]?.volumeInfo?.imageLinks;
  return normalizeCoverUrl(links?.thumbnail || links?.smallThumbnail || links?.medium);
}

async function resolveSingleBookCover(book: BookRecord, apiKey: string): Promise<string> {
  const cleanIsbn = book.isbn.replace(/[^0-9xX]/g, "");
  if (cleanIsbn.length >= 10) {
    const byIsbn = await queryGoogleBooks(`isbn:${cleanIsbn}`, apiKey);
    if (byIsbn) return byIsbn;
  }

  if (book.title) {
    const firstAuthor = book.author.split(",")[0]?.trim();
    const q = firstAuthor
      ? `intitle:${book.title.slice(0, 80)} inauthor:${firstAuthor}`
      : `intitle:${book.title.slice(0, 80)}`;
    const byTitle = await queryGoogleBooks(q, apiKey);
    if (byTitle) return byTitle;
  }

  return "";
}

/**
 * Fetches missing book covers from Google Books API and caches the URL
 * permanently in Turso (`books.cover_url`, `books.cover_fetched = 1`).
 */
export async function enrichAndCacheBookCovers<T extends BookRecord>(
  books: T[],
  maxLookups = 6
): Promise<T[]> {
  const apiKey = await getGoogleBooksApiKey();
  if (!apiKey || books.length === 0) return books;

  const toFetch = books
    .filter((b) => b.cover_fetched === 0 && !b.cover_url)
    .slice(0, maxLookups);

  if (toFetch.length === 0) return books;

  const db = getTursoClient();
  const updates = await Promise.all(
    toFetch.map(async (book) => {
      try {
        const coverUrl = await resolveSingleBookCover(book, apiKey);
        return { biblionumber: book.biblionumber, coverUrl };
      } catch {
        return { biblionumber: book.biblionumber, coverUrl: "" };
      }
    })
  );

  // Persist to Turso in a single batch so future queries never hit Google Books again
  try {
    await db.batch(
      updates.map((u) => ({
        sql: "UPDATE books SET cover_url = ?, cover_fetched = 1 WHERE biblionumber = ?",
        args: [u.coverUrl, u.biblionumber],
      })),
      "write"
    );
  } catch (err) {
    console.error("Failed to cache cover URLs in Turso:", err);
  }

  const coverMap = new Map(updates.map((u) => [u.biblionumber, u.coverUrl]));
  return books.map((b) => {
    if (!coverMap.has(b.biblionumber)) return b;
    return {
      ...b,
      cover_url: coverMap.get(b.biblionumber) || "",
      cover_fetched: 1,
    };
  });
}
