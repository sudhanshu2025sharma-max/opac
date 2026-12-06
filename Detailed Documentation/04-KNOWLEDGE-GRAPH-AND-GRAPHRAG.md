# How ScholarSearch Uses Its Knowledge Graph

## The main idea

Think of Neo4j as a **map of library entities and their relationships**, not as another version of the vector model.

```text
Turso         stores and retrieves book records and counts
BM25F         finds strong literal word matches
Vector search finds books with similar text or concepts
Neo4j         follows relationships between books, authors, subjects, etc.
Gemini        can explain retrieved results, when requested
```

For example, a graph can express:

```text
(Author)-[:WROTE]->(Book)-[:HAS_SUBJECT]->(Subject)
(Book)-[:PUBLISHED_BY]->(Publisher)
(Book)-[:CLASSIFIED_AS]->(Classification)-[:BELONGS_TO]->(Discipline)
```

The same `biblionumber` identifies a book in the graph and in the relational catalog. That lets the graph find a book and Turso provide its full display data.

“GraphRAG” in this design means that graph relationships help retrieve or expand candidate books. The graph itself does not automatically understand a question or generate an answer. Gemini remains a separate, optional step.

---

## 1. Why use a graph when SQL can also join tables?

Suppose you want books by the same authors as book `168016`, plus books sharing its subjects or series. A relational database can answer this with joins. A graph represents the paths more directly:

```text
Target book ← WROTE — Author — WROTE → Another book
Target book → HAS_SUBJECT → Subject ← HAS_SUBJECT — Another book
Target book → IN_SERIES → Series ← IN_SERIES — Another book
```

Graph queries are especially natural when the question is about traversing relationships or paths. This does **not** mean SQL is incapable of those queries or that Neo4j is always faster. For simple lookups, counts, or filtering a table, SQL may be the better tool.

### A correction about “O(1) adjacency”

The notes describe following a graph edge as `O(1)`. That is an oversimplification.

Neo4j’s index-free adjacency means that once a node is reached, its relationships are stored so the database can follow them without performing an unrelated global lookup for every hop. But:

- Finding a starting book by `biblionumber` generally uses an index.
- Visiting a node’s relationships takes work proportional to the relationships being examined.
- A multi-hop query can produce many possible paths if each step branches widely.

So a more accurate description is:

> Graph traversal can be efficient for connected, relationship-focused questions, but its cost depends on where you start, how many relationships you traverse, and how much branching occurs.

The same caution applies to `MERGE`: a uniqueness constraint can let Neo4j find a node efficiently through an index, but that is not literally a guaranteed `O(1)` operation.

---

## 2. The graph’s entities and relationships

The counts below are the **snapshot described in your notes**. They can change after ingestion or enrichment.

### Node labels

| Label | Count | What it represents |
|---|---:|---|
| `Book` | 10,000 | Bibliographic records, identified by `biblionumber` |
| `Author` | 10,293 | Normalized contributor names |
| `Subject` | 18,496 | MARC topical subject headings |
| `Classification` | 4,292 | Classification codes and their prefixes |
| `Series` | 2,098 | Book series |
| `Publisher` | 1,129 | Normalized publisher names |
| `Discipline` | 10 | Broad academic areas |
| `Branch` | 9 | Library or campus locations |
| `Collection` | 5 | Collection codes such as `TB` and `GEN` |
| `SystemKeepalive` | 1 | A system node used for periodic AuraDB activity |

These counts add up to **46,333 nodes**.

A unique key such as `Author.name_key` helps make repeated references to the same normalized name point to one node. It does **not** prove that the name represents one real-world person: two people can share a name, and one person can appear under different spellings.

### Relationship types

| Relationship | Count | Example meaning |
|---|---:|---|
| `WROTE` | 14,174 | An author or contributor is linked to a book |
| `COLLABORATED_WITH` | 5,542 | Two contributors appear together on records |
| `SIMILAR_TO` | 8,292 | Two books passed a vector-similarity rule |
| `PUBLISHED_BY` | 9,999 | A book is linked to its publisher |
| `HAS_SUBJECT` | 32,497 | A book has a subject heading |
| `RELATED_TO` | 534 | Two subjects frequently co-occur |
| `CLASSIFIED_AS` | 10,000 | A book has a classification |
| `IN_SERIES` | 3,652 | A book belongs to a series |
| `HELD_AT` | 10,709 | A book is associated with a branch |
| `IN_COLLECTION` | 4,034 | A book belongs to a collection |
| `IN_DISCIPLINE` | 12,655 | A book is assigned a discipline |
| `PART_OF` | 28,112 | A subject is associated with a discipline |
| `BELONGS_TO` | 6,181 | A classification is associated with a discipline |

These add up to **146,381 relationships**.

A book can have several subjects, branches, authors, or disciplines, so the relationship count is not expected to equal the book count.

### Direction matters

Neo4j relationships are stored as directed relationships. For example:

```text
(Author)-[:WROTE]->(Book)
```

The diagram’s two-way arrows for `COLLABORATED_WITH` or `SIMILAR_TO` may describe a relationship that is conceptually symmetric. They do not prove that the database stores two directed relationships for each pair. Cypher can match a relationship in either direction using a pattern such as:

```cypher
(a)-[:RELATED_TO]-(b)
```

The exact stored direction and count depend on the ingestion code.

---

## 3. How the graph is populated

### Stage 1: Load the catalog structure

The ingestion script sends batches of rows. In Cypher, a typical pattern looks like:

```cypher
UNWIND $rows AS row
MERGE (b:Book {biblionumber: row.biblionumber})
SET b.title = row.title

MERGE (p:Publisher {name_norm: row.publisher_norm})
MERGE (b)-[:PUBLISHED_BY]->(p)
```

Read this as:

1. `UNWIND` turns the supplied list of rows into individual rows for the query.
2. `MERGE` finds or creates the book and publisher nodes.
3. `SET` updates book properties.
4. The relationship `MERGE` finds or creates the connection.

A unique constraint on `Book.biblionumber` helps prevent duplicate book nodes and supports indexed lookup. A constraint on `Publisher.name_norm` helps repeated publisher values reuse a node.

`MERGE` makes ingestion repeatable only if the identity rules are consistent. For example, different capitalization or punctuation can create different publisher keys unless normalization handles them. Node constraints also do not automatically prevent every possible duplicate relationship; the exact relationship pattern used in `MERGE` matters.

The `WROTE` relationship has a `role` property in the design. That matters because a statement of responsibility can describe authors, editors, translators, or other contributors. If every role is treated as “wrote,” an author count may not mean exactly what users expect.

### Stage 2: Add derived relationships

The enrichment script adds information that was not necessarily explicit as a single field in the CSV.

#### Discipline relationships

Books, classifications, and subjects are mapped to broad discipline nodes using classification prefixes and text keywords.

For example:

```text
(Book)-[:IN_DISCIPLINE]->(Discipline)
(Subject)-[:PART_OF]->(Discipline)
(Classification)-[:BELONGS_TO]->(Discipline)
```

This is a useful bridge from a specific subject or classification to a broader academic area. But the mapping is rule-based. Overlapping prefixes, incomplete metadata, and broad keywords can lead to imperfect assignments.

#### Book similarity

The script compares the book vectors and stores selected similarities as `SIMILAR_TO` edges:

```text
(Book A)-[:SIMILAR_TO {score: 0.86}]->(Book B)
```

A threshold such as `0.82` is a **model-specific heuristic**, not a universal definition of “similar.”

The block computation:

```python
emb_matrix[start:end] @ emb_T
```

computes similarities between one block of books and all books. Blocks reduce the amount of intermediate memory needed. `argpartition` can select top candidates without fully sorting every score, but it does not remove the cost of calculating pairwise similarities. The full computation still scales roughly as \(O(N^2d)\), where \(N\) is the number of books and \(d\) is the vector size.

For 10,000 books, selective materialization can be manageable. At much larger sizes, an approximate-nearest-neighbor index or another candidate-generation method becomes important.

Also check that the computation excludes a book’s similarity to itself. A book’s self-score is normally highest and should not become a recommendation.

#### Subject and author relationships

`RELATED_TO` can represent subjects that appear together on multiple book records. This is **co-occurrence evidence**, not proof that the concepts are synonyms.

`COLLABORATED_WITH` can represent contributors appearing together on a record. That is a useful relationship signal, but a shared edited volume is not necessarily evidence of direct collaboration.

---

## 4. A quick guide to reading Cypher

The main clauses in the provided queries are:

| Cypher | Meaning |
|---|---|
| `MATCH` | Find a pattern that exists |
| `OPTIONAL MATCH` | Find a pattern if it exists; otherwise keep the current row |
| `WHERE` | Filter matched rows |
| `UNWIND` | Turn a list into one row per item |
| `MERGE` | Find or create a pattern |
| `WITH` | Pass selected values to the next query stage; can also aggregate |
| `RETURN` | Produce result columns |
| `ORDER BY` / `LIMIT` | Sort and cap results |
| `CALL { ... }` | Run a subquery |
| `UNION` | Combine compatible result sets |

This basic query counts distinct book records linked to matching authors:

```cypher
MATCH (a:Author)-[:WROTE]->(b:Book)
WHERE ALL(t IN $authorTokens WHERE a.name_norm CONTAINS t)
RETURN count(DISTINCT b)
```

`ALL` means every token must match the author name. `DISTINCT` matters because a book might be reached through more than one path.

`CONTAINS` is a substring test. Normalizing names to lowercase helps with capitalization, but substring matching can still match unintended text. It is also important to guard against an empty token list: logically, `ALL([])` is true, so an empty list could match every author unless the query checks that the list is non-empty.

---

## 5. Query A: graph search expansion, step by step

The provided `graphRagExpand` query creates candidate books from five kinds of graph evidence.

| Evidence branch | Path | Weight |
|---|---|---:|
| Direct subject | Book → Subject matching a keyword | 3.0 |
| Related subject | Book → Subject → related Subject | 1.8 |
| Discipline | Book → Discipline matching a keyword | 2.2 |
| Classification | Book → Classification matching a prefix | 2.5 |
| Author | Author matching all author tokens → Book | 4.0 |

### A. Keywords become rows

```cypher
WITH $kwTokens AS kws
UNWIND kws AS kw
```

If the user’s keyword list is `["python", "programming"]`, `UNWIND` produces one row for `python` and another for `programming`.

The subject and discipline branches therefore generally work as **“match any supplied token”** searches: each token is tested independently. The author branch is different because it uses `ALL(...)`, which requires all author tokens to match.

### B. A branch returns evidence

A subject branch such as:

```cypher
MATCH (b:Book)-[:HAS_SUBJECT]->(s:Subject)
WHERE s.name_norm CONTAINS kw
RETURN b, 3.0 AS w, 'Subject: ' + s.name AS reason
```

means:

1. Find books connected to subject nodes.
2. Keep subjects whose normalized name contains this token.
3. Return each book with a weight and an explanation.

The other branches follow the same pattern but traverse different relationships.

The author branch checks:

```cypher
ALL(t IN atoks WHERE a.name_norm CONTAINS t)
```

That is a stronger condition than the keyword branches: every author token must occur in the same matched author’s normalized name.

### C. `UNION` combines the evidence lists

Each branch returns the same columns: a book, a weight, and a reason. `UNION` combines those rows.

By default, `UNION` removes duplicate rows. If two paths produce exactly the same book, weight, and reason, they do not necessarily add the score twice. Different reasons or weights remain separate evidence.

The query uses `['__none__']` when a keyword list is empty. That makes `UNWIND` produce a placeholder row, which is then expected to match nothing. It is not required for `UNION` to work: an empty `UNWIND` simply makes that branch return zero rows. The placeholder is a defensive coding choice, not a special requirement of Cypher.

### D. `WITH` groups evidence by book

```cypher
WITH b, sum(w) AS rawScore,
     collect(DISTINCT reason)[0..4] AS reasons
```

The non-aggregated value `b` defines the group. All evidence rows for the same book are combined into:

- `rawScore`: the sum of its evidence weights.
- `reasons`: up to four distinct explanations.

For example, a book with a direct subject match, a discipline match, a classification match, and a textbook collection bonus can receive:

\[
3.0+2.2+2.5+1.5=9.2
\]

These scores are ranking signals, **not probabilities**.

One detail to watch: `collect(DISTINCT reason)[0..4]` takes the first four collected reasons, but without an ordering step their order is not guaranteed. If the UI needs the four strongest explanations in a stable order, the query should explicitly order the reasons before collecting or return enough information to sort them.

### E. `OPTIONAL MATCH` preserves books without collection data

```cypher
OPTIONAL MATCH (b)-[:IN_COLLECTION]->(col:Collection)
```

A regular `MATCH` would remove books that have no collection relationship. `OPTIONAL MATCH` keeps them and gives them no matching collection. `collect(col.code)` then produces an empty list when there is no collection.

The later condition:

```cypher
'TB' IN cols
```

adds a textbook boost only when `TB` appears in that list.

### F. Sort and limit

```cypher
RETURN b.biblionumber AS biblionumber, totalScore, reasons
ORDER BY totalScore DESC
LIMIT $limit
```

The graph returns a ranked list of book IDs, scores, and reasons. The application can then merge that list with BM25F and vector candidates. The graph score’s units are not automatically compatible with BM25 or cosine scores; the search layer needs a ranking-fusion strategy.

One useful observation: **the displayed Query A does not traverse `SIMILAR_TO`.** It uses subjects, related subjects, disciplines, classifications, and authors. Vector-derived graph neighbors may be used in another query or search step, but they are not part of this particular snippet.

---

## 6. Query B: recommendations around a book

The described neighborhood query looks for books that share:

- An author: weight 3
- A series: weight 3
- A subject: weight 2 per shared subject

For example, the shared-author path follows:

```text
Target book ← WROTE — Author — WROTE → Other book
```

A book sharing two subjects could receive a subject score of \(2+2=4\). Results can then be ordered by relevance score, with available copies used as a tie-breaker.

The `CALL` subqueries are useful because each kind of recommendation can be calculated separately. If authors, subjects, and series are all matched in one large pattern without careful aggregation, their rows can multiply each other—a **fan-out or Cartesian-product problem** that may inflate counts and scores.

Also verify that the query:

- Excludes the selected book from its own recommendations.
- Avoids counting duplicate paths unintentionally.
- Actually includes `SIMILAR_TO` if semantic neighbors are expected.

The notes describe a three-part shared-author/series/subject score, while elsewhere they mention embedding-similar neighbors. Those might be separate recommendation sources.

---

## 7. Query C: graph-based author and publisher counts

`count(DISTINCT b)` counts distinct bibliographic records, not physical copies.

That distinction is important:

```text
count(DISTINCT b)               → number of catalog records
sum(b.holdings_count)            → total copies
sum(b.available_holdings_count)  → available copies
```

A Neo4j author count only includes books that have the relevant author relationship in the graph. If a name appears in MARC `245$c` but was not converted into an `Author` node and `WROTE` relationship, Neo4j may not count it even if a SQL search over `statement_of_responsibility` does.

If SQL and Neo4j counts differ, taking the larger number is not generally equivalent to counting the union of matching books. The reliable options are to choose one authoritative definition or combine the matching `biblionumber` sets and count their distinct union.

---

## 8. How the AuraDB keepalive works

The described endpoint runs a query like:

```cypher
MERGE (k:SystemKeepalive {id: 'heartbeat'})
SET k.lastPing = datetime(),
    k.source = $source
```

On its first call, `MERGE` creates the keepalive node. Later calls find it and update its timestamp and source. The scheduled jobs call the endpoint periodically; the GitHub workflow can also contact Neo4j directly as a fallback.

The intent is to generate database activity often enough to avoid an idle pause under the AuraDB policy described in your notes. Two important qualifications:

- Check Neo4j’s **current** free-tier behavior; provider policies can change.
- A keepalive only addresses the idle-pause condition. It does not guarantee that credentials, network access, or the rest of the application will always work.

A health route that performs a write is also a security and API-design consideration. Protect it with a secret or signed request, and consider using `POST` rather than a public `GET` for a state-changing operation. Otherwise, anyone who can reach the route may be able to trigger database work.

---

## 9. Useful checks to run against the live graph

These queries help confirm that the graph matches the intended schema:

```cypher
MATCH (n)
UNWIND labels(n) AS label
RETURN label, count(DISTINCT n) AS nodes
ORDER BY label;
```

```cypher
MATCH ()-[r]->()
RETURN type(r) AS relationship, count(*) AS relationships
ORDER BY relationship;
```

```cypher
MATCH (b:Book {biblionumber: $id})
RETURN b;
```

Compare the results with the counts in your notes after each ingestion or enrichment run. Counts are snapshots, not permanent properties of the design.

## Takeaway

> Neo4j connects the library’s entities so ScholarSearch can follow paths such as author-to-book, book-to-subject, and subject-to-discipline. Ingestion builds the basic catalog graph; enrichment adds rule-based discipline links and mined similarity or co-occurrence relationships. Cypher turns query terms into graph evidence, groups evidence by book, and returns ranked `biblionumber` values with explanations. The graph complements—not replaces—Turso, BM25F, and vector search.