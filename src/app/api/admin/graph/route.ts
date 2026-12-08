import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/admin-auth";
import { runCypher } from "@/lib/neo4j";
import { checkRateLimit, rateLimitResponse } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RawEdgeRow {
  srcId: string;
  srcLabel: string;
  srcName: string;
  srcBiblio: number | null;
  relType: string;
  dstId: string;
  dstLabel: string;
  dstName: string;
  dstBiblio: number | null;
}

const PRESETS: Record<string, { title: string; displayCypher: string; sqlCypher: string }> = {
  held_at: {
    title: "Library Branch Holdings (HELD_AT)",
    displayCypher: "MATCH p=()-[:HELD_AT]->() RETURN p LIMIT 25",
    sqlCypher: `
      MATCH (s:Book)-[r:HELD_AT]->(t:Branch)
      RETURN elementId(s) AS srcId, 'Book' AS srcLabel, s.title AS srcName, s.biblionumber AS srcBiblio,
             type(r) AS relType, elementId(t) AS dstId, 'Branch' AS dstLabel, t.code AS dstName, null AS dstBiblio
      LIMIT 28
    `,
  },
  in_discipline: {
    title: "Books Linked to Academic Disciplines (IN_DISCIPLINE)",
    displayCypher: "MATCH p=(:Book)-[:IN_DISCIPLINE]->(:Discipline) RETURN p LIMIT 30",
    sqlCypher: `
      MATCH (s:Book)-[r:IN_DISCIPLINE]->(t:Discipline)
      RETURN elementId(s) AS srcId, 'Book' AS srcLabel, s.title AS srcName, s.biblionumber AS srcBiblio,
             type(r) AS relType, elementId(t) AS dstId, 'Discipline' AS dstLabel, t.name AS dstName, null AS dstBiblio
      LIMIT 30
    `,
  },
  similar_to: {
    title: "Semantic Vector Book Links (SIMILAR_TO)",
    displayCypher: "MATCH p=(:Book)-[:SIMILAR_TO]->(:Book) RETURN p LIMIT 25",
    sqlCypher: `
      MATCH (s:Book)-[r:SIMILAR_TO]->(t:Book)
      RETURN elementId(s) AS srcId, 'Book' AS srcLabel, s.title AS srcName, s.biblionumber AS srcBiblio,
             type(r) AS relType, elementId(t) AS dstId, 'Book' AS dstLabel, t.title AS dstName, t.biblionumber AS dstBiblio
      ORDER BY r.score DESC
      LIMIT 25
    `,
  },
  related_to: {
    title: "Co-Occurring Subject Graph (RELATED_TO)",
    displayCypher: "MATCH p=(:Subject)-[:RELATED_TO]-(:Subject) RETURN p LIMIT 28",
    sqlCypher: `
      MATCH (s:Subject)-[r:RELATED_TO]->(t:Subject)
      RETURN elementId(s) AS srcId, 'Subject' AS srcLabel, s.name AS srcName, null AS srcBiblio,
             type(r) AS relType, elementId(t) AS dstId, 'Subject' AS dstLabel, t.name AS dstName, null AS dstBiblio
      ORDER BY r.weight DESC
      LIMIT 28
    `,
  },
  wrote: {
    title: "Author Authorship & Collaborations (WROTE / COLLABORATED_WITH)",
    displayCypher: "MATCH p=(:Author)-[:WROTE]->(:Book) RETURN p LIMIT 28",
    sqlCypher: `
      MATCH (s:Author)-[r:WROTE]->(t:Book)
      RETURN elementId(s) AS srcId, 'Author' AS srcLabel, s.name AS srcName, null AS srcBiblio,
             type(r) AS relType, elementId(t) AS dstId, 'Book' AS dstLabel, t.title AS dstName, t.biblionumber AS dstBiblio
      LIMIT 28
    `,
  },
};

function buildGraphBundle(rows: RawEdgeRow[]) {
  const nodeMap = new Map<
    string,
    { id: string; label: string; caption: string; biblionumber?: number | null }
  >();
  const edges: { id: string; source: string; target: string; type: string }[] = [];

  rows.forEach((r, idx) => {
    const sId = String(r.srcId);
    const dId = String(r.dstId);
    if (!nodeMap.has(sId)) {
      nodeMap.set(sId, {
        id: sId,
        label: String(r.srcLabel || "Node"),
        caption: String(r.srcName || sId),
        biblionumber: r.srcBiblio ?? null,
      });
    }
    if (!nodeMap.has(dId)) {
      nodeMap.set(dId, {
        id: dId,
        label: String(r.dstLabel || "Node"),
        caption: String(r.dstName || dId),
        biblionumber: r.dstBiblio ?? null,
      });
    }
    edges.push({
      id: `${sId}-${r.relType}-${dId}-${idx}`,
      source: sId,
      target: dId,
      type: String(r.relType),
    });
  });

  return { nodes: Array.from(nodeMap.values()), edges };
}

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_graph", 45, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const q = (req.nextUrl.searchParams.get("q") || "").trim().toLowerCase();
  const biblio = Number(req.nextUrl.searchParams.get("biblionumber") || 0);
  const presetKey = (req.nextUrl.searchParams.get("preset") || "held_at").trim().toLowerCase();

  try {
    if (biblio > 0) {
      const rows = await runCypher<RawEdgeRow>(
        `
        MATCH (s:Book {biblionumber: $biblio})-[r]-(t)
        RETURN elementId(s) AS srcId, 'Book' AS srcLabel, s.title AS srcName, s.biblionumber AS srcBiblio,
               type(r) AS relType, elementId(t) AS dstId, labels(t)[0] AS dstLabel,
               coalesce(t.title, t.name, t.code, t.id, toString(t.biblionumber)) AS dstName,
               t.biblionumber AS dstBiblio
        LIMIT 45
        `,
        { biblio }
      );
      return NextResponse.json({
        mode: "book_subgraph",
        biblionumber: biblio,
        displayCypher: `MATCH p=(:Book {biblionumber: ${biblio}})-[]-() RETURN p LIMIT 45`,
        graph: buildGraphBundle(rows),
        edges: rows.map((r) => ({
          sourceLabel: r.srcLabel,
          sourceName: r.srcName,
          relType: r.relType,
          targetLabel: r.dstLabel,
          targetName: r.dstName,
          targetBiblio: r.dstBiblio,
        })),
      });
    }

    if (q) {
      const [books, rawEdges] = await Promise.all([
        runCypher<{ biblionumber: number; title: string; authors: string[] }>(
          `
          MATCH (b:Book)
          WHERE toLower(b.title) CONTAINS $q OR toLower(coalesce(b.subjects_raw, '')) CONTAINS $q
          OPTIONAL MATCH (a:Author)-[:WROTE]->(b)
          RETURN b.biblionumber AS biblionumber, b.title AS title, collect(a.name)[0..3] AS authors
          LIMIT 15
          `,
          { q }
        ),
        runCypher<RawEdgeRow>(
          `
          CALL {
            MATCH (s:Book)-[r:HAS_SUBJECT]->(t:Subject)
            WHERE toLower(s.title) CONTAINS $q OR t.name_norm CONTAINS $q
            RETURN elementId(s) AS srcId, 'Book' AS srcLabel, s.title AS srcName, s.biblionumber AS srcBiblio,
                   type(r) AS relType, elementId(t) AS dstId, 'Subject' AS dstLabel, t.name AS dstName, null AS dstBiblio
            LIMIT 20
            UNION
            MATCH (s:Author)-[r:WROTE]->(t:Book)
            WHERE s.name_norm CONTAINS $q OR toLower(t.title) CONTAINS $q
            RETURN elementId(s) AS srcId, 'Author' AS srcLabel, s.name AS srcName, null AS srcBiblio,
                   type(r) AS relType, elementId(t) AS dstId, 'Book' AS dstLabel, t.title AS dstName, t.biblionumber AS dstBiblio
            LIMIT 20
            UNION
            MATCH (s:Book)-[r:IN_DISCIPLINE]->(t:Discipline)
            WHERE toLower(s.title) CONTAINS $q OR t.name_norm CONTAINS $q
            RETURN elementId(s) AS srcId, 'Book' AS srcLabel, s.title AS srcName, s.biblionumber AS srcBiblio,
                   type(r) AS relType, elementId(t) AS dstId, 'Discipline' AS dstLabel, t.name AS dstName, null AS dstBiblio
            LIMIT 15
          }
          RETURN srcId, srcLabel, srcName, srcBiblio, relType, dstId, dstLabel, dstName, dstBiblio
          LIMIT 45
          `,
          { q }
        ),
      ]);
      return NextResponse.json({
        mode: "search",
        query: q,
        displayCypher: `MATCH (n)-[r]-(m) WHERE toLower(coalesce(n.title, n.name)) CONTAINS '${q}' RETURN p LIMIT 45`,
        books,
        graph: buildGraphBundle(rawEdges),
        edges: rawEdges.map((r) => ({
          sourceLabel: r.srcLabel,
          sourceName: r.srcName,
          relType: r.relType,
          targetLabel: r.dstLabel,
          targetName: r.dstName,
          targetBiblio: r.dstBiblio,
        })),
      });
    }

    const preset = PRESETS[presetKey] ?? PRESETS.held_at;
    const [presetEdges, disciplines, relatedSubjects, similarBooks, labelCounts, relCounts] =
      await Promise.all([
        runCypher<RawEdgeRow>(preset.sqlCypher),
        runCypher<{ name: string; books: number }>(
          "MATCH (b:Book)-[:IN_DISCIPLINE]->(d:Discipline) RETURN d.name AS name, count(b) AS books ORDER BY books DESC LIMIT 20"
        ),
        runCypher<{ from: string; to: string; weight: number }>(
          "MATCH (s1:Subject)-[r:RELATED_TO]-(s2:Subject) WHERE id(s1) < id(s2) RETURN s1.name AS from, s2.name AS to, coalesce(r.weight, 1) AS weight ORDER BY weight DESC LIMIT 20"
        ),
        runCypher<{ fromTitle: string; fromId: number; toTitle: string; toId: number; score: number }>(
          "MATCH (b1:Book)-[r:SIMILAR_TO]->(b2:Book) RETURN b1.title AS fromTitle, b1.biblionumber AS fromId, b2.title AS toTitle, b2.biblionumber AS toId, coalesce(r.score, 0) AS score ORDER BY score DESC LIMIT 15"
        ),
        runCypher<{ label: string; count: number }>(
          "MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS count ORDER BY count DESC"
        ),
        runCypher<{ type: string; count: number }>(
          "MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS count ORDER BY count DESC"
        ),
      ]);

    return NextResponse.json({
      mode: "overview",
      preset: presetKey,
      presetTitle: preset.title,
      displayCypher: preset.displayCypher,
      graph: buildGraphBundle(presetEdges),
      labelCounts,
      relCounts,
      disciplines,
      relatedSubjects,
      similarBooks,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Neo4j query failed" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(req, "admin_graph_cypher", 20, 60);
  if (!rl.allowed) return rateLimitResponse(rl);

  const session = await requireAdminApiSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only administrators can run custom Cypher queries" }, { status: 403 });
  }

  const body = (await req.json()) as { cypher?: string };
  const cypher = (body.cypher || "").trim();
  if (!cypher) {
    return NextResponse.json({ error: "Cypher statement is required" }, { status: 400 });
  }

  const forbidden =
    /(;|\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD\s+CSV|FOREACH|PERIODIC\s+COMMIT|CALL\s+db\.|CALL\s+dbms\.|CALL\s+apoc\.)\b|CALL\s*\{)/i;
  if (forbidden.test(cypher)) {
    return NextResponse.json(
      { error: "Read-only Cypher explorer only allows single-statement MATCH/OPTIONAL MATCH/RETURN queries." },
      { status: 400 }
    );
  }

  try {
    const safeStatement = /\bLIMIT\b/i.test(cypher) ? cypher : `${cypher} LIMIT 50`;
    const rows = await runCypher(safeStatement);
    return NextResponse.json({ rows, count: rows.length });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Cypher execution failed" },
      { status: 400 }
    );
  }
}
