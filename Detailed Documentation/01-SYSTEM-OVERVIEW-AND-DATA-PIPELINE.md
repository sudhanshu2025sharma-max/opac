# How ScholarSearch Works, from CSV to Search Result

> **ScholarSearch is not one AI model searching a spreadsheet. It is a data pipeline that builds several kinds of indexes, then combines them to answer different kinds of questions.**

## 1. The whole system in one diagram

```text
Koha MARC21 CSV
      │
      ▼
Clean and normalize each book record
      │
      ├──► Turso: structured book records
      ├──► FTS5: keyword search index
      ├──► Vector data: semantic similarity
      ├──► Neo4j: relationships between books, people, subjects, etc.
      └──► Local Python cache: fast in-memory search data

User query
      │
      ▼
Find candidate books using one or more search methods
      │
      ▼
Combine and rank candidates
      │
      ▼
Use each result's biblionumber to load its details
      │
      ▼
Show results
      │
      └──► Optional Gemini summary using retrieved library data
```

The central ID is `biblionumber`. It is the thread that connects the same book across Turso, Neo4j, embeddings, logs, and result links.

A useful distinction:

- **Turso’s `books` table** is intended to hold the usable book records and metadata.
- **FTS, vectors, and the graph** are different ways of finding those records.
- **Gemini** can explain retrieved records, but it should not be the source of book facts.

---

## 2. Why a basic `LIKE` query is not enough

A query such as:

```sql
SELECT *
FROM books
WHERE title LIKE '%python%';
```

looks for a sequence of characters in a field. It does not inherently understand intent, spelling, relationships, or relevance.

That can cause problems:

- `"cs btech"` may not appear literally in any title.
- `"pyhton"` differs from `"python"` by one typo.
- `"Mujhe Python ki Books Chaiye"` contains useful words, but also common words that may produce noisy matches.
- A word in a long abstract might match even when the title is a much better result.
- A question like “How many books are by Agrawal?” needs a count, not just a list of text matches.

This is not a limitation of SQL itself. SQL can do exact matches, full-text search, and aggregation. The problem is relying on a simple substring search for every kind of question.

Different questions need different tools:

| User’s need | Useful approach |
|---|---|
| ISBN or exact call number | Normalized exact lookup |
| Words appearing in a title or subject | Full-text search |
| A topic expressed in different words | Vector similarity |
| Related subjects, authors, or disciplines | Knowledge graph |
| “How many…?” | SQL or Cypher aggregation |
| A natural-language explanation | Optional LLM using retrieved records |

One important caution: **typo tolerance and Hindi understanding do not happen automatically just because a system has vectors.** They depend on the model, query processing, vocabulary, and language support.

---

## 3. What a Koha record contains

MARC21 is a structured cataloging format. The numbers identify fields, and the letters identify subfields.

For example, the record for `biblionumber = 168016` might contain:

- `245$a`: title
- `245$b`: subtitle or additional title information
- `245$c`: statement of responsibility, such as “edited by…”
- `100$a`: main personal name entry, often the primary author
- `700$a`: additional names
- `020$a`: ISBN
- `082$a`: Dewey classification
- Koha item fields: information such as barcodes, branches, and call numbers

The important idea is that MARC is not a simple “one author, one title” spreadsheet. Information can be spread across fields, repeated, or expressed as text.

### Why keep `245$c`?

A catalog might contain:

```text
100$a: [blank]
245$c: edited by Kakandikar Ganesh Marotrao, Anupam Agrawal and D. Ravi Kumar
```

If ScholarSearch searches only `100$a` and `700$a`, it may miss names that appear only in `245$c`.

However, `245$c` is a **statement of responsibility**, not a guaranteed list of authors. It may describe editors, translators, or other contributors. So it can help find a record mentioning someone, but a system should be careful about claiming that every person in `245$c` “authored” the book.

### Bibliographic records versus copies

A `biblionumber` normally identifies a **catalog record**, not a particular physical copy. A record may represent a title with multiple copies. Holdings and availability counts summarize information about those copies.

That distinction matters when a result says “two copies available.” The bibliographic record identifies the book; holdings data describes the copies.

---

## 4. Ingestion: turning one CSV row into searchable data

The ingestion script is best understood as a sequence of transformations.

### Step 1: Clean the raw values

CSV readers often turn blank cells into `NaN`. If that value is converted carelessly to text, the application can display or index `"nan"` as if it were real metadata.

Cleaning functions such as `clean_str()` and `clean_int()` are there to produce consistent values:

```text
NaN        → ""
" none "   → ""
"  2021 "  → 2021
```

Pipe-separated fields also need parsing. For example:

```text
"BEB | IITD | BEB"
```

can become a de-duplicated list:

```text
["BEB", "IITD"]
```

This is a small step, but it prevents junk values and duplicate branches from spreading into search results.

### Step 2: Normalize fields for searching

Catalogs and users often write the same name in different orders.

```text
Catalog: Tagore, Rabindranath
User:    Rabindranath Tagore
```

A normalization function can preserve the original display name while also storing searchable forms such as:

```text
tagore rabindranath
rabindranath tagore
```

This is a **search convenience**, not a universal name-understanding system. It may need special handling for initials, corporate authors, compound surnames, or unusual name formats.

Classification prefixes are another derived field. For example, code might extract `68` and `681` from `681.3.06P`. These prefixes help group broad classification areas, but they are shortcuts—not full classification reasoning.

### Step 3: Build a canonical search document

The pipeline can assemble a labeled text document such as:

```text
Title: Rabindranath ke natak
Subtitle: ...
Authors: Tagore, Rabindranath
Subjects: Bengali literature; Plays
Classification: ...
Publisher: ...
Abstract: ...
Branches: ...
```

The labels provide context. An embedding model seeing `Authors: Tagore` gets a different hint from seeing the same word in an abstract.

The canonical document may feed vector generation, while the individual fields can also be stored separately for weighted text search.

### Step 4: Create semantic vectors

An embedding is a list of numbers representing text in a space where related texts can be close together.

Your notes describe a 768-dimensional representation made from:

- 384 dimensions from `BAAI/bge-small-en-v1.5`
- 384 dimensions from a corpus-trained SVD representation

In plain language:

- **BGE** provides general learned semantic similarity.
- **SVD** finds patterns in how terms co-occur in this particular catalog.
- Combining the two aims to use both broad language meaning and catalog-specific vocabulary.

A vector is useful for questions such as “books about neural networks” when a record uses related terms rather than the exact query words.

The important engineering requirement is that **query vectors and book vectors must use compatible construction**. They need the same coordinate system and compatible normalization. If one side is produced differently from the other, cosine similarity is not meaningful.

For a unit-normalized vector, cosine similarity measures how much two vectors point in the same direction. It indicates semantic closeness; it does **not** prove an exact fact or provide an exact count.

### Step 5: Store records and build indexes

Turso stores the structured records and several supporting tables. You can think of them as different views of the same catalog:

| Storage | Main purpose |
|---|---|
| `books` | Book metadata and fields needed to display results |
| `books_fts` | Full-text keyword search |
| `book_authors` | Author names in a normalized, joinable form |
| `term_vectors` | Information used to construct semantic query vectors |
| `query_embeddings` | Optional cache for repeated queries |
| `system_config` | Runtime weights and feature settings |
| Logs and ratings | Diagnostics, analytics, and relevance feedback |

The FTS5 table is an **inverted index**: rather than scan every book for every word, it records which documents contain which terms.

The BM25-style weights let fields contribute differently. A match in a title can matter more than a match in an abstract. In SQLite FTS5, BM25 scores are usually negative, and **a lower (more negative) score is better**. The weight positions must also line up with the FTS table’s column order.

Batching records reduces the number of network round-trips. Temporarily dropping a vector index during bulk loading can also avoid repeatedly updating that index for every inserted record; it can be rebuilt afterward. If the approximate nearest-neighbor index cannot be created, an exact vector comparison may still work, though it may be slower.

### Step 6: Create the graph and enrichment data

Neo4j stores relationships that are awkward to express as repeated text searches:

```text
(Author) ──► (Book)
(Book) ──► (Subject)
(Book) ──► (Publisher)
(Book) ──► (Series)
(Book) ──► (Branch)
(Book) ──► (Collection)
```

Enrichment may add relationships such as:

```text
(Subject: Machine learning) ──RELATED_TO──► (Subject: Neural networks)
(Book A) ──SIMILAR_TO──► (Book B)
```

The graph does not create knowledge by magic. Its usefulness depends on whether the nodes and relationships were extracted or generated correctly. Counts of graph edges, disciplines, or subjects are also **snapshots of a particular dataset and enrichment run**, not permanent guarantees.

---

## 5. What happens when someone searches

The exact order and scoring rules depend on the code, but conceptually a discovery query can use several retrieval methods.

### A. Exact access-point search

For a query like:

```text
9783030754389
```

the system should try an exact ISBN lookup. Exact identifiers are high-confidence signals; they should not be treated like ordinary words in a broad semantic search.

Call numbers also need careful normalization. Removing harmless spaces or punctuation may be useful, but approximate matching can be risky because a small difference may identify a different shelf location.

### B. Full-text search

For a query like:

```text
Bengali plays
```

FTS can find books with matching words in titles, subjects, or other indexed fields. BM25-style ranking gives more weight to useful term matches and, through field weights, can favor some fields over others.

FTS is good at matching words. It is not inherently a spelling corrector, translator, or reasoning engine.

### C. Vector search

Vector search may find conceptually related records even when the exact wording differs:

```text
Query: machine learning algorithms
Book text: methods for computer programs to learn from data
```

This helps with paraphrases and related concepts. It can also produce irrelevant results, so semantic similarity is evidence for ranking—not proof that a book is a perfect match.

### D. Graph expansion or graph queries

The graph can use known relationships to find neighboring subjects, authors, collections, or disciplines. It can also answer structured relationship questions.

For example, a count might use a path like:

```text
Publisher → Book
```

or:

```text
Author → Book
```

A `COUNT(DISTINCT book)` is useful because joining through several relationships can otherwise count the same book more than once.

### E. Combine candidates and rank them

A book may be found by several methods. The application can merge candidates by `biblionumber`, then rank them using signals such as:

- Exact identifier match
- Text-search relevance
- Vector similarity
- Graph relationships
- Availability or circulation signals
- A collection boost, such as a textbook collection for a student-oriented query

The conceptual model might look like this:

```text
final relevance =
    lexical evidence
  + semantic evidence
  + graph evidence
  + exact-match boosts
  + other ranking boosts
```

That is **not necessarily the exact formula in your code**. The specific weights, normalization, and fusion method should be checked in the Python and TypeScript search implementations. BM25 and cosine scores are on different scales, so they should not be combined naively without some form of normalization or ranking strategy.

### Example: “Python books”

A plausible flow is:

1. Search indexed fields for “Python.”
2. Use vectors to find relevant programming books with different wording.
3. Use graph relationships or discipline metadata to expand or rerank candidates.
4. Merge duplicate hits by `biblionumber`.
5. Load the book’s display details and holdings.
6. Show the results.

### Example: “How many books were published by Springer?”

This is not mainly a “retrieve the top ten books” task. It is a **counting task**:

1. Identify the publisher condition.
2. Match against normalized publisher data.
3. Count the matching records in SQL or Cypher.
4. Optionally let Gemini phrase the verified count.

A language model should not be asked to count a long, incomplete list of retrieved results when the database can do it exactly.

---

## 6. RAG and GraphRAG in this project

### RAG: retrieve first, explain second

A language model answering directly from memory does not know the current contents of your Koha catalog. It may invent titles, call numbers, or availability.

RAG means:

1. **Retrieve** real catalog records.
2. **Augment** the model’s prompt with those records.
3. **Generate** an answer based on that context.

For ScholarSearch, Gemini should receive a small set of retrieved records, not be treated as the catalog itself.

A strict prompt is helpful, but it does not make hallucination impossible. For sensitive facts—especially counts, ISBNs, and call numbers—the application should derive or verify the answer from the database and expose the source record where possible.

### GraphRAG: use relationships as retrieval evidence

A graph can help answer questions that require relationships, such as:

- Which books share a subject?
- Which authors are connected to a particular discipline?
- Which related subjects might broaden a search?
- How many distinct books are linked to a publisher?

“GraphRAG” is used in different ways across the industry. In this project, it is safest to describe the design as **graph-enhanced retrieval** unless the code implements a more specific GraphRAG method. Having Neo4j in the system does not by itself mean that a particular GraphRAG algorithm is being used.

Also, relationships must represent the data accurately. If editors and translators are all stored as `WROTE` relationships, author counts may be misleading. Distinguishing contribution roles can matter.

---

## 7. Why there are two runtime paths

The Next.js search layer acts as an orchestrator. It can call a local Python service when that service is available and use a TypeScript path otherwise.

### Local Python path

A long-running Python process can keep search data, such as a matrix loaded from a NumPy file, in memory between queries. That can make repeated computations fast.

The described flow is:

1. Next.js sends a query and runtime settings to the Python engine.
2. Python searches its indexes and returns matching `biblionumber` values, likely with ranking information.
3. Next.js loads the book details from Turso.
4. The UI displays the records and may fetch missing covers.

Hydrating the results from Turso is important: the search index can identify *which books* match, while Turso supplies the details needed to display them.

### Vercel TypeScript fallback

A serverless function should not rely on a Python process or local in-memory data remaining available across invocations. A warm function may reuse memory, but that is not a durable storage guarantee. Keeping the production path focused on databases and serverless-friendly TypeScript can make deployment more reliable.

If the Python service is unavailable, the TypeScript path can perform retrieval through Turso and Neo4j. This is a fallback in the **application architecture**, not evidence that the two paths will always rank results identically.

A `3000 ms` Python timeout is also worth understanding: a quick connection failure may fall back quickly, but an unresponsive service could consume much of that timeout before fallback begins.

### A useful performance caution

The figures in your notes—such as `5–15 ms` or `35–60 ms`—should be described as **measured timings only after checking what they include**. They may measure search computation but exclude database, Neo4j, network, or cold-start time. End-to-end latency is what a user experiences.

---

## 8. Important limits and facts to verify

These are worth checking before presenting the project’s behavior as guaranteed:

1. **Check the `942$c` mapping.** In standard Koha MARC21 usage, `942$c` is normally the Koha item type, not the call-number class. Call-number data is commonly in item fields such as `952$o`, `952$h`, or `952$i`, depending on the export. Your CSV may use a custom mapping, so check the export and the actual column values.

2. **Unicode indexing is not the same as Hindi understanding.** FTS can index Unicode text, but that does not automatically provide transliteration, translation, Hindi stemming, or reliable Hinglish matching. Test actual Devanagari queries.

3. **The `-en` embedding model is English-focused.** It may help some queries involving English words, but you should not claim robust Hindi or multilingual semantic search without testing it.

4. **A vector model does not guarantee typo correction.** It may recover some misspellings, but consistent correction may require spelling suggestions, fuzzy matching, or explicit query rewriting.

5. **`245$c` is not always an author list.** It may mention editors, translators, or other contributors. Counts should be described in a way that matches the metadata actually counted.

6. **“Live availability” depends on data freshness.** If availability is read from Turso, it is only as current as the process that updates Turso from the library system.

7. **The two search paths need relevance testing.** They can share the same data and still produce different results if their query processing or scoring differs.

---

## 9. A practical way to learn your own implementation

Trace **one known book** and **one query** all the way through.

### Trace a book

Use `168016`:

1. Find it in the CSV.
2. Run or inspect `prepare_records`.
3. See its cleaned values, author forms, classification prefixes, and search document.
4. Find the record in Turso.
5. Find its FTS entry, vector, and Neo4j relationships.
6. Confirm that a result links back to the same `biblionumber`.

### Trace a query

Try one query of each type:

- An ISBN: tests exact search.
- A title word: tests FTS.
- A related-topic phrase: tests vector search.
- A publisher count: tests structured aggregation.
- A misspelling or Hindi query: tests what the system actually supports.
- The same query locally and on Vercel: tests the runtime fallback.

Read the code in approximately this order:

1. `scripts/ingest.py` — how records are cleaned and written.
2. `scripts/enrich_graph_and_index.py` — how derived graph and semantic data are built.
3. `python_engine/server.py` — how the Python path searches.
4. `src/lib/search-engine.ts` — how the application chooses Python or TypeScript.
5. `src/lib/gemini.ts` — how retrieved results are turned into an optional answer.

## A concise explanation you can give someone else

> **ScholarSearch turns Koha catalog data into structured records, a weighted full-text index, semantic vectors, and a knowledge graph. For each query, it uses the appropriate search signals, combines and ranks the matching book IDs, then loads the book details for display. An optional Gemini feature summarizes retrieved records, while the Python and TypeScript paths let the system use a persistent local engine or a serverless fallback.**
