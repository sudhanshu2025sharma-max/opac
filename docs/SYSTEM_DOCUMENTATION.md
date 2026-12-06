# ScholarSearch: GraphRAG University Library OPAC System Documentation

## 1. Executive Summary

**ScholarSearch** is an intelligent University Library Online Public Access Catalog (OPAC) built with Next.js 15, Turso (LibSQL + FTS5 + 768-dim Vector Index), Neo4j AuraDB (Knowledge Graph), Google Gemini, Google Books Covers API, and an accelerated Python NumPy search microservice.

Unlike a traditional library catalog that only matches exact words in a title or author box, ScholarSearch understands **intent, academic abbreviations, spelling mistakes, conceptual similarity, and bibliometric graph relationships**, unifying all retrieval signals into one ranked result list with clear match scores and physical shelf availability.

---

## 2. Foundational Concepts (Explained Clearly)

### 2.1 What is an OPAC?
An **OPAC (Online Public Access Catalog)** is the search interface patrons and students use to discover physical books, journals, reference materials, and holdings across campus library branches (using identifiers like Biblio Number, ISBN, Barcode, Dewey Decimal / Universal Decimal Call Numbers, Subjects, and Shelving Locations).

### 2.2 What is RAG (Retrieval-Augmented Generation)?
Large Language Models (LLMs) on their own cannot see your university's private book holdings, call numbers, or checkout availability, and if asked directly they hallucinate fake titles or authors.

**Retrieval-Augmented Generation (RAG)** solves this in two steps:
1. **Retrieve**: Search your verified catalog database first using the user's query to pull real book records (title, author, ISBN, shelf location, available copy count, abstract).
2. **Generate (Grounded)**: Optionally pass ONLY those verified retrieved records to an LLM (`gemini-3.5-flash-lite`) with strict instructions never to invent books or counts outside the retrieved context.

In ScholarSearch, **retrieval runs on every search automatically**, while **LLM summary generation runs on demand** ("Summarize Recommended Titles") so normal searches stay fast, cheap, and immune to AI quota bottlenecks.

### 2.3 Why Hybrid Search? (Lexical vs. Semantic vs. GraphRAG)
No single search algorithm wins on every query:

| Search Technique | How It Works | Best Used For | Blind Spot |
| :--- | :--- | :--- | :--- |
| **Exact Access-Point** | Exact SQL/ID matching on `biblionumber`, `isbn`, `barcodes`, `call_numbers` | `"9783030754389"`, call numbers | Fails on topic/concept searches |
| **BM25F Lexical** | Multi-field Term Frequency & Inverse Document Frequency with field weights | Specific titles, authors, exact keywords | Misses synonyms (`"ml"` vs `"machine learning"`) |
| **Semantic Vector (768d)** | Encodes meaning as a `768`-number coordinate point and measures Cosine Similarity | Conceptual queries (`"python for engineers"`) | Can drift away from exact author/ISBN precision |
| **Neo4j GraphRAG** | Multi-hop traversal across explicit entities (`Book`, `Author`, `Subject`, `Discipline`, `Classification`, `Branch`) | Interdisciplinary topics, counting author publications, textbook targeting (`TB` collection) | Needs structured taxonomic links to shine |

ScholarSearch combines **all four signals** simultaneously using **Reciprocal Rank Fusion (RRF)** and weighted score combination.

### 2.4 How Our 768-Dim Semantic Search Works Without Hitting API Quotas
Calling an external embedding API (`gemini-embedding-001`) on every user keystroke fails under free-tier quotas (1,000 requests/day -> `429 Quota Exceeded`) and prevents indexing large catalogs for free.

Our system solves this permanently using a local ONNX + NumPy pipeline built by `scripts/ingest.py --provider local` and `scripts/enrich_graph_and_index.py`:
1. **Local Hybrid `768`-Dim Embeddings (`BAAI/bge-small-en-v1.5` + `SVD-384`)**: Every catalog volume (`10,000 / 10,000` records) is embedded locally with zero API quota by fusing `384`-dim `BAAI/bge-small-en-v1.5` neural Transformer embeddings and `384`-dim NumPy randomized SVD corpus vectors into unified L2-normalized `768`-dim vectors stored in Turso (`F32_BLOB(768)`) and `scripts/.cache/search_index.npz` (`(10000, 768)` float32).
2. **Compositional Semantic Term Vectors (`20,461` terms & bigrams)**: For informative terms and 2-word phrases across all 10,000 books, we computed IDF-weighted centroids from the matching book vectors and stored all `20,461` unit vectors in BOTH `search_index.npz` and Turso's `term_vectors` table.
3. **Zero-Quota Query Projection at Search Time**:
   - **Local Python Engine**: Uses an inverted index (`self.term_docs`) for sub-5ms BM25F lookup and multiplies active query term vectors (`~2ms` in NumPy) against the `(10000, 768)` book matrix.
   - **Vercel / Serverless TypeScript Fallback**: Queries matching terms in `term_vectors`, builds the normalized `768d` query vector in ~15ms via `computeTermVectorFromTurso()`, and queries Turso using `vector_top_k` or exact `vector_distance_cos` (~35ms across all 10,000 books).
   - **Fallback Safety Net**: If a rare query contains unknown words, cached `query_embeddings` and Rocchio Pseudo-Relevance Feedback centroids (`computeSemanticCentroidFromBooks`) ensure retrieval works reliably without external embedding APIs.

### 2.5 How Our Knowledge Graph (GraphRAG) Works in Neo4j AuraDB
A relational database only stores rows in isolation. In **Neo4j AuraDB**, all `10,000` volumes are connected in an interconnected semantic web:

- **Nodes (`46,333` total)**:
  - `Book` (`10,000`), `Author` (`10,293`), `Subject` (`18,496`), `Classification` (`4,292`), `Series` (`2,098`), `Publisher` (`1,129`), `Discipline` (`10`), `Branch` (`9`), `Collection` (`5`), `SystemKeepalive` (`1`)
- **Relationships (`146,381` total enriched links)**:
  - `(:Book)-[:HAS_SUBJECT]->(:Subject)` (`32,497`)
  - `(:Subject)-[:PART_OF]->(:Discipline)` (`28,112`)
  - `(:Author)-[:WROTE]->(:Book)` (`14,174`)
  - `(:Book)-[:IN_DISCIPLINE]->(:Discipline)` (`12,655`)
  - `(:Book)-[:HELD_AT]->(:Branch)` (`10,709`)
  - `(:Book)-[:CLASSIFIED_AS]->(:Classification)` (`10,000`) and `(:Classification)-[:BELONGS_TO]->(:Discipline)` (`6,181`)
  - `(:Book)-[:PUBLISHED_BY]->(:Publisher)` (`9,999`)
  - `(:Book)-[:SIMILAR_TO]->(:Book)` (`8,292`, high-confidence cosine similarity `>= 0.82`)
  - `(:Author)-[:COLLABORATED_WITH]-(:Author)` (`5,542`)
  - `(:Book)-[:IN_COLLECTION]->(:Collection)` (`4,034`), `(:Book)-[:IN_SERIES]->(:Series)` (`3,652`)
  - `(:Subject)-[:RELATED_TO]-(:Subject)` (`534` high-frequency co-occurrence links)

During search, `graphRagExpand` executes a multi-branch Cypher union across `Subject`, `Subject-[:RELATED_TO]-Subject`, `Discipline`, `Classification`, and `Author`, boosting undergraduate textbooks (`TB`) when students search for course material.

### 2.6 How Scoring & Ranking Work (BM25F + Vector + GraphRAG + RRF)
For each candidate book `b`:
1. **RRF Score** (rank-based fusion, robust across differing score scales):
   `RRF(b) = k * [ 1.15/(k + rank_bm25) + 1.0/(k + rank_vector) + 0.85/(k + rank_graph) ]`, default `k = 40`.
2. **Weighted Direct Score**:
   `Direct(b) = w_bm25 * norm(BM25F) + w_vec * cosSim + w_graph * norm(GraphScore) + w_exact * ExactMatch`
   (Defaults: `w_bm25 = 0.38`, `w_vec = 0.34`, `w_graph = 0.28`, `w_exact = 0.55`, all live-tunable inside `/admin`).
3. **Final Combined Score**:
   `Final(b) = 0.42 * RRF(b) + 0.58 * Direct(b) + 0.14 * (TitleMatchPct / 100) + AvailabilityAndPopularityBoost`
4. **Displayed Percentages**:
   - **Title Match %**: Exact token + prefix + subtitle overlap ratio against core query words.
   - **Overall Match % (`similarityPercent`)**: `100%` for exact identifier hits (`ISBN`, `biblionumber`, `barcode`, `call_number`), otherwise consolidated semantic + lexical + graph percentage (`15%` to `99%`).

---

## 3. System Architecture & Technology Stack

### 3.1 Architecture Diagram
```text
Browser UI (Next.js 15 / React 19 / React Bits)
  |-- Home Catalog Showcase (CircularCarousel + CountUp + localStorage 12h cover cache)
  |-- Scopus-Style Search & Faceted Filters + Low-Rating Feedback Loop
  |-- Book Detail Page (/books/[biblionumber]) with 1-Hop Neo4j Neighborhood
  '-- Restricted Operations Console (/admin, Google SSO + Server-Side Sessions)
         |
         v
Next.js App Router API Layer (/api/chat, /api/search, /api/enhance, /api/summarize, /api/ratings, /api/admin/*)
  |-- Local High-Speed Path (when PYTHON_ENGINE_URL is reachable)
  |     '--> Python Flask + NumPy Service (python_engine/server.py on port 8001)
  |            |-- In-Memory Inverted Index 10-Field BM25F + Exact Access-Point
  |            |-- Vectorized (10000 x 768) Cosine Matrix Multiplication (~2ms)
  |            '-- Neo4j AuraDB HTTP Query API v2 Multi-Hop Traversal
  |
  |-- Serverless Cloud Path (Vercel Auto-Fallback when Python Engine is absent)
  |     '--> TypeScript Search Orchestrator (src/lib/search-engine.ts)
  |            |-- Turso FTS5 BM25F + SQL Exact Identifiers
  |            |-- Turso Compositional Term Vectors + vector_distance_cos (~35ms)
  |            '-- Neo4j AuraDB HTTP Query API v2 (graphRagExpand)
  |
  '-- Persistent Data & Telemetry Stores
        |-- Turso LibSQL Cloud: Catalog, FTS5, Embeddings, Covers, Logs, Ratings, Sessions, Config
        |-- Neo4j AuraDB Cloud: Knowledge Graph Nodes & Semantic/Citation Edges
        |-- Google Books API: Lazy cover resolution permanently cached back into Turso
        '-- Google Gemini API: Optional query planning (complex queries) & grounded summarization
```

### 3.2 File Map
- **Frontend Pages & Components**:
  - `src/app/page.tsx`: Main OPAC catalog interface, search bar with `Enhance Query`, Scopus sidebar filters, consolidated cards, overall search relevancy rating (`biblionumber: 0`) with automatic feedback prompt on low scores, React Bits `CountUp` catalog scope line, `Dock`, and discreet non-focusable (`tabIndex={-1}`) Admin trigger icon.
  - `src/app/books/[biblionumber]/page.tsx`: Detailed bibliographic record view showing holdings, call numbers, abstracts, cover art, and Neo4j related volumes/authors.
  - `src/app/admin/page.tsx` & `src/components/AdminDashboardClient.tsx`: Auth-protected Operations Console with 8 live modules and skeleton loaders (`src/components/Skeletons.tsx`).
  - `src/components/Neo4jGraphViewer.tsx`: Dark Neo4j-style interactive force-directed Graph / Table / Raw viewer with drag, zoom/pan, node highlight, and book subgraph expansion.
  - `src/components/BookFlipShowcase.tsx` & `src/components/reactbits/*`: Customized React Bits animated UI primitives (`CircularCarousel`, `CountUp`, `Dock`, `JellyRadio`, `LatticeLoader`, `PeekRating`, `SpotlightCard`, `FadeContent`).
- **Backend Core Libraries**:
  - `src/lib/search-engine.ts`: Query routing, typo correction (`resolveDidYouMean`), query enhancement (`cs` -> `computer science`, `btech` -> undergraduate textbook), Python Engine delegation + Turso live metadata hydration + Vercel fallback, RRF fusion, and async telemetry logging.
  - `src/lib/turso.ts`: LibSQL client, 10-column BM25F FTS5 query engine, `vectorSearch`, `computeTermVectorFromTurso`, `computeSemanticCentroidFromBooks`, author/publisher SQL aggregation, and cover persistence.
  - `src/lib/neo4j.ts`: Neo4j HTTP Query v2 client, `graphRagExpand` multi-hop Cypher, `graphCountAuthorBooks`, and `getBookNeighborhood`.
  - `src/lib/admin-auth.ts`: HMAC-SHA256 cookie signing, server-side `admin_sessions` database validation/revocation, `admin_users` email allowlist checks, passkey timing-safe check, and dynamic/editable Google OAuth Redirect URI resolver.
  - `src/lib/admin-telemetry.ts`: `search_logs`, `backend_logs`, and `system_config` management with 15-second cached runtime config reads.
- **Python Indexing & Search Microservice**:
  - `scripts/enrich_graph_and_index.py`: Offline builder generating `SIMILAR_TO`, `RELATED_TO`, `COLLABORATED_WITH`, `IN_DISCIPLINE`, `PART_OF`, `BELONGS_TO` in Neo4j and `20,461` `term_vectors` in Turso + `search_index.npz`.
  - `python_engine/server.py`: Flask + NumPy + Neo4j HTTP API service (`npm run py:engine`) serving `/health`, `/logs`, and `/search` while honoring live `weights` and `enableGraph` pushed from Next.js runtime config.

---

## 4. End-to-End Query Processing Walkthrough

1. **Typo & Abbreviation Normalization**:
   - `"I want boks on pyhton"` triggers Levenshtein distance `<= 2` against the catalog vocabulary -> suggests `Did you mean: "I want books on python"` and automatically retrieves using corrected tokens.
   - `"cs btech"` expands to `"computer science btech undergraduate textbook"` and adds DDC/UDC prefixes `["004", "005", "681", "519"]`.
2. **Intent Routing**:
   - **Author / Publisher Aggregation** (`"How many books are there of author Kip S Thorne?"`): Routes to exact SQL + Neo4j Graph Cypher aggregation (`count_aggregate`), even when LLM planner falls back to regex parsing (`fallbackPlanQuery`).
   - **Access-Point Lookup** (`"9783030754389"`): Matches ISBN/barcode/call-number with `exact = 1.0`, `similarityPercent = 100%`, and top rank.
   - **Semantic + GraphRAG Hybrid** (`"I want books on python"`): Fuses BM25F + 768d Term Vectors + Neo4j Subject/Discipline/Related traversal.
3. **Cover Art Caching**:
   - Missing covers (`cover_fetched = 0`) are resolved via Google Books API on demand (controlled by `enableCoverEnrichment`), written once to Turso `books.cover_url`, and reused from Turso and browser `localStorage` without repeated API calls.
4. **Feedback & Search Analytics**:
   - Every search records query, intent, top result, engine used, vector source, and latency in `search_logs`.
   - When patrons give a low search relevancy score (`<= lowRatingThreshold`, default 3 stars), an inline prompt collects qualitative feedback and flags it as `open` for review in `/admin`.

---

## 5. Authentication, Session Management & Admin Console (`/admin`)

### 5.1 Discreet Access Design
Patrons see no prominent login buttons. A subtle, non-focusable (`tabIndex={-1}`, `aria-hidden="true"`) settings icon in the top-right header opens `/admin`.

### 5.2 Multi-Layer Security Model
1. **Google OAuth 2.0 + Strict Email Allowlist**:
   - `/api/auth/google` redirects to Google with CSRF `state` cookie (`scholar_oauth_state`).
   - `/api/auth/google/callback` exchanges the code, fetches verified profile email, and checks `admin_users` (`active = 1`). Any unlisted Gmail account is blocked cleanly (`not_authorized`).
2. **Staff Passkey Sign-In**:
   - `/api/auth/login` checks allowlist membership AND verifies `ADMIN_PASSCODE` using `crypto.timingSafeEqual`.
3. **Server-Side Login Session Layer (`admin_sessions`)**:
   - Every login inserts a UUID row in `admin_sessions` (`email`, `role`, `provider`, `user_agent`, `ip_address`, `created_at`, `last_seen_at`, `expires_at`, `revoked`).
   - Every request to `/admin` or `/api/admin/*` validates BOTH the HMAC-SHA256 cookie signature AND `revoked = 0` + expiry inside Turso `admin_sessions`.
   - Administrators can view active sessions in **Config & Access** and click **Revoke** or **Revoke All Other Sessions** to immediately terminate sessions across browsers/devices.

### 5.3 Editable Google OAuth Redirect URI (Localhost vs. LAN IP vs. Vercel)
Google OAuth **rejects private LAN IPs** (such as `http://192.168.56.1:3000/api/auth/google/callback`) because they are not accessible over the public internet.
- Locally, open the app at `http://localhost:3000` (allowed by Google for dev) or use Passkey login.
- After deploying to Vercel, you receive a public HTTPS domain (e.g. `https://your-opac.vercel.app`). In `/admin` -> **Config & Access**, enter and save `https://your-opac.vercel.app/api/auth/google/callback` in the editable Redirect URI field (and register that identical URL under **Authorized redirect URIs** in Google Cloud Console).

---

## 6. Deployment & Scaling Guide (Vercel + 300,000+ Volumes)

### 6.1 Vercel Environment Variables
Add these variables in **Vercel Project Settings -> Environment Variables**:
- `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`
- `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`, `NEO4J_DATABASE`
- `GEMINI_API_KEY` and `GEMINI_MODEL` (e.g. `gemini-3.5-flash-lite`)
- `GOOGLE_BOOKS_API_KEY` (also compatible with `Google_Books_API_KEY`)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET`
- `ADMIN_EMAIL` (e.g. `sudhanshu2025sharma@gmail.com`) and `ADMIN_PASSCODE` (strong passkey)
- Optional: `PYTHON_ENGINE_URL` (only if deploying `python_engine/server.py` separately on Railway/Render/VM; leave unset on Vercel so Next.js automatically uses the built-in TypeScript + Turso Term Vectors + Neo4j HTTP fallback with zero network overhead).

### 6.2 Scaling to 300,000+ Books (3 Lakhs)
1. **Batch Embeddings Offline**: Run ingestion in chunks with local JSONL checkpoints; reuse `term_vectors` so user searches consume 0 external embedding tokens regardless of concurrency (100+ simultaneous users).
2. **Storage Options at Scale**:
   - **Current Cloud Free/Pro Setup**: Turso DiskANN vector index (`F32_BLOB`) + FTS5 + Neo4j AuraDB handles retrieval via indexed HTTP calls.
   - **Self-Hosted Open-Source Alternative**: PostgreSQL with `pgvector` (HNSW index) + `tsvector` GIN full-text index replaces Turso, Memgraph or self-hosted Neo4j Community Docker replaces AuraDB, and a quantized local `bge-small-en-v1.5` or `all-MiniLM-L6-v2` Python FastAPI worker removes all per-token API spend.

---

## 7. Local Development Quick Commands
- `npm run dev` : Start Next.js frontend & API server on `http://localhost:3000`
- `npm run py:engine` : Start optional accelerated Python NumPy + GraphRAG service on `http://127.0.0.1:8001`
- `npm run typecheck` : Verify strict TypeScript compilation (`tsc --noEmit`)
- `npm run lint` : Run ESLint checks
- `npm run build` : Production Next.js build check
