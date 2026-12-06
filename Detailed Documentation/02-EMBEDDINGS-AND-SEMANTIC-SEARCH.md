# How ScholarSearch Builds and Uses Its 768-D Vectors

The easiest way to understand this part is to separate it into **two phases**:

1. **Offline preparation:** Build vectors for the books and a lookup table for words and phrases.
2. **Online search:** Turn a query into a vector using that lookup table, then find books with similar vectors.

```text
OFFLINE
Book text ──► BGE vector ──┐
                           ├──► 768-D book vector
Book text ──► SVD vector ──┘
                                │
                                ├──► Store book vectors
                                └──► Build vectors for terms and phrases

ONLINE
User query ──► split into words/phrases ──► look up their vectors
                                              │
                                              ▼
                                    combine into query vector
                                              │
                                              ▼
                                      find similar books
```

The goal is to avoid asking an external embedding service to encode every live query. The tradeoff is that the query vector is **constructed from the catalog’s stored term vectors**, rather than encoded from scratch by BGE.

---

## 1. What an embedding represents

An embedding is a fixed-length list of numbers representing text:

\[
f(\text{text}) = \mathbf{x} \in \mathbb{R}^d
\]

Here, \(d\) is the number of dimensions. The 3D example in your notes is a useful picture:

```text
[computer science, mathematics, literature]
```

But real embedding dimensions are **not usually labeled concepts** like “computer science” or “literature.” The model learns many interacting numeric patterns, and an individual dimension usually does not have a simple human-readable meaning.

The practical idea is:

> Texts that are related in the way the model has learned may have vectors pointing in similar directions.

This can help connect different wording, such as a query about “neural networks” and a book description about “backpropagation.” It does **not** guarantee that every paraphrase will match, or that a match is factually correct.

Also, “BGE is 384-dimensional” means its output has 384 numbers. It does not mean those numbers correspond to 384 individually understandable topics.

---

## 2. Cosine similarity: comparing vector directions

Let \(\mathbf{q}\) be the query vector and \(\mathbf{d}\) a book vector. Cosine similarity compares the angle between them:

\[
\operatorname{cosine}(\mathbf{q},\mathbf{d}) =
\frac{\mathbf{q}\cdot\mathbf{d}}
{\|\mathbf{q}\|\|\mathbf{d}\|}
\]

The dot product measures how much the vectors point in the same direction. Dividing by their lengths makes the score insensitive to simply scaling one vector up or down.

### The worked example

Your query vector is:

\[
\mathbf{q}=[0.80,0.60,0.00]
\]

Its norm is:

\[
\|\mathbf{q}\|=\sqrt{0.80^2+0.60^2}=1
\]

For Book 2, \(\mathbf{d}_2=[0.85,0.51,0.02]\):

- Dot product: \(0.80(0.85)+0.60(0.51)=0.986\)
- Book-vector norm: \(\sqrt{0.983}\approx0.9915\)
- Cosine: \(0.986/0.9915\approx\mathbf{0.9945}\)

That is a very close alignment **in this toy example**.

For Book 3, \(\mathbf{d}_3=[0.02,0.03,0.99]\):

- Dot product: \(0.80(0.02)+0.60(0.03)=0.034\)
- Book-vector norm: \(\sqrt{0.9814}\approx0.9907\)
- Cosine: \(0.034/0.9907\approx\mathbf{0.0343}\)

That vector is close to perpendicular to the query vector in this toy space.

**Important:** A cosine score of `0.9945` does not mean “99.45% relevant,” and `0.0343` does not mean “3.43% related.” Cosine is a geometric score, not a probability. Its useful range and thresholds depend on the model, the data, and the scoring pipeline.

Cosine is bounded by \([-1,1]\) because of the Cauchy–Schwarz inequality. The bound comes from the cosine formula; explicit normalization is an optimization, not the reason the formula is bounded.

### Why normalization helps

If both vectors are L2-normalized to length 1, then:

\[
\operatorname{cosine}(\mathbf{q},\mathbf{d})
= \mathbf{q}\cdot\mathbf{d}
\]

That makes the Python calculation simple:

```python
sims = self.emb_matrix @ qvec
```

This assumes the book rows and the query vector have been normalized appropriately. If the query is not normalized, the dot product is not itself the cosine—though for a fixed query, its extra length factor does not change the ranking of unit-length book vectors.

A useful related fact: **for unit vectors, cosine ranking and Euclidean-distance ranking are equivalent**:

\[
\|\mathbf{q}-\mathbf{d}\|^2=2-2(\mathbf{q}\cdot\mathbf{d})
\]

So cosine is not the only possible metric. It is convenient because it directly expresses directional similarity.

---

## 3. Why build a hybrid 768-dimensional book vector?

Your notes describe two 384-dimensional components for each book:

```text
Book text
  ├── BGE: learned text representation ───────► 384 values
  └── SVD: catalog-specific word patterns ────► 384 values
                                                   │
                                                   ▼
                                       join and normalize: 768 values
```

They are intended to complement each other.

### First half: BGE

`BAAI/bge-small-en-v1.5` gives a learned, general-purpose text representation. In the described pipeline, `fastembed` runs it locally through ONNX, so this work does not require a Gemini embedding API call.

The useful property is that the model can capture some relationships that are not just literal word overlap. But it is an **English-focused model**; strong Hindi, Hinglish, or spelling-error behavior should be tested rather than assumed.

One implementation detail to verify: BGE versions and libraries have specific query/document formatting conventions. A `passage:` prefix is not universally required for BGE and is often associated with other embedding-model conventions. Check the BGE model card and the `fastembed` version you are actually using. A prefix is part of the model input, so the convention matters.

### Second half: corpus SVD

The SVD component is built from the catalog itself. A simplified view is:

1. Make a matrix \(X\) with one row per book and one column per vocabulary term.
2. Fill it with weighted term counts, often using TF-IDF.
3. Reduce the matrix to a smaller number of latent dimensions with SVD.
4. Use each book’s resulting coordinates as its corpus-specific vector.

Sublinear term frequency, such as \(1+\log(\mathrm{tf})\), makes repeated occurrences count less dramatically than raw counts would. IDF gives more weight to terms that are less common across books. Title and subject boosts can make those fields more influential.

Randomized SVD approximates the important directions in a large matrix. In simplified form, it finds a smaller subspace that captures prominent patterns without calculating a full expensive decomposition. If the implementation requests 384 dimensions with 16 extra sampling dimensions, those extra dimensions help the approximation before it keeps the desired components.

This branch can capture patterns specific to your catalog. For example, terms that repeatedly occur in similar course books may end up near each other in its reduced space. But this is **not exact semantic understanding**: it is a low-rank approximation of corpus term patterns.

### What the weights mean

Suppose the two component vectors are separately normalized:

- \(\mathbf{x}\): BGE vector
- \(\mathbf{y}\): SVD vector

The fused vector is approximately:

\[
\mathbf{e} =
\operatorname{normalize}([0.82\mathbf{x},\;0.57\mathbf{y}])
\]

The components occupy separate blocks of coordinates, so those blocks are mathematically orthogonal. If both books use the same weights and unit-length component vectors, their fused cosine can be written as:

\[
\operatorname{cos}(\mathbf{e}_1,\mathbf{e}_2)
=
\frac{
0.82^2\operatorname{cos}(\mathbf{x}_1,\mathbf{x}_2)
+
0.57^2\operatorname{cos}(\mathbf{y}_1,\mathbf{y}_2)}
{0.82^2+0.57^2}
\]

Since \(0.82^2=0.6724\) and \(0.57^2=0.3249\), this is approximately a **67% BGE / 33% SVD** contribution—assuming the branches are unit-normalized as described. The weights are not exactly unit length together, but the final normalization accounts for that.

A crucial rule is:

> **Matching vector length is not enough. Query and book vectors must use the same coordinate system.**

A 384-D BGE query cannot directly be compared with a 768-D book vector. You could pad it with zeros, but then it would contribute only through the BGE half and ignore the SVD half. That would not be the intended hybrid comparison.

---

## 4. How term vectors let the query avoid an embedding API

The design you describe stores vectors for words and phrases in `term_vectors`.

For a term \(t\), the pipeline finds the books containing it, averages their book vectors, and normalizes the result:

\[
\mathbf{v}(t)=
\operatorname{normalize}
\left(
\frac{1}{|D_t|}
\sum_{b\in D_t}\mathbf{e}_b
\right)
\]

Here, \(D_t\) is the set of books containing the term.

This gives each term vector a useful interpretation:

> “A direction representing the average of the catalog books that use this term.”

It is **not** a BGE embedding of the word itself. It is a catalog-derived prototype.

### Composing a query

For the query:

```text
machine learning python
```

the search code may look up:

```text
machine
learning
python
machine learning
learning python
```

It then combines the vectors it finds:

\[
\mathbf{q} =
\operatorname{normalize}
\left(
\sum_t w_t\,\operatorname{idf}(t)\,\mathbf{v}(t)
\right)
\]

Here:

- `idf(t)` gives rarer terms more influence.
- \(w_t\) may give bigrams an extra boost, such as `1.6`.
- The final normalization makes the combined query vector unit length.

For example, with \(N=10{,}000\), a term appearing in 10 books gets a larger IDF than one appearing in 1,000 books:

\[
\operatorname{idf}(t)=\ln\left(\frac{N+1}{df(t)+1}\right)+1
\]

That can help distinguish a specific phrase from a very common word. But a rare term can also be noise, and bigram boosting is a heuristic—not a guarantee that every bigram is more important.

### What “zero quota” means here

The online process does not need to call Gemini or run BGE for each query. It looks up stored vectors, combines them, and searches against book vectors.

So “zero-quota semantic search” means **no external embedding-model API quota is needed for query-vector generation**. It does not mean there are no database requests, network costs, or computation. On Vercel, for example, the function may still call Turso to retrieve the matching term vectors.

This also explains a limitation: a query with words that do not exist in the term table may not produce a useful semantic vector. The system is building from its stored catalog vocabulary, not understanding every possible sentence as a fresh language model would.

---

## 5. Rocchio feedback: using initial search results as a starting point

Classical Rocchio relevance feedback combines the original query with vectors from relevant and non-relevant documents:

\[
\mathbf{q}' =
\alpha\mathbf{q}
+\beta\cdot\text{average relevant vectors}
-\gamma\cdot\text{average non-relevant vectors}
\]

The system described in your notes sounds like a simpler variation: if it has initial seed results, it averages the vectors of a few top books, with higher-ranked books receiving greater weight.

For the weights in your notes:

\[
w_i=\frac{1}{1+0.35i}
\]

the top four weights are roughly:

```text
rank 1: 1.000
rank 2: 0.741
rank 3: 0.588
rank 4: 0.455
```

This creates a **seed-book centroid**: a vector pointing toward the initial results, which can be used to find nearby books.

That can help when the query terms themselves have no stored term vectors but exact search, BM25F, or graph search found useful seeds. But there are two important limits:

- If the initial results are wrong, the centroid can expand in the wrong direction.
- If there are no seed books at all, there is nothing to average.

So this fallback does not invent a vector from nothing. It uses earlier retrieval as its starting point. Calling it “Rocchio” is reasonable as a broad analogy, but it may not be the full classical formula if it has no negative examples or original-query component.

---

## 6. How the vectors are searched

Once the system has a query vector, it can compare it with book vectors in different ways.

### In local Python

If `self.emb_matrix` has shape `(10000, 768)` and `qvec` has shape `(768,)`, then:

```python
sims = self.emb_matrix @ qvec
```

produces one score per book. That is about 7.68 million multiply-adds, and NumPy can perform them in optimized native code rather than a Python loop. The actual latency depends on hardware, memory, and what else the request does.

### In Turso

The described `vector_top_k` path uses a vector index to retrieve nearby vectors. An approximate nearest-neighbor index such as DiskANN is designed for speed, but it can return an approximation of the nearest results.

If that index is missing, the application can calculate cosine distance against all stored vectors instead. That may be exact but usually does more work. Claims like “35 ms across 10,000 rows” should be treated as benchmark results for a particular environment—not a guaranteed database property.

Vector search is one signal in ScholarSearch. Results can still be merged with exact matches, BM25F, and graph matches, then hydrated from Turso to show book details and availability.

---

## 7. What this design can and cannot promise

It can help with **conceptually related wording** and with finding books based on patterns in the catalog. It also avoids needing an embedding API for every live query.

It does **not** automatically guarantee:

- Reliable Hindi or Hinglish semantic search
- Translation between languages
- Typo correction
- A correct interpretation of an ambiguous word
- That a cosine score is a probability or “percent match”
- That a graph or vector result is factually correct

A word like `python` may occur in programming books and in unrelated contexts. Its term vector averages the books that contain it, so it can represent a mixture of meanings. A more specific phrase such as `python programming` can help separate those uses.

SVD and term vectors also depend on the catalog used to build them. If the SVD basis, vocabulary, or book-embedding model changes, related artifacts should generally be regenerated together. Otherwise, old and new vectors may no longer belong to the same space.

---

## The whole idea in one paragraph

> ScholarSearch creates a 768-dimensional vector for each book by combining a general BGE representation with a lower-dimensional representation of word patterns in the catalog. It then builds stored vectors for catalog terms and phrases by averaging the vectors of books that contain them. At search time, it combines the vectors of the query’s recognized terms, normalizes the result, and compares it with book vectors using cosine similarity. If query terms do not yield a vector, initial search results can provide seed vectors for a neighboring-book search. This avoids external embedding API calls at query time, but it depends on the quality and coverage of the stored catalog-derived vectors.

## Quick self-check

1. **Why can’t BGE’s 384 numbers be directly compared with the full 768-number book vector?**  
   Their dimensions differ, and the book vector’s second half contains a different SVD-based signal. Padding with zeros would still ignore that signal.

2. **Why normalize both sides?**  
   Then the dot product is the cosine similarity directly.

3. **What is a term vector?**  
   A normalized average of the vectors of books that contain that term—not a fresh BGE encoding of the word.

4. **What does “zero quota” mean?**  
   No external embedding-model API call is needed to build a live query vector. Database calls and local computation still happen.

5. **What does a high cosine score mean?**  
   The vectors point in similar directions under this representation. It is not a percentage of relevance.