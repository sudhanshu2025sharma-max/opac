# Study Notes 02: Embeddings, Cosine Similarity & Zero-Quota 768-Dim Semantic Search

> **Study Goal**: Master **what embeddings are from first principles**, how **Cosine Similarity** works geometrically and algebraically (with a worked numerical example), why cloud embedding APIs hit walls at 10,000 books, how our local **`BAAI/bge-small-en-v1.5` (384d) + Randomized SVD (384d)** builds `768`-dimensional vectors for free, and how **`term_vectors` (`20,461`)** + **Rocchio PRF** power semantic search at runtime with zero API calls.

---

## 1. What Is an Embedding? (Building True Intuition)

Imagine trying to tell a computer whether two books are similar:
- Book 1: *"Deep Learning with Python"*
- Book 2: *"Neural Networks and Backpropagation Algorithms"*

Look at their titles character by character: **they do not share a single non-stopword word!** Exact keyword search (`LIKE '%deep learning%'`) completely misses Book 2!

To fix this, we want a mathematical function $f(\text{text}) \rightarrow \mathbb{R}^d$ that maps any sentence or book description onto a **list of $d$ coordinates** (a vector) such that:
> **Books about related ideas land near each other in coordinate space, even when they use different words.**

### A Concrete 3D Mental Model (Before Going to 768D)
Pretend every coordinate axis corresponds to a latent concept:
- Axis 1 = *Computer Science / Programming*
- Axis 2 = *Mathematics / Theory*
- Axis 3 = *Literature / Drama*

Then three books might look like:
- Book 1 (*Deep Learning with Python*): `[0.90, 0.42, 0.01]`
- Book 2 (*Neural Networks and Backpropagation*): `[0.85, 0.51, 0.02]`
- Book 3 (*Rabindranath ke natak*): `[0.02, 0.03, 0.99]`

In reality, neural networks don't limit themselves to 3 hand-labeled axes; they learn **`384` or `768` continuous semantic features** simultaneously during pre-training across hundreds of millions of academic papers, books, and web documents.

---

## 2. Cosine Similarity: The Math Behind Semantic Ranking

Once every book $b$ has a `768`-dimensional vector $\mathbf{d}_b$ and the user's query has a `768`-dimensional vector $\mathbf{q}$, how do we rank which books match best?

### Why NOT Euclidean Distance ($\|\mathbf{q} - \mathbf{d}\|$)?
Suppose Book X is a 10-word title *"Python Programming"* and Book Y is a 200-word textbook description talking extensively about Python. Unnormalized word vectors might have very different magnitudes (lengths), causing Euclidean distance to think a short irrelevant snippet is "closer" to a short query than a thorough textbook.

**Cosine Similarity** ignores vector magnitude and measures **only the angle $\theta$** between the two arrows:

$$
\text{sim}(\mathbf{q}, \mathbf{d}) = \cos(\theta) = \frac{\mathbf{q} \cdot \mathbf{d}}{\|\mathbf{q}\| \, \|\mathbf{d}\|} = \frac{\sum_{i=1}^{768} q_i d_i}{\sqrt{\sum_{i=1}^{768} q_i^2}\sqrt{\sum_{i=1}^{768} d_i^2}}
$$

### Worked Numerical Example (Hand Computation!)
Let's calculate Cosine Similarity step by step on our 3D example above with query vector $\mathbf{q} = [0.80, 0.60, 0.00]$ (AI/Math query):

1. Check norm of $\mathbf{q}$: $\|\mathbf{q}\| = \sqrt{0.80^2 + 0.60^2 + 0^2} = \sqrt{0.64 + 0.36} = \mathbf{1.0}$ (already a unit vector!).
2. Compare against **Book 2** $\mathbf{d}_2 = [0.85, 0.51, 0.02]$:
   - Norm $\|\mathbf{d}_2\| = \sqrt{0.7225 + 0.2601 + 0.0004} = \sqrt{0.983} \approx 0.9915$
   - Dot product $\mathbf{q} \cdot \mathbf{d}_2 = (0.80)(0.85) + (0.60)(0.51) + (0)(0.02) = 0.680 + 0.306 = \mathbf{0.986}$
   - $\cos(\theta) = \frac{0.986}{1.0 \times 0.9915} \approx \mathbf{0.994}$ (nearly $0^\circ$ angle = **99.4% alignment**!)
3. Compare against **Book 3** $\mathbf{d}_3 = [0.02, 0.03, 0.99]$:
   - $\|\mathbf{d}_3\| \approx 0.9907$
   - Dot product $\mathbf{q} \cdot \mathbf{d}_3 = (0.80)(0.02) + (0.60)(0.03) + 0 = 0.016 + 0.018 = \mathbf{0.034}$
   - $\cos(\theta) \approx \mathbf{0.034}$ (nearly $90^\circ$ perpendicular = **3.4% unrelated**!)

### Optimization Trick: L2 Normalization
When we **L2-normalize** every vector once at ingestion time (`vec = vec / np.linalg.norm(vec)`), its denominator $\|\mathbf{d}\|$ is guaranteed to equal **`1.0`**.
At search time, Cosine Similarity simplifies to a pure **dot product** $\mathbf{q} \cdot \mathbf{d}$: no square roots, no divisions!
In `python_engine/server.py`, scoring all `10,000` books takes ONE BLAS matrix-vector call (`< 1 ms`):

```python
sims = self.emb_matrix @ qvec   # (10000, 768) @ (768,) -> (10000,)
```

---

## 3. Why We Switched From Gemini API to Local `768d` Hybrid Embeddings

Initially, `scripts/ingest.py --provider gemini` sent book documents to Google's `gemini-embedding-001` API (`outputDimensionality = 768`).
At `1,000` books, it worked in ~5 minutes. When we scaled to the full **`10,000`-row CSV**, two things happened:
1. **Free-tier API Quota Exhaustion (`HTTP 429`)**: Embedding 10,000 records hit daily and per-minute quota ceilings.
2. **Runtime Search Coupling**: Calling `gemini-embedding-001` on every live student query would break whenever quota ran out or add 300-600ms network latency.

### Our Zero-Quota 768-Dim Hybrid Design (`generate_local_embeddings`)
Instead of changing our database schema (`embedding F32_BLOB(768)`), we designed a **100% free local hybrid embedding** in [ingest.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/scripts/ingest.py) (lines 232-333) that runs entirely on your CPU with ONNX + NumPy:

```text
Book Record Metadata
  ├── Branch 1: BAAI/bge-small-en-v1.5 (ONNX fastembed) ──► 384d normalized vector (bge_u)
  │     Captures neural semantics, synonyms, natural phrasing ("ml" <-> "neural networks")
  │
  └── Branch 2: Corpus Randomized SVD (NumPy)          ──► 384d normalized vector (svd_u)
        Captures exact catalog-wide TF-IDF co-occurrence across all 10,000 books
  │
  ▼ Concatenation + Energy Balance + L2 Normalization
  combined = normalize( concat([ 0.82 * bge_u, 0.57 * svd_u ]) )  ──► Exact 768d Unit Vector!
```

### Deep Dive Into Both Halves (Study Check!)

1. **Why `BAAI/bge-small-en-v1.5` (`384d`) via `fastembed`?**
   - BGE (BAAI General Embedding) ranks among the highest-accuracy lightweight dense retrieval models.
   - Using `fastembed` runs the quantized ONNX model directly on CPU threads without needing heavyweight PyTorch CUDA installs.
   - Notice we prefix documents with `"passage: ..."` (required by BGE retrieval convention), cap inputs cleanly to high-signal fields (`title`, `subtitle`, `author`, `subjects`, `abstract[:110]`, max `200` chars), and **sort missing books by text length** before batching (`batch_size = 16`) so ONNX doesn't waste time padding short titles to match long abstracts!

2. **Why add `compute_svd_384_matrix()` (`384d` Randomized SVD)?**
   - Small 384d general-purpose models sometimes compress rare academic library jargon (like specific chemical names, Indian author clusters, or UDC course keywords) too aggressively.
   - **Latent Semantic Analysis (LSA / SVD)** across our exact `10,000` university books keeps `4,500` domain vocabulary tokens (`2 <= df <= 45% * N`), weights them with sublinear TF-IDF $(1 + \log(\text{tf})) \cdot \text{idf}$ (boosting `title` 2x and `subjects` 2x), and runs **Randomized SVD** (`k = 384 + 16 = 400`, Gaussian projection $Y = X \Omega$, QR factorization $Q$, small SVD on $B = Q^T X$: finishing all 10,000 books in ~2 seconds!).
   - Multiplying singular components by $\sqrt{\sigma_i}$ balances variance smoothly across components.

3. **Why `[0.82 * bge_u, 0.57 * svd_u]`?**
   - Notice $(0.82)^2 + (0.57)^2 = 0.6724 + 0.3249 \approx 1.0$.
   - Because `bge_u` occupies dims `0..383` and `svd_u` occupies dims `384..767`, they are orthogonal! Their squared weights directly set the **cosine contribution ratio: ~67% neural semantics + ~33% exact corpus LSA geometry**.

---

## 4. How Embeddings Are Saved, Cached & Loaded Everywhere

| Artifact / Store | Format | Size / Shape | Purpose |
| :--- | :--- | :--- | :--- |
| **`scripts/.cache/embeddings_bge768.jsonl`** | Line-delimited JSON | `69.12 MB` (`10,000` lines) | Incremental crash-safe checkpoint during ingestion (if stopped at 4,000 books, resuming skips the first 4,000!) |
| **`scripts/.cache/search_index.npz`** | Compressed NumPy binary | `79.11 MB` (`(10000, 768)` + `(20461, 768)`) | Instant startup RAM matrix loaded by `python_engine/server.py` |
| **Turso `books.embedding`** | SQLite `F32_BLOB(768)` | `10,000` vectors (`vector32(?)`) | Serverless vector storage queried via `vector_top_k('books_vec_idx', ...)` or `vector_distance_cos(...)` |
| **Turso `term_vectors`** | SQLite `F32_BLOB(768)` | **`20,461`** term/bigram vectors | Powers zero-quota query vector synthesis in TypeScript on Vercel |
| **Neo4j `SIMILAR_TO`** | Weighted graph edges | **`8,292`** edges (`score >= 0.82`) | Materializes the strongest cosine neighborhoods directly inside the Knowledge Graph |

---

## 5. How a Live User Query Gets Embedded With ZERO External API Calls

Think carefully: during a user's search on Vercel, **neither Gemini nor ONNX `fastembed` runs**. So how do we produce a `768d` query vector $\mathbf{q}$ in milliseconds?

`enrich_graph_and_index.py` builds a **Compositional Term Vector Space** (`20,461` unigrams + 2-word bigrams whose document frequency `df` lies between `3` and `42% * N`, prioritizing unigrams cleanly):

### Offline Construction of `term_vectors`
For each term $t$ (e.g., `"python"` or `"machine learning"`):
1. Find all books $D_t$ whose `title + subtitle + subjects + discipline + authors + abstract[:600]` contain $t$.
2. Average their normalized `768d` embeddings and re-normalize to unit length:

$$
\mathbf{v}(t) = \text{normalize}\left(\frac{1}{|D_t|}\sum_{b \in D_t} \mathbf{e}_b\right), \quad \text{idf}(t) = \ln\left(\frac{N + 1}{|D_t| + 1}\right) + 1
$$

### Online Query Composition (`semantic_search` / `computeTermVectorFromTurso`)
When a patron searches `"machine learning python"`:
1. Generate candidate phrases: bigrams `["machine learning", "learning python"]` + unigrams `["machine", "learning", "python"]`.
2. Look up matching vectors in `term_vectors` (RAM in Python or `WHERE term IN (...)` in Turso).
3. Weight each matched vector by $\text{idf}(t) \times (\text{1.6 if bigram else 1.0})$: rewarding specific multi-word concepts `"machine learning"` 60% more than ambiguous `"learning"`:

$$
\mathbf{q}_{\text{term}} = \text{normalize}\left(\sum_t w_t \cdot \text{idf}(t) \cdot \mathbf{v}(t)\right)
$$

### Fallback 3: Rocchio Pseudo-Relevance Feedback (`computeSemanticCentroidFromBooks`)
What if `hits == 0` (every query word was unseen or Devanagari without direct English term-vector match)?
Both engines automatically take the top `seed_ids` already discovered by Exact Match, BM25F, and GraphRAG (`seed_ids[:4]`), weight them by rank $w_i = \frac{1}{1 + 0.35 i}$, average their `768d` book vectors into a **Rocchio centroid**, and scan the `768d` matrix for conceptually neighboring books!

### Fallback 4: Turso Vector Execution Path (`vectorSearch` in `turso.ts`)
1. First attempts DiskANN approximate nearest neighbors:
   `FROM vector_top_k('books_vec_idx', vector32(?), ?) AS vt JOIN books b ON b.rowid = vt.id`
2. If `books_vec_idx` is missing (for instance, skipped on a quota-limited tier), seamlessly catches and executes an **exact cosine scan** directly inside Turso's native SQL engine (`1.0 - vector_distance_cos(b.embedding, vector32(?))`), taking ~35ms across all `10,000` rows!

---

## 6. Quick Concept Check (Study Self-Test)

1. *Why can't we compare a `384d` BGE query vector against a `768d` stored book vector directly using `fastembed` at runtime on Vercel?*
   **Answer**: Because `384 != 768`, and dimensions `384..767` hold corpus-specific SVD coordinates! By instead composing queries from `20,461` pre-projected `term_vectors` (`768d`), the query vector natively lives in the exact same fused `BGE-384 + SVD-384` `768d` coordinate space: with zero model weights needed on Vercel.
2. *Why do we drop and rebuild `books_vec_idx` during 10k bulk ingestion?*
   **Answer**: Updating a DiskANN graph row-by-row 10,000 times causes heavy index churn and timeouts; inserting rows first and creating the index once is much faster.
3. *Why does Cosine Similarity remain bounded in `[-1, 1]` regardless of document length?*
   **Answer**: Because dividing by $\|\mathbf{q}\|\,\|\mathbf{d}\|$ (or L2-normalizing upfront) projects every vector onto the unit hypersphere of radius `1`.
