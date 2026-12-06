# Engineering Lessons and What Changes at 300,000 Books

## First, separate facts from projections

Your notes mix three different kinds of claims:

1. **Dataset snapshots:** such as 10,000 books or 146,381 graph relationships.
2. **Measurements:** such as a particular search taking 35 ms.
3. **Projections:** such as expected storage or node counts at 300,000 books.

The first two describe one dataset or environment. The third depends on assumptions. I’ll explain the design and check the arithmetic, but I can’t independently verify your live database, code, or benchmarks.

The central scaling lesson is:

> **Not every part of the system grows the same way.** Book vectors and book rows grow roughly linearly. Vocabulary may grow more slowly. All-pairs book similarity grows quadratically. Provider limits can be reached suddenly, regardless of algorithmic complexity.

---

# Part 1: What the Eight Case Studies Teach

## Case 1: Embedding API quota exhaustion

**What happened:** Sending thousands of books to an embedding API hit rate or quota limits. Calling the same service for every user query would also add latency and make search depend on that external service.

**Design lesson:** Separate expensive model work from the live search path. Your local BGE plus SVD pipeline moves much of that work into offline ingestion. `term_vectors` then lets the online system construct a query vector without calling an embedding API.

**Caveat:** “Zero quota” means no external *embedding API quota* is required for that step. The system still uses CPU, memory, database requests, and maintenance work. Local vectors also need relevance testing and versioning.

---

## Case 2: Neo4j capacity limits

**What happened:** Adding more and more similarity or co-occurrence edges can exceed a graph provider’s node or relationship limits.

**Design lesson:** Graph edges are a resource. Similarity thresholds, top-*k* limits, and co-occurrence thresholds control what is stored. At the 10,000-book snapshot in your notes, 46,333 nodes and 146,381 relationships are below the quoted caps.

**Caveat:** Those percentages depend on the provider limits being current and applicable to your plan. At 300,000 books, the projected graph is well beyond the quoted AuraDB Free relationship limit. Verify current limits before treating them as operational guarantees.

---

## Case 3: A count question used top-*k* retrieval

**What happened:** “How many books were published by Springer?” was routed to a search path that returned only a small set of relevant books.

**Design lesson:** **Retrieval and aggregation are different tasks.**

- “Find books published by Springer” needs ranked results.
- “How many books were published by Springer?” needs a count over the matching catalog records.

A top-20 search response cannot tell you the total number of matches.

**Caveat:** The result depends on the definition of “Springer.” An exact normalized publisher match and a substring match that includes imprints can produce different counts. State which one you are reporting.

---

## Case 4: “Agrawal” counted cells, records, contributors, and copies differently

**What happened:** Excel’s “Find All” found 29 cells, but several cells referred to the same bibliographic record. Some names appeared in the MARC statement of responsibility rather than the main or additional author fields.

**Design lesson:** Count distinct `biblionumber` values—not matching cells, text occurrences, or physical copies. Searching `statement_of_responsibility_245c` improves discovery when Koha records names there.

**Important wording:** `245$c` may mention an author, editor, translator, or another contributor. If you include it, the result may mean “records mentioning this contributor in author or responsibility fields,” not strictly “books authored by this person.” Also distinguish record counts from copy counts; the notes’ 17 records and 19 copies are different measures.

---

## Case 5: Devanagari and Hinglish queries

**What happened:** ASCII-only tokenization discarded Devanagari. English-only stopwords and spelling correction mishandled Hinglish queries.

**Design lesson:** Language processing needs several explicit steps: Unicode-aware tokenization, stopword handling, transliteration or spelling variants, and sometimes a small concept dictionary.

**Caveat:** These are heuristics, not a guarantee of Hindi understanding or perfect transliteration. Test important query forms—Devanagari, Romanized Hindi, and Hinglish—against a labeled set of expected results.

---

## Case 6: Aurora background and glass readability

**What happened:** The background layer was hidden behind an opaque page background. Increasing transparency then made some text difficult to read.

**Design lesson:** CSS effects depend on stacking order, stacking contexts, and contrast. Transparency alone does not guarantee a good glass effect.

**Caveat:** A transparent `body` and chosen `z-index` values help only if other elements do not create unexpected stacking contexts. Test text contrast, WebGL failure behavior, reduced-motion settings, and mobile devices.

---

## Case 7: Navigation appeared frozen

**What happened:** The user clicked a book, but the destination route and its data took time to load before visible feedback appeared.

**Design lesson:** Show feedback at the point of interaction. A click-triggered overlay and a route loading skeleton cover different parts of the wait.

**Caveat:** “0 ms” means the loading state is triggered immediately in the interaction handler—not that the browser can paint it in literally zero time. Also handle cancelled navigation, errors, and routes that load too quickly to show a skeleton.

---

## Case 8: Google OAuth and private LAN addresses

**What happened:** Google could not use a callback URL on a private LAN address such as `192.168.x.x`.

**Design lesson:** OAuth callbacks must use a URL that the identity provider permits and that matches the registered redirect URI. A public canonical callback is often the right solution; storing a different URL in the database does not make an otherwise invalid URI acceptable to Google.

A signed cookie plus a server-side session record provides both tamper detection and server-controlled revocation.

**Caveat:** Check OAuth `state`, token validation, cookie settings, CSRF protections, and trust in forwarded host headers. HMAC signing does not encrypt a cookie’s contents.

---

# Part 2: The Scaling Mathematics

## 1. Different components have different growth rates

A useful starting table is:

| Work or data | Typical growth pattern |
|---|---|
| Book rows and one vector per book | Roughly \(O(N)\) |
| BM25 postings | Roughly proportional to the number of indexed tokens |
| Vocabulary | Often sublinear, but must be measured |
| Exact vector search for one query | \(O(Nd)\) |
| All-pairs vector comparison | \(O(N^2d)\) |
| Stored top-*k* similarity edges | Usually capped near \(O(Nk)\) |
| Exact count with an indexed equality condition | Often practical, depending on the query and database |

Here, \(N\) is the number of books and \(d=768\) is the vector dimension.

---

## 2. Book-vector storage

For 300,000 books, storing 768 float32 values per book requires:

\[
300{,}000 \times 768 \times 4
=921{,}600{,}000 \text{ bytes}
\]

That is **921.6 MB decimal**, or about **879 MiB**, for the raw vector values alone.

| Representation | Raw vector payload |
|---|---:|
| float32 | 921.6 MB |
| int8, one byte per coordinate | 230.4 MB |

The int8 figure is a storage calculation, not a promise that quantization is free. Quantization can change similarity scores and ranking quality. It also excludes IDs, metadata, index structures, and other application memory.

A further concern: if the Python service loads one copy of the vector matrix and FAISS loads another copy for its index, memory can be close to twice the raw vector size before counting anything else.

---

## 3. Exact vector search and all-pairs similarity are different problems

### One user query

An exact scan against 300,000 book vectors performs about:

\[
300{,}000 \times 768 = 230.4\text{ million}
\]

coordinate-level multiply-and-accumulate operations and reads approximately **0.92 GB** of vector data.

That may be viable for a single query on a well-provisioned server. At high request volume, repeatedly scanning that much data becomes a throughput and memory-bandwidth concern. As a rough extrapolation, if a particular 10,000-book exact scan takes 35 ms, multiplying by 30 suggests about 1.05 seconds—but real timings depend on caching, database execution, hardware, and concurrency. Benchmark before relying on that estimate.

### Comparing every book with every other book

For all 300,000 books:

\[
N^2 = 90{,}000{,}000{,}000
\]

book pairs, or roughly **69.1 trillion** vector-coordinate multiply-and-accumulate operations.

If the full matrix of float32 similarity scores were materialized, it would take:

\[
90\text{ billion} \times 4
=360\text{ GB}
\]

That is why all-pairs similarity is the major offline scaling problem. Finding only three neighbors per book does not automatically avoid the cost: a naive approach still compares many or all pairs before selecting the top three.

A block-based matrix calculation reduces peak memory but does not remove the quadratic amount of comparison work. An approximate-nearest-neighbor index can instead generate a small set of likely neighbors for each book.

---

## 4. A correction to the term-vector projection

Your notes estimate vocabulary using Heaps’ Law:

\[
V \propto N^{0.45}
\]

But scaling from 10,000 to 300,000 books is a factor of 30:

\[
30^{0.45}\approx4.62
\]

So, starting from 20,461 terms, that model predicts roughly:

\[
20{,}461 \times 4.62 \approx 94{,}500\text{ terms}
\]

—not 35,000–45,000.

At 768 float32 values per term:

| Number of term vectors | Raw vector payload |
|---:|---:|
| 35,000 | 107.5 MB |
| 45,000 | 138.2 MB |
| 94,500 | about 290 MB |

This still may be manageable, but the estimate needs a consistent assumption. To grow from 20,461 to 35,000–45,000 over a 30-fold increase in records, the observed exponent would be closer to roughly 0.16–0.23, not 0.45.

Also, your `term_vectors` include unigrams and bigrams filtered by document frequency. That is not necessarily the same thing as a simple vocabulary count. Measure the term count across real catalog snapshots rather than assuming one universal Heaps’ Law exponent.

---

## 5. Other storage estimates are planning numbers

- **Embedding JSONL:** If 69.12 MB for 10,000 books scaled linearly, 300,000 would be about **2.07 GB**. JSON numbers consume more space than raw float32 vectors.
- **Book metadata:** Scaling 12.04 MB to 300,000 gives about **361 MB on disk**, if record sizes stay similar. A Python dictionary representation may use much more RAM, but the multiplier depends on how it is loaded.
- **Turso or PostgreSQL:** Raw book vectors alone are about 0.92 GB. The database also needs metadata, full-text indexes, vector-index structures, and storage overhead. A 3.3–4.8 GB estimate is a rough projection—not a guarantee that a particular plan will fit it.
- **Neo4j graph:** The projected 0.9–1.4 million nodes and 3.4–4.4 million relationships are plausible planning estimates, but actual counts depend on catalog diversity, relationship direction, normalization, and enrichment rules.

Measure actual bytes and counts at 10,000 books, then compare with a larger representative import.

---

# Part 3: What Is Likely to Need Upgrading?

## Upgrade 1: Use ANN for large-scale vector search

At 300,000 books, an ANN index such as FAISS HNSW, FAISS IVF/PQ, pgvector HNSW, or a supported database vector index can reduce the number of vectors examined per query.

A useful retrieval pattern is:

```text
ANN finds a candidate set
        ↓
Exact cosine reranks those candidates
        ↓
Hybrid search combines vector, text, and graph evidence
```

This preserves good ranking while limiting the expensive scan.

### What the index names do—and do not—promise

- **HNSW** uses a graph-like index to navigate likely neighbors. Its search is approximate; average performance may be sublinear, but `O(log N)` and “under 3 ms” are not guarantees.
- **FAISS `IndexHNSWFlat`** stores float vectors. Its vector payload is therefore close to the 921.6 MB float32 calculation, plus graph and implementation overhead. It is not automatically a 230 MB index.
- **IVF-PQ** compresses vectors according to the selected product-quantization settings. Its size depends on the number of subquantizers and bits per code. Validate recall and latency for your actual data.

When evaluating ANN, measure **recall@k against exact search** as well as latency. A faster index that misses relevant books may be a worse search system.

### Book-to-book similarity edges

For offline enrichment, query the ANN index for the nearest neighbors of each book, remove self-matches, apply the threshold, and store only selected edges.

With a maximum of three outgoing neighbors per book, the graph gets at most **900,000 directed outgoing recommendations** before filtering. If edges are explicitly stored in both directions, the relationship count can be higher. Decide whether similarity is represented as one directed recommendation edge or as a symmetric relationship, and avoid duplicates.

The claimed “under two minutes” needs measurement. Index construction, batch size, hardware, filtering, and writing to Neo4j all contribute.

---

## Upgrade 2: Plan for a graph tier beyond the quoted free caps

The 10,000-book graph in the notes has about 146,000 relationships. If similar scale continued linearly, 300,000 books could approach 4.4 million relationships. The notes’ own projection of 3.4–4.2 million still exceeds the quoted 400,000 relationship cap.

Options include:

- A paid managed Neo4j plan
- Self-hosted Neo4j with enough memory and operations support
- Another graph platform, after checking compatibility

Do **not** assume migration requires zero code changes. The Cypher may remain mostly familiar, but database drivers, HTTP APIs, authentication, indexes, extensions, operational settings, and provider-specific features can differ. Memgraph and Neo4j are not interchangeable in every operational detail.

### Full-text indexing needs a query change

The proposed query:

```cypher
WHERE s.name_norm CONTAINS kw
```

should not be assumed to use a Neo4j full-text index created on `name_norm`. A full-text index is typically queried through Neo4j’s full-text query procedure or an equivalent supported API; it does not automatically turn arbitrary `CONTAINS` predicates into indexed searches.

For a large subject catalog, inspect the query plan and choose a matching approach—such as exact normalized matching, token-based full-text search, or a purpose-built prefix strategy. A full-text index does not guarantee a fixed five-millisecond response time.

---

## Upgrade 3: Keep large book details out of the search process

It is reasonable for the search engine to return:

```text
biblionumber + score + match reasons
```

and then let the application load full book details for only the top results.

The search service may still need:

- Book IDs aligned with vectors
- BM25 postings and field lengths
- Vectors or an ANN index
- Small fields needed for filtering
- Enough metadata to apply ranking rules

It may not need every long abstract, barcode, and cover URL in every worker’s Python dictionary.

Watch process memory carefully. If Gunicorn starts four worker processes and each loads its own vector index and BM25 structures, memory use may approach four copies. A 4–8 GB machine might be inadequate depending on whether Neo4j runs there too. Shared-memory or memory-mapped designs can help, but the exact behavior depends on the index format and process model.

---

## Upgrade 4: Incremental sync, not full re-ingestion

A daily catalog sync should distinguish between different kinds of updates:

- **Availability or checkout count changed:** update the relevant SQL and graph properties; usually no need to re-embed the book.
- **Title, abstract, subject, or other semantic text changed:** regenerate the book’s embedding and relevant term/index data.
- **Book deleted:** remove or mark the record and reconcile its graph and search-index entries.
- **New book:** embed and index it using the current model and projection.

A robust delta pipeline might look like:

```text
Koha changes
   ↓
Normalize and assign a stable record version
   ↓
Update the system-of-record database
   ↓
Update full-text and vector indexes
   ↓
Update Neo4j nodes and relationships
   ↓
Publish the new index version
```

### Keeping an SVD space compatible

To project new books into the existing SVD space, save the model information required by the exact training procedure:

- Vocabulary
- Tokenization and field weighting
- IDF values
- Projection components
- Any singular-value scaling and normalization
- Model/version identifiers

Using only a matrix named `V_T` may not be sufficient if the trained book vectors also apply a particular singular-value scaling. New vectors must be calculated with the same convention as old vectors.

A fixed vocabulary and IDF keep the space stable, but new terms may be ignored and IDF will not adapt. Periodically retrain the SVD space and rebuild the dependent vectors, term vectors, and ANN index as one coordinated version.

### Avoid fragile `REPLACE` semantics

If the database’s vector index relies on row IDs, an `INSERT OR REPLACE` may delete and recreate a row, changing its identity or leaving associated index state needing repair. Prefer an explicit upsert strategy appropriate to the database, and verify how it interacts with the vector index.

Similarly, a Neo4j `MERGE` that adds new relationships does not necessarily remove relationships that became obsolete. Delta sync must reconcile deletions and changed metadata as well as additions.

---

# Part 4: A Practical Production Blueprint

A reasonable 300,000-book architecture might be:

```text
Patrons
   ↓ HTTPS
Next.js application
   ├── UI and API routes
   ├── Search coordination and authentication
   └── Optional Redis cache
          │
          ├──► Search service
          │      ├── BM25F index
          │      └── ANN vector index
          │
          ├──► System-of-record database
          │      ├── Book metadata and holdings
          │      ├── Exact aggregation
          │      └── Full-text search
          │
          └──► Graph database
                 ├── Books and catalog entities
                 └── Selected useful relationships
```

### Runtime choices

- Vercel can host the web interface and API routes, but it should not be expected to keep a large Python or FAISS process permanently in memory.
- If a separate Python service is used, call it over an authenticated private or protected HTTPS endpoint. Add timeouts, health checks, and a fallback.
- Choose the Next.js runtime deliberately. Node-oriented database clients and native modules may not be suitable for an Edge runtime.
- A cache such as Redis can help repeated queries, but cache keys need to include filters and relevant configuration. Invalidate or version cached results when the catalog or search indexes change.

At this size, consider whether Python, Neo4j, and other stateful services should share a host. They compete for RAM and disk I/O. One machine is not automatically simpler if all of its workers load duplicate indexes.

---

# Part 5: How to Scale Safely

## Step 1: Measure the current 10,000-book system

Record:

- Database bytes per book, including indexes
- RAM used by each Python worker
- Search latency at p50, p95, and p99
- Time spent in Python, Turso/PostgreSQL, Neo4j, covers, and network
- Exact-search versus ANN recall
- Graph node and relationship counts
- Index rebuild and ingestion duration
- Search quality for a judged query set

A single fast query is not a capacity plan. Test realistic concurrency and cold starts.

## Step 2: Benchmark larger data before choosing providers

Test at intermediate sizes—such as 30,000, 100,000, and 300,000 records—with representative titles, abstracts, authors, subjects, and holdings. Measure how the actual data behaves; do not rely only on multiplying a 10,000-row measurement by 30.

## Step 3: Define quality as well as speed

For a set of representative queries, compare:

- Exact search results against ANN results
- BM25-only, vector-only, graph-only, and hybrid rankings
- Precision or recall at the top results
- Count answers against an authoritative expected value
- Devanagari, Romanized Hindi, Hinglish, and typo cases

RRF and ranking weights may need retuning as candidate lists and data distributions change.

## Step 4: Build a consistent update process

Version together the book embeddings, SVD projection, term vectors, ANN index, and graph enrichment. A query should not combine a new book vector with an old index or incompatible SVD model.

Track the last successful sync and make each stage safe to retry. Keep enough logging to identify which stores are behind.

---

## The main corrections to carry forward

1. **The Heaps’ Law arithmetic is inconsistent:** \(20{,}461 \times 30^{0.45}\) is about 94,500, not 35,000–45,000.
2. **An exact vector scan’s latency is workload-dependent:** the 30× extrapolation is a rough warning, not a benchmark.
3. **HNSW does not guarantee `O(log N)` or under-three-millisecond queries.**
4. **FAISS HNSWFlat stores float vectors; 230 MB applies to raw int8 data, not automatically to that index.**
5. **A Neo4j full-text index does not automatically speed up `WHERE ... CONTAINS ...`.**
6. **Counts must define records, copies, authorship, and publisher matching precisely.**
7. **Saved SVD projections support delta updates only if the vocabulary, IDF, and coordinate transform remain compatible.**
8. **The same high-level algorithms can continue, but indexes, infrastructure, tuning, and evaluation must change.**

## A concise explanation you can give someone else

> At 10,000 books, a linear vector scan and a free graph tier may be adequate. At 300,000 books, raw book vectors are still under a gigabyte, but all-pairs similarity becomes infeasible, exact scans become sensitive to concurrency, and graph relationships exceed the quoted free-tier limits. The scaling plan is to use ANN for vector candidates, store only selected graph relationships, keep book details in the system-of-record database, and update indexes incrementally. The algorithms can remain conceptually similar, but capacity, relevance, consistency, and latency must be measured again at the larger scale.