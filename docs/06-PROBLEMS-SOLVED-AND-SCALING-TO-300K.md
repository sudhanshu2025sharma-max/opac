# Study Notes 06: Engineering Case Studies & Scaling Blueprint (10k -> 3,00,000 Books)

> **Study Goal**: Study the exact root causes behind **8 real engineering problems solved during development**, then learn the **quantitative capacity math, bottleneck analysis, and production architecture upgrades** needed to scale ScholarSearch cleanly from **`10,000` books -> `3,00,000` (3 Lakh) books**.

---

## Part 1: 8 Real Engineering Case Studies (Problem -> Root Cause -> Verified Fix)

Treat these like real system-design post-mortems: each one shows why blindly copying tutorial code breaks on real university Koha catalogs:

### Case Study 1: Gemini Embedding API Quota Exhaustion (`HTTP 429`) at 10k Books
- **Symptom**: Indexing `1,000` books succeeded; scaling to `10,000` books hit Google AI free-tier limits (`HTTP 429`), and runtime semantic search depended on live embedding calls.
- **Root Cause**: Unbounded API coupling for offline batch ingestion AND hot-path queries.
- **Fix**: Built `--provider local` in [scripts/ingest.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/ingest.py) (`384d` `BAAI/bge-small-en-v1.5` via ONNX `fastembed` + `384d` NumPy Randomized SVD -> normalized `768d`), persisted `scripts/.cache/embeddings_bge768.jsonl` (`69.12 MB`), and generated `20,461` compositional `term_vectors` + Rocchio PRF centroids so live queries consume **zero** embedding tokens.

### Case Study 2: Neo4j AuraDB Free Quota Engineering (`200k` Nodes / `400k` Relationships)
- **Symptom**: Risk of exceeding AuraDB Free's hard limit when enriching `10,000` books with semantic book similarity and subject co-occurrence edges.
- **Root Cause**: Computing `top_k = 10` `SIMILAR_TO` edges and `min_co = 1` subject pairs scales quadratically ($O(N^2)$).
- **Fix**: Parameterized [scripts/enrich_graph_and_index.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/enrich_graph_and_index.py) with clean thresholds (`top_k_sim = 3`, `sim_threshold = 0.82`, `min_subj_co = 3`, `max_subj_edges = 1500`). Final live Neo4j counts: **`46,333` nodes (`23%`)** and **`146,381` relationships (`36.6%`)**: safely inside AuraDB Free!

### Case Study 3: `"How many books published by Springer?"` Returned `4` Instead of `1,541`
- **Symptom**: Asking *"How many books their published by Springer?"* reported `4` books instead of `1,541` visible in Excel's CSV filter (`publishercode = Springer`).
- **Root Cause**: `fallbackPlanQuery` regex in [gemini.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/gemini.ts) failed to match publisher-only count phrasings (`published by <Publisher>`), dropping the query into standard `semantic_rag` (top-k retrieval!) instead of `count_aggregate`.
- **Fix**: Updated both `planLibraryQuery` prompt rules and `fallbackPlanQuery` regexes to route publisher-only counts to `runExactAggregation` ([turso.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/turso.ts) `sqlAggregateAuthorPublisher` + [neo4j.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/neo4j.ts) `graphCountAuthorBooks`). Verified result: **`1,541` exact `"Springer"`** + **`1,711` across all Springer imprints**.

### Case Study 4: `"How many books authored by Agrawal?"` (`12` vs `17` vs Excel `29` Cells)
- **Symptom**: System counted `12`; Excel `Find All` for `"Agrawal"` showed `29 cell(s) found`.
- **Root Cause Forensic Audit** across all `10,000` CSV rows:
  1. Excel's `29` cells were NOT 29 distinct books: they covered **`18` distinct `biblionumber` records** (with `11` duplicate hits across columns like `title`, `statement_of_responsibility_245c`, `general_notes_500a` on the same books, plus `1` record `229002` mentioning `Agrawal` only inside `abstract_summary_520a`).
  2. Of the `17` genuine authored/edited/translated works, **`12`** appeared in `author` (`100$a`) or `additional_authors_700a` (`700$a`), while **`5`** (`244482`, `168016`, `136053`, `133517`, `138319`) appeared **only inside MARC `statement_of_responsibility_245c`**!
- **Fix**: Updated `sqlAggregateAuthorPublisher` in [turso.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/turso.ts) to match `(b.authors_norm LIKE ? OR LOWER(b.statement_of_responsibility) LIKE ?)` and added `authored|written by` regex support in [gemini.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/gemini.ts), yielding the verified exact **`17`** books (`19` copies).

### Case Study 5: Devanagari & Hinglish Queries (`रवीन्द्रनाथ के नाटक`, `"Mujhe Python ki Books Chaiye"`)
- **Symptom**: Devanagari tokens were stripped out by ASCII `[a-z0-9]`, `"रवींद्रनाथ"` (anusvara variant) returned `0`, `"Ravindra Ke Natak"` drifted from `"Rabindranath Ke Natak"`, and `"Mujhe Python ki Books Chaiye"` got spell-corrected to `"moshe Python ki Books chain"`!
- **Root Cause**: Non-ASCII Unicode stripping (`\u0900-\u097F` deleted) + English-only stopword & spell-check lists.
- **Fix**: Built [src/lib/multilingual.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/multilingual.ts) and mirrored it in [python_engine/server.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/python_engine/server.py): full Devanagari range tokenization preserving combining matras/virama, nasal conjunct normalization, algorithmic transliteration with Hindi final schwa deletion, `b<->v` + `-nath` phonetic expansion, Hindi academic concept hints, and Hinglish stopword/spellcheck immunity.

### Case Study 6: Invisible Soft Aurora Behind Opaque `<body>` & Frosted Contrast Balance
- **Symptom**: `AuroraBackdrop` (`-z-10`) vanished completely on white screen because `html, body` carried opaque `#f8fafc`; after making cards `0.38` transparent over bright violet aurora, text readability dropped.
- **Fix**: Made `body` transparent (`globals.css`), placed `AuroraBackdrop` at `z-0`, lifted page `<main>` sections to `z-10`, balanced CSS custom properties (`--glass-panel-top: 0.86`, `--glass-card-top: 0.84`, `--glass-blur: 18px`), and documented exact knobs in `globals.css` and `AuroraBackdrop.tsx`.

### Case Study 7: Frozen Navigation Feedback Before Book Detail Page Mounts
- **Symptom**: Clicking a book cover or `Read More` left the UI visually frozen while Next.js loaded `/books/[biblionumber]` and queried Neo4j + Turso.
- **Fix**: Created instant global custom-event overlay [BookRouteLoader.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/BookRouteLoader.tsx) + App Router [loading.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/books/%5Bbiblionumber%5D/loading.tsx) + frosted `BookDetailPageSkeleton`, plus centered mobile `BookCard` layout (`Cover -> Title -> Author -> Availability -> Read More`).

### Case Study 8: Google OAuth Rejection on Private LAN IPs (`192.168.56.1`)
- **Symptom**: Google OAuth rejected callback URLs using local VirtualBox/LAN IPs.
- **Fix**: Added live editable `googleRedirectUri` in `/admin` -> **Config & Access** (`resolveGoogleRedirectUri()` + private-IP check in `admin-auth.ts`) + HMAC-SHA256 `admin_sessions` database session revocation.

---

## Part 2: Scaling Blueprint: From 10,000 to 3,00,000 Books (3 Lakhs)

Scaling `30x` (from `10k` to `300k` books) changes **memory geometry, Big-O scan complexity, and cloud free-tier caps**. Let's calculate the exact numbers so there is zero guesswork!

### 1. Exact Quantitative Capacity Table (`10k` -> `300k`)

| Component | Math Formula (300,000 Books) | Exact Size @ 300k | Free Tier Status |
| :--- | :--- | :---: | :--- |
| **Raw Embeddings Matrix (`float32`)** | $300{,}000 \times 768 \times 4\text{ bytes}$ | **`921.6 MB`** (`230.4 MB` if `int8` quantized!) | Needs `2-4 GB` container RAM |
| **Compositional `term_vectors`** | Heaps' Law ($V \propto N^{0.45}$): ~`35k-45k` terms $\times 768 \times 4\text{ B}$ | **`~108-138 MB`** | Fits easily in RAM & SQL! |
| **Book Metadata JSON (`books_meta.json`)** | $30\times 12.04\text{ MB}$ (`~1.1 GB` Python dicts in RAM!) | **`~361 MB` disk / `~1.1 GB` RAM** | Should move to on-demand SQL/SQLite hydration instead of full-JSON RAM load! |
| **Turso Storage (Rows + FTS5 + Vectors)** | $30\times (\text{rows} + \text{FTS5} + 3072\text{ B vec})$ | **`~3.3 - 4.8 GB`** | Fits Turso `9 GB` Starter storage (DiskANN index needed for latency!) |
| **Neo4j Nodes** | Books (`300k`) + Authors (`~210k`) + Subjects (`~280k`) + Class/Series/Pub (`~110k`) | **`~900,000` nodes** | Exceeds AuraDB Free (`200k` cap) |
| **Neo4j Relationships** | Subjects (`~975k`) + `WROTE` (`~425k`) + `SIMILAR_TO` (`~750k`) + `HELD_AT`/`DISC`/`COLLAB` | **`~3.4M - 4.2M` edges** | Exceeds AuraDB Free (`400k` cap) |

Notice something subtle and important in that table:
**`term_vectors` does NOT grow `30x`!** Because university vocabulary repeats heavily across 300,000 books (Heap's Law: $V \approx k N^\beta$, $\beta \approx 0.45$), vocabulary only grows ~`2x` (`20,461` -> `~42,000` terms). That means our **Zero-Quota Term-Vector query projection stays tiny and sub-15ms even at 3 Lakh books!**

---

### 2. What Breaks First at 300,000 Books & Exact Engineering Upgrades

#### Upgrade 1: Replace Exact Linear Vector Scan With ANN (`FAISS HNSW` / `pgvector HNSW` / `DiskANN`)
- **Why exact scan breaks**:
  - At 10k rows, `vector_distance_cos` linear scan takes `~35ms`. At `300k` rows (`30x`), linear scan jumps to **`> 1,000ms`**!
  - Similarly in [enrich_graph_and_index.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/enrich_graph_and_index.py), multiplying `emb_matrix @ emb_T` over 300k books checks $300{,}000^2 = 9 \times 10^{10}$ pairs (`~360 GB` if materialized!).
- **Exact Upgrade**:
  1. **Search-time (`python_engine/server.py`)**: Swap `self.emb_matrix @ qvec` with **FAISS HNSW (`faiss.IndexHNSWFlat(768, 32)`)** or **`IndexIVFPQ`** (compressed `~230 MB` RAM!). Query complexity drops from $O(N)$ (`300,000` dot products) to $O(\log N)$ (**`< 3 ms`**!).
  2. **Graph enrichment (`SIMILAR_TO`)**: Index the 300k vectors in FAISS once and query `index.search(emb_matrix[start:end], 4)` in 5,000-row batches: finding all top-3 `SIMILAR_TO` links across 300k books in under 2 minutes with < 2 GB RAM!
  3. **Cloud Serverless DB**: Ensure Turso's **DiskANN (`books_vec_idx`)** is active on a paid plan OR migrate the primary SQL+Vector store to **PostgreSQL + `pgvector` (`CREATE INDEX USING hnsw (embedding vector_cosine_ops)`) + `tsvector` GIN full-text index** (both support 300k+ vectors under `15ms`!).

#### Upgrade 2: Neo4j AuraDB Free -> Self-Hosted Neo4j Community / Memgraph / Aura Pro
- At `~45k-50k` books, AuraDB Free's `200k` node / `400k` relationship ceiling is reached.
- Because `src/lib/neo4j.ts` and `python_engine/server.py` use clean standard Cypher over Neo4j's HTTP Query API v2 (or Bolt), migrating takes **zero Cypher rewrites**:
  - Run **Neo4j Community Edition** (Docker on a `4-8 GB` RAM VPS, `$0` software license) or **Memgraph** or **Neo4j AuraDB Professional**, and update `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`.
- Also add Full-Text Cypher index on `Subject(name_norm)` (`CREATE FULLTEXT INDEX subject_ft FOR (s:Subject) ON EACH [s.name_norm]`) so `WHERE s.name_norm CONTAINS kw` stays `< 5ms` even with `280,000` Subject nodes!

#### Upgrade 3: Lean Python Metadata Hydration (Do Not Load 360 MB JSON into RAM)
- Notice our Next.js orchestrator `tryPythonSearchEngine()` in `src/lib/search-engine.ts` **already** re-hydrates the returned top `20` `biblionumber` IDs from Turso (`getBooksByBiblionumbers(ids)`)!
- At 300k scale, Python `server.py` only needs **`biblionumbers`, compressed FAISS/BM25F inverted index, and lightweight filter columns (`years`, `branches`, `collections`)** (`~450-600 MB` RAM instead of `1.5+ GB`), leaving full abstracts/barcodes/covers in PostgreSQL/Turso!

#### Upgrade 4: Incremental Delta Sync Instead of `--reset`
- Re-embedding 300,000 books on CPU takes `~8-10 hours` (or `~12 minutes` on 1 GPU with `fastembed` CUDA). You only ever want to do that **once**!
- Daily Koha catalog updates (new arrivals, altered circulation counts, modified call numbers) should run an **Incremental Delta Sync**:
  1. Export only Koha records updated since `last_sync` (via Koha SQL `timestamp` or OAI-PMH).
  2. Reuse the **fitted SVD projection matrix** (`V_T`, saved alongside initial ingest in `.cache/svd_components.npz`) to project only the newly added 50-500 books cleanly into the exact same `384d` SVD subspace alongside `BAAI/bge-small-en-v1.5`!
  3. Run `INSERT OR REPLACE` in SQL/Turso, `MERGE` in Neo4j, and `index.add()` into FAISS: finishing daily updates in seconds!

---

## 3. Target Production Topology at 3,00,000+ Volumes

```text
Patrons (Mobile / Web)
  │
  ▼ HTTPS
Next.js 15 App (Vercel Edge / Node.js)
  │   ├── Aurora Glassmorphism UI, Mobile Cards, Admin Console (/admin)
  │   ├── Zero-Token Primary Search (Gemini called ONLY on "Get Reading Summary")
  │   └── Redis / Upstash cache for repeated hot search queries & facets
  │
  ├──► Search & Vector Tier (4-8 GB RAM Cloud VM / Fly.io / Render)
  │      ├── Python Search Service (Gunicorn -w 4 / FastAPI + FAISS HNSW + SQLite FTS5)
  │      └── Neo4j Community Edition / Memgraph (~900k Nodes, ~4.0M Relationships)
  │
  └──► System-of-Record Database
         ├── PostgreSQL (pgvector HNSW + tsvector GIN) OR Turso Pro (DiskANN + FTS5)
         └── Nightly Koha Delta Sync Cron (BGE-small + saved SVD projection -> Upsert)
```

With that blueprint, **zero algorithms have to be thrown away**: the exact same hybrid fusion math (`BM25F + 768d Cosine + Multi-Hop GraphRAG + RRF k=40`), exact `count_aggregate`, multilingual Devanagari/Hinglish normalizer, and grounded on-demand Gemini summaries scale effortlessly from **10,000** books to **3,00,000+ books**.
