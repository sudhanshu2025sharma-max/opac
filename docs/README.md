# ScholarSearch Documentation Suite (Deep Engineering & Architecture Guide)

Welcome to the complete, multi-volume technical reference for **ScholarSearch**, our Hybrid GraphRAG Library OPAC built across Next.js 15, Python (Flask + NumPy + FastEmbed), Turso (LibSQL + FTS5 + 768d Vector Index), Neo4j AuraDB (Knowledge Graph), Google Gemini, and React Bits UI.

Unlike a short quickstart README, these volumes explain **every concept from first principles** (what embeddings are, why BM25F beats plain SQL `LIKE`, how cosine similarity works, how GraphRAG traverses multi-hop academic links, how all `src/` files and scripts connect like a Knowledge Graph, every production problem we hit and fixed, and the concrete math to scale from **10,000** books to **3,00,000+ (3 Lakh)** volumes).

---

## Documentation Volumes

| Volume | Topic Covered | Read This To Understand... |
| :--- | :--- | :--- |
| **[01 - System Overview & 10k Data Pipeline](./01-SYSTEM-OVERVIEW-AND-DATA-PIPELINE.md)** | Whole-system tour, Koha MARC21 columns, cleaning & ingestion pipeline | What the whole system does, how `koha_10000_complete_metadata.csv` (`53` MARC columns) is normalized, dual Python/Vercel execution paths, and Turso table schemas |
| **[02 - Embeddings & 768-Dim Semantic Search](./02-EMBEDDINGS-AND-SEMANTIC-SEARCH.md)** | Vectors, Cosine Similarity, `BAAI/bge-small` + SVD-384, Term Vectors & Rocchio PRF | What an embedding is intuitively & mathematically, why Gemini hit `429` quota, how we build `768d` vectors locally for free, how they import into Turso/`search_index.npz`, and how runtime search runs with zero API cost |
| **[03 - BM25, BM25F, RRF Fusion & Multilingual Search](./03-BM25-RANKING-AND-HYBRID-FUSION.md)** | Lexical ranking, RRF fusion, Exact Aggregation (`Springer`/`Agrawal`), Devanagari & Hinglish | Exact BM25/BM25F formulas & field weights, why RRF fuses mismatched score scales cleanly, SQL + Graph count aggregation, and how Hindi/Hinglish queries (`रवीन्द्रनाथ के नाटक`, `Mujhe Python ki Books Chaiye`) resolve identically |
| **[04 - Knowledge Graph & Neo4j GraphRAG](./04-KNOWLEDGE-GRAPH-AND-GRAPHRAG.md)** | Graph schema (`46,333` nodes, `146,381` relationships), multi-hop Cypher, Keepalive | Every node label and relationship edge, how `SIMILAR_TO`/`RELATED_TO`/`COLLABORATED_WITH` links are mined, how Cypher improves discovery, and how AuraDB keepalive prevents auto-pause |
| **[05 - Codebase Knowledge Graph, UI & Admin Security](./05-ARCHITECTURE-AND-CODE-KNOWLEDGE-GRAPH.md)** | File-to-file Knowledge Graph, React Bits UI, Soft Aurora/Glassmorphism, `/admin` Auth | Visual dependency map showing how every `.tsx`, `.ts`, and `.py` file talks to every other file, Glassmorphism CSS knobs, instant navigation loader, Google SSO + session revocation |
| **[06 - Production Problems Solved & Scaling to 3,00,000 Books](./06-PROBLEMS-SOLVED-AND-SCALING-TO-300K.md)** | Engineering war stories + 3 Lakh (300k) capacity blueprint | Every real bug encountered (`429` quota, Neo4j AuraDB limits, `Springer`, `Agrawal`, Hindi tokenization, opaque `body` hiding Aurora, route freezes) + exact RAM/disk/vector math to scale to 300k books |

---

## Live System Snapshot (Verified Counts in Catalog)

| Layer | Resource | Live Verified Value |
| :--- | :--- | :--- |
| **Source Metadata** | `koha_10000_complete_metadata.csv` | `10,000` bibliographic records, `53` Koha MARC columns (`6.68 MB`) |
| **Turso Cloud (LibSQL)** | `books` + `books_fts` + `term_vectors` | `10,000` books, `20,461` IDF-weighted semantic term vectors, `14,176` `book_authors` rows |
| **Local Python Binary Cache** | `scripts/.cache/search_index.npz` | `79.11 MB` compressed (`embeddings: (10000, 768)`, `term_vectors: (20461, 768)`) |
| **Neo4j AuraDB Graph** | Knowledge Graph Nodes & Relationships | **`46,333` nodes** across 10 labels & **`146,381` relationships** across 13 edge types |
| **API & UI** | Next.js 15 App Router + Flask Engine | Hybrid engine (`<15ms` local Python NumPy or `~35-60ms` Turso/Neo4j serverless fallback on Vercel) |

---

## Quick Local Commands

```bash
# 1. Start the Next.js web application (port 3000)
npm run dev

# 2. Start the accelerated Python GraphRAG & NumPy search microservice (port 8001)
npm run py:engine

# 3. Verify strict TypeScript types & production Next.js bundle
npm run typecheck
npm run build
```
