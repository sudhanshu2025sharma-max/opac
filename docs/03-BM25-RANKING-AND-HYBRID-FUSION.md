# Study Notes 03: BM25, BM25F, Reciprocal Rank Fusion & Multilingual Search

> **Study Goal**: Understand the exact math of **BM25** and **BM25F** with worked numerical calculations, why **Reciprocal Rank Fusion (RRF)** solves incompatible score ranges across 4 engines, why **Exact Count Aggregation** exists separately from RAG (`"Springer"` and `"Agrawal"`), and how our **Devanagari/Transliteration/Hinglish state machine** works character by character.

---

## 1. From Boolean `LIKE` to BM25 (Why Ranking Math Matters)

If you type `"python programming"` into a library catalog, thousands of records might mention `"programming"` and dozens contain `"python"`. How do search engines decide which book deserves **Rank #1**?

Let's compare three generations of lexical ranking:

1. **Generation 1: SQL `LIKE '%python%'`**:
   - Binary (`Match` or `No Match`). Zero intelligence about whether `"python"` was the main title or a stray word on line 8 of a summary.
2. **Generation 2: Naive TF-IDF (`tf * idf`)**:
   - Improves rarity weighting via $\text{IDF}$, **but breaks on word spam & length**: a 500-word abstract repeating `"python"` 10 times gets `10x` higher score than a 3-word book titled **`Learning Python`**!
3. **Generation 3: Okapi BM25 (`k1 = 1.2`, `b = 0.65`) & BM25F**:
   - Fixes both flaws simultaneously using **term-frequency saturation** and **field-length normalization**!

---

## 2. BM25 Formula Unpacked (With Worked Hand Calculation!)

For a document $D$ and query $Q$:

$$
\text{BM25}(D, Q) = \sum_{t \in Q} \text{IDF}(t) \cdot \frac{\text{tf}(t, D) \cdot (k_1 + 1)}{\text{tf}(t, D) + k_1 \cdot \left(1 - b + b \cdot \frac{|D|}{\text{avgdl}}\right)}
$$

Let's plug in real numbers using two books from our 10k catalog for $Q = \{\text{"python"}\}$ ($N = 10{,}000$, suppose `"python"` appears in $\text{df} = 81$ books, `k1 = 1.2`, `b = 0.65`):

### Step 1: Compute IDF (Term Rarity)
$$
\text{IDF}(\text{"python"}) = \ln\left(\frac{10000 - 81 + 0.5}{81 + 0.5} + 1\right) = \ln\left(\frac{9919.5}{81.5} + 1\right) = \ln(122.71) \approx \mathbf{4.81}
$$
Compare that to a generic word `"introduction"` appearing in `1,200` books: $\ln((10000-1200+0.5)/1200.5 + 1) \approx \mathbf{2.12}$. BM25 automatically weighs `"python"` more than twice as heavily as `"introduction"`!

### Step 2: Check Saturation Curve ($k_1 = 1.2$)
Assume an average field length ($|D| / \text{avgdl} = 1.0$). Look at how $\frac{\text{tf}(1.2 + 1)}{\text{tf} + 1.2}$ grows as $\text{tf}$ increases:
- $\text{tf} = 1$: $\frac{2.2}{2.2} = \mathbf{1.00}$
- $\text{tf} = 2$: $\frac{4.4}{3.2} = \mathbf{1.375}$
- $\text{tf} = 3$: $\frac{6.6}{4.2} = \mathbf{1.571}$
- $\text{tf} = 10$: $\frac{22.0}{11.2} = \mathbf{1.964}$ (even 10 repetitions never exceeds $k_1 + 1 = \mathbf{2.20}$!)

That asymptote guarantees keyword stuffing cannot hijack rankings!

### Step 3: Check Length Normalization ($b = 0.65$)
Now compare two books that both contain `"python"` **once** ($\text{tf} = 1$), where average length $\text{avgdl} = 6$ words:
- **Concise Book A** (`"Introduction to python programming"`, $|D| = 4$ words):
  Length factor = $1 - 0.65 + 0.65 \cdot (4/6) = 0.35 + 0.433 = \mathbf{0.783}$.
  Score factor = $\frac{2.2}{1 + 1.2(0.783)} = \frac{2.2}{1.94} = \mathbf{1.134} \implies \text{BM25} = 4.81 \times 1.134 = \mathbf{5.45}$!
- **Wordy Book B** (18-word noisy field, $|D| = 18$ words):
  Length factor = $0.35 + 0.65 \cdot (18/6) = \mathbf{2.30}$.
  Score factor = $\frac{2.2}{1 + 1.2(2.30)} = \frac{2.2}{3.76} = \mathbf{0.585} \implies \text{BM25} = 4.81 \times 0.585 = \mathbf{2.81}$!

Even with identical word count (`1`), Book A scores **nearly double** Book B because `"python"` dominates a tight, focused title!

---

## 3. BM25F (Multi-Field BM25): Why We Aggregate Before Saturating

A naive programmer sums separate BM25 scores per field: `10*BM25(title) + 8*BM25(authors) + 2.5*BM25(abstract)`.
**Why is summing separate BM25 scores mathematically flawed?** Because saturation breaks! A word appearing once in Title, once in Subtitle, once in Subjects, and once in Abstract gets 4 separate unsaturated hits added linearly.

**Robertson-Zaragoza BM25F** (implemented in `bm25f_search` inside [python_engine/server.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/python_engine/server.py)) fixes this by:
1. Length-normalizing $\text{tf}(t, D_f)$ inside **each individual field** $f$ against that field's own `self.avg_dl[f]`.
2. Multiplying by that field's weight $w_f$ and **summing into one combined `pseudo_tf`**:

$$
\text{pseudo\_tf} = \sum_{f} w_f \cdot \frac{\text{tf}_f}{1 - b + b \cdot \frac{\text{dl}_f}{\text{avgdl}_f}}
$$

3. Applying the nonlinear saturation $\frac{\text{pseudo\_tf}(k_1 + 1)}{k_1 + \text{pseudo\_tf}}$ **once** at the outer level!

### ScholarSearch Field Weights Table
| Field | Python Weight | Turso FTS5 Weight | What It Covers |
| :--- | :---: | :---: | :--- |
| `identifiers` | `12.0` | `12.0` | `biblionumber`, `isbn`, `call_numbers`, `barcodes` |
| `title` | `10.0` | `10.0` | Primary title (`245$a`) |
| `authors` / `all_authors` | `8.0` | `8.0` | Authors (`100$a` + `700$a`) |
| `subjects` | `7.0` | `7.0` | Topical subjects (`650$a`) |
| `discipline` | `6.0` | *(in subjects/abstract)* | Curated 10-discipline mapping |
| `subtitle` | `5.0` | `5.0` | Subtitle (`245$b`) |
| `classification` | `4.0` | `4.0` | `ddc`, `cn_class` |
| `publisher_series` | `4.0` | `4.0` | `publishercode`, `seriestitle` |
| `abstract` | `2.5` | `2.5` | `context_tags` + `abstract_520a` |
| `branches` | `2.0` | `2.0` | `home_branches`, `collections` |

Notice also our **Prefix Fallback (`len >= 3`)**: if `"algorithm"` is typed and a book has `"algorithms"`, Python adds `0.7 * tf("algorithms")` (and Turso FTS5 emits `algorithm*`), catching plurals cleanly!

---

## 4. Hybrid Fusion: Reciprocal Rank Fusion (RRF) Explained With Numbers

Consider ranking candidates across three wildly different engines:
- **BM25F** outputs arbitrary scores like `18.4`, `6.1`, `1.2`
- **Vector Cosine** outputs dense scores in `[0.55, 0.89]`
- **Neo4j GraphRAG** outputs path sums like `7.5`, `3.0`, `1.8`

Normalizing by `max` helps, **but if one book is #1 in BM25F (`1.0`) and absent everywhere else (`0.0`), while another book is solid across all 3 (`#2 BM25F`, `#2 Vector`, `#1 Graph`), which book is truly better?** The second book: corroborated by 3 independent algorithms!

### Worked RRF Example (`k = 40`)
In [search-engine.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/search-engine.ts) and [server.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/python_engine/server.py), RRF computes:

$$
\text{RRF}(b) = k \cdot \left( \frac{1.15}{k + \text{rank}_{\text{bm25}}(b)} + \frac{1.00}{k + \text{rank}_{\text{vec}}(b)} + \frac{0.85}{k + \text{rank}_{\text{graph}}(b)} \right)
$$

Compare two candidate books ($k = 40$):
- **Book X** (Keyword-only spam: BM25 Rank `#1`, not in Vector, not in Graph):
  $$\text{RRF}(X) = 40 \cdot \left(\frac{1.15}{41} + 0 + 0\right) = \mathbf{1.122}$$
- **Book Y** (True match: BM25 Rank `#2`, Vector Rank `#1`, Graph Rank `#2`):
  $$\text{RRF}(Y) = 40 \cdot \left(\frac{1.15}{42} + \frac{1.00}{41} + \frac{0.85}{42}\right) = 40 \cdot (0.0274 + 0.0244 + 0.0202) = \mathbf{2.880}$$

Notice how effortlessly Book Y crushes Book X (`2.880` vs `1.122`) without needing fragile threshold hacks!

Finally, we blend RRF with normalized direct scores + `TitleMatch%` + library boosts:

$$
\text{FinalScore}(b) = 0.42 \cdot \text{RRF}(b) + 0.58 \cdot \left(0.38\,\text{bm25f} + 0.34\,\text{vec} + 0.28\,\text{graph} + 0.55\,\text{exact}\right) + 0.14 \cdot \frac{\text{TitleMatch\%}}{100} + \text{AvailBoost}
$$

*(Note: All weights `0.38`, `0.34`, `0.28`, `0.55`, and `k = 40` can be tuned live from `/admin` -> **Config & Access** without redeploying!)*

---

## 5. Exact Counting & Aggregation (`count_aggregate`)

Why did `"How many books their published by Springer?"` return `4` early on, and `"How many books their authored by Agrawal?"` return `12` before our fix?

1. **Never rely on RAG top-k retrieval for counts**: Retrieval fetches only the top ~20-45 documents.
2. **Router Intercept (`planLibraryQuery` + `fallbackPlanQuery` in [gemini.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/gemini.ts))**:
   - Detects counting triggers (`how many|count|total books|publications of|books by|published by|kitni|kitne`) -> sets `intent = "count_aggregate"` + extracts `author` and/or `publisher`.
3. **Dual Exact Queries (`runExactAggregation`)**:
   - **Turso SQL (`sqlAggregateAuthorPublisher`)**:
     - `WHERE b.publisher_norm LIKE '%springer%'` runs across **all 10,000 rows**: returns `1,541` exact `"Springer"` + `170` Springer imprints (`1,711` total) with `SUM(holdings_count)` and `SUM(available_holdings_count)`.
     - For authors, searches **`(b.authors_norm LIKE ? OR LOWER(b.statement_of_responsibility) LIKE ?)`**, matching MARC `100$a`, `700$a`, AND co-authors/editors/translators inside `245$c` (`12 + 5 = 17` distinct Agrawal books vs Excel's `29` multi-column cell matches).
   - **Neo4j Cypher (`graphCountAuthorBooks`)**: Runs `COUNT(DISTINCT b)` across `:Author` and `:Publisher` nodes.
   - Takes `Math.max(sqlAgg.totalBooks, graphAgg.totalBooks)` so neither store underreports.

---

## 6. Multilingual Engine: Devanagari, Transliteration & Hinglish

Look at why standard ASCII OPAC search broke completely on Hindi/Hinglish queries (`"रवीन्द्रनाथ के नाटक"`, `"रवींद्रनाथ के नाटक"`, `"Rabindranath Ke Natak"`, `"Ravindra Ke Natak"`, `"Mujhe Python ki Books Chaiye"`), and how [multilingual.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/multilingual.ts) + [server.py](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/python_engine/server.py) fix every step:

### Step A: Preserving Devanagari Combining Marks (`\u0900-\u097F`)
In Unicode Devanagari, characters like `र` (`0930`), `ी` (`0940`, vowel matra), and `्` (`094D`, virama) are separate codepoints inside `U+0900..U+097F`. Using `[a-z0-9]` stripped everything, and even `\p{L}` alone splits words at vowel matras!
Our unified regex **`/[\u0900-\u097Fa-z0-9+]+/gi`** extracts full unbroken Devanagari and Latin words.

### Step B: Algorithmic Devanagari -> Latin Transliteration (`transliterateDevanagariWord`)
Walks each character cluster in any Devanagari word:
- Consonants emit consonant + inherent `'a'` **unless** followed by `्` (virama) or a dependent matra (`ा, ि, ी, ु, ू, े, ै, ो, ौ`).
- **Word-final schwa deletion rule**: In spoken Hindi, final inherent `'a'` on a multi-syllable single-consonant ending drops (`नाटक -> natak`, `रवीन्द्रनाथ -> ravindranath`, `लागत -> lagat`), while consonant clusters preceded by virama retain `'a'` (`रवीन्द्र -> ravindra`, `चंद्रगुप्त -> chandragupta`).
- **Nasal normalization (`normalizeDevanagariNasal`)**: Maps nasal conjuncts `न्+द` / `म्+प` to anusvara `ं`, unifying `"रवीन्द्रनाथ"` and `"रवींद्रनाथ"`.

### Step C: Bengali/Hindi Phonetic Equivalence (`expandIndicTokenVariants`)
Koha Romanizes Bengali/Sanskrit names inconsistently (`"Rabindranath"` vs `"Ravindranath"` vs `"Ravindra"`):
- Expands `v <-> b` (`ravindranath <-> rabindranath`, `ravindra <-> rabindra`),
- Collapses double vowels (`aa->a`, `ee/ii->i`, `oo/uu->u`),
- Generates trailing `-nath` honorific stems (`rabindranath <-> rabindra`),
- Both **catalog indexing** (Python BM25F startup index across the `348` Devanagari titles) and **query expansion** apply this symmetrically!

### Step D: Hinglish Stopwords & Typo Immunity
- Added Romanized Hindi & Devanagari conversational words (`mujhe, chahiye, chaiye, ki, ka, ke, kitab, kitaben, pustak, batao, dikhao, मुझे, चाहिए, की, के...`) to `ALL_STOPWORDS`.
- `resolveDidYouMean` / `check_did_you_mean` skips Devanagari and Hinglish stopwords so `"Mujhe Python ki Books Chaiye"` is **never** autocorrected into `"moshe Python ki Books chain"`.
- Added `HINDI_CONCEPT_HINTS` (`natak -> plays, drama`; `rabindranath -> tagore`; `katha -> short stories, fiction`) to bridge Hindi queries into English 768d term vectors & Neo4j Subject nodes!

---

## 7. Quick Concept Check (Study Self-Test)

1. *What happens if you increase `k1` from `1.2` to `10.0` in BM25?*
   **Answer**: Saturation softens, so documents repeating a single keyword many times gain an oversized score advantage over concise title matches.
2. *Why do we multiply `RRF` by `rrfK = 40`?*
   **Answer**: Without multiplying by `40`, 3 top-1 ranks only sum to `(1.15 + 1.0 + 0.85) / 41 ≈ 0.073`, which would be tiny next to direct `[0, 1]` cosine scores. Scaling by `k` puts RRF cleanly in `[0, ~3]`.
3. *Why does `"Rabindranath ke natak(रवीन्द्रनाथ के नाटक)"` match `"रवींद्रनाथ के नाटक"` AND `"Ravindra Ke Natak"` equally at #1?*
   **Answer**: Nasal conjunct normalization unifies `न्` and `ं`, Devanagari transliteration generates `ravindranath natak`, and `b<->v` + `-nath` expansion links `ravindra <-> rabindra <-> rabindranath` symmetrically in both FTS5/BM25F and `computeTitleMatchPercent`.
