import { analyzeMultilingualQuery } from "./multilingual";
import type { AggregationResult, QueryPlan, ScoredBook } from "./types";

function getGeminiConfig() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.gemini_api_key;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY in environment");
  }
  return {
    apiKey,
    chatModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    embedModel: process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001",
    embedDim: Number(process.env.GEMINI_EMBED_DIM || "768"),
  };
}

let embedRateLimitedUntil = 0;

export async function embedQuery(text: string): Promise<{
  values: number[] | null;
  rateLimited: boolean;
}> {
  if (Date.now() < embedRateLimitedUntil) {
    return { values: null, rateLimited: true };
  }

  const { apiKey, embedModel, embedDim } = getGeminiConfig();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${embedModel}:embedContent?key=${apiKey}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: `models/${embedModel}`,
      content: { parts: [{ text: text.slice(0, 4000) }] },
      taskType: "RETRIEVAL_QUERY",
      outputDimensionality: embedDim,
    }),
    cache: "no-store",
  });

  if (res.status === 429) {
    embedRateLimitedUntil = Date.now() + 5 * 60 * 1000;
    return { values: null, rateLimited: true };
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini embedContent failed (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { embedding?: { values?: number[] } };
  const values = data.embedding?.values;
  if (!values || values.length === 0) {
    return { values: null, rateLimited: false };
  }
  return { values, rateLimited: false };
}

export async function planLibraryQuery(userQuery: string): Promise<QueryPlan> {
  const { apiKey, chatModel } = getGeminiConfig();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${chatModel}:generateContent?key=${apiKey}`;

  const systemPrompt = `You are a Library Knowledge Graph & OPAC Query Planner + Query Enhancer for a university engineering/science library (Koha metadata with UDC/DDC classifications like 004/681.3 for Computer Science, 519 for Math/Optimization, 530 for Physics, 621 for Electrical/Mechanical).
Given a user's query, return ONLY valid JSON matching this schema:
{
  "intent": "count_aggregate" | "access_point" | "semantic_rag",
  "author": string | null,
  "publisher": string | null,
  "didYouMean": string | null,
  "enhancedQuery": string | null,
  "enhancementReason": string | null,
  "topicKeywords": string[],
  "subjectPhrases": string[],
  "classPrefixes": string[],
  "preferTextbooks": boolean,
  "semanticQuery": string,
  "bm25Terms": string[]
}

Rules:
- Use "count_aggregate" when the user asks "how many books", "count", "how many publications", "list all books by <author>", "books published by <publisher>", or asks about books by an author and/or publisher. Extract clean "author" (or null if only asking about publisher) and "publisher" (or null if only asking about author).
- Use "access_point" when the query is primarily an ISBN, barcode, biblionumber, or exact call number.
- Use "semantic_rag" for topical requests, recommendations, and course/student queries (e.g. "I want books on python", "computer science for BTech student").
- Set "didYouMean" ONLY if the user query contains a spelling typo (e.g. "pyhton" -> "python", "compter scince" -> "computer science", "kip thron" -> "Kip Thorne"). If spelled cleanly, set "didYouMean": null.
- Set "enhancedQuery" and "enhancementReason" when the query is vague, abbreviated, incomplete, or inconsistent (e.g., "cs btech" -> enhancedQuery: "computer science algorithms data structures programming for BTech", enhancementReason: "Expanded 'cs btech' into core Computer Science & undergraduate textbook concepts"; "algo" -> enhancedQuery: "algorithms and data structures", "ml" -> "machine learning and neural networks", "py" -> "Python programming and scientific computing"). If the query is already clear and specific (like an ISBN or a complete clear question), set both to null.
- For BTech/undergraduate/student/course queries: set preferTextbooks=true, and expand topicKeywords & subjectPhrases to concrete academic subjects (e.g., for Computer Science -> ["computer science", "algorithms", "data structures", "programming", "software engineering", "operating systems", "database", "python", "discrete mathematics"]) and include UDC/DDC prefixes like ["004", "005", "681", "519"].
- Keep bm25Terms concise and high-signal (using corrected/expanded terms if the query was vague or misspelled).`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: `${systemPrompt}\n\nUser query: "${userQuery}"` }],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error(`Gemini plan error ${res.status}`);
    }

    const data = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const parsed = JSON.parse(rawText) as Partial<QueryPlan>;

    return {
      intent:
        parsed.intent === "count_aggregate" ||
        parsed.intent === "access_point" ||
        parsed.intent === "semantic_rag"
          ? parsed.intent
          : "semantic_rag",
      author: parsed.author || null,
      publisher: parsed.publisher || null,
      didYouMean:
        parsed.didYouMean &&
        parsed.didYouMean.trim().toLowerCase() !== userQuery.trim().toLowerCase()
          ? parsed.didYouMean.trim()
          : null,
      enhancedQuery:
        parsed.enhancedQuery &&
        parsed.enhancedQuery.trim().toLowerCase() !== userQuery.trim().toLowerCase()
          ? parsed.enhancedQuery.trim()
          : null,
      enhancementReason: parsed.enhancementReason?.trim() || null,
      topicKeywords: Array.isArray(parsed.topicKeywords) ? parsed.topicKeywords : [userQuery],
      subjectPhrases: Array.isArray(parsed.subjectPhrases) ? parsed.subjectPhrases : [],
      classPrefixes: Array.isArray(parsed.classPrefixes) ? parsed.classPrefixes : [],
      preferTextbooks: Boolean(parsed.preferTextbooks),
      semanticQuery: parsed.semanticQuery || userQuery,
      bm25Terms:
        Array.isArray(parsed.bm25Terms) && parsed.bm25Terms.length > 0
          ? parsed.bm25Terms
          : userQuery.split(/\s+/),
    };
  } catch (err) {
    console.error("Query planner fallback:", err);
    return fallbackPlanQuery(userQuery);
  }
}

function fallbackPlanQuery(userQuery: string): QueryPlan {
  const lower = userQuery.toLowerCase();
  const ml = analyzeMultilingualQuery(userQuery);
  const isCount =
    /how many|count|total books|publications of|books of author|books by|published by|books from publisher|kitni|kitne|kitna/.test(lower);
  const isIdentifier = /^\s*(\d{4,13}x?|\d{2,3}\.\d+.*)\s*$/i.test(userQuery);
  const preferTextbooks = /btech|b\.tech|undergraduate|student|course|textbook|beginner/.test(lower);

  let author: string | null = null;
  let publisher: string | null = null;

  const cleaned = userQuery.replace(/[?!.]+$/g, "").trim();
  const pubOnlyMatch = cleaned.match(
    /(?:published\s+by|publisher(?:\s+name)?|books\s+from|publications\s+from)\s+([A-Za-z0-9][A-Za-z0-9.\s&-]{1,60})$/i
  );
  if (pubOnlyMatch) {
    publisher = pubOnlyMatch[1].trim();
  } else {
    const authorInPubMatch = cleaned.match(
      /(?:publications?\s+of|books?\s+(?:their\s+)?(?:of\s+author|(?:authored|written)\s+by|by(?:\s+author)?|of))\s+(.+?)\s+(?:in|by|from|published\s+by)\s+([A-Za-z0-9\s.&-]+)$/i
    );
    if (authorInPubMatch) {
      author = authorInPubMatch[1].trim();
      publisher = authorInPubMatch[2].trim();
    } else {
      const authorOnlyMatch = cleaned.match(
        /(?:publications?\s+of|books?\s+(?:their\s+)?(?:of\s+author|(?:authored|written)\s+by|by(?:\s+author)?|of)|(?:authored|written)\s+by|author)\s+([A-Za-z][A-Za-z.\s-]{1,60})$/i
      );
      if (authorOnlyMatch) {
        author = authorOnlyMatch[1].trim();
      }
    }
  }

  return {
    intent: isCount ? "count_aggregate" : isIdentifier ? "access_point" : "semantic_rag",
    author,
    publisher,
    didYouMean: null,
    enhancedQuery: ml.enhancedQuery,
    enhancementReason: ml.enhancementReason,
    topicKeywords: ml.bm25Terms.length > 0 ? ml.bm25Terms : ml.coreTokens,
    subjectPhrases: ml.conceptHints,
    classPrefixes:
      ml.semanticQuery.includes("computer") || ml.semanticQuery.includes("python")
        ? ["004", "005", "681", "519"]
        : [],
    preferTextbooks,
    semanticQuery: ml.semanticQuery,
    bm25Terms: ml.bm25Terms.length > 0 ? ml.bm25Terms : ml.coreTokens,
  };
}

export async function synthesizeLibraryAnswer(params: {
  userQuery: string;
  plan: QueryPlan;
  books: ScoredBook[];
  aggregation: AggregationResult | null;
}): Promise<string> {
  const { apiKey, chatModel } = getGeminiConfig();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${chatModel}:generateContent?key=${apiKey}`;

  let contextBlock = "";

  if (params.aggregation) {
    const agg = params.aggregation;
    const bookLines = agg.books.slice(0, 25).map(
      (b, i) =>
        `${i + 1}. "${b.title}"${b.subtitle ? ` (${b.subtitle})` : ""} | Author(s): ${b.all_authors || "N/A"} | Publisher: ${b.publishercode || "N/A"} (${b.publicationyear || "N/A"}) | Call#: ${b.call_numbers || "N/A"} | Branch: ${b.home_branches || "N/A"} | Available: ${b.available_holdings_count}/${b.holdings_count}`
    );
    contextBlock = `EXACT CATALOG & GRAPH AGGREGATION RESULT:
- Author filter: ${agg.authorQuery ?? "Any"} (Matched authors: ${agg.matchedAuthors.slice(0, 10).join("; ") || "Any"})
- Publisher filter: ${agg.publisherQuery ?? "Any"} (Matched publishers: ${agg.matchedPublishers.slice(0, 15).join("; ") || "None"})
- Total distinct matching books: ${agg.totalBooks}
- Total physical copies: ${agg.totalCopies} (Currently available: ${agg.availableCopies})
- Breakdown by publisher: ${agg.publisherBreakdown.map((p) => `${p.publisher}: ${p.count}`).join(", ") || "None"}
- Sample matching titles (top ${bookLines.length}):\n${bookLines.join("\n") || "No matching records found in the indexed catalog."}`;
  } else {
    const topBooks = params.books.slice(0, 10).map((b, i) => {
      return `${i + 1}. [biblio:${b.biblionumber}] "${b.title}"${b.subtitle ? `: ${b.subtitle}` : ""}
   - Authors: ${b.all_authors || "N/A"} | Publisher: ${b.publishercode || "N/A"} (${b.publicationyear || "N/A"}) | Edition: ${b.editionstatement || "N/A"}
   - Subjects: ${b.subjects || "N/A"} | Call#: ${b.call_numbers || "N/A"} | Branch: ${b.home_branches || "N/A"} | Collection: ${b.collection_codes || "N/A"}
   - Availability: ${b.available_holdings_count}/${b.holdings_count} copies available (Checkouts: ${b.total_checkouts})
   - Retrieval signals: BM25F=${b.scores.bm25f.toFixed(2)}, Vector=${b.scores.vector.toFixed(2)}, GraphRAG=${b.scores.graph.toFixed(2)} (${b.matchReasons.join("; ") || "Semantic/Lexical match"})
   - Abstract snippet: ${b.abstract ? b.abstract.slice(0, 260) : "N/A"}`;
    });
    contextBlock = `HYBRID RETRIEVAL RESULTS (BM25F + Dense Vector + Neo4j GraphRAG):\n${
      topBooks.join("\n\n") || "No matching books were retrieved."
    }`;
  }

  const prompt = `You are an intelligent University Library GraphRAG Assistant.
Answer the user's question concisely, clearly, and visually using ONLY the verified catalog data below.
Rules:
1. Never invent books, counts, authors, ISBNs, or call numbers not present in the context.
2. Never use em dashes in your response; use colons or commas instead.
3. Structure the response cleanly with short markdown headings:
   - Start with a crisp 1-2 sentence overview (under ### Overview).
   - For counting/bibliometric queries, add ### Breakdown by Publisher with concise "- Publisher: count" lines, followed by ### Sample Matching Volumes.
   - For book discovery / reading recommendations (or Hindi/Hinglish queries, respond naturally in friendly clear English or bilingual match note), add ### Recommended Volumes with 4-6 numbered items formatted strictly like this:
1. **Exact Book Title**
   - Author: Author Name
   - Publisher: Publisher (Year)
   - Call Number: Call#
   - Branch: Branch Name
   - Availability: X/Y copies available
   - Why it fits: Brief 1-sentence reason tailored to the query (e.g. foundational textbook vs advanced reference).
4. Keep formatting clean without horizontal rule lines (no "---") or raw pipe concatenation.
5. If no matching records are found in the currently indexed subset, state that clearly.

User Query: "${params.userQuery}"

${contextBlock}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2 },
    }),
    cache: "no-store",
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini synthesis failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const rawAnswer =
    data.candidates?.[0]?.content?.parts?.[0]?.text ??
    "Unable to generate a summary for the retrieved records.";
  return rawAnswer.replace(/\u2014/g, " - ");
}
