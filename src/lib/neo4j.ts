import type { BookNeighborhood } from "./types";
import { getBookByBiblionumber, normalizeTokens } from "./turso";

interface Neo4jQueryResponse {
  data?: {
    fields: string[];
    values: unknown[][];
  };
  errors?: { code: string; message: string }[];
}

function getNeo4jConfig() {
  const uri = process.env.NEO4J_URI || "";
  const username = process.env.NEO4J_USERNAME || process.env.new4j_username || "";
  const password = process.env.NEO4J_PASSWORD || process.env.new4j_password || "";
  const database = process.env.NEO4J_DATABASE || username || "neo4j";

  if (!uri || !username || !password) {
    throw new Error("Missing NEO4J_URI, NEO4J_USERNAME, or NEO4J_PASSWORD in environment");
  }

  const host = uri.replace(/^neo4j(\+s)?\:\/\//, "").replace(/\/+$/, "");
  const auth = Buffer.from(`${username}:${password}`).toString("base64");
  return {
    url: `https://${host}/db/${database}/query/v2`,
    auth,
  };
}

export async function runCypher<T = Record<string, unknown>>(
  statement: string,
  parameters: Record<string, unknown> = {}
): Promise<T[]> {
  const { url, auth } = getNeo4jConfig();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ statement, parameters }),
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Neo4j HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  const json = (await res.json()) as Neo4jQueryResponse;
  if (json.errors && json.errors.length > 0) {
    throw new Error(`Neo4j Cypher error: ${json.errors[0].message}`);
  }

  const fields = json.data?.fields ?? [];
  const values = json.data?.values ?? [];
  return values.map((row) => {
    const obj: Record<string, unknown> = {};
    fields.forEach((f, idx) => {
      obj[f] = row[idx];
    });
    return obj as T;
  });
}

export async function pingNeo4j(source = "keepalive"): Promise<{
  ok: boolean;
  lastPing: string | null;
  bookCount: number;
}> {
  const rows = await runCypher<{ lastPing: string; bookCount: number }>(
    `
    MERGE (k:SystemKeepalive {id: 'heartbeat'})
    SET k.lastPing = datetime(), k.source = $source
    WITH k
    OPTIONAL MATCH (b:Book)
    RETURN toString(k.lastPing) AS lastPing, count(b) AS bookCount
    `,
    { source }
  );
  return {
    ok: true,
    lastPing: rows[0]?.lastPing ?? null,
    bookCount: Number(rows[0]?.bookCount ?? 0),
  };
}

export async function graphRagExpand(params: {
  keywords: string[];
  classPrefixes: string[];
  author?: string | null;
  preferTextbooks?: boolean;
  limit?: number;
}): Promise<{
  biblionumber: number;
  graphScore: number;
  reasons: string[];
}[]> {
  const kwTokens = Array.from(
    new Set(
      params.keywords
        .map((k) => k.toLowerCase().trim())
        .filter((k) => k.length >= 2)
    )
  ).slice(0, 10);

  const prefixes = params.classPrefixes
    .map((p) => p.replace(/[^0-9]/g, ""))
    .filter((p) => p.length >= 2)
    .slice(0, 8);

  const authorTokens = params.author ? normalizeTokens(params.author) : [];

  if (kwTokens.length === 0 && prefixes.length === 0 && authorTokens.length === 0) {
    return [];
  }

  const cypher = `
    CALL {
      WITH $kwTokens AS kws
      UNWIND (CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END) AS kw
      MATCH (b:Book)-[:HAS_SUBJECT]->(s:Subject)
      WHERE s.name_norm CONTAINS kw
      RETURN b, 3.0 AS w, 'Subject: ' + s.name AS reason
      UNION
      WITH $kwTokens AS kws
      UNWIND (CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END) AS kw
      MATCH (b:Book)-[:HAS_SUBJECT]->(s1:Subject)-[:RELATED_TO]-(s2:Subject)
      WHERE s1.name_norm CONTAINS kw
      RETURN b, 1.8 AS w, 'Related Subject: ' + s2.name AS reason
      UNION
      WITH $kwTokens AS kws
      UNWIND (CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END) AS kw
      MATCH (b:Book)-[:IN_DISCIPLINE]->(d:Discipline)
      WHERE d.name_norm CONTAINS kw
      RETURN b, 2.2 AS w, 'Discipline: ' + d.name AS reason
      UNION
      WITH $prefixes AS prefs
      UNWIND (CASE WHEN size(prefs) > 0 THEN prefs ELSE ['__none__'] END) AS pref
      MATCH (b:Book)-[:CLASSIFIED_AS]->(c:Classification)
      WHERE c.prefix3 STARTS WITH pref OR c.prefix2 = pref
      RETURN b, 2.5 AS w, 'Class: ' + c.code AS reason
      UNION
      WITH $authorTokens AS atoks
      MATCH (a:Author)-[:WROTE]->(b:Book)
      WHERE size(atoks) > 0 AND ALL(t IN atoks WHERE a.name_norm CONTAINS t)
      RETURN b, 4.0 AS w, 'Author: ' + a.name AS reason
    }
    WITH b, sum(w) AS rawScore, collect(DISTINCT reason)[0..4] AS reasons
    OPTIONAL MATCH (b)-[:IN_COLLECTION]->(col:Collection)
    WITH b, rawScore, reasons, collect(col.code) AS cols
    WITH b,
         rawScore + (CASE WHEN $preferTextbooks AND 'TB' IN cols THEN 1.5 ELSE 0.0 END) AS totalScore,
         reasons
    RETURN b.biblionumber AS biblionumber, totalScore, reasons
    ORDER BY totalScore DESC
    LIMIT $limit
  `;

  try {
    const rows = await runCypher<{
      biblionumber: number;
      totalScore: number;
      reasons: string[];
    }>(cypher, {
      kwTokens,
      prefixes,
      authorTokens,
      preferTextbooks: Boolean(params.preferTextbooks),
      limit: params.limit ?? 30,
    });

    const maxScore = rows.reduce((m, r) => Math.max(m, Number(r.totalScore ?? 0)), 0.0001);
    return rows.map((r) => ({
      biblionumber: Number(r.biblionumber),
      graphScore: Math.min(1, Math.max(0, Number(r.totalScore) / maxScore)),
      reasons: Array.isArray(r.reasons) ? r.reasons : [],
    }));
  } catch (err) {
    console.error("Neo4j GraphRAG expand failed:", err);
    return [];
  }
}

export async function graphCountAuthorBooks(
  authorQuery?: string | null,
  publisherQuery?: string | null
): Promise<{
  totalBooks: number;
  biblionumbers: number[];
  matchedAuthors: string[];
  matchedPublishers: string[];
  publisherBreakdown: { publisher: string; count: number }[];
  cypherQuery: string;
}> {
  const authorTokens = authorQuery ? normalizeTokens(authorQuery) : [];
  const pubTokens = publisherQuery ? normalizeTokens(publisherQuery) : [];

  let countCypher = "";
  let breakdownCypher = "";
  let sampleCypher = "";

  if (authorTokens.length > 0 && pubTokens.length > 0) {
    countCypher = `
      MATCH (a:Author)-[:WROTE]->(b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
        AND ALL(pt IN $pubTokens WHERE p.name_norm CONTAINS pt)
      RETURN count(DISTINCT b) AS totalBooks
    `;
    breakdownCypher = `
      MATCH (a:Author)-[:WROTE]->(b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
        AND ALL(pt IN $pubTokens WHERE p.name_norm CONTAINS pt)
      RETURN p.name AS publisher, count(DISTINCT b) AS count
      ORDER BY count DESC
      LIMIT 40
    `;
    sampleCypher = `
      MATCH (a:Author)-[:WROTE]->(b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
        AND ALL(pt IN $pubTokens WHERE p.name_norm CONTAINS pt)
      WITH DISTINCT b, collect(DISTINCT a.name) AS authors, collect(DISTINCT p.name) AS pubs
      RETURN b.biblionumber AS biblionumber, authors[0] AS authorName, pubs[0] AS pubName
      ORDER BY b.publicationyear DESC
      LIMIT 40
    `;
  } else if (authorTokens.length > 0) {
    countCypher = `
      MATCH (a:Author)-[:WROTE]->(b:Book)
      WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
      RETURN count(DISTINCT b) AS totalBooks
    `;
    breakdownCypher = `
      MATCH (a:Author)-[:WROTE]->(b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
      RETURN p.name AS publisher, count(DISTINCT b) AS count
      ORDER BY count DESC
      LIMIT 40
    `;
    sampleCypher = `
      MATCH (a:Author)-[:WROTE]->(b:Book)
      WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
      OPTIONAL MATCH (b)-[:PUBLISHED_BY]->(p:Publisher)
      WITH DISTINCT b, collect(DISTINCT a.name) AS authors, collect(DISTINCT p.name) AS pubs
      RETURN b.biblionumber AS biblionumber, authors[0] AS authorName, coalesce(pubs[0], '') AS pubName
      ORDER BY b.publicationyear DESC
      LIMIT 40
    `;
  } else if (pubTokens.length > 0) {
    countCypher = `
      MATCH (b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(pt IN $pubTokens WHERE p.name_norm CONTAINS pt)
      RETURN count(DISTINCT b) AS totalBooks
    `;
    breakdownCypher = `
      MATCH (b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(pt IN $pubTokens WHERE p.name_norm CONTAINS pt)
      RETURN p.name AS publisher, count(DISTINCT b) AS count
      ORDER BY count DESC
      LIMIT 40
    `;
    sampleCypher = `
      MATCH (b:Book)-[:PUBLISHED_BY]->(p:Publisher)
      WHERE ALL(pt IN $pubTokens WHERE p.name_norm CONTAINS pt)
      OPTIONAL MATCH (a:Author)-[:WROTE]->(b)
      WITH DISTINCT b, collect(DISTINCT a.name) AS authors, p.name AS pubName
      RETURN b.biblionumber AS biblionumber, coalesce(authors[0], '') AS authorName, pubName
      ORDER BY b.publicationyear DESC
      LIMIT 40
    `;
  } else {
    return {
      totalBooks: 0,
      biblionumbers: [],
      matchedAuthors: [],
      matchedPublishers: [],
      publisherBreakdown: [],
      cypherQuery: "",
    };
  }

  const [cntRows, brRows, sampleRows] = await Promise.all([
    runCypher<{ totalBooks: number }>(countCypher, { authorTokens, pubTokens }),
    runCypher<{ publisher: string; count: number }>(breakdownCypher, { authorTokens, pubTokens }),
    runCypher<{ biblionumber: number; authorName: string; pubName: string }>(sampleCypher, {
      authorTokens,
      pubTokens,
    }),
  ]);

  const totalBooks = Number(cntRows[0]?.totalBooks ?? 0);
  const biblioSet = new Set<number>();
  const authorsSet = new Set<string>();
  const pubsSet = new Set<string>();

  for (const r of sampleRows) {
    biblioSet.add(Number(r.biblionumber));
    if (r.authorName) authorsSet.add(r.authorName);
    if (r.pubName) pubsSet.add(r.pubName);
  }
  const publisherBreakdown = brRows
    .map((r) => ({ publisher: String(r.publisher), count: Number(r.count) }))
    .filter((p) => p.publisher && p.count > 0);
  for (const p of publisherBreakdown) pubsSet.add(p.publisher);

  return {
    totalBooks,
    biblionumbers: Array.from(biblioSet),
    matchedAuthors: Array.from(authorsSet),
    matchedPublishers: Array.from(pubsSet),
    publisherBreakdown,
    cypherQuery: countCypher.replace(/\s+/g, " ").trim(),
  };
}

export async function getBookNeighborhood(biblionumber: number): Promise<BookNeighborhood | null> {
  const book = await getBookByBiblionumber(biblionumber);
  if (!book) return null;

  try {
    const [metaRows, relatedRows] = await Promise.all([
      runCypher<{
        authors: { name: string; role: string }[];
        publisher: string | null;
        subjects: string[];
        classifications: string[];
        series: string | null;
        branches: string[];
        collections: string[];
      }>(
        `
        MATCH (b:Book {biblionumber: $id})
        OPTIONAL MATCH (a:Author)-[w:WROTE]->(b)
        OPTIONAL MATCH (b)-[:PUBLISHED_BY]->(p:Publisher)
        OPTIONAL MATCH (b)-[:HAS_SUBJECT]->(s:Subject)
        OPTIONAL MATCH (b)-[:CLASSIFIED_AS]->(c:Classification)
        OPTIONAL MATCH (b)-[:IN_SERIES]->(sr:Series)
        OPTIONAL MATCH (b)-[:HELD_AT]->(br:Branch)
        OPTIONAL MATCH (b)-[:IN_COLLECTION]->(col:Collection)
        RETURN collect(DISTINCT {name: a.name, role: w.role}) AS authors,
               head(collect(DISTINCT p.name)) AS publisher,
               collect(DISTINCT s.name) AS subjects,
               collect(DISTINCT c.code) AS classifications,
               head(collect(DISTINCT sr.name)) AS series,
               collect(DISTINCT br.code) AS branches,
               collect(DISTINCT col.code) AS collections
        `,
        { id: biblionumber }
      ),
      runCypher<{
        biblionumber: number;
        title: string;
        author: string;
        publicationyear: number;
        call_numbers: string;
        available_holdings_count: number;
        sharedReasons: string[];
      }>(
        `
        MATCH (b:Book {biblionumber: $id})
        CALL {
          WITH b
          MATCH (b)-[:HAS_SUBJECT]->(s:Subject)<-[:HAS_SUBJECT]-(other:Book)
          WHERE other.biblionumber <> b.biblionumber
          RETURN other, 'Subject: ' + s.name AS reason, 2 AS weight
          UNION
          WITH b
          MATCH (b)<-[:WROTE]-(a:Author)-[:WROTE]->(other:Book)
          WHERE other.biblionumber <> b.biblionumber
          RETURN other, 'Author: ' + a.name AS reason, 3 AS weight
          UNION
          WITH b
          MATCH (b)-[:IN_SERIES]->(sr:Series)<-[:IN_SERIES]-(other:Book)
          WHERE other.biblionumber <> b.biblionumber
          RETURN other, 'Series: ' + sr.name AS reason, 3 AS weight
        }
        WITH other, sum(weight) AS score, collect(DISTINCT reason)[0..3] AS sharedReasons
        RETURN other.biblionumber AS biblionumber,
               other.title AS title,
               coalesce(other.all_authors, '') AS author,
               coalesce(other.publicationyear, 0) AS publicationyear,
               coalesce(other.call_numbers, '') AS call_numbers,
               coalesce(other.available_holdings_count, 0) AS available_holdings_count,
               sharedReasons
        ORDER BY score DESC, other.available_holdings_count DESC
        LIMIT 6
        `,
        { id: biblionumber }
      ),
    ]);

    const meta = metaRows[0];
    return {
      book,
      authors: (meta?.authors ?? []).filter((a) => a && a.name),
      publisher: meta?.publisher ?? (book.publishercode || null),
      subjects: (meta?.subjects ?? []).filter(Boolean),
      classifications: (meta?.classifications ?? []).filter(Boolean),
      series: meta?.series ?? (book.seriestitle || null),
      branches: (meta?.branches ?? []).filter(Boolean),
      collections: (meta?.collections ?? []).filter(Boolean),
      relatedBooks: relatedRows.map((r) => ({
        biblionumber: Number(r.biblionumber),
        title: String(r.title),
        author: String(r.author),
        publicationyear: Number(r.publicationyear ?? 0),
        call_numbers: String(r.call_numbers ?? ""),
        available_holdings_count: Number(r.available_holdings_count ?? 0),
        sharedReasons: Array.isArray(r.sharedReasons) ? r.sharedReasons : [],
      })),
    };
  } catch (err) {
    console.error("Neo4j neighborhood fallback:", err);
    return {
      book,
      authors: book.all_authors
        .split("|")
        .map((n) => n.trim())
        .filter(Boolean)
        .map((name, idx) => ({ name, role: idx === 0 ? "primary" : "coauthor" })),
      publisher: book.publishercode || null,
      subjects: book.subjects.split("|").map((s) => s.trim()).filter(Boolean),
      classifications: [book.cn_class, book.ddc_classification].filter(Boolean),
      series: book.seriestitle || null,
      branches: book.home_branches.split("|").map((s) => s.trim()).filter(Boolean),
      collections: book.collection_codes.split("|").map((s) => s.trim()).filter(Boolean),
      relatedBooks: [],
    };
  }
}
