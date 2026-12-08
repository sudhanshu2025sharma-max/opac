import {
  getRuntimeSystemConfig,
  logBackendEvent,
  logSearchQuery,
  type RuntimeSystemConfig,
} from "./admin-telemetry";
import { enrichAndCacheBookCovers } from "./covers";
import { planLibraryQuery, synthesizeLibraryAnswer } from "./gemini";
import {
  ABBREVIATION_MAP,
  analyzeMultilingualQuery,
  containsDevanagari,
  isQueryStopword,
  tokenizeUnicode,
} from "./multilingual";
import { graphCountAuthorBooks, graphRagExpand } from "./neo4j";
import {
  bm25fSearch,
  computeSemanticCentroidFromBooks,
  computeTermVectorFromTurso,
  exactAccessPointSearch,
  getBooksByBiblionumbers,
  getCachedQueryEmbedding,
  getCatalogVocabulary,
  getRatingsForBooks,
  saveCachedQueryEmbedding,
  sqlAggregateAuthorPublisher,
  vectorSearch,
} from "./turso";
import type {
  AggregationResult,
  BookRecord,
  ChatResponse,
  FacetBucket,
  QueryPlan,
  ResultFacets,
  ScoredBook,
  SearchFilters,
  SearchResponseMetadata,
  SearchStrategy,
  SortOption,
  VectorSource,
} from "./types";

interface CandidateBucket {
  book?: BookRecord;
  bm25f: number;
  bm25fRaw: number;
  bm25Rank: number | null;
  matchedFields: string[];
  vector: number;
  vectorRank: number | null;
  graph: number;
  graphRank: number | null;
  exact: number;
  reasons: Set<string>;
}

const RRF_K = 40;

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  // Optimal String Alignment (Damerau-Levenshtein) counts adjacent swaps like "pyhton" <-> "python" as distance 1
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

/**
 * Computes how strongly a book's Title (+ Subtitle) matches the user's query (0-100%).
 * Supports English, Devanagari script, transliterated Hindi, and Hinglish phrasing.
 */
export function computeTitleMatchPercent(
  query: string,
  title: string,
  subtitle: string
): number {
  const ml = analyzeMultilingualQuery(query);
  const groups = ml.queryTermGroups;
  if (groups.length === 0) return 0;

  const titleLower = title.toLowerCase();
  const titleWords = tokenizeUnicode(title, 1);
  const subWords = tokenizeUnicode(subtitle, 1);

  if (titleWords.length === 0) return 0;

  const corePhrase = ml.coreTokens.join(" ");
  if (corePhrase.length >= 3 && titleLower === corePhrase) return 100;

  let matchedWeight = 0;
  let exactTitleWordHits = 0;

  for (const variants of groups) {
    let bestWeight = 0;
    let bestExact = 0;

    for (const qt of variants) {
      if (titleWords.includes(qt)) {
        bestWeight = 1.0;
        bestExact = 1.0;
        break;
      }
      if (titleWords.some((tw) => tw.startsWith(qt) || (qt.length >= 4 && tw.includes(qt)))) {
        bestWeight = Math.max(bestWeight, 0.88);
        bestExact = Math.max(bestExact, 0.82);
        continue;
      }
      if (
        !containsDevanagari(qt) &&
        qt.length >= 4 &&
        titleWords.some((tw) => !containsDevanagari(tw) && tw.length >= 4 && levenshtein(qt, tw) <= 1)
      ) {
        bestWeight = Math.max(bestWeight, 0.72);
        continue;
      }
      if (subWords.includes(qt) || subWords.some((sw) => sw.startsWith(qt))) {
        bestWeight = Math.max(bestWeight, 0.55);
      }
    }

    matchedWeight += bestWeight;
    exactTitleWordHits += bestExact;
  }

  const coverage = matchedWeight / groups.length;
  if (coverage <= 0) return 0;

  // Deduplicate bilingual title halves (e.g. "Romanized(Devanagari)") for precision scaling
  const nonStopTitleWords = titleWords.filter((w) => !isQueryStopword(w));
  const latinOnlyCount = nonStopTitleWords.filter((w) => !containsDevanagari(w)).length;
  const effectiveTitleLen =
    latinOnlyCount > 0 && latinOnlyCount < nonStopTitleWords.length
      ? Math.max(1, latinOnlyCount)
      : Math.max(1, nonStopTitleWords.length);

  const precision = Math.min(1, exactTitleWordHits / effectiveTitleLen);
  const phraseBonus = corePhrase.length >= 4 && titleLower.includes(corePhrase) ? 0.12 : 0;

  const rawPct = (coverage * 0.78 + precision * 0.22 + phraseBonus) * 100;
  return Math.min(100, Math.max(1, Math.round(rawPct)));
}

async function resolveDidYouMean(
  userQuery: string,
  planDidYouMean: string | null
): Promise<string | null> {
  const vocab = await getCatalogVocabulary().catch(() => new Map<string, number>());
  const words = userQuery.trim().split(/\s+/);
  let changed = false;

  const fixedWords = words.map((rawWord) => {
    const rawLower = rawWord.toLowerCase();
    if (containsDevanagari(rawLower) || isQueryStopword(rawLower)) {
      return rawWord;
    }
    const clean = rawLower.replace(/[^a-z0-9]/g, "");
    if (
      clean.length < 4 ||
      /^\d+$/.test(clean) ||
      isQueryStopword(clean) ||
      vocab.has(clean)
    ) {
      return rawWord;
    }

    // Find closest catalog word (transpositions count as distance 1; require higher frequency for distance 2)
    let bestWord: string | null = null;
    let bestDist = 3;
    let bestFreq = 0;

    for (const [cand, freq] of vocab.entries()) {
      if (Math.abs(cand.length - clean.length) > 2) continue;
      const dist = levenshtein(clean, cand);
      const minReqFreq = dist <= 1 ? 2 : clean.length >= 5 ? 5 : 999;
      if (dist <= 2 && freq >= minReqFreq && (dist < bestDist || (dist === bestDist && freq > bestFreq))) {
        bestDist = dist;
        bestWord = cand;
        bestFreq = freq;
      }
    }

    if (bestWord) {
      changed = true;
      return bestWord;
    }
    return rawWord;
  });

  if (changed) {
    const candidate = fixedWords.join(" ");
    if (candidate.toLowerCase() !== userQuery.trim().toLowerCase()) {
      return candidate;
    }
  }

  if (
    planDidYouMean &&
    planDidYouMean.trim().toLowerCase() !== userQuery.trim().toLowerCase()
  ) {
    return planDidYouMean.trim();
  }

  return null;
}

export function computeFacets(books: BookRecord[]): ResultFacets {
  const authorMap = new Map<string, number>();
  const branchMap = new Map<string, number>();
  const colMap = new Map<string, number>();
  const subjMap = new Map<string, number>();
  const pubMap = new Map<string, number>();
  const yearMap = new Map<string, number>();
  let availableCount = 0;

  for (const b of books) {
    if (b.available_holdings_count > 0) availableCount += 1;

    for (const au of b.all_authors.split("|")) {
      const t = au.trim();
      if (t) authorMap.set(t, (authorMap.get(t) ?? 0) + 1);
    }
    for (const br of b.home_branches.split("|")) {
      const t = br.trim();
      if (t) branchMap.set(t, (branchMap.get(t) ?? 0) + 1);
    }
    for (const c of b.collection_codes.split("|")) {
      const t = c.trim();
      if (t) colMap.set(t, (colMap.get(t) ?? 0) + 1);
    }
    for (const s of b.subjects.split("|")) {
      const t = s.trim();
      if (t) subjMap.set(t, (subjMap.get(t) ?? 0) + 1);
    }
    if (b.publishercode) {
      pubMap.set(b.publishercode, (pubMap.get(b.publishercode) ?? 0) + 1);
    }
    if (b.publicationyear > 0) {
      const y = String(b.publicationyear);
      yearMap.set(y, (yearMap.get(y) ?? 0) + 1);
    }
  }

  const toBuckets = (m: Map<string, number>, max = 12): FacetBucket[] =>
    Array.from(m.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
      .slice(0, max);

  const yearBuckets = Array.from(yearMap.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => Number(b.value) - Number(a.value))
    .slice(0, 10);

  return {
    totalResults: books.length,
    availableCount,
    authors: toBuckets(authorMap, 15),
    branches: toBuckets(branchMap, 12),
    collections: toBuckets(colMap, 10),
    subjects: toBuckets(subjMap, 12),
    publishers: toBuckets(pubMap, 10),
    years: yearBuckets,
  };
}

function applySort(books: ScoredBook[], sortBy?: SortOption): ScoredBook[] {
  const copy = [...books];
  switch (sortBy) {
    case "title_match":
      return copy.sort(
        (a, b) =>
          b.scores.titleMatchPercent - a.scores.titleMatchPercent ||
          b.scores.finalScore - a.scores.finalScore
      );
    case "year_desc":
      return copy.sort(
        (a, b) =>
          b.publicationyear - a.publicationyear || b.scores.finalScore - a.scores.finalScore
      );
    case "popular":
      return copy.sort(
        (a, b) =>
          b.total_checkouts - a.total_checkouts || b.scores.finalScore - a.scores.finalScore
      );
    case "available":
      return copy.sort(
        (a, b) =>
          b.available_holdings_count - a.available_holdings_count ||
          b.scores.finalScore - a.scores.finalScore
      );
    default:
      return copy.sort((a, b) => b.scores.finalScore - a.scores.finalScore);
  }
}

async function resolveQueryVector(
  semanticText: string,
  seedBookIds: number[]
): Promise<{ vec: number[] | null; source: VectorSource }> {
  const cached = await getCachedQueryEmbedding(semanticText);
  if (cached) {
    return { vec: cached, source: "cached-query" };
  }

  const termVec = await computeTermVectorFromTurso(semanticText);
  if (termVec) {
    return { vec: termVec, source: "turso-term-vectors-768d" };
  }

  if (seedBookIds.length > 0) {
    const centroid = await computeSemanticCentroidFromBooks(seedBookIds);
    if (centroid) {
      return { vec: centroid, source: "semantic-centroid-prf" };
    }
  }

  return { vec: null, source: "none" };
}

async function tryPythonSearchEngine(params: {
  query: string;
  originalQuery: string;
  filters?: SearchFilters;
  strategy: SearchStrategy;
  limit: number;
  config: RuntimeSystemConfig;
}): Promise<{
  books: ScoredBook[];
  facets: ResultFacets;
  meta: SearchResponseMetadata;
  didYouMean: string | null;
} | null> {
  if (!params.config.enablePythonEngine) return null;
  const configuredUrl =
    params.config.pythonEngineUrl?.trim() || process.env.PYTHON_ENGINE_URL?.trim();
  const baseUrl = configuredUrl || (process.env.VERCEL ? "" : "http://127.0.0.1:8001");
  if (!baseUrl) return null;

  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: params.query,
        filters: params.filters ?? {},
        strategy: params.strategy,
        limit: params.limit,
        enableGraph: params.config.enableNeo4jGraph,
        weights: {
          bm25f: params.config.bm25fWeight,
          vector: params.config.vectorWeight,
          graph: params.config.graphWeight,
          exact: params.config.exactWeight,
          rrfK: params.config.rrfK,
        },
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      void logBackendEvent("warn", "python-engine", `Python engine returned HTTP ${res.status}, using TS fallback`);
      return null;
    }
    const data = (await res.json()) as {
      didYouMean?: string | null;
      books?: ScoredBook[];
      facets?: ResultFacets;
      meta?: SearchResponseMetadata;
    };
    if (!Array.isArray(data.books) || !data.facets || !data.meta) return null;

    // Hydrate full live metadata (covers, pages, availability, etc.) from Turso in one batched read
    const ids = data.books.map((b) => b.biblionumber);
    const liveRecords = ids.length > 0 ? await getBooksByBiblionumbers(ids) : [];
    const liveMap = new Map(liveRecords.map((r) => [r.biblionumber, r]));
    const baseRecords = liveRecords.length > 0 ? liveRecords : data.books;
    const enrichedLive = params.config.enableCoverEnrichment
      ? await enrichAndCacheBookCovers(baseRecords, 12)
      : baseRecords;
    const enrichedMap = new Map(enrichedLive.map((r) => [r.biblionumber, r]));

    const hydratedBooks: ScoredBook[] = data.books.map((pyBook) => {
      const live = enrichedMap.get(pyBook.biblionumber) ?? liveMap.get(pyBook.biblionumber);
      const titleMatchPercent = computeTitleMatchPercent(
        params.originalQuery,
        live?.title ?? pyBook.title,
        live?.subtitle ?? pyBook.subtitle
      );
      return {
        ...(live ?? pyBook),
        scores: {
          ...pyBook.scores,
          titleMatchPercent: Math.max(pyBook.scores.titleMatchPercent, titleMatchPercent),
        },
        matchReasons: pyBook.matchReasons,
      };
    });

    return {
      books: hydratedBooks,
      facets: data.facets,
      meta: data.meta,
      didYouMean: data.didYouMean ?? null,
    };
  } catch {
    return null;
  }
}

export async function runHybridSearch(params: {
  query: string;
  filters?: SearchFilters;
  plan?: QueryPlan;
  limit?: number;
  enableGraph?: boolean;
  strategy?: SearchStrategy;
}): Promise<{
  books: ScoredBook[];
  facets: ResultFacets;
  meta: SearchResponseMetadata;
}> {
  const query = params.query.trim();
  const strategy: SearchStrategy = params.strategy ?? "hybrid";

  if (!query) {
    return {
      books: [],
      facets: computeFacets([]),
      meta: {
        strategy,
        vectorSource: "none",
        weights: { bm25f: 0.38, vector: 0.34, graph: 0.28, exact: 0.55, rrfK: RRF_K },
      },
    };
  }

  const runtimeCfg = await getRuntimeSystemConfig();
  const limit = params.limit ?? 20;
  const enableGraph =
    params.enableGraph !== false && strategy !== "bm25f" && runtimeCfg.enableNeo4jGraph;

  const bm25Terms =
    params.plan && params.plan.bm25Terms.length > 0
      ? Array.from(
          new Set([
            ...params.plan.bm25Terms,
            ...params.plan.topicKeywords.slice(0, 4),
            ...query.split(/\s+/),
          ])
        )
      : query.split(/\s+/);

  const semanticText = params.plan?.semanticQuery || query;

  // Step 1: Parallel BM25F, Exact Access-Point, and Neo4j GraphRAG
  const [bm25Results, exactResults, graphResults] = await Promise.all([
    bm25fSearch(bm25Terms, params.filters, 40),
    exactAccessPointSearch(query, params.filters, 20),
    enableGraph
      ? graphRagExpand({
          keywords: params.plan
            ? [...params.plan.subjectPhrases, ...params.plan.topicKeywords]
            : query.split(/\s+/),
          classPrefixes: params.plan?.classPrefixes ?? [],
          author: params.plan?.author,
          preferTextbooks: params.plan?.preferTextbooks,
          limit: 40,
        })
      : Promise.resolve([]),
  ]);

  // Step 2: 768d Vector Search (cached -> Gemini direct -> Rocchio centroid PRF)
  let vectorResults: { book: BookRecord; similarity: number }[] = [];
  let vectorSource: VectorSource = "none";

  if (strategy !== "bm25f") {
    const seedIds = [
      ...exactResults.map((b) => b.biblionumber),
      ...bm25Results.slice(0, 4).map((r) => r.book.biblionumber),
      ...graphResults.slice(0, 3).map((g) => g.biblionumber),
    ];
    const resolved = await resolveQueryVector(semanticText, seedIds);
    vectorSource = resolved.source;
    if (resolved.vec) {
      vectorResults = await vectorSearch(resolved.vec, params.filters, 40).catch((err) => {
        console.error("Turso vector_top_k failed:", err);
        return [];
      });
    }
  }

  const buckets = new Map<number, CandidateBucket>();
  const ensureBucket = (id: number): CandidateBucket => {
    let b = buckets.get(id);
    if (!b) {
      b = {
        bm25f: 0,
        bm25fRaw: 0,
        bm25Rank: null,
        matchedFields: [],
        vector: 0,
        vectorRank: null,
        graph: 0,
        graphRank: null,
        exact: 0,
        reasons: new Set<string>(),
      };
      buckets.set(id, b);
    }
    return b;
  };

  if (strategy !== "semantic") {
    exactResults.forEach((book) => {
      const b = ensureBucket(book.biblionumber);
      b.book = book;
      b.exact = 1;
      b.reasons.add("Exact Access-Point");
    });

    bm25Results.forEach((item, idx) => {
      const b = ensureBucket(item.book.biblionumber);
      b.book = item.book;
      b.bm25f = item.normScore;
      b.bm25fRaw = item.rawBm25;
      b.bm25Rank = idx + 1;
      b.matchedFields = item.matchedFields;
      b.reasons.add("BM25F Lexical");
    });
  }

  vectorResults.forEach((item, idx) => {
    const b = ensureBucket(item.book.biblionumber);
    b.book = item.book;
    b.vector = item.similarity;
    b.vectorRank = idx + 1;
    b.reasons.add(`Semantic ${(item.similarity * 100).toFixed(0)}%`);
  });

  const missingBookIds: number[] = [];
  if (strategy !== "semantic") {
    graphResults.forEach((item, idx) => {
      const b = ensureBucket(item.biblionumber);
      b.graph = item.graphScore;
      b.graphRank = idx + 1;
      for (const r of item.reasons) b.reasons.add(r);
      if (!b.book) missingBookIds.push(item.biblionumber);
    });
  }

  if (missingBookIds.length > 0) {
    const fetched = await getBooksByBiblionumbers(missingBookIds);
    for (const book of fetched) {
      const b = buckets.get(book.biblionumber);
      if (b) {
        if (params.filters?.availableOnly && book.available_holdings_count <= 0) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (
          params.filters?.branch &&
          params.filters.branch !== "ALL" &&
          !book.home_branches.includes(params.filters.branch)
        ) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (
          params.filters?.collection &&
          params.filters.collection !== "ALL" &&
          !book.collection_codes.includes(params.filters.collection)
        ) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (
          params.filters?.author &&
          params.filters.author !== "ALL" &&
          !book.all_authors.toLowerCase().includes(params.filters.author.toLowerCase())
        ) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (
          params.filters?.subject &&
          params.filters.subject !== "ALL" &&
          !book.subjects.toLowerCase().includes(params.filters.subject.toLowerCase())
        ) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (
          params.filters?.publisher &&
          params.filters.publisher !== "ALL" &&
          !book.publishercode.toLowerCase().includes(params.filters.publisher.toLowerCase())
        ) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (params.filters?.yearFrom && book.publicationyear < params.filters.yearFrom) {
          buckets.delete(book.biblionumber);
          continue;
        }
        if (params.filters?.yearTo && book.publicationyear > params.filters.yearTo) {
          buckets.delete(book.biblionumber);
          continue;
        }
        b.book = book;
      }
    }
  }

  const weights = {
    bm25f: runtimeCfg.bm25fWeight,
    vector: runtimeCfg.vectorWeight,
    graph: runtimeCfg.graphWeight,
    exact: runtimeCfg.exactWeight,
    rrfK: runtimeCfg.rrfK,
  };
  const titleCheckQuery = params.plan?.didYouMean || query;

  const scored: ScoredBook[] = [];
  for (const [, bucket] of buckets) {
    if (!bucket.book) continue;
    const book = bucket.book;

    const titleMatchPercent = computeTitleMatchPercent(
      titleCheckQuery,
      book.title,
      book.subtitle
    );

    const rrfKVal = weights.rrfK || RRF_K;
    const rrfBm25 = bucket.bm25Rank ? 1.15 / (rrfKVal + bucket.bm25Rank) : 0;
    const rrfVec = bucket.vectorRank ? 1.0 / (rrfKVal + bucket.vectorRank) : 0;
    const rrfGraph = bucket.graphRank ? 0.85 / (rrfKVal + bucket.graphRank) : 0;

    const rrfScore = (rrfBm25 + rrfVec + rrfGraph) * rrfKVal;
    const weightedDirect =
      weights.bm25f * bucket.bm25f +
      weights.vector * bucket.vector +
      weights.graph * bucket.graph +
      weights.exact * bucket.exact;

    const availBonus = book.available_holdings_count > 0 ? 0.04 : 0;
    const popBonus = Math.min(0.03, book.total_checkouts * 0.002);
    const tbBonus =
      params.plan?.preferTextbooks && book.collection_codes.includes("TB") ? 0.05 : 0;
    const titleBoost = (titleMatchPercent / 100) * 0.14;
    const availabilityBoost = availBonus + popBonus + tbBonus;

    const finalScore =
      0.42 * rrfScore + 0.58 * weightedDirect + titleBoost + availabilityBoost;

    const similarityPercent = Math.min(
      99,
      Math.max(
        15,
        Math.round(
          Math.max(
            bucket.vector * 0.92,
            0.36 * bucket.bm25f +
              0.32 * bucket.vector +
              0.2 * bucket.graph +
              0.12 * (titleMatchPercent / 100) +
              0.35 * bucket.exact
          ) * 100
        )
      )
    );

    const parametersSummary = [
      `TitleMatch=${titleMatchPercent}%`,
      `BM25F=${(bucket.bm25f * 100).toFixed(0)}% (w=${weights.bm25f})`,
      `Vector=${(bucket.vector * 100).toFixed(0)}% (${vectorSource}, w=${weights.vector})`,
      `GraphRAG=${(bucket.graph * 100).toFixed(0)}% (w=${weights.graph})`,
      `RRF(k=${RRF_K})=${rrfScore.toFixed(2)}`,
      `LibBoost=+${(availabilityBoost * 100).toFixed(1)}%`,
    ].join(" · ");

    scored.push({
      ...book,
      scores: {
        bm25f: bucket.bm25f,
        bm25fRaw: bucket.bm25fRaw,
        vector: bucket.vector,
        vectorSource,
        graph: bucket.graph,
        exact: bucket.exact,
        availabilityBoost,
        rrfScore,
        finalScore,
        similarityPercent,
        titleMatchPercent,
        matchedFields: bucket.matchedFields,
        parametersSummary,
      },
      matchReasons: Array.from(bucket.reasons).slice(0, 6),
    });
  }

  // Compute Scopus facets across the full matched pool BEFORE limiting!
  const facets = computeFacets(scored);
  const sorted = applySort(scored, params.filters?.sortBy);
  const topBooks = sorted.slice(0, limit);
  const enrichedBooks = runtimeCfg.enableCoverEnrichment
    ? await enrichAndCacheBookCovers(topBooks, Math.min(limit, 6))
    : topBooks;

  return {
    books: enrichedBooks,
    facets,
    meta: { strategy, vectorSource, weights },
  };
}

export async function runExactAggregation(
  authorQuery?: string | null,
  publisherQuery?: string | null
): Promise<AggregationResult> {
  const [sqlAgg, graphAgg] = await Promise.all([
    sqlAggregateAuthorPublisher(authorQuery, publisherQuery),
    graphCountAuthorBooks(authorQuery, publisherQuery).catch((err) => {
      console.error("Neo4j aggregation fallback to Turso SQL:", err);
      return null;
    }),
  ]);

  if (!graphAgg) {
    return {
      ...sqlAgg,
      cypherQuery: "(Neo4j unavailable - answered via Turso SQL)",
      source: "turso",
    };
  }

  const sqlIds = new Set(sqlAgg.books.map((b) => b.biblionumber));
  const extraIds = graphAgg.biblionumbers.filter((id) => !sqlIds.has(id)).slice(0, 20);
  const extraBooks = extraIds.length > 0 ? await getBooksByBiblionumbers(extraIds) : [];
  const sampleBooks = [...sqlAgg.books, ...extraBooks];

  const mergedAuthors = Array.from(
    new Set([...graphAgg.matchedAuthors, ...sqlAgg.matchedAuthors])
  );
  const mergedPublishers = Array.from(
    new Set([...graphAgg.matchedPublishers, ...sqlAgg.matchedPublishers])
  );

  return {
    authorQuery: authorQuery ?? null,
    publisherQuery: publisherQuery ?? null,
    totalBooks: Math.max(sqlAgg.totalBooks, graphAgg.totalBooks),
    totalCopies: sqlAgg.totalCopies,
    availableCopies: sqlAgg.availableCopies,
    matchedAuthors: mergedAuthors,
    matchedPublishers: mergedPublishers,
    publisherBreakdown:
      sqlAgg.publisherBreakdown.length >= graphAgg.publisherBreakdown.length
        ? sqlAgg.publisherBreakdown
        : graphAgg.publisherBreakdown,
    source: "neo4j+turso",
    cypherQuery: graphAgg.cypherQuery,
    sqlQuery: sqlAgg.sqlQuery,
    books: sampleBooks,
  };
}

function enhanceVagueQuery(
  rawQuery: string,
  plan: QueryPlan
): { enhancedQuery: string | null; enhancementReason: string | null } {
  if (/^\d{4,13}x?$/i.test(rawQuery.trim())) {
    return { enhancedQuery: null, enhancementReason: null };
  }

  const ml = analyzeMultilingualQuery(rawQuery);
  const expandedParts: string[] = [];
  const expandedAbbrs: string[] = [];
  for (const tok of ml.rawTokens) {
    if (ABBREVIATION_MAP[tok]) {
      expandedParts.push(ABBREVIATION_MAP[tok]);
      expandedAbbrs.push(`${tok.toUpperCase()} -> ${ABBREVIATION_MAP[tok]}`);
    } else if (!isQueryStopword(tok)) {
      expandedParts.push(tok);
    }
  }

  if (expandedAbbrs.length > 0) {
    const detQuery = expandedParts.join(" ");
    return {
      enhancedQuery:
        plan.enhancedQuery && plan.enhancedQuery.length > detQuery.length
          ? plan.enhancedQuery
          : detQuery,
      enhancementReason:
        plan.enhancementReason || `Expanded abbreviations: ${expandedAbbrs.join(", ")}`,
    };
  }

  if (ml.enhancedQuery) {
    return {
      enhancedQuery: ml.enhancedQuery,
      enhancementReason: ml.enhancementReason,
    };
  }

  if (
    plan.enhancedQuery &&
    plan.enhancedQuery.trim().toLowerCase() !== rawQuery.trim().toLowerCase()
  ) {
    return {
      enhancedQuery: plan.enhancedQuery.trim(),
      enhancementReason:
        plan.enhancementReason ||
        "Clarified vague/inconsistent phrasing for broader library recall",
    };
  }

  return { enhancedQuery: null, enhancementReason: null };
}

export async function runGraphRagChat(params: {
  query: string;
  filters?: SearchFilters;
  strategy?: SearchStrategy;
  includeAnswer?: boolean;
}): Promise<ChatResponse> {
  const t0 = Date.now();
  const trimmed = params.query.trim();
  const lower = trimmed.toLowerCase();
  const ml = analyzeMultilingualQuery(trimmed);

  const isComplexCount =
    /how many|count|total books|publications of|books of author|books by|published by|books from publisher|kitni|kitne|kitna/.test(lower);
  const isLongNaturalQuestion = trimmed.split(/\s+/).length >= 6;

  let plan: QueryPlan;
  if (isComplexCount || isLongNaturalQuestion) {
    plan = await planLibraryQuery(trimmed);
  } else {
    const isIdentifier = /^\s*(\d{4,13}x?|\d{2,3}\.\d+.*)\s*$/i.test(trimmed);
    const preferTextbooks = /btech|b\.tech|undergraduate|student|course|textbook|beginner/.test(lower);
    const classPrefixes: string[] = [];
    if (ml.bm25Terms.some((t) => ["computer", "algorithm", "algorithms", "data", "programming", "python"].includes(t))) {
      classPrefixes.push("004", "005", "681", "519");
    }
    plan = {
      intent: isIdentifier ? "access_point" : "semantic_rag",
      author: null,
      publisher: null,
      didYouMean: null,
      enhancedQuery: ml.enhancedQuery,
      enhancementReason: ml.enhancementReason,
      topicKeywords: ml.bm25Terms.length > 0 ? ml.bm25Terms : ml.coreTokens,
      subjectPhrases: ml.conceptHints,
      classPrefixes,
      preferTextbooks,
      semanticQuery: ml.semanticQuery,
      bm25Terms: ml.bm25Terms.length > 0 ? ml.bm25Terms : ml.coreTokens,
    };
  }

  // Always preserve multilingual BM25 / concept terms even when Gemini planner handled a long question
  if (ml.hasDevanagari || ml.hasHinglish) {
    plan.bm25Terms = Array.from(new Set([...(plan.bm25Terms || []), ...ml.bm25Terms]));
    plan.topicKeywords = Array.from(new Set([...(plan.topicKeywords || []), ...ml.bm25Terms]));
    if (ml.conceptHints.length > 0) {
      plan.subjectPhrases = Array.from(new Set([...(plan.subjectPhrases || []), ...ml.conceptHints]));
    }
  }

  const didYouMean = await resolveDidYouMean(params.query, plan.didYouMean);

  // If a typo was detected, enrich plan terms
  if (didYouMean && !plan.didYouMean) {
    plan.didYouMean = didYouMean;
    plan.bm25Terms = Array.from(
      new Set([...plan.bm25Terms, ...didYouMean.split(/\s+/)])
    );
  }

  const { enhancedQuery, enhancementReason } = enhanceVagueQuery(
    didYouMean || params.query,
    plan
  );
  if (enhancedQuery) {
    plan.enhancedQuery = enhancedQuery;
    plan.enhancementReason = enhancementReason;
    plan.bm25Terms = Array.from(
      new Set([...plan.bm25Terms, ...enhancedQuery.split(/\s+/)])
    );
  }

  const tPlan = Date.now();

  let aggregation: AggregationResult | null = null;
  let books: ScoredBook[] = [];
  let facets: ResultFacets = computeFacets([]);
  let searchMeta: SearchResponseMetadata | null = null;

  if (plan.intent === "count_aggregate" && (plan.author || plan.publisher)) {
    aggregation = await runExactAggregation(plan.author, plan.publisher);
    const sampleFacets = computeFacets(aggregation.books);
    facets = {
      ...sampleFacets,
      totalResults: aggregation.totalBooks,
      publishers:
        aggregation.publisherBreakdown.length > 0
          ? aggregation.publisherBreakdown.map((p) => ({ value: p.publisher, count: p.count }))
          : sampleFacets.publishers,
    };
    const enrichedAggBooks = await enrichAndCacheBookCovers(aggregation.books.slice(0, 20), 12);
    books = enrichedAggBooks.map((b) => {
      const titleMatchPercent = computeTitleMatchPercent(
        params.query,
        b.title,
        b.subtitle
      );
      return {
        ...b,
        scores: {
          bm25f: 0,
          bm25fRaw: 0,
          vector: 0,
          vectorSource: "none",
          graph: 1,
          exact: 1,
          availabilityBoost: 0,
          rrfScore: 1,
          finalScore: 1,
          similarityPercent: 100,
          titleMatchPercent,
          matchedFields: [
            ...(plan.author ? ["Authors (Exact)"] : []),
            ...(plan.publisher ? ["Publisher (Exact)"] : []),
          ],
          parametersSummary: "Exact Graph Cypher + Turso SQL Author/Publisher Aggregation",
        },
        matchReasons: [
          ...(plan.author ? [`Author: ${plan.author}`] : []),
          ...(plan.publisher ? [`Publisher: ${plan.publisher}`] : []),
        ],
      };
    });
    books = applySort(books, params.filters?.sortBy);
  } else {
    const runtimeCfg = await getRuntimeSystemConfig();
    const retrievalQuery =
      didYouMean || (ml.hasDevanagari ? params.query : enhancedQuery || params.query);
    const pyRes = await tryPythonSearchEngine({
      query: retrievalQuery,
      originalQuery: params.query,
      filters: params.filters,
      strategy: params.strategy ?? "hybrid",
      limit: 20,
      config: runtimeCfg,
    });
    if (pyRes) {
      books = pyRes.books;
      facets = pyRes.facets;
      searchMeta = pyRes.meta;
    } else {
      const searchRes = await runHybridSearch({
        query: retrievalQuery,
        filters: params.filters,
        plan,
        limit: 20,
        enableGraph: runtimeCfg.enableNeo4jGraph,
        strategy: params.strategy ?? "hybrid",
      });
      books = searchRes.books;
      facets = searchRes.facets;
      searchMeta = searchRes.meta;
    }
  }

  const tRetrieval = Date.now();
  let answer: string | null = null;
  if (params.includeAnswer) {
    answer = await synthesizeLibraryAnswer({
      userQuery: params.query,
      plan,
      books,
      aggregation,
    });
  }
  const tEnd = Date.now();

  const engineUsed = aggregation
    ? aggregation.source
    : searchMeta?.vectorSource?.startsWith("python-")
    ? "python-numpy-neo4j"
    : "typescript-turso-neo4j";

  void logSearchQuery({
    query: params.query,
    intent: plan.intent,
    strategy: params.strategy ?? "hybrid",
    enhancedQuery,
    didYouMean,
    resultsCount: books.length,
    topBiblionumber: books[0]?.biblionumber ?? 0,
    topTitle: books[0]?.title ?? "",
    engineUsed,
    vectorSource: books[0]?.scores?.vectorSource ?? searchMeta?.vectorSource ?? "none",
    latencyMs: tEnd - t0,
  });

  return {
    query: params.query,
    didYouMean,
    enhancedQuery,
    enhancementReason,
    answer,
    intent: plan.intent,
    plan,
    books,
    facets,
    aggregation,
    searchMeta,
    timingsMs: {
      plan: tPlan - t0,
      retrieval: tRetrieval - tPlan,
      synthesis: tEnd - tRetrieval,
      total: tEnd - t0,
    },
  };
}
