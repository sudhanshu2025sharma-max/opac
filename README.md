# LibGraph RAG — Hybrid Library OPAC & GraphRAG Copilot

A lightweight, serverless Library Information Retrieval & Discovery pipeline designed to replace rigid keyword-only OPACs. Combines **Turso (LibSQL)** native **FTS5 BM25F** + **768-dim DiskANN Vector Embeddings**, **Neo4j AuraDB GraphRAG**, an optional local **Python NumPy/FastEmbed Engine**, and **Gemini** (`gemini-3.5-flash-lite`), deployable directly to **Vercel**.

For the complete 6-volume deep technical documentation suite (covering BM25/BM25F, Embeddings & Cosine Similarity, Knowledge Graph architecture, codebase file graph, solved issues, and 300k scaling), see **[docs/README.md](docs/README.md)**.

---

## Key Capabilities

1. **Any Access-Point Hybrid Retrieval + BM25F Ranking**:
   - Searches across Title, Subtitle, Authors (700$a + 100$a), Topical Subjects (650$a), Abstract (520$a), UDC/DDC Call Numbers, ISBN, Barcodes, Publisher, Series, Branch, and Collection codes.
   - Native SQLite FTS5 `bm25(books_fts, ...)` weighted across 9 access-point fields (BM25F-style) fused via **Reciprocal Rank Fusion (RRF)** with 768-dim cosine similarity (`vector_top_k`) and Neo4j GraphRAG neighborhood expansion.
2. **Natural-Language & Academic Recommendation Queries**:
   - *"I want books on python"*
   - *"Suggest any books related to computer science for BTech student"* (automatically expands subjects/UDC classifications like `004`/`681.3`/`519` and boosts `TB` textbooks & available copies).
3. **Exact Bibliometric / Counting Queries (Graph + SQL Router)**:
   - *"How many books are there of author Kip S Thorne?"*
   - *"How many publications of Shiban Kishen Koul in Springer?"*
   - Automatically routes counting/analytical queries to exact **Neo4j Cypher** + **Turso SQL** aggregation with normalized author/publisher matching and publisher breakdown.
4. **Neo4j AuraDB Anti-Pause Keepalive**:
   - `GET /api/health/keepalive` pings Neo4j (`MERGE SystemKeepalive`) and Turso (`SELECT COUNT(*)`) to prevent AuraDB Free's 72-hour auto-pause.
   - Configured in both `vercel.json` (daily Vercel Cron) and `.github/workflows/keepalive.yml` (every 12 hours via GitHub Actions).

---

## Local Setup & Ingestion

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure `.env`** (see `.env.example`):
   - `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_EMBED_MODEL`, `GEMINI_EMBED_DIM`
   - `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`
   - `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`, `NEO4J_DATABASE`

3. **Ingest metadata (1,000 test books or full 10,000)**:
   ```bash
   python scripts/ingest.py --limit 1000 --reset
   ```
   Embeddings are cached in `scripts/.cache/embeddings_768.jsonl` so interrupted runs resume seamlessly.

4. **Run locally**:
   ```bash
   npm run dev
   ```

---

## Deploying to Vercel from Git

1. Push this repository to GitHub (`.env` and `scripts/.cache/` are gitignored).
2. Import the repository in **Vercel** and add all variables from `.env.example` in **Project Settings → Environment Variables**.
3. Deploy — `vercel.json` automatically enables the daily `/api/health/keepalive` cron job.
4. *(Optional extra safety)* Add `APP_URL` (your deployed Vercel URL) to **GitHub Repository Secrets** so `.github/workflows/keepalive.yml` pings `/api/health/keepalive` every 12 hours.
