# From Query Words to Ranked Books

The main idea is that ScholarSearch has **several different jobs** to do. They should not be confused:

```text
User query
   │
   ├── Normalize and expand the words
   ├── Find candidates with BM25F, vectors, graph search, and exact lookups
   ├── Combine the candidates' rankings
   ├── For “How many…?”, run a database aggregation instead
   └── Load and display the matching book records
```

A useful division of responsibility is:

- **BM25/BM25F:** How strong is the literal word evidence?
- **Vector search:** How conceptually similar is the text?
- **Graph search:** Are there useful catalog relationships?
- **RRF:** How should we combine separate ranked lists?
- **SQL/Cypher aggregation:** What is the exact count under a specified matching rule?
- **Multilingual processing:** How can different spellings and scripts reach the same records?

I’ll explain the design described in your notes. Where a claim depends on your actual code, I’ll call out what is worth verifying.

---

## 1. BM25: ranking word matches instead of merely finding them

A full-text index can be imagined as a set of word-to-book lookup lists:

```text
python       → books containing “python”
programming  → books containing “programming”
```

A basic `LIKE` query can tell whether a string occurs. BM25 adds a score to help order the matches.

For each query term, BM25 considers:

- **`tf`**: How often the term occurs in a book or field.
- **`df`**: How many books in the catalog contain the term.
- **`N`**: The number of books in the catalog.
- **`dl`**: The length of the book text or field being scored.
- **`avgdl`**: The average length of that text or field.
- **`k₁` and `b`**: Settings that control term-frequency saturation and length normalization.

The formula from your notes is:

\[
\text{BM25}(D,Q)=
\sum_{t\in Q}
\text{IDF}(t)
\cdot
\frac{\text{tf}(t,D)(k_1+1)}
{\text{tf}(t,D)+k_1\left(1-b+b\frac{|D|}{\text{avgdl}}\right)}
\]

### IDF: rare terms carry more information

Using the IDF variant in your notes:

\[
\text{IDF}(t)=
\ln\left(1+\frac{N-df+0.5}{df+0.5}\right)
\]

For `"python"` with \(N=10{,}000\) and \(df=81\):

\[
\ln\left(1+\frac{9919.5}{81.5}\right)
\approx \mathbf{4.81}
\]

For `"introduction"` with \(df=1{,}200\), the score is about \(2.12\). The rarer word `"python"` provides more evidence than the more common word.

The exact IDF variant matters. Different search implementations may use slightly different formulas or handle very common terms differently.

### `k₁`: repeated words help, but with diminishing returns

For an average-length document, the term-frequency part simplifies to:

\[
\frac{\text{tf}(k_1+1)}{\text{tf}+k_1}
\]

With \(k_1=1.2\):

| `tf` | Frequency contribution |
|---:|---:|
| 1 | 1.000 |
| 2 | 1.375 |
| 3 | 1.571 |
| 10 | 1.964 |

The score rises when a word appears more often, but it rises less and less. With these settings it approaches \(k_1+1=2.2\), rather than growing indefinitely.

This is why a word repeated ten times does **not** normally earn ten times the score of a single occurrence. It can still help, but with diminishing returns.

### `b`: long fields are treated differently

The length factor is:

\[
1-b+b\frac{|D|}{\text{avgdl}}
\]

- If `b = 0`, length does not affect the score.
- If `b = 1`, length is fully reflected in the normalization.
- Values between them apply partial normalization.

With \(b=0.65\), `avgdl=6`, and a single `"python"` match:

- A 4-word field has length factor \(0.35+0.65(4/6)=0.783\).
- An 18-word field has length factor \(0.35+0.65(18/6)=2.30\).

The shorter field gets a larger score contribution for the same one-word match. That is the intuition behind the example in your notes: a focused title can be more informative than a long field where the word is incidental.

BM25 scores are **not probabilities** and are not inherently in the range `[0, 1]`. Also, ordinary BM25 mainly sees query terms and their frequencies; it does not automatically understand synonyms, word order, spelling mistakes, or translation.

---

## 2. BM25F: giving different catalog fields different roles

A book record is not one uniform block of text. A match in the title may be more useful than one buried in an abstract.

BM25F handles this by calculating a length-normalized contribution for each field, weighting those contributions, and then applying term-frequency saturation to the combined value:

\[
\text{pseudo-tf}(t,D)=
\sum_f w_f
\cdot
\frac{\text{tf}_f(t,D)}
{1-b_f+b_f\frac{\text{dl}_f}{\text{avgdl}_f}}
\]

Then it applies a BM25-style saturation function to that combined pseudo-frequency.

For example, suppose:

- One match in an average-length title, with weight `10`
- One match in an average-length abstract, with weight `2.5`

The combined pseudo-frequency is \(10+2.5=12.5\). The outer saturation is then approximately:

\[
\frac{12.5(2.2)}{1.2+12.5}\approx 2.01
\]

The title match is more influential, but the final contribution is **not simply ten times as large** as an unweighted match. The weights affect the input to a nonlinear saturation function.

A small but important correction: **adding separate BM25 scores from several fields is not mathematically invalid**. It is a different scoring design. BM25F is useful when you want the field contributions combined before one saturation step; a system that scores each field separately and sums them may behave differently.

### Python BM25F and Turso FTS5 may not be identical

The weights in your notes describe field importance, but matching weights do not guarantee that the Python and FTS5 implementations calculate the same score.

SQLite FTS5’s `bm25()`:

- Takes column weights in **column order**, so that order must match the FTS table.
- Uses its own BM25 implementation and document-length handling.
- Returns negative scores, where **more negative means more relevant** and results are commonly ordered ascending.

Your Python engine may use a custom BM25F formula with separate field lengths. In addition, a field such as `discipline` may be separate in Python but merged into another FTS field in Turso. Treat these as related lexical-search implementations, not necessarily numerically identical ones.

The prefix behavior in your notes is another custom feature, not standard BM25. For example, a query prefix like `algorithm*` may match `algorithm`, `algorithms`, or `algorithmic`. It will not necessarily fix a misspelling such as `algoritm`.

---

## 3. Reciprocal Rank Fusion: combining rankings, not raw scores

Different engines produce scores on different scales:

```text
BM25F:      18.4, 6.1, 1.2
Cosine:      0.89, 0.72, 0.55
Graph:       7.5, 3.0, 1.8
```

Comparing those numbers directly is difficult. RRF avoids that by using each engine’s **rank position** rather than its raw score.

A standard weighted RRF form is:

\[
\text{RRF}(b)=
\sum_m \frac{w_m}{C+r_m(b)}
\]

where:

- \(r_m(b)\) is book \(b\)’s rank in search method \(m\).
- \(w_m\) is that method’s weight.
- \(C\) is a constant that controls how quickly lower-ranked results lose influence.
- A book missing from a list receives no contribution from that list.

Your notes use a scaled version:

\[
40 \cdot
\left(
\frac{1.15}{40+r_{\text{bm25}}}
+
\frac{1.00}{40+r_{\text{vec}}}
+
\frac{0.85}{40+r_{\text{graph}}}
\right)
\]

### The example

**Book X:** BM25 rank #1 only:

\[
40\cdot\frac{1.15}{41}\approx \mathbf{1.122}
\]

**Book Y:** BM25 rank #2, vector rank #1, graph rank #2:

\[
40\left(
\frac{1.15}{42}
+\frac{1}{41}
+\frac{0.85}{42}
\right)
\approx \mathbf{2.880}
\]

Book Y scores higher because multiple retrieval methods support it.

That does **not** prove Book Y is truly better. RRF rewards agreement between lists, and some search methods may be correlated—for example, BM25 and exact text search may often find the same evidence. Candidate-list depth matters too: if a book is omitted from a list’s top results, it contributes nothing from that list.

### What does the `40` do?

There are two separate ideas here:

1. The `40` **inside the denominator** controls how strongly rank positions are differentiated.
2. The extra multiplier `40` **outside the sum** scales the resulting RRF score.

The outer multiplier does not change the ordering of books *within RRF*. It does change RRF’s influence when you later combine it with other scores. Your formula uses the same number for both purposes; that is allowed, but it helps to think of them as separate settings.

### Be cautious when blending RRF with raw scores

Your notes give a final score that mixes RRF, normalized direct scores, title-match percentage, and availability. That can be a useful custom ranking formula, but the inputs must be on appropriate scales.

For example:

- Is BM25F normalized before being added to cosine similarity?
- Is graph score normalized?
- Is the extra `40` scale accounted for when choosing the RRF coefficient?
- Does a title match get counted both in BM25F and again as `TitleMatch%`?

Also, the direct-score weights shown in the inner sum total \(1.55\), not \(1.0\). That is not automatically wrong, but it means the expression is not a conventional weighted average. The actual scale and weights should be checked in the code and tuned against judged search examples.

One detail to verify: your notes say “four engines,” but the displayed RRF equation includes **BM25, vector, and graph**. If exact search is a fourth ranking list, verify whether it also contributes to RRF or is intentionally handled as a separate boost.

---

## 4. Why a count question needs a different path

A search engine usually returns a ranked **subset** of books. If the search returns its top 20 results, that does not tell you how many matching books exist in the full catalog.

So these are different tasks:

```text
“Find books published by Springer”  → retrieve and rank
“How many books were published by Springer?” → aggregate across all matches
```

For a count, SQL or Cypher should evaluate the matching rule across the catalog. An LLM can recognize the request or phrase the answer, but it should not count an incomplete top-results list.

### Define what “books” means

A catalog’s `biblionumber` typically identifies a bibliographic record, not one physical copy. It is important to distinguish:

- **Catalog records:** distinct `biblionumber` values
- **Copies:** sum of `holdings_count`
- **Available copies:** sum of `available_holdings_count`

For example, a publisher query might return 1,711 catalog records but a different number of physical copies.

### Exact calculation depends on the matching rule

A condition such as:

```sql
WHERE publisher_norm LIKE '%springer%'
```

can scan all publisher values and include Springer imprints. It is an exact count **of rows matching that substring rule**—not necessarily a count of records whose canonical publisher is exactly `"Springer"`.

Similarly, searching both `authors_norm` and `statement_of_responsibility` can find names recorded in MARC `245$c`. That improves recall, but `245$c` may mention editors or translators as well as authors. A count for “authored by Agrawal” may therefore really mean “records whose searchable author or responsibility text mentions Agrawal,” unless contributor roles are parsed separately.

### A caution about `Math.max(SQL count, graph count)`

Your notes say the system takes the larger of the SQL and Neo4j counts. That may be a deliberate fallback, but it is **not generally a way to calculate the exact union** of two result sets.

If \(S_{\text{SQL}}\) and \(S_{\text{graph}}\) are the sets of matching book IDs, then generally:

\[
|S_{\text{SQL}}\cup S_{\text{graph}}|
\ne
\max(|S_{\text{SQL}}|,|S_{\text{graph}}|)
\]

The maximum is correct only under special conditions, such as one set being wholly contained in the other. For reliable reconciliation, either choose one authoritative source with consistent semantics or combine matching **book IDs** and count the distinct union.

---

## 5. Multilingual search as a sequence of query transformations

Think of the multilingual component as a pipeline rather than a translator:

```text
Raw query
   ↓
Unicode-safe tokenization
   ↓
Stopword filtering
   ↓
Script and spelling variants
   ↓
Concept hints and query expansion
   ↓
Lexical, vector, and graph retrieval
```

A mixed query may contain Hindi, English, and Romanized Hindi at the same time. The system can process the tokens separately rather than deciding that the whole query belongs to one language.

### Step A: keep Devanagari marks with their words

A visible Devanagari syllable can consist of multiple Unicode code points. For example, `कि` contains a consonant and a dependent vowel sign. That sign is a combining mark, not a letter in the Unicode `\p{L}` category.

A regex limited to `[a-z0-9]` will discard Devanagari. A regex that matches only `\p{L}` may split words where it drops marks. The range in your notes:

```regex
[\u0900-\u097Fa-z0-9+]+
```

includes Devanagari characters and marks in that block, as well as Latin letters, digits, and `+`.

This is useful for the scripts it covers, but it is not a universal multilingual tokenizer. It also matches the whole Devanagari block, which contains more than ordinary word letters. Unicode normalization and tokenization should be tested with real catalog data.

### Step B: transliterate, but do not assume one spelling

A simplified Hindi transliterator may:

1. Give a consonant its inherent vowel, usually `a`.
2. Replace that vowel when a dependent vowel sign follows.
3. Remove it when a virama suppresses it.
4. Apply additional rules for word-final schwa, nasal spellings, and conjuncts.

For example, the spellings:

```text
रवीन्द्रनाथ
रवींद्रनाथ
```

can be normalized toward a Roman form such as `ravindranath`.

This is a **heuristic**, not a perfect character-by-character conversion. Correct Hindi transliteration can depend on consonant clusters, pronunciation, word identity, and exceptions. In particular, schwa deletion is not one simple universal rule. Some spellings are genuinely ambiguous.

It is safer to preserve the original query and add transliterated variants rather than replacing the original text.

### Step C: add likely spelling variants

Catalogs may contain Roman spellings such as `Rabindranath`, `Ravindranath`, or `Rabindra`. A system might expand:

- `v ↔ b`
- doubled-vowel variants
- known name aliases such as `Rabindranath ↔ Rabindra`

These expansions can improve recall, but they are heuristics. They may also introduce unrelated matches.

They only help an engine if the variants are represented on **both sides of its matching process**: for example, by storing normalized forms in the index, expanding the query, or both. FTS5 will not transliterate `रवीन्द्रनाथ` into `Rabindranath` by itself.

### Step D: remove conversational words carefully

For:

```text
Mujhe Python ki Books Chaiye
```

the query processor might remove conversational words such as `mujhe`, `ki`, and `chaiye`, leaving `python` as the main topic. It may also treat `books` as a generic request word.

That is useful for search, but stopwords are a tradeoff: a word considered generic in one query could be meaningful in a title or subject. The stopword list should be tested against catalog searches, not treated as language understanding.

Likewise, skipping Hinglish or Devanagari terms in a “Did you mean?” feature is a way to **avoid bad corrections**. It is not general typo correction or “typo immunity.”

### Step E: bridge concepts with a small bilingual dictionary

A hint such as:

```text
natak → plays, drama
rabindranath → tagore
```

can add English terms to lexical search, term-vector lookup, or graph search. This is a small hand-built concept map—not a translation system. Its value depends on which aliases and subject mappings it contains.

---

## 6. Two end-to-end examples

### “Mujhe Python ki Books Chaiye”

1. Tokenize the mixed Latin/Hinglish query.
2. Remove conversational words such as `mujhe`, `ki`, and `chaiye`.
3. Search lexical indexes for `python`.
4. Look up a `python` term vector if available.
5. Use discipline or graph relationships if they provide useful evidence.
6. Merge and rank the candidate book IDs.

The important point is that the language-processing layer prepares a useful search query; BM25F, vector search, and graph search still do the retrieval.

### “रवीन्द्रनाथ के नाटक”

1. Preserve the Devanagari text during tokenization.
2. Treat `के` as a likely stopword.
3. Generate a transliteration such as `ravindranath natak`.
4. Add known spelling and name variants, such as `rabindranath` or `tagore`.
5. Map `natak` to helpful English terms such as `plays` or `drama`.
6. Search the lexical, vector, and graph indexes, then combine their results.

A related query such as `"Ravindra Ke Natak"` may reach some of the same books through these expansions. The processing makes that match **more likely**; it does not mathematically guarantee the same top result or rank.

---

## 7. The most useful things to remember

- **BM25** ranks literal term evidence, accounting for rarity, repetition, and text length.
- **BM25F** applies those ideas across fields such as title, author, and abstract.
- **RRF** merges ranked lists by rank position, avoiding direct comparisons between unrelated raw score scales.
- **Counts** should be calculated over matching records, not estimated from retrieved top results.
- **Multilingual normalization** generates useful alternate forms; it does not make the search engine understand every language.
- **A database result is exact only relative to its matching rule.** Searching `245$c` may find contributors, not only authors.
- **Treat implementation claims as testable:** check FTS column order and score direction, confirm which engines feed RRF, and verify that SQL and graph counts use the same definition of a match.