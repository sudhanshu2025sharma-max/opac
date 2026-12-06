# Study Notes 04: Knowledge Graph Architecture & Neo4j GraphRAG

> **Study Goal**: Understand **why a Graph Database (`Neo4j AuraDB`) complements SQL & Vector Search**, inspect every single node label (`46,333` nodes) and relationship (`146,381` edges) in our live Knowledge Graph, learn how to read and write every Cypher query in [neo4j.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/neo4j.ts) and [enrich_graph_and_index.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/enrich_graph_and_index.py), and understand how keepalive crons protect AuraDB Free.

---

## 1. Relational Tables vs. Knowledge Graphs (Why Index-Free Adjacency Matters)

Suppose a student clicks book **`168016`** (`Rabindranath ke natak`) and wants:
- Every author + role, publisher, series, classifications, subjects, branches, and collections, **AND**
- Top 6 similar books sharing the same authors, same series, or multiple overlapping subjects, **AND**
- Semantic neighbors whose `768d` embedding cosine similarity is `>= 0.82`.

In SQL (`Turso`), expressing multi-hop *"books written by co-authors of authors of books that share two related subjects"* requires multiple `JOIN` scans across B-tree indexes (`O(log N)` per join).
In **Neo4j**, every created relationship `(A)-[:REL]->(B)` stores a **direct physical memory/disk pointer** between node `A` and node `B` (**index-free adjacency**). Following an edge is `O(1)` regardless of whether the graph has `10,000` books or `300,000` books!

---

## 2. Our Complete Live Ontology (`46,333` Nodes, `146,381` Relationships)

```mermaid
flowchart LR
  Author["Author (10,293)"] -->|"WROTE {role} (14,174)"| Book["Book (10,000)"]
  Author <-->|"COLLABORATED_WITH {books} (5,542)"| Author
  Book <-->|"SIMILAR_TO {score>=0.82} (8,292)"| Book
  Book -->|"PUBLISHED_BY (9,999)"| Publisher["Publisher (1,129)"]
  Book -->|"HAS_SUBJECT (32,497)"| Subject["Subject (18,496)"]
  Subject <-->|"RELATED_TO {weight>=3} (534)"| Subject
  Book -->|"CLASSIFIED_AS (10,000)"| Classification["Classification (4,292)"]
  Book -->|"IN_SERIES {volume} (3,652)"| Series["Series (2,098)"]
  Book -->|"HELD_AT (10,709)"| Branch["Branch (9)"]
  Book -->|"IN_COLLECTION (4,034)"| Collection["Collection (5)"]
  Book -->|"IN_DISCIPLINE (12,655)"| Discipline["Discipline (10)"]
  Subject -->|"PART_OF (28,112)"| Discipline
  Classification -->|"BELONGS_TO (6,181)"| Discipline
```

### Detailed Node Reference (`46,333` Total Live Nodes)
| Node Label | Live Count | Constraint (`UNIQUE`) | Key Properties | Why It Exists |
| :--- | :---: | :--- | :--- | :--- |
| **`:Book`** | `10,000` | `biblionumber` | `title`, `subtitle`, `isbn`, `publicationyear`, `call_numbers`, `ddc_class`, `cn_class`, `holdings_count`, `available_holdings_count`, `total_checkouts`, `all_authors`, `publishercode`, `disciplines` | Central hub anchoring bibliographic facts & holdings |
| **`:Author`** | `10,293` | `name_key` | `name`, `name_key`, `name_norm` (`"first last \| last first"`) | Enables exact `count(DISTINCT b)`, author queries, & co-author networks |
| **`:Subject`** | `18,496` | `name_norm` | `name`, `name_norm` | Librarian-assigned MARC `650$a` topic graph |
| **`:Classification`** | `4,292` | `code` | `code`, `prefix2`, `prefix3` (`class_p3_idx`) | Enables hierarchical subject-area lookup (e.g. `004`/`005`/`681`/`519`) |
| **`:Series`** | `2,098` | `name_norm` | `name`, `name_norm` | Connects textbook & monograph series volumes |
| **`:Publisher`** | `1,129` | `name_norm` | `name`, `name_norm` | Powers publisher-level aggregation & imprint rollups |
| **`:Discipline`** | `10` | `name_norm` | `name` (10 university academic buckets) | High-level thematic bridge linking Subjects + Classifications + Books |
| **`:Branch`** | `9` | `code` | `code` (e.g. `IITD`, `BEB`) | Campus shelf location hub |
| **`:Collection`** | `5` | `code` | `code` (e.g. `TB`, `GEN`, `REF`) | Identifies Textbook Bank (`TB`) for student prioritization |
| **`:SystemKeepalive`** | `1` | `id` | `lastPing`, `source` | Prevents AuraDB Free 72-hour auto-pause |

---

## 3. How the Graph Is Built in Two Stages (Ingestion + Enrichment)

### Stage 1: Structural Graph Loading ([ingest.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/ingest.py))
`ingest_neo4j()` sends `150` books per Cypher HTTP call using `UNWIND $rows AS row` + `MERGE`:
- Why `MERGE` instead of `CREATE`? Because 500 books by `"Springer"` must all point to **one shared `(:Publisher {name_norm: 'springer'})` node**, not create 500 duplicate Springer nodes! Unique constraints on `name_key` / `name_norm` / `code` also make `MERGE` fast (`O(1)` index lookup).
- Edges created in Stage 1: `WROTE` (`14,174`), `PUBLISHED_BY` (`9,999`), `HAS_SUBJECT` (`32,497`), `CLASSIFIED_AS` (`10,000`), `IN_SERIES` (`3,652`), `HELD_AT` (`10,709`), `IN_COLLECTION` (`4,034`).

### Stage 2: Semantic & Co-Occurrence Mining ([enrich_graph_and_index.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/enrich_graph_and_index.py))
Once the base graph exists, `enrich_graph_and_index.py` adds **3 kinds of inferred intelligence** that were NOT explicit in individual CSV cells:

1. **10-Discipline Academic Taxonomy (`classify_disciplines`, `IN_DISCIPLINE`, `PART_OF`, `BELONGS_TO`)**:
   - Combines UDC/DDC number prefixes (`^(004|005|006|681\.3)` -> Computer Science & IT, `^51[0-9]` -> Mathematics, `^53[0-9]` -> Physics, `^621\.3` -> Electrical/ECE, `^62[0-9]` -> Mechanical/Civil, `^54[0-9]|66[0-9]` -> Chemistry, `^57[0-9]|61[0-9]` -> Biotech, `^33[0-9]|65[0-9]` -> Management/Economics) with domain keywords across titles/subjects/abstracts.
   - Connects Books (`12,655`), Classifications (`6,181`), and Subjects (`28,112`) into the `10` `:Discipline` hubs!
2. **Vector-Mined Book Similarity (`SIMILAR_TO`, `8,292` edges)**:
   - Multiplies `(10000, 768)` embeddings in blocks of `1,000` (`block = emb_matrix[start:end] @ emb_T`).
   - Uses `np.argpartition` (`O(N)` instead of full `O(N log N)` sort) to extract the top `3` most similar books (`score >= 0.82`), creating `(:Book)-[:SIMILAR_TO {score}]->(:Book)` edges directly inside Neo4j!
3. **Co-Occurrence & Collaboration Mining (`RELATED_TO`, `COLLABORATED_WITH`)**:
   - `RELATED_TO` (`534` edges): Pairs of subjects co-occurring together on at least `3` books (`top 1,500`). Allows `"Machine learning"` searches to discover `"Pattern recognition"` books automatically!
   - `COLLABORATED_WITH` (`5,542` edges): Pairs of authors sharing authorship on the same book.

---

## 4. Study Guide to Every Live Cypher Query in Our Codebase

### Query A: 5-Branch Multi-Hop Search (`graphRagExpand` in [neo4j.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/neo4j.ts) & [server.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/python_engine/server.py))

Let's read each line of the Cypher query so you know **why every clause is there**:

```cypher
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
WITH b, rawScore + (CASE WHEN $preferTextbooks AND 'TB' IN cols THEN 1.5 ELSE 0.0 END) AS totalScore, reasons
RETURN b.biblionumber AS biblionumber, totalScore, reasons
ORDER BY totalScore DESC
LIMIT $limit
```

**Why each detail matters**:
- **`CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END`**: In Cypher, `UNWIND []` produces **0 rows**: which could short-circuit that branch. Supplying a dummy `'__none__'` lets `UNION` evaluate cleanly even if `prefixes` or `authorTokens` is empty.
- **Additive Evidence (`sum(w)`)**: A textbook matching **Subject (`3.0`) + Discipline (`2.2`) + Classification `005` (`2.5`) + `'TB' IN cols` (`+1.5`)** scores `9.2`, automatically outranking a peripheral tangential hit (`1.8`)!
- **Explainable `reasons` (`[0..4]`)**: Returns human-readable tags (`Subject: Python`, `Class: 681.3.06P`) shown directly inside `BookCard` `"Match details"`.

### Query B: Book Detail Neighborhood (`getBookNeighborhood` in `neo4j.ts`)
Used when opening `/books/[biblionumber]` or the Quick View modal:
- Collects all metadata relationships via `OPTIONAL MATCH` in one round trip.
- Runs a 3-way `CALL { ... }` recommendation query ranking **top 6 related books**:
  - Shared `Author` (`weight = 3`)
  - Shared `Series` (`weight = 3`)
  - Each shared `Subject` (`weight = 2`), summed (`sum(weight) AS score`) and ordered by `score DESC, other.available_holdings_count DESC` so available copies rank first!

### Query C: Exact Author & Publisher Counting (`graphCountAuthorBooks` in `neo4j.ts`)
Runs `count(DISTINCT b)` using `ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)` and publisher breakdowns (`p.name AS publisher, count(DISTINCT b)`).

---

## 5. Protecting Neo4j AuraDB Free Against 72-Hour Auto-Pause

Neo4j AuraDB Free suspends instances that receive zero write/query traffic for 72 consecutive hours. We prevent suspension reliably with **two independent schedulers**:
1. **`GET /api/health/keepalive`** ([route.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/api/health/keepalive/route.ts)): Executes `MERGE (k:SystemKeepalive {id: 'heartbeat'}) SET k.lastPing = datetime(), k.source = $source` on Neo4j + `SELECT COUNT(*) FROM books` on Turso.
2. **Scheduled Triggers**:
   - [vercel.json](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/vercel.json): Runs `/api/health/keepalive` once daily (`0 6 * * *`).
   - [.github/workflows/keepalive.yml](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/.github/workflows/keepalive.yml): Runs every 12 hours (`0 */12 * * *`), calling either `$APP_URL/api/health/keepalive` OR Neo4j HTTP Query v2 directly as fallback.

---

## 6. Quick Concept Check (Study Self-Test)

1. *Why do we cap `SIMILAR_TO` edges at `top_k_sim = 3` and `score >= 0.82` for catalogs > 3,000 books?*
   **Answer**: Creating all pairwise edges would explode quadratically ($O(N^2)$) and breach AuraDB Free's `400,000` relationship cap. Keeping `top_k = 3` (`>= 0.82`) creates `8,292` high-precision bridges while keeping total relationships (`146,381`) comfortably within quota.
2. *Why do we use `OPTIONAL MATCH (b)-[:IN_COLLECTION]->(col:Collection)` instead of `MATCH` in `graphRagExpand`?*
   **Answer**: Only `4,034` of the `10,000` books have an explicit `IN_COLLECTION` link. Using plain `MATCH` would drop all `5,966` books lacking collection tags from search results! `OPTIONAL MATCH` safely preserves them with empty `cols = []`.
