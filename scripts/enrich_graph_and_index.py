#!/usr/bin/env python3
"""
Python Knowledge Graph & Semantic Context Indexer:
  1. Loads the 1,000 ingested books + cached 768-dim Gemini embeddings.
  2. Assigns academic Discipline taxonomy (UDC/DDC + Subject/Title rules) & enriched context.
  3. Links Neo4j Knowledge Graph properly:
     - (:Book)-[:IN_DISCIPLINE]->(:Discipline)
     - (:Classification)-[:BELONGS_TO]->(:Discipline)
     - (:Subject)-[:PART_OF]->(:Discipline)
     - (:Subject)-[:RELATED_TO {weight}]->(:Subject)
     - (:Book)-[:SIMILAR_TO {score}]->(:Book) (via numpy 768-dim cosine matrix)
     - (:Author)-[:COLLABORATED_WITH]->(:Author)
  4. Builds Turso `term_vectors` (unigram + bigram 768-dim IDF-weighted semantic index)
     and enriches `books` + `books_fts` for ultra-fast retrieval.
  5. Exports `scripts/.cache/search_index.npz` for instant startup of `python_engine/server.py`.
"""

import argparse
import base64
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
import requests


ROOT_DIR = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT_DIR / "koha_10000_complete_metadata.csv"
CACHE_DIR = ROOT_DIR / "scripts" / ".cache"
EMB_CACHE_FILE = CACHE_DIR / "embeddings_bge768.jsonl"
INDEX_NPZ_FILE = CACHE_DIR / "search_index.npz"
META_JSON_FILE = CACHE_DIR / "books_meta.json"

STOPWORDS = {
    "the", "and", "for", "with", "from", "that", "this", "into", "using", "based",
    "introduction", "handbook", "guide", "principles", "modern", "theory", "applications",
    "analysis", "methods", "systems", "approach", "volume", "edition", "press",
    "springer", "cambridge", "oxford", "wiley", "elsevier", "pearson", "new", "york",
    "london", "delhi", "india", "book", "books", "text", "pages", "index", "includes",
    "are", "was", "were", "has", "have", "can", "will", "not", "all", "its", "their",
    "which", "both", "also", "such", "many", "more", "than", "over", "each", "other",
}


def load_env(path: Path) -> Dict[str, str]:
    env: Dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


def clean_str(val: Any) -> str:
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return ""
    s = str(val).strip()
    if s.lower() in ("nan", "none", "null"):
        return ""
    return re.sub(r"\s+", " ", s)


def clean_int(val: Any, default: int = 0) -> int:
    s = clean_str(val)
    if not s:
        return default
    m = re.search(r"-?\d+", s)
    return int(m.group(0)) if m else default


def split_pipe(val: Any) -> List[str]:
    s = clean_str(val)
    if not s:
        return []
    seen = set()
    out = []
    for p in s.split("|"):
        t = re.sub(r"\s+", " ", p).strip()
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return out


def normalize_text(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", s.lower())).strip()


def classify_disciplines(title: str, subjects: str, cn_class: str, abstract: str) -> List[str]:
    text = f"{title} {subjects} {abstract[:500]}".lower()
    code = cn_class.split(":")[0].strip()
    disciplines: List[str] = []

    if (
        re.match(r"^(004|005|006|681\.3)", code)
        or any(
            k in text
            for k in [
                "python", "algorithm", "data structure", "computer science", "programming",
                "compiler", "operating system", "database", "machine learning", "deep learning",
                "artificial intelligence", "software engineering", "neural network", "cryptography",
                "data system", "computation", "automata", "cyber", "cloud computing",
            ]
        )
    ):
        disciplines.append("Computer Science & Information Technology")

    if (
        re.match(r"^51[0-9]", code)
        or any(
            k in text
            for k in [
                "mathematics", "algebra", "calculus", "combinatorial", "optimization",
                "statistics", "probability", "stochastic", "numerical methods", "linear programming",
                "differential equation", "topology", "cohomology",
            ]
        )
    ):
        disciplines.append("Mathematics, Optimization & Statistics")

    if (
        re.match(r"^53[0-9]", code)
        or any(
            k in text
            for k in [
                "physics", "quantum", "relativity", "fluid mechanics", "optics",
                "electromagnetism", "thermodynamics", "astrophysics", "condensed matter",
            ]
        )
    ):
        disciplines.append("Physics & Applied Mechanics")

    if (
        re.match(r"^(621\.3|621\.38|621\.39)", code)
        or any(
            k in text
            for k in [
                "electrical", "electronics", "vlsi", "signal processing", "control system",
                "antenna", "wireless", "power electronics", "semiconductor", "microelectronic",
            ]
        )
    ):
        disciplines.append("Electrical & Electronics Engineering")

    if (
        re.match(r"^(620|621\.0|621\.1|621\.2|621\.4|621\.8|621\.9|629)", code)
        or any(
            k in text
            for k in [
                "mechanical", "finite element", "robotics", "mechatronics", "manufacturing",
                "aerospace", "heat transfer", "vibrations", "turbomachinery",
            ]
        )
    ):
        disciplines.append("Mechanical & Aerospace Engineering")

    if (
        re.match(r"^(624|625|627|628)", code)
        or any(
            k in text
            for k in [
                "civil engineering", "structural", "concrete", "geotechnical", "hydrology",
                "transportation engineering", "wastewater",
            ]
        )
    ):
        disciplines.append("Civil & Environmental Engineering")

    if (
        re.match(r"^(54[0-9]|66[0-9])", code)
        or any(k in text for k in ["chemistry", "chemical engineering", "polymer", "catalysis"])
    ):
        disciplines.append("Chemistry & Chemical Engineering")

    if (
        re.match(r"^(57[0-9]|61[0-9])", code)
        or any(k in text for k in ["biology", "biotechnology", "biofluid", "genetics", "biomedical"])
    ):
        disciplines.append("Biotechnology & Biosciences")

    if (
        re.match(r"^(33[0-9]|65[0-9])", code)
        or any(k in text for k in ["management", "economics", "marketing", "finance", "supply chain"])
    ):
        disciplines.append("Management & Economics")

    if not disciplines:
        disciplines.append("General Engineering & Science")

    return list(dict.fromkeys(disciplines))


def tokenize_terms(text: str) -> List[str]:
    words = [
        w
        for w in re.findall(r"[a-z0-9]{2,}", text.lower())
        if len(w) >= 3 and not w.isdigit() and w not in STOPWORDS
    ]
    bigrams = [f"{words[i]} {words[i+1]}" for i in range(len(words) - 1)]
    return words + bigrams


class TursoClient:
    def __init__(self, db_url: str, auth_token: str):
        self.http_url = db_url.replace("libsql://", "https://").rstrip("/")
        self.headers = {
            "Authorization": f"Bearer {auth_token}",
            "Content-Type": "application/json",
        }

    def execute_batch(self, stmts: List[Tuple[str, List[Any]]]) -> List[Dict[str, Any]]:
        reqs = []
        for sql, args in stmts:
            typed_args = []
            for a in args:
                if a is None:
                    typed_args.append({"type": "null"})
                elif isinstance(a, int):
                    typed_args.append({"type": "integer", "value": str(a)})
                elif isinstance(a, float):
                    typed_args.append({"type": "float", "value": a})
                else:
                    typed_args.append({"type": "text", "value": str(a)})
            reqs.append({"type": "execute", "stmt": {"sql": sql, "args": typed_args}})
        reqs.append({"type": "close"})

        import time
        for attempt in range(4):
            r = requests.post(f"{self.http_url}/v2/pipeline", headers=self.headers, json={"requests": reqs}, timeout=90)
            if r.status_code == 200:
                res = r.json()
                for idx, item in enumerate(res["results"][:-1]):
                    if item["type"] != "ok":
                        raise RuntimeError(f"Turso error idx={idx}: {item.get('error')} | SQL={stmts[idx][0][:100]}")
                return res["results"][:-1]
            if r.status_code in (429, 502, 503, 504):
                time.sleep(2 ** attempt)
                continue
            r.raise_for_status()
        raise RuntimeError("Turso batch failed after retries")


class Neo4jClient:
    def __init__(self, uri: str, user: str, password: str, db: str):
        host = uri.replace("neo4j+s://", "").replace("neo4j://", "").rstrip("/")
        self.url = f"https://{host}/db/{db}/query/v2"
        auth = base64.b64encode(f"{user}:{password}".encode()).decode()
        self.headers = {
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    def query(self, statement: str, parameters: Dict[str, Any] = None) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"statement": statement}
        if parameters:
            payload["parameters"] = parameters
        r = requests.post(self.url, headers=self.headers, json=payload, timeout=60)
        r.raise_for_status()
        data = r.json()
        if data.get("errors"):
            raise RuntimeError(f"Neo4j error: {data['errors']}")
        return data


def main() -> None:
    parser = argparse.ArgumentParser(description="Enrich Neo4j GraphRAG links and build Turso + NPZ semantic indexes")
    parser.add_argument("--limit", type=int, default=0, help="Number of CSV rows (0 = all)")
    parser.add_argument("--emb-cache", type=Path, default=EMB_CACHE_FILE)
    args = parser.parse_args()

    emb_path = args.emb_cache if args.emb_cache.exists() else (CACHE_DIR / "embeddings_768.jsonl")
    env = load_env(ROOT_DIR / ".env")
    turso = TursoClient(env["TURSO_DATABASE_URL"], env["TURSO_AUTH_TOKEN"])
    neo = Neo4jClient(
        env["NEO4J_URI"],
        env["NEO4J_USERNAME"],
        env["NEO4J_PASSWORD"],
        env.get("NEO4J_DATABASE") or env["NEO4J_USERNAME"],
    )

    print(f"1. Loading cached 768-dim embeddings ({emb_path.name}) & CSV records...")
    emb_map: Dict[int, np.ndarray] = {}
    with emb_path.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            obj = json.loads(line)
            vec = np.array(obj["embedding"], dtype=np.float32)
            norm = np.linalg.norm(vec)
            if norm > 0:
                vec = vec / norm
            emb_map[int(obj["biblionumber"])] = vec

    df = pd.read_csv(CSV_PATH, low_memory=False)
    if args.limit > 0:
        df = df.head(args.limit)
    records: List[Dict[str, Any]] = []
    emb_matrix_list: List[np.ndarray] = []

    for _, r in df.iterrows():
        biblio = clean_int(r.get("biblionumber"))
        if biblio <= 0 or biblio not in emb_map:
            continue
        title = clean_str(r.get("title"))
        subtitle = clean_str(r.get("subtitle"))
        author = clean_str(r.get("author"))
        add_authors = split_pipe(r.get("additional_authors_700a"))
        all_authors_list = ([author] if author else []) + [a for a in add_authors if a != author]
        all_authors = " | ".join(all_authors_list)
        subjects_list = split_pipe(r.get("subjects_topical_650a"))
        subjects = " | ".join(subjects_list)
        cn_class = clean_str(r.get("cn_class"))
        ddc = clean_str(r.get("ddc_classification_082a"))
        abstract = clean_str(r.get("abstract_summary_520a"))
        publishercode = clean_str(r.get("publishercode"))
        seriestitle = clean_str(r.get("seriestitle"))
        branches = " | ".join(split_pipe(r.get("home_branches")))
        collections = " | ".join(split_pipe(r.get("collection_codes")))
        call_numbers = " | ".join(split_pipe(r.get("call_numbers")))
        barcodes = " | ".join(split_pipe(r.get("barcodes")))
        isbn = clean_str(r.get("isbn"))

        disciplines = classify_disciplines(title, subjects, cn_class or ddc, abstract)
        discipline_str = " | ".join(disciplines)
        is_textbook = "TB" in collections or any(
            w in f"{title} {subtitle} {abstract[:250]}".lower()
            for w in ["introduction", "fundamentals", "principles", "student", "textbook", "guide"]
        )
        context_tags = f"{discipline_str} {'undergraduate textbook btech course' if is_textbook else ''}".strip()

        records.append({
            "biblionumber": biblio,
            "title": title,
            "subtitle": subtitle,
            "author": author,
            "all_authors": all_authors,
            "authors_list": all_authors_list,
            "subjects": subjects,
            "subjects_list": subjects_list,
            "cn_class": cn_class,
            "ddc": ddc,
            "class_code": (cn_class or ddc),
            "abstract": abstract,
            "publishercode": publishercode,
            "seriestitle": seriestitle,
            "publicationyear": clean_int(r.get("publicationyear"), 0),
            "holdings_count": clean_int(r.get("holdings_count"), 0),
            "available_holdings_count": clean_int(r.get("available_holdings_count"), 0),
            "total_checkouts": clean_int(r.get("total_checkouts"), 0),
            "branches": branches,
            "collections": collections,
            "call_numbers": call_numbers,
            "barcodes": barcodes,
            "isbn": isbn,
            "disciplines": disciplines,
            "discipline_str": discipline_str,
            "context_tags": context_tags,
        })
        emb_matrix_list.append(emb_map[biblio])

    emb_matrix = np.vstack(emb_matrix_list).astype(np.float32)  # shape (N, 768)
    n_books = len(records)
    print(f"Loaded {n_books} books with normalized {emb_matrix.shape} vectors.")

    # 2. Compute semantic SIMILAR_TO book links via chunked numpy cosine matrix (AuraDB-safe memory & count)
    print("2. Computing Book<->Book SIMILAR_TO semantic links & Subject<->Subject co-occurrence...")
    top_k_sim = 3 if n_books > 3000 else 4
    sim_threshold = 0.82 if n_books > 3000 else 0.78
    book_sim_edges: List[Dict[str, Any]] = []
    emb_T = emb_matrix.T
    for start in range(0, n_books, 1000):
        end = min(n_books, start + 1000)
        block = emb_matrix[start:end] @ emb_T
        for local_idx in range(end - start):
            global_i = start + local_idx
            block[local_idx, global_i] = -1.0
            top_idx = np.argpartition(block[local_idx], -top_k_sim)[-top_k_sim:]
            top_idx = top_idx[np.argsort(block[local_idx, top_idx])[::-1]]
            for j in top_idx:
                score = float(block[local_idx, j])
                if score >= sim_threshold:
                    book_sim_edges.append({
                        "b1": records[global_i]["biblionumber"],
                        "b2": records[j]["biblionumber"],
                        "score": round(score, 4),
                    })

    subj_pair_counts: Counter = Counter()
    coauthor_counts: Counter = Counter()
    for rec in records:
        subjs = [normalize_text(s) for s in rec["subjects_list"] if normalize_text(s)]
        for idx_a in range(len(subjs)):
            for idx_b in range(idx_a + 1, len(subjs)):
                a, b = sorted((subjs[idx_a], subjs[idx_b]))
                if a != b:
                    subj_pair_counts[(a, b)] += 1
        auths = [normalize_text(a) for a in rec["authors_list"] if normalize_text(a)]
        for idx_a in range(len(auths)):
            for idx_b in range(idx_a + 1, len(auths)):
                a, b = sorted((auths[idx_a], auths[idx_b]))
                if a != b:
                    coauthor_counts[(a, b)] += 1

    min_subj_co = 3 if n_books > 3000 else 2
    max_subj_edges = 1500 if n_books > 3000 else 600
    subj_rel_edges = [
        {"s1": a, "s2": b, "weight": w}
        for (a, b), w in subj_pair_counts.most_common(max_subj_edges)
        if w >= min_subj_co
    ]
    coauthor_edges = [
        {"a1": a, "a2": b, "books": w}
        for (a, b), w in coauthor_counts.items()
    ]
    print(f"  Computed {len(book_sim_edges)} SIMILAR_TO edges, {len(subj_rel_edges)} RELATED_TO subject edges, {len(coauthor_edges)} COLLABORATED_WITH edges.")

    # 3. Enrich Neo4j Knowledge Graph with Discipline, SIMILAR_TO, RELATED_TO, COLLABORATED_WITH
    print("3. Writing enriched semantic & taxonomic links into Neo4j...")
    neo.query("CREATE CONSTRAINT discipline_name_unique IF NOT EXISTS FOR (d:Discipline) REQUIRE d.name_norm IS UNIQUE")

    disc_rows = [
        {
            "biblionumber": rec["biblionumber"],
            "class_code": rec["class_code"],
            "disciplines": [{"name": d, "name_norm": normalize_text(d)} for d in rec["disciplines"]],
            "subjects_norm": [normalize_text(s) for s in rec["subjects_list"] if normalize_text(s)],
        }
        for rec in records
    ]
    for i in range(0, len(disc_rows), 200):
        neo.query(
            """
            UNWIND $rows AS row
            MATCH (b:Book {biblionumber: row.biblionumber})
            SET b.disciplines = [d IN row.disciplines | d.name]
            FOREACH (disc IN row.disciplines |
              MERGE (d:Discipline {name_norm: disc.name_norm})
              ON CREATE SET d.name = disc.name
              MERGE (b)-[:IN_DISCIPLINE]->(d)
            )
            WITH b, row
            OPTIONAL MATCH (b)-[:CLASSIFIED_AS]->(c:Classification)
            FOREACH (_ IN CASE WHEN c IS NOT NULL THEN [1] ELSE [] END |
              FOREACH (disc IN row.disciplines |
                MERGE (d:Discipline {name_norm: disc.name_norm})
                MERGE (c)-[:BELONGS_TO]->(d)
              )
            )
            WITH b, row
            MATCH (b)-[:HAS_SUBJECT]->(s:Subject)
            FOREACH (disc IN row.disciplines |
              MERGE (d:Discipline {name_norm: disc.name_norm})
              MERGE (s)-[:PART_OF]->(d)
            )
            """,
            {"rows": disc_rows[i : i + 200]},
        )
        if (i + 200) % 2000 == 0 or i + 200 >= len(disc_rows):
            print(f"    Linked disciplines for {min(i + 200, len(disc_rows))}/{len(disc_rows)} books...")

    for i in range(0, len(book_sim_edges), 250):
        neo.query(
            """
            UNWIND $edges AS e
            MATCH (b1:Book {biblionumber: e.b1})
            MATCH (b2:Book {biblionumber: e.b2})
            MERGE (b1)-[r:SIMILAR_TO]->(b2)
            SET r.score = e.score
            """,
            {"edges": book_sim_edges[i : i + 250]},
        )

    for i in range(0, len(subj_rel_edges), 200):
        neo.query(
            """
            UNWIND $edges AS e
            MATCH (s1:Subject {name_norm: e.s1})
            MATCH (s2:Subject {name_norm: e.s2})
            MERGE (s1)-[r:RELATED_TO]->(s2)
            SET r.weight = e.weight
            """,
            {"edges": subj_rel_edges[i : i + 200]},
        )

    for i in range(0, len(coauthor_edges), 200):
        neo.query(
            """
            UNWIND $edges AS e
            MATCH (a1:Author {name_key: e.a1})
            MATCH (a2:Author {name_key: e.a2})
            MERGE (a1)-[r:COLLABORATED_WITH]->(a2)
            SET r.books = e.books
            """,
            {"edges": coauthor_edges[i : i + 200]},
        )
    print("  Neo4j GraphRAG links enriched successfully.")

    # 4. Build Term -> 768-dim Semantic Centroid Index (term_vectors) & update Turso FTS5 context
    print("4. Building 768-dim term_vectors semantic index & enriched context in Turso...")
    term_doc_indices: Dict[str, List[int]] = defaultdict(list)
    for idx, rec in enumerate(records):
        doc_text = f"{rec['title']} {rec['subtitle']} {rec['subjects']} {rec['discipline_str']} {rec['all_authors']} {rec['abstract'][:600]}"
        unique_terms = set(tokenize_terms(doc_text))
        for t in unique_terms:
            term_doc_indices[t].append(idx)

    # Keep informative terms & bigrams capped cleanly for Turso + local NPZ
    min_df_thresh = 3 if n_books > 3000 else 2
    max_df_thresh = max(450, int(n_books * 0.42))
    candidates: List[Tuple[str, List[int]]] = []
    for term, idxs in term_doc_indices.items():
        df_val = len(idxs)
        is_unigram = " " not in term
        if (min_df_thresh <= df_val <= max_df_thresh) or (n_books <= 3000 and is_unigram and df_val == 1 and len(term) >= 4):
            candidates.append((term, idxs))

    # For large catalogs (10k+), keep unigrams prioritized + top 22,000 most informative terms
    if len(candidates) > 22000:
        candidates.sort(key=lambda kv: (0 if " " not in kv[0] else 1, -len(kv[1])))
        candidates = candidates[:22000]

    selected_terms: List[str] = []
    term_vecs_list: List[np.ndarray] = []
    term_idfs: List[float] = []

    for term, idxs in candidates:
        df_val = len(idxs)
        centroid = emb_matrix[idxs].mean(axis=0)
        norm = np.linalg.norm(centroid)
        if norm > 0:
            centroid = centroid / norm
        idf = math.log((n_books + 1.0) / (df_val + 1.0)) + 1.0
        selected_terms.append(term)
        term_vecs_list.append(centroid.astype(np.float32))
        term_idfs.append(float(idf))

    term_matrix = np.vstack(term_vecs_list).astype(np.float32)
    print(f"  Built {len(selected_terms)} semantic term vectors (shape={term_matrix.shape}).")

    # Save ultra-fast local binary index for Python search engine
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        INDEX_NPZ_FILE,
        biblionumbers=np.array([r["biblionumber"] for r in records], dtype=np.int64),
        embeddings=emb_matrix,
        terms=np.array(selected_terms, dtype=object),
        term_vectors=term_matrix,
        term_idfs=np.array(term_idfs, dtype=np.float32),
    )
    META_JSON_FILE.write_text(json.dumps(records), encoding="utf-8")

    # Update Turso schema cleanly
    for sql in [
        "ALTER TABLE books ADD COLUMN discipline TEXT DEFAULT '';",
        "ALTER TABLE books ADD COLUMN enriched_context TEXT DEFAULT '';",
    ]:
        try:
            turso.execute_batch([(sql, [])])
        except Exception:
            pass

    turso.execute_batch([
        ("DROP TABLE IF EXISTS term_vectors;", []),
        (
            """
            CREATE TABLE term_vectors (
                term TEXT PRIMARY KEY,
                df INTEGER NOT NULL,
                idf REAL NOT NULL,
                embedding F32_BLOB(768)
            );
            """,
            [],
        ),
    ])

    # Update books.discipline & books_fts context in batches
    print("  Updating books_fts with enriched discipline/context...")
    for i in range(0, len(records), 60):
        batch = records[i : i + 60]
        stmts: List[Tuple[str, List[Any]]] = []
        for rec in batch:
            enriched_abstract = f"{rec['context_tags']} | {rec['abstract']}".strip(" |")
            stmts.append((
                "UPDATE books SET discipline = ?, enriched_context = ? WHERE biblionumber = ?;",
                [rec["discipline_str"], rec["context_tags"], rec["biblionumber"]],
            ))
            stmts.append(("DELETE FROM books_fts WHERE rowid = ?;", [rec["biblionumber"]]))
            stmts.append((
                """
                INSERT INTO books_fts (
                    rowid, biblionumber, title, subtitle, all_authors, subjects,
                    abstract, classification, publisher_series, identifiers, branches
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                [
                    rec["biblionumber"],
                    str(rec["biblionumber"]),
                    rec["title"],
                    rec["subtitle"],
                    rec["all_authors"],
                    f"{rec['subjects']} | {rec['discipline_str']}".strip(" |"),
                    enriched_abstract,
                    f"{rec['ddc']} {rec['cn_class']}".strip(),
                    f"{rec['publishercode']} {rec['seriestitle']}".strip(),
                    f"{rec['biblionumber']} {rec['isbn']} {rec['call_numbers']} {rec['barcodes']}".strip(),
                    f"{rec['branches']} {rec['collections']}".strip(),
                ],
            ))
        turso.execute_batch(stmts)
        if (i + 60) % 1800 == 0 or i + 60 >= len(records):
            print(f"    Enriched FTS5 {min(i + 60, len(records))}/{len(records)}...")

    turso.execute_batch([(
        "INSERT OR REPLACE INTO system_meta (key, value, updated_at) VALUES ('ingested_count', ?, CURRENT_TIMESTAMP);",
        [str(len(records))],
    )])

    print("  Uploading term_vectors to Turso (in batches of 100)...")
    for i in range(0, len(selected_terms), 100):
        stmts = []
        for j in range(i, min(i + 100, len(selected_terms))):
            t = selected_terms[j]
            df_val = len(candidates[j][1])
            idf_val = term_idfs[j]
            vec_json = json.dumps(np.round(term_matrix[j], 4).tolist())
            stmts.append((
                "INSERT OR REPLACE INTO term_vectors (term, df, idf, embedding) VALUES (?, ?, ?, vector32(?));",
                [t, df_val, idf_val, vec_json],
            ))
        turso.execute_batch(stmts)
        if (i + 100) % 2000 == 0 or i + 100 >= len(selected_terms):
            print(f"    Uploaded {min(i + 100, len(selected_terms))}/{len(selected_terms)} term vectors...")

    # Print Neo4j summary
    rel_counts = neo.query("MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS count ORDER BY count DESC")
    print("\nDONE! Neo4j relationships:", rel_counts["data"]["values"])


if __name__ == "__main__":
    main()
