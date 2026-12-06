# Study Notes 01: System Overview & The 10,000-Book Data Pipeline

> **Study Goal**: By the end of these notes, you should be able to explain to any engineer or professor **what ScholarSearch does from first click to final result**, why traditional SQL library catalogs fail, how Koha MARC21 data (`koha_10000_complete_metadata.csv`) is cleaned and ingested, and how the dual Python + Vercel serverless runtime works without losing speed or availability.

---

## 1. The Core Problem: Why Standard Library OPACs Break Down

Suppose a university student walks into the library or opens the catalog web portal. Real students rarely know the exact official book title or Dewey/UDC call number. Instead, they type queries in natural human ways:

1. **Abbreviated student shorthand**: `"cs btech"` or `"ml algo"`
2. **Spelling mistakes**: `"I want boks on pyhton"`
3. **Mixed Hindi/English (Hinglish) or Devanagari**: `"Mujhe Python ki Books Chaiye"` or `"रवीन्द्रनाथ के नाटक"`
4. **Bibliometric counting questions**: `"How many books their published by Springer?"` or `"How many books their authored by Agrawal?"`
5. **Exact library identifiers**: `"9783030754389"` (ISBN) or `"681.3.06P KIN-S"` (Call Number)

A traditional SQL database running `WHERE title LIKE '%query%'`:
- Returns **0 results** for `"cs btech"` because no book is literally titled `"cs btech"`.
- Returns **0 results** for `"pyhton"` because of a single swapped letter.
- Returns **mixed/unranked garbage** for `"Mujhe Python ki Books Chaiye"` because `"ki"` and `"books"` confuse substring filters.
- Cannot distinguish a **title match** from an accidental mention buried inside a 300-word abstract.
- Cannot count **co-authors hidden inside MARC `245$c`** (`statement_of_responsibility_245c`) if Koha left `700$a` blank.

**ScholarSearch** solves all of these by pairing a relational database (**Turso LibSQL**), a full-text inverted index (**BM25F**), a neural+SVD vector engine (**768-dimensional Cosine Similarity**), a Knowledge Graph (**Neo4j AuraDB GraphRAG**), and an optional LLM assistant (**Google Gemini**, run strictly on-demand over verified results).

---

## 2. What Does "RAG" and "GraphRAG" Actually Mean?

Let's demystify the two terms cleanly:

### Standard LLM (Without RAG) = Guessing From Memory
If you ask ChatGPT or Gemini directly: *"What Python books are available on Shelf IITD in my university library?"*, the LLM has **no access** to your Koha catalog. It will hallucinate plausible-sounding titles, fake ISBNs, and made-up shelf call numbers.

### Naive RAG (Retrieval-Augmented Generation)
Instead of letting the LLM guess, we do **Search First, Answer Second**:
1. **Retrieve**: Query the library database first to pull real book rows (`biblionumber`, `title`, `author`, `call_numbers`, `available_holdings_count`, `abstract`).
2. **Augment & Generate**: Paste **only** those verified rows into the prompt sent to Gemini (`synthesizeLibraryAnswer()` in `src/lib/gemini.ts`) with strict rules: *"Never invent books, counts, authors, or call numbers not present in the context."*

### GraphRAG (Why Naive Vector RAG Still Falls Short)
Vector search alone compares one book text blob against one query blob. It does **not** natively understand structured relationships:
- It doesn't automatically know that Book A and Book B belong to the **`TB` (Textbook Bank)** collection while Book C is a PhD symposium proceedings.
- It doesn't automatically hop from `Subject: Machine learning` -> `RELATED_TO` -> `Subject: Neural networks` -> `Discipline: Computer Science & IT`.
- It cannot run exact `COUNT(DISTINCT b)` math across `Author` -> `WROTE` -> `Book` -> `PUBLISHED_BY` -> `Publisher`.

**GraphRAG** adds a Neo4j Knowledge Graph alongside BM25F and Vector Search so both **unstructured meaning** (embeddings) and **structured library ontology** (authors, classifications, subjects, disciplines, series, collections, branches) contribute together.

---

## 3. Anatomy of Our 10,000-Book Koha Dataset (`koha_10000_complete_metadata.csv`)

Before writing a single line of search logic, you have to understand your raw input. Our source file [koha_10000_complete_metadata.csv](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/koha_10000_complete_metadata.csv) is **`6.68 MB`**, holds **`10,000` catalog records**, and has **`53` MARC21/Koha columns**.

Here are the most important columns and their Koha/MARC origins:

| CSV Column | MARC21 Field | Real Example from Our 10k Catalog | Engineering Note |
| :--- | :--- | :--- | :--- |
| `biblionumber` | Koha Biblio ID | `168016` | Primary key everywhere (SQL `rowid`, Neo4j `Book.biblionumber`, URL `/books/168016`) |
| `title` & `subtitle` | `245$a` & `245$b` | `"Rabindranath ke natak(रवीन्द्रनाथ के नाटक)"` | Can contain **bilingual Latin + Devanagari** in the same string |
| `statement_of_responsibility_245c` | `245$c` | `"edited by Kakandikar Ganesh Marotrao, Anupam Agrawal and D. Ravi Kumar"` | Critical! Koha often records editors, translators, or extra co-authors here even when omitting them from `100$a`/`700$a` |
| `author` & `additional_authors_700a` | `100$a` & `700$a` | `"Tagore, Rabindranath"`, `"Nelson, Philip | ..."` | Stored in `"Last, First"` format; multiple `700$a` authors are pipe-separated (`\|`) |
| `isbn`, `barcodes`, `call_numbers` | `020$a`, `952$p`, `952$o` | `"9780691223643"`, `"681.3.06P KIN-S"` | High-precision access points (`12x` weight in BM25F) |
| `ddc_classification_082a`, `cn_class` | `082$a`, `942$c` | `"005.133"`, `"681.3.06P"` | Used to derive 2-digit (`prefix2`) and 3-digit (`prefix3`) discipline classification prefixes |
| `subjects_topical_650a` | `650$a` | `"Bengali literature- Plays \| Visarjan- Rabindranath- Play"` | Pipe-separated curated librarian headings |
| `abstract_summary_520a` | `520$a` | `"Python is a computer programming language..."` | Provides rich conceptual vocabulary for semantic vectors & SVD |
| `publishercode`, `publicationyear`, `seriestitle` | `260$b`, `260$c`, `490$a` | `"Springer"`, `2021`, `"Graduate texts in physics"` | Powers publisher counting & series neighborhood links |
| `holdings_count`, `available_holdings_count`, `total_checkouts` | Aggregated `952` items | `2` copies, `2` available, `5` loans | Drives availability badges, sorting, and circulation boosts |
| `home_branches`, `collection_codes` | `952$a`, `952$8` | `"BEB \| IITD"`, `"TB"` or `"GEN"` | `TB` (Textbook) gets boosted for student/BTech queries |

---

## 4. Step-by-Step Trace: From One CSV Row to Multi-Database Storage

Let's trace what happens during ingestion when `scripts/ingest.py` processes book **`168016`** (`"Rabindranath ke natak(रवीन्द्रनाथ के नाटक)"`):

### Step 1: CSV Sanitization (`prepare_records` in [ingest.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/ingest.py))
1. **Whitespace & Null Clean (`clean_str`, `clean_int`, `split_pipe`)**:
   - Pandas turns blank CSV cells into `float NaN`. `clean_str()` strips `NaN`, `"none"`, `"null"` to `""`, preventing literal `"nan"` text from entering embeddings or UI cards!
   - `split_pipe()` splits `"BEB | IITD | BEB"` into deduplicated `["BEB", "IITD"]`.
2. **Dual-Order Author Normalization (`author_display_norm`)**:
   - Koha writes `"Tagore, Rabindranath"`. If a user types `"Rabindranath Tagore"`, substring search `"rabindranath tagore"` would **fail** against `"tagore, rabindranath"`!
   - `author_display_norm("Tagore, Rabindranath")` flips on the comma and stores **both**:
     `"rabindranath tagore | tagore rabindranath"` inside `books.authors_norm` and `book_authors.author_norm`.
3. **Class Prefix Extraction (`extract_class_prefixes`)**:
   - Given `cn_class` or `ddc_classification`, regex `r"(\d{2,3})"` extracts `prefix2` and `prefix3`. For `"681.3.06P"`, `prefix2 = "68"` and `prefix3 = "681"`.
4. **Canonical Search Document Assembly (`build_search_document`)**:
   - Concatenates labeled sections (`Title:`, `Subtitle:`, `Authors:`, `Subjects:`, `Classification:`, `Publisher:`, `Series:`, `Abstract: ...`, `Branches:`) into `search_document`.

### Step 2: Vector Embedding Generation (`generate_local_embeddings`)
- Computes a unified **`768`-dimensional unit vector** (`BAAI/bge-small-en-v1.5` 384d + Corpus Randomized SVD 384d) and appends it to `scripts/.cache/embeddings_bge768.jsonl` (`69.12 MB`). (Covered in full detail in **Study Notes 02**!)

### Step 3: Turso Schema & Batch Upload (`init_turso_schema` & `ingest_turso`)
Why does `ingest.py` talk to Turso over HTTP (`https://.../v2/pipeline`) in batches of `50` statements?
- Opening 10,000 individual HTTP requests takes minutes of TCP/TLS overhead; bundling 50 books (each generating `INSERT INTO books` + `books_fts` + `book_authors`) per HTTP pipeline request finishes all 10,000 rows cleanly with automatic exponential backoff (`2 ** attempt`) on `429`/`502`/`503`/`504`.
- **Important Safeguard (`load_existing_covers`)**: Before resetting tables, `ingest.py` reads `SELECT biblionumber, cover_url FROM books WHERE cover_fetched = 1 AND cover_url != ''` so already-cached Google Books cover URLs (`253` non-empty covers currently) survive re-ingestion.
- **DiskANN Index Trick**: During bulk inserts `> 500` rows, `ingest.py` temporarily drops `books_vec_idx` so every insert does not rebuild the ANN graph incrementally, then re-creates `books_vec_idx` once at the end (falling back gracefully to exact `vector_distance_cos` if index creation hits tier memory limits).

### Step 4: Neo4j Graph Population (`ingest_neo4j`)
- Sends batches of `150` book payloads into Neo4j's HTTP Query API v2 (`UNWIND $rows AS row MERGE ...`), idempotently creating `Book`, `Author`, `Publisher`, `Subject`, `Classification`, `Series`, `Branch`, and `Collection` nodes and edges.

### Step 5: Semantic Enrichment (`scripts/enrich_graph_and_index.py`)
Runs right after `ingest.py` to build everything that makes GraphRAG & Zero-Quota semantic search smart:
1. Classifies every book into 10 academic `Discipline` hubs (`IN_DISCIPLINE`, `PART_OF`, `BELONGS_TO`).
2. Computes `8,292` `SIMILAR_TO` Book-to-Book edges, `534` `RELATED_TO` Subject-to-Subject edges, and `5,542` `COLLABORATED_WITH` Author edges.
3. Builds **`20,461` IDF-weighted `term_vectors`**, writes them to Turso `term_vectors` AND exports `scripts/.cache/search_index.npz` (`79.11 MB`) + `books_meta.json` (`12.04 MB`).
4. Updates `books_fts` with enriched discipline/context tags so FTS5 matches broad department keywords too.

---

## 5. Inside Turso's Tables (Why Each Exists)

| Table Name | Engine Role | Why We Need It |
| :--- | :--- | :--- |
| `books` | Relational primary store (`10,000` rows) | Full Koha columns + `embedding F32_BLOB(768)` + `authors_norm` + `publisher_norm` + `statement_of_responsibility` |
| `books_fts` | SQLite FTS5 Virtual Table | Runs weighted `bm25(books_fts, 10, 5, 8, 7, 2.5, 4, 4, 12, 2)` across 9 searchable columns using `unicode61 remove_diacritics 2` (which preserves Devanagari too!) |
| `term_vectors` | Semantic lookup (`20,461` rows) | Stores `(term, df, idf, embedding F32_BLOB(768))` so Vercel builds query vectors without calling Gemini |
| `book_authors` | Normalized author join (`14,176` rows) | Clean author-per-row decomposition |
| `query_embeddings` | Semantic cache | Caches `(query_norm, embedding)` |
| `search_logs` | Analytics telemetry | Logs query, intent, strategy, top hit, `engineUsed`, `vectorSource`, latency |
| `backend_logs` | Diagnostics | Captures Python fallbacks, auth events, config updates |
| `result_ratings` | Relevance feedback | Stores star ratings (`biblionumber=0` for overall query rating) + low-rating notes (`status='open'/'resolved'`) |
| `system_config` | Runtime tuning | Live DB overrides for fusion weights, toggles, `carouselSpeed`, `googleRedirectUri` |
| `admin_users` & `admin_sessions` | Access control | Allowlisted staff emails & revocable login session IDs |

---

## 6. Dual Runtime Architecture: Local Python Engine vs. Vercel Cloud

Notice how cleanly **Next.js (`src/lib/search-engine.ts`)** handles two very different environments with zero code changes:

- **When running locally with `npm run py:engine`**:
  1. `tryPythonSearchEngine()` sends `POST http://127.0.0.1:8001/search` with live runtime weights from Turso `system_config` (timeout `3000ms`).
  2. `python_engine/server.py` executes BM25F (`self.term_docs` inverted index), 768d Cosine (`self.emb_matrix @ qvec`), and Neo4j GraphRAG in **~5-15ms**!
  3. Next.js takes the returned `biblionumber` IDs, hydrates live availability & covers from Turso (`getBooksByBiblionumbers`), and enriches missing covers via Google Books API.
- **When deployed on Vercel (or if Python isn't running)**:
  1. `tryPythonSearchEngine()` sees `process.env.VERCEL` without `PYTHON_ENGINE_URL` (or connection refused) and returns `null`.
  2. Next.js immediately executes `runHybridSearch()` in pure TypeScript: Turso `bm25fSearch` + `exactAccessPointSearch` + Neo4j `graphRagExpand` + Turso `computeTermVectorFromTurso` + `vectorSearch` (`~35-60ms`).

**Why is this dual architecture so practical?**
Vercel Hobby/Pro serverless functions cannot persist a `79 MB` `.npz` matrix across cold starts or run heavy native Python threads on every request, whereas your local/VM deployment gets bare-metal NumPy speed **for free**, and Vercel gets a reliable zero-ops fallback automatically!

---

## 7. Quick Concept Check (Study Self-Test)

1. *Why do we keep `statement_of_responsibility_245c` separate and search it in `sqlAggregateAuthorPublisher`?*
   **Answer**: Because Koha sometimes puts co-authors, editors, or translators only inside MARC `245$c` without duplicating them into `author` (`100$a`) or `additional_authors_700a` (`700$a`). Ignoring `245$c` caused `"Agrawal"` to miss 5 valid books (`12` instead of `17`).
2. *Why does `author_display_norm("Thorne, Kip S")` store BOTH `"kip s thorne"` and `"thorne kip s"`?*
   **Answer**: Catalogs write `"Last, First"`, while humans search `"First Last"`. Storing both orders makes multi-token `LIKE` matching work either way.
3. *Why shouldn't Gemini generate prose answers automatically on every keystroke (`includeAnswer: false`)?*
   **Answer**: Retrieval takes ~15-60ms with zero LLM cost; generating full Markdown prose takes ~1.5-2.5 seconds and consumes LLM tokens. Keeping it on-demand (`Get Reading Summary`) keeps search instant and protects API quota under concurrent load.
