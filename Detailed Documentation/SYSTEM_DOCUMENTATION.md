# ScholarSearch Documentation Index

This file has been expanded into a **6-volume deep technical documentation suite** inside `docs/`.

Please start at **[docs/README.md](./README.md)** or jump directly to the volume you want:

1. **[01 - System Overview & 10k Data Pipeline](./01-SYSTEM-OVERVIEW-AND-DATA-PIPELINE.md)**: End-to-end architecture, Koha MARC21 columns (`53` fields), cleaning & Turso schema.
2. **[02 - Embeddings & 768-Dim Semantic Search](./02-EMBEDDINGS-AND-SEMANTIC-SEARCH.md)**: What embeddings are, Cosine Similarity math, `BAAI/bge-small` + SVD-384 local vectors, `term_vectors` (`20,461`), & Rocchio PRF.
3. **[03 - BM25, BM25F, RRF Fusion & Multilingual Search](./03-BM25-RANKING-AND-HYBRID-FUSION.md)**: BM25/BM25F formulas & field weights, RRF fusion (`k=40`), Exact Count Aggregation (`Springer`, `Agrawal`), Devanagari & Hinglish retrieval.
4. **[04 - Knowledge Graph & Neo4j GraphRAG](./04-KNOWLEDGE-GRAPH-AND-GRAPHRAG.md)**: Full live ontology (`46,333` nodes, `146,381` relationships), multi-hop Cypher traversals, & AuraDB keepalive.
5. **[05 - Codebase Knowledge Graph, UI & Admin Security](./05-ARCHITECTURE-AND-CODE-KNOWLEDGE-GRAPH.md)**: Visual file-to-file dependency Knowledge Graph, React Bits UI, Glassmorphism tuning knobs, loading screens, & Google SSO / sessions.
6. **[06 - Production Problems Solved & Scaling to 3,00,000 Books](./06-PROBLEMS-SOLVED-AND-SCALING-TO-300K.md)**: Engineering war stories + complete RAM, disk, FAISS/HNSW, Neo4j, and incremental pipeline blueprint for 3 Lakh volumes.
