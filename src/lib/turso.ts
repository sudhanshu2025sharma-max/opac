import { createClient, type Client, type InValue } from "@libsql/client";
import {
  containsDevanagari,
  isQueryStopword,
  tokenizeUnicode,
} from "./multilingual";
import type {
  AccessPointField,
  AggregationResult,
  BookRecord,
  SearchFilters,
} from "./types";

let clientInstance: Client | null = null;

export function getTursoClient(): Client {
  if (clientInstance) return clientInstance;
  const url = process.env.TURSO_DATABASE_URL || process.env.database_url;
  const authToken = process.env.TURSO_AUTH_TOKEN || process.env.token;
  if (!url || !authToken) {
    throw new Error("Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN in environment");
  }
  clientInstance = createClient({ url, authToken });
  return clientInstance;
}

const BOOK_SELECT_COLS = `
  b.biblionumber, b.title, b.subtitle, b.author, b.additional_authors, b.all_authors,
  b.isbn, b.publishercode, b.publication_place, b.publicationyear, b.editionstatement,
  b.pages, b.seriestitle, b.series_volume, b.language, b.itemtype,
  b.ddc_classification, b.cn_class, b.subjects, b.abstract, b.bibliography_note,
  b.electronic_url, b.holdings_count, b.available_holdings_count, b.total_checkouts,
  b.home_branches, b.shelving_locations, b.collection_codes, b.call_numbers, b.barcodes,
  coalesce(b.cover_url, '') AS cover_url, coalesce(b.cover_fetched, 0) AS cover_fetched
`;

function mapRowToBook(row: Record<string, unknown>): BookRecord {
  return {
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
  };
}

function buildFilterWhere(filters?: SearchFilters): { sql: string; args: InValue[] } {
  if (!filters) return { sql: "", args: [] };
  const clauses: string[] = [];
  const args: InValue[] = [];

  if (filters.branch && filters.branch !== "ALL") {
    clauses.push("b.home_branches LIKE ?");
    args.push(`%${filters.branch}%`);
  }
  if (filters.collection && filters.collection !== "ALL") {
    clauses.push("b.collection_codes LIKE ?");
    args.push(`%${filters.collection}%`);
  }
  if (filters.author && filters.author !== "ALL") {
    clauses.push("b.all_authors LIKE ?");
    args.push(`%${filters.author}%`);
  }
  if (filters.subject && filters.subject !== "ALL") {
    clauses.push("b.subjects LIKE ?");
    args.push(`%${filters.subject}%`);
  }
  if (filters.publisher && filters.publisher !== "ALL") {
    clauses.push("b.publishercode LIKE ?");
    args.push(`%${filters.publisher}%`);
  }
  if (filters.availableOnly) {
    clauses.push("b.available_holdings_count > 0");
  }
  if (filters.yearFrom && filters.yearFrom > 0) {
    clauses.push("b.publicationyear >= ?");
    args.push(filters.yearFrom);
  }
  if (filters.yearTo && filters.yearTo > 0) {
    clauses.push("b.publicationyear <= ?");
    args.push(filters.yearTo);
  }
  if (filters.itemtype && filters.itemtype !== "ALL") {
    clauses.push("b.itemtype = ?");
    args.push(filters.itemtype);
  }

  return {
    sql: clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "",
    args,
  };
}

export function normalizeTokens(text: string): string[] {
  return tokenizeUnicode(text, 1);
}

function extractSearchTerms(terms: string[]): string[] {
  const cleaned = terms
    .flatMap((t) =>
      t
        .toLowerCase()
        .replace(/[^\u0900-\u097Fa-z0-9.\-:\s]/g, " ")
        .split(/\s+/)
    )
    .map((t) => t.replace(/^[.\-:]+|[.\-:]+$/g, ""))
    .filter((t) => t.length >= 2 && !isQueryStopword(t));
  return Array.from(new Set(cleaned)).slice(0, 16);
}

function mapFieldToFtsColumn(field?: AccessPointField): string | null {
  switch (field) {
    case "title":
      return "title";
    case "author":
      return "all_authors";
    case "subject":
      return "subjects";
    case "isbn":
    case "call_number":
      return "identifiers";
    case "publisher":
    case "series":
      return "publisher_series";
    case "branch":
      return "branches";
    default:
      return null;
  }
}

export function buildFtsMatchQuery(terms: string[], field?: AccessPointField): string | null {
  const unique = extractSearchTerms(terms);
  if (unique.length === 0) return null;

  const col = mapFieldToFtsColumn(field);
  return unique
    .map((t) => {
      const safe = t.replace(/"/g, "");
      const tokenExpr = /^[a-z0-9]+$/.test(safe) && safe.length >= 3 ? `${safe}*` : `"${safe}"`;
      return col ? `${col}:${tokenExpr}` : tokenExpr;
    })
    .join(" OR ");
}

function detectMatchedBm25fFields(book: BookRecord, queryTerms: string[]): string[] {
  const fields: { label: string; text: string }[] = [
    { label: "Title (10x)", text: book.title },
    { label: "Subtitle (5x)", text: book.subtitle },
    { label: "Authors (8x)", text: book.all_authors },
    { label: "Subjects (7x)", text: book.subjects },
    { label: "Abstract (2.5x)", text: book.abstract },
    { label: "Class (4x)", text: `${book.ddc_classification} ${book.cn_class}` },
    { label: "Publisher/Series (4x)", text: `${book.publishercode} ${book.seriestitle}` },
    { label: "Identifiers (12x)", text: `${book.isbn} ${book.call_numbers} ${book.barcodes} ${book.biblionumber}` },
    { label: "Branch/Collection (2x)", text: `${book.home_branches} ${book.collection_codes}` },
  ];

  const matched: string[] = [];
  for (const f of fields) {
    const lower = f.text.toLowerCase();
    if (queryTerms.some((t) => lower.includes(t))) {
      matched.push(f.label);
    }
  }
  return matched;
}

export async function bm25fSearch(
  terms: string[],
  filters?: SearchFilters,
  limit = 25
): Promise<{
  book: BookRecord;
  rawBm25: number;
  normScore: number;
  matchedFields: string[];
}[]> {
  const uniqueTerms = extractSearchTerms(terms);
  const ftsQuery = buildFtsMatchQuery(terms, filters?.field);
  if (!ftsQuery) return [];

  const db = getTursoClient();
  const filterWhere = buildFilterWhere(filters);

  // BM25F column weights matching books_fts column order:
  // title(10), subtitle(5), all_authors(8), subjects(7), abstract(2.5),
  // classification(4), publisher_series(4), identifiers(12), branches(2)
  const sql = `
    SELECT ${BOOK_SELECT_COLS},
           bm25(books_fts, 10.0, 5.0, 8.0, 7.0, 2.5, 4.0, 4.0, 12.0, 2.0) AS bm25_score
    FROM books_fts
    JOIN books b ON b.biblionumber = books_fts.rowid
    WHERE books_fts MATCH ?
    ${filterWhere.sql}
    ORDER BY bm25_score ASC
    LIMIT ?
  `;

  try {
    const res = await db.execute({
      sql,
      args: [ftsQuery, ...filterWhere.args, limit],
    });
    const rows = res.rows.map((r) => {
      const book = mapRowToBook(r as Record<string, unknown>);
      return {
        book,
        rawBm25: -Number((r as Record<string, unknown>).bm25_score ?? 0),
        matchedFields: detectMatchedBm25fFields(book, uniqueTerms),
      };
    });
    const maxScore = rows.reduce((m, r) => Math.max(m, r.rawBm25), 0.0001);
    return rows.map((r) => ({
      ...r,
      normScore: Math.min(1, Math.max(0, r.rawBm25 / maxScore)),
    }));
  } catch (err) {
    console.error("FTS5 BM25F search error:", err);
    return [];
  }
}

export async function vectorSearch(
  embedding: number[],
  filters?: SearchFilters,
  limit = 25
): Promise<{ book: BookRecord; similarity: number }[]> {
  const db = getTursoClient();
  const vecJson = JSON.stringify(embedding);
  const filterWhere = buildFilterWhere(filters);
  const candidateK = Math.max(limit * 3, 60);

  const diskAnnSql = `
    SELECT ${BOOK_SELECT_COLS},
           (1.0 - vector_distance_cos(b.embedding, vector32(?))) AS similarity
    FROM vector_top_k('books_vec_idx', vector32(?), ?) AS vt
    JOIN books b ON b.rowid = vt.id
    WHERE 1=1
    ${filterWhere.sql}
    ORDER BY similarity DESC
    LIMIT ?
  `;

  try {
    const res = await db.execute({
      sql: diskAnnSql,
      args: [vecJson, vecJson, candidateK, ...filterWhere.args, limit],
    });
    return res.rows.map((r) => ({
      book: mapRowToBook(r as Record<string, unknown>),
      similarity: Math.max(0, Math.min(1, Number((r as Record<string, unknown>).similarity ?? 0))),
    }));
  } catch {
    // Exact cosine scan inside Turso (~35ms across 10k rows) when DiskANN index is absent
    const exactSql = `
      SELECT ${BOOK_SELECT_COLS},
             (1.0 - vector_distance_cos(b.embedding, vector32(?))) AS similarity
      FROM books b
      WHERE b.embedding IS NOT NULL
      ${filterWhere.sql}
      ORDER BY similarity DESC
      LIMIT ?
    `;
    const res = await db.execute({
      sql: exactSql,
      args: [vecJson, ...filterWhere.args, limit],
    });
    return res.rows.map((r) => ({
      book: mapRowToBook(r as Record<string, unknown>),
      similarity: Math.max(0, Math.min(1, Number((r as Record<string, unknown>).similarity ?? 0))),
    }));
  }
}

export async function getCachedQueryEmbedding(queryText: string): Promise<number[] | null> {
  const norm = queryText.trim().toLowerCase().replace(/\s+/g, " ");
  if (!norm) return null;
  try {
    const db = getTursoClient();
    const res = await db.execute({
      sql: "SELECT vector_extract(embedding) AS vec FROM query_embeddings WHERE query_norm = ? LIMIT 1",
      args: [norm],
    });
    const raw = res.rows[0]?.vec;
    if (!raw) return null;
    const arr = JSON.parse(String(raw)) as number[];
    return Array.isArray(arr) && arr.length > 0 ? arr : null;
  } catch {
    return null;
  }
}

export async function saveCachedQueryEmbedding(queryText: string, vec: number[]): Promise<void> {
  const norm = queryText.trim().toLowerCase().replace(/\s+/g, " ");
  if (!norm || vec.length === 0) return;
  try {
    const db = getTursoClient();
    await db.execute({
      sql: "INSERT OR REPLACE INTO query_embeddings (query_norm, embedding) VALUES (?, vector32(?))",
      args: [norm, JSON.stringify(vec)],
    });
  } catch {
    // Non-fatal cache write error
  }
}

/**
 * Builds an L2-normalized 768-dim Rocchio / Pseudo-Relevance Feedback (PRF) centroid
 * from existing book embeddings stored in Turso so Semantic Vector Search (`vector_top_k`)
 * continues operating seamlessly even if external embedding API quota is exhausted.
 */
export async function computeSemanticCentroidFromBooks(
  biblionumbers: number[]
): Promise<number[] | null> {
  const ids = Array.from(new Set(biblionumbers)).slice(0, 5);
  if (ids.length === 0) return null;

  try {
    const db = getTursoClient();
    const placeholders = ids.map(() => "?").join(",");
    const res = await db.execute({
      sql: `SELECT biblionumber, vector_extract(embedding) AS vec FROM books WHERE biblionumber IN (${placeholders})`,
      args: ids,
    });

    const vectors: number[][] = [];
    for (const row of res.rows) {
      if (!row.vec) continue;
      const parsed = JSON.parse(String(row.vec)) as number[];
      if (Array.isArray(parsed) && parsed.length > 0) vectors.push(parsed);
    }
    if (vectors.length === 0) return null;

    const dim = vectors[0].length;
    const centroid = new Array<number>(dim).fill(0);
    // Weight higher-ranked seed books more strongly
    vectors.forEach((v, idx) => {
      const w = 1 / (1 + idx * 0.35);
      for (let i = 0; i < dim; i++) {
        centroid[i] += v[i] * w;
      }
    });

    let normSq = 0;
    for (let i = 0; i < dim; i++) normSq += centroid[i] * centroid[i];
    const norm = Math.sqrt(normSq) || 1;
    for (let i = 0; i < dim; i++) centroid[i] /= norm;

    return centroid;
  } catch {
    return null;
  }
}

/**
 * Builds an L2-normalized 768-dim compositional semantic vector from the pre-indexed
 * `term_vectors` table in Turso so Vercel/serverless search has zero dependency on
 * Gemini embedding quotas when running offline/cached semantic search.
 */
export async function computeTermVectorFromTurso(
  queryText: string
): Promise<number[] | null> {
  const words = queryText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w));

  if (words.length === 0) return null;

  const bigrams: string[] = [];
  for (let i = 0; i < words.length - 1; i++) {
    bigrams.push(`${words[i]} ${words[i + 1]}`);
  }
  const candidates = Array.from(new Set([...bigrams, ...words])).slice(0, 18);

  try {
    const db = getTursoClient();
    const placeholders = candidates.map(() => "?").join(",");
    const res = await db.execute({
      sql: `SELECT term, idf, vector_extract(embedding) AS vec FROM term_vectors WHERE term IN (${placeholders})`,
      args: candidates,
    });
    if (res.rows.length === 0) return null;

    let acc: number[] | null = null;
    for (const row of res.rows) {
      if (!row.vec) continue;
      const vec = JSON.parse(String(row.vec)) as number[];
      if (!Array.isArray(vec) || vec.length === 0) continue;
      if (!acc) acc = new Array<number>(vec.length).fill(0);
      const term = String(row.term ?? "");
      const idf = Number(row.idf ?? 1.0);
      const weight = idf * (term.includes(" ") ? 1.6 : 1.0);
      for (let i = 0; i < vec.length; i++) {
        acc[i] += vec[i] * weight;
      }
    }
    if (!acc) return null;

    let normSq = 0;
    for (let i = 0; i < acc.length; i++) normSq += acc[i] * acc[i];
    const norm = Math.sqrt(normSq) || 1;
    for (let i = 0; i < acc.length; i++) acc[i] /= norm;
    return acc;
  } catch {
    return null;
  }
}

export async function exactAccessPointSearch(
  query: string,
  filters?: SearchFilters,
  limit = 15
): Promise<BookRecord[]> {
  const q = query.trim();
  if (!q) return [];
  const db = getTursoClient();
  const filterWhere = buildFilterWhere(filters);
  const digits = q.replace(/[-\s]/g, "");

  const clauses: string[] = [];
  const args: InValue[] = [];

  if (/^\d{4,7}$/.test(digits)) {
    clauses.push("b.biblionumber = ? OR b.barcodes LIKE ?");
    args.push(Number(digits), `%${digits}%`);
  }
  if (/^\d{9,13}x?$/i.test(digits)) {
    clauses.push("REPLACE(REPLACE(LOWER(b.isbn), '-', ''), ' ', '') LIKE ?");
    args.push(`%${digits.toLowerCase()}%`);
  }
  if (/^\d{2,3}(\.\d+)?/.test(q)) {
    clauses.push("b.call_numbers LIKE ? OR b.cn_class LIKE ? OR b.ddc_classification LIKE ?");
    args.push(`${q}%`, `${q}%`, `${q}%`);
  }

  if (filters?.field === "author") {
    const toks = normalizeTokens(q);
    if (toks.length > 0) {
      clauses.push(toks.map(() => "b.authors_norm LIKE ?").join(" AND "));
      args.push(...toks.map((t) => `%${t}%`));
    }
  } else if (filters?.field === "publisher") {
    const toks = normalizeTokens(q);
    if (toks.length > 0) {
      clauses.push(toks.map(() => "b.publisher_norm LIKE ?").join(" AND "));
      args.push(...toks.map((t) => `%${t}%`));
    }
  } else if (filters?.field === "title") {
    clauses.push("LOWER(b.title) LIKE ?");
    args.push(`%${q.toLowerCase()}%`);
  }

  if (containsDevanagari(q)) {
    clauses.push("b.title LIKE ? OR b.subtitle LIKE ?");
    args.push(`%${q}%`, `%${q}%`);
  }

  if (clauses.length === 0) return [];

  const sql = `
    SELECT ${BOOK_SELECT_COLS}
    FROM books b
    WHERE (${clauses.map((c) => `(${c})`).join(" OR ")})
    ${filterWhere.sql}
    ORDER BY b.available_holdings_count DESC, b.total_checkouts DESC
    LIMIT ?
  `;

  const res = await db.execute({ sql, args: [...args, ...filterWhere.args, limit] });
  return res.rows.map((r) => mapRowToBook(r as Record<string, unknown>));
}

export async function getBooksByBiblionumbers(ids: number[]): Promise<BookRecord[]> {
  if (ids.length === 0) return [];
  const db = getTursoClient();
  const placeholders = ids.map(() => "?").join(",");
  const sql = `SELECT ${BOOK_SELECT_COLS} FROM books b WHERE b.biblionumber IN (${placeholders})`;
  const res = await db.execute({ sql, args: ids });
  return res.rows.map((r) => mapRowToBook(r as Record<string, unknown>));
}

export async function getBookByBiblionumber(id: number): Promise<BookRecord | null> {
  const rows = await getBooksByBiblionumbers([id]);
  return rows[0] ?? null;
}

export async function sqlAggregateAuthorPublisher(
  authorQuery?: string | null,
  publisherQuery?: string | null
): Promise<Omit<AggregationResult, "cypherQuery" | "source">> {
  const db = getTursoClient();
  const authorTokens = authorQuery ? normalizeTokens(authorQuery) : [];
  const pubTokens = publisherQuery ? normalizeTokens(publisherQuery) : [];

  const whereParts: string[] = [];
  const args: InValue[] = [];

  if (authorTokens.length > 0) {
    // Match both normalized MARC 100a/700a authors AND MARC 245c statement_of_responsibility
    // (where Koha often lists co-authors, editors, or translators omitted from 700a).
    const normCond = authorTokens.map(() => "b.authors_norm LIKE ?").join(" AND ");
    const stmtCond = authorTokens
      .map(() => "LOWER(b.statement_of_responsibility) LIKE ?")
      .join(" AND ");
    whereParts.push(`((${normCond}) OR (${stmtCond}))`);
    args.push(...authorTokens.map((t) => `%${t}%`));
    args.push(...authorTokens.map((t) => `%${t}%`));
  }

  if (pubTokens.length > 0) {
    const pubCond = pubTokens.map(() => "b.publisher_norm LIKE ?").join(" AND ");
    whereParts.push(`(${pubCond})`);
    args.push(...pubTokens.map((t) => `%${t}%`));
  }

  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "WHERE 1=0";

  const countSql = `
    SELECT COUNT(*) AS total_books,
           COALESCE(SUM(b.holdings_count), 0) AS total_copies,
           COALESCE(SUM(b.available_holdings_count), 0) AS avail_copies
    FROM books b
    ${whereClause}
  `;
  const breakdownSql = `
    SELECT b.publishercode AS publisher, COUNT(*) AS cnt
    FROM books b
    ${whereClause}
    GROUP BY b.publishercode
    ORDER BY cnt DESC
    LIMIT 40
  `;
  const sampleSql = `
    SELECT ${BOOK_SELECT_COLS}
    FROM books b
    ${whereClause}
    ORDER BY b.publicationyear DESC, b.title ASC
    LIMIT 50
  `;

  const [countRes, breakdownRes, sampleRes] = await Promise.all([
    db.execute({ sql: countSql, args }),
    db.execute({ sql: breakdownSql, args }),
    db.execute({ sql: sampleSql, args }),
  ]);

  const books = sampleRes.rows.map((r) => mapRowToBook(r as Record<string, unknown>));
  const totalBooks = Number(countRes.rows[0]?.total_books ?? books.length);
  const totalCopies = Number(countRes.rows[0]?.total_copies ?? 0);
  const availableCopies = Number(countRes.rows[0]?.avail_copies ?? 0);

  const publisherBreakdown = breakdownRes.rows
    .map((r) => ({
      publisher: String(r.publisher ?? "").trim(),
      count: Number(r.cnt ?? 0),
    }))
    .filter((p) => p.publisher && p.count > 0);

  const matchedAuthorsSet = new Set<string>();
  const matchedPublishersSet = new Set<string>(publisherBreakdown.map((p) => p.publisher));

  for (const b of books) {
    if (b.publishercode) matchedPublishersSet.add(b.publishercode);
    for (const a of b.all_authors.split("|")) {
      const trimmed = a.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (authorTokens.length === 0 || authorTokens.some((t) => lower.includes(t))) {
        matchedAuthorsSet.add(trimmed);
      }
    }
  }

  return {
    authorQuery: authorQuery ?? null,
    publisherQuery: publisherQuery ?? null,
    totalBooks,
    totalCopies,
    availableCopies,
    matchedAuthors: Array.from(matchedAuthorsSet),
    matchedPublishers: Array.from(matchedPublishersSet),
    publisherBreakdown,
    sqlQuery: countSql.replace(/\s+/g, " ").trim(),
    books,
  };
}

export async function getCatalogStats(): Promise<{
  totalBooks: number;
  branches: string[];
  collections: string[];
  lastIngestedAt: string | null;
}> {
  const db = getTursoClient();
  const [countRes, branchRes, colRes, metaRes] = await Promise.all([
    db.execute("SELECT COUNT(*) AS cnt FROM books"),
    db.execute("SELECT DISTINCT home_branches FROM books WHERE home_branches != '' LIMIT 100"),
    db.execute("SELECT DISTINCT collection_codes FROM books WHERE collection_codes != '' LIMIT 50"),
    db.execute("SELECT value, updated_at FROM system_meta WHERE key = 'ingested_count' LIMIT 1"),
  ]);

  const branchSet = new Set<string>();
  for (const r of branchRes.rows) {
    for (const b of String(r.home_branches ?? "").split("|")) {
      const t = b.trim();
      if (t) branchSet.add(t);
    }
  }

  const colSet = new Set<string>();
  for (const r of colRes.rows) {
    for (const c of String(r.collection_codes ?? "").split("|")) {
      const t = c.trim();
      if (t) colSet.add(t);
    }
  }

  return {
    totalBooks: Number(countRes.rows[0]?.cnt ?? 0),
    branches: Array.from(branchSet).sort(),
    collections: Array.from(colSet).sort(),
    lastIngestedAt: metaRes.rows[0]?.updated_at ? String(metaRes.rows[0].updated_at) : null,
  };
}

export async function pingTurso(): Promise<{ ok: boolean; bookCount: number }> {
  const db = getTursoClient();
  const res = await db.execute("SELECT COUNT(*) AS cnt FROM books");
  return {
    ok: true,
    bookCount: Number(res.rows[0]?.cnt ?? 0),
  };
}

let cachedVocab: Map<string, number> | null = null;
let cachedVocabLoadedAt = 0;

/**
 * Loads distinct catalog vocabulary words (titles, subjects, authors, publishers)
 * into memory for sub-millisecond Levenshtein "Did you mean" typo correction.
 */
export async function getCatalogVocabulary(): Promise<Map<string, number>> {
  const now = Date.now();
  if (cachedVocab && now - cachedVocabLoadedAt < 10 * 60 * 1000) {
    return cachedVocab;
  }

  const db = getTursoClient();
  const [tvRes, booksRes] = await Promise.all([
    db
      .execute("SELECT term, df FROM term_vectors WHERE term NOT LIKE '% %' AND LENGTH(term) >= 3")
      .catch(() => null),
    db
      .execute("SELECT title, subjects, all_authors FROM books ORDER BY total_checkouts DESC, biblionumber DESC LIMIT 2000")
      .catch(() => null),
  ]);

  const vocab = new Map<string, number>();
  // Seed standard library terms stripped from term_vectors STOPWORDS so typos like "boks" -> "books" still work cleanly
  for (const common of ["book", "books", "introduction", "handbook", "principles", "modern", "theory", "systems", "methods", "analysis", "engineering", "science"]) {
    vocab.set(common, 500);
  }

  for (const row of tvRes?.rows ?? []) {
    const term = String(row.term ?? "").trim().toLowerCase();
    const df = Number(row.df ?? 0);
    if (term.length >= 3 && !/^\d+$/.test(term) && df > 0) {
      vocab.set(term, Math.max(vocab.get(term) ?? 0, df));
    }
  }

  for (const row of booksRes?.rows ?? []) {
    const combined = `${row.title ?? ""} ${row.subjects ?? ""} ${row.all_authors ?? ""}`;
    const tokens = combined
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/);
    for (const tok of tokens) {
      if (tok.length < 3 || /^\d+$/.test(tok)) continue;
      vocab.set(tok, (vocab.get(tok) ?? 0) + 1);
    }
  }

  cachedVocab = vocab;
  cachedVocabLoadedAt = now;
  return vocab;
}

export async function getRatingsForBooks(
  biblionumbers: number[]
): Promise<Map<number, { avg: number; count: number }>> {
  const map = new Map<number, { avg: number; count: number }>();
  if (biblionumbers.length === 0) return map;
  try {
    const db = getTursoClient();
    const placeholders = biblionumbers.map(() => "?").join(",");
    const res = await db.execute({
      sql: `SELECT biblionumber, AVG(rating) AS avg_rating, COUNT(*) AS cnt FROM result_ratings WHERE biblionumber IN (${placeholders}) GROUP BY biblionumber`,
      args: biblionumbers,
    });
    for (const row of res.rows) {
      map.set(Number(row.biblionumber), {
        avg: Math.round(Number(row.avg_rating ?? 0) * 10) / 10,
        count: Number(row.cnt ?? 0),
      });
    }
  } catch {
    // Table may not exist yet before first rating; safe no-op
  }
  return map;
}
