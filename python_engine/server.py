#!/usr/bin/env python3
"""
Python GraphRAG, BM25F & 768-dim Semantic Search Engine.
Uses NumPy vectorized cosine similarity, multi-field BM25F scoring,
term-vector compositional semantic embeddings, and Neo4j multi-hop GraphRAG
(Discipline, Subject-[:RELATED_TO], Book-[:SIMILAR_TO], Classification, Author).

Run:
  python python_engine/server.py
"""

import base64
import json
import math
import os
import re
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import requests
from flask import Flask, jsonify, request


ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT_DIR / "scripts" / ".cache"
INDEX_NPZ = CACHE_DIR / "search_index.npz"
META_JSON = CACHE_DIR / "books_meta.json"

app = Flask(__name__)
RECENT_ENGINE_LOGS: List[Dict[str, Any]] = []


def push_engine_log(level: str, message: str, meta: Optional[Dict[str, Any]] = None) -> None:
    RECENT_ENGINE_LOGS.append({
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "level": level,
        "source": "python-engine",
        "message": message,
        "details": json.dumps(meta or {}),
    })
    if len(RECENT_ENGINE_LOGS) > 120:
        del RECENT_ENGINE_LOGS[:-120]

QUERY_STOPWORDS = {
    "i", "want", "books", "book", "on", "in", "of", "for", "to", "the", "a", "an",
    "and", "or", "with", "by", "from", "any", "some", "suggest", "recommend",
    "find", "search", "me", "give", "show", "related", "about", "there", "are",
    "how", "many", "publications", "publication", "student", "students", "please",
    "need", "looking", "author", "published", "good", "best",
}

HINGLISH_STOPWORDS = {
    "mujhe", "mujhko", "mere", "meri", "mera", "humko", "hame", "hamein",
    "chahiye", "chaiye", "chahie", "chaahiye", "chahiyen",
    "ki", "ka", "ke", "ko", "se", "me", "mein", "par", "pe", "per", "tak",
    "aur", "ya", "hai", "hain", "ho", "tha", "thi", "the",
    "kya", "kaun", "kitna", "kitni", "kitne",
    "batao", "bataiye", "dikhao", "dikhaiye", "do", "de", "dena", "dijiye",
    "koi", "kuch", "acchi", "achi", "achhi", "badhiya", "badiya",
    "liye", "wala", "wali", "wale", "baare", "bare", "pls",
    "kitab", "kitaab", "kitaben", "kitabein", "kitaabein", "pustak", "pustaken",
}

DEVANAGARI_STOPWORDS = {
    "मुझे", "मुझको", "मेरा", "मेरी", "मेरे", "हमको", "हमें",
    "चाहिए", "चाहिये", "की", "के", "का", "को", "से", "में", "पर",
    "और", "या", "है", "हैं", "हो", "था", "थी", "थे",
    "क्या", "कौन", "कितना", "कितनी", "कितने",
    "बताओ", "बताइए", "दिखाओ", "दिखाइए", "दो", "दीजिए",
    "कोई", "कुछ", "अच्छी", "लिए", "वाला", "वाली", "वाले", "बारे",
    "किताब", "किताबें", "पुस्तक", "पुस्तकें",
}

ALL_STOPWORDS = QUERY_STOPWORDS | HINGLISH_STOPWORDS | DEVANAGARI_STOPWORDS

HINDI_CONCEPT_HINTS: Dict[str, List[str]] = {
    "natak": ["plays", "drama"],
    "katha": ["short", "stories", "fiction"],
    "kahani": ["short", "stories", "fiction"],
    "kavita": ["poetry"],
    "kavya": ["poetry", "hindi", "literature"],
    "upanyas": ["novel", "fiction"],
    "itihas": ["history"],
    "vigyan": ["science"],
    "ganit": ["mathematics"],
    "bhautiki": ["physics"],
    "rasayan": ["chemistry"],
    "arthshastra": ["economics"],
    "samajshastra": ["sociology"],
    "manovigyan": ["psychology"],
    "darshan": ["philosophy"],
    "sangeet": ["music"],
    "paryavaran": ["environment"],
    "rabindranath": ["tagore"],
    "ravindranath": ["tagore"],
}

DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
UNICODE_WORD_RE = re.compile(r"[\u0900-\u097Fa-z0-9+]+", re.IGNORECASE)

DEV_VOWELS = {
    "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u",
    "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e",
}
DEV_MATRAS = {
    "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
    "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e",
}
DEV_CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "d", "ढ़": "dh", "फ़": "f",
}


def contains_devanagari(text: str) -> bool:
    return bool(DEVANAGARI_RE.search(text))


def tokenize_unicode(text: str, min_len: int = 2) -> List[str]:
    return [t for t in UNICODE_WORD_RE.findall(text.lower()) if len(t) >= min_len]


def normalize_devanagari_nasal(word: str) -> str:
    w = re.sub(r"[\u0928\u0923]\u094D(?=[\u0924-\u0927])", "ं", word)
    w = re.sub(r"\u092E\u094D(?=[\u092A-\u092D])", "ं", w)
    return w.replace("\u0901", "ं")


def transliterate_devanagari_word(word: str) -> str:
    chars = list(word)
    out: List[str] = []
    i = 0
    had_prev_virama = False
    vowels_seen = 0
    n = len(chars)

    while i < n:
        ch = chars[i]
        if i + 1 < n and chars[i + 1] == "़" and (ch + "़") in DEV_CONSONANTS:
            ch = ch + "़"
            i += 1
        if ch in DEV_VOWELS:
            out.append(DEV_VOWELS[ch])
            vowels_seen += 1
            had_prev_virama = False
        elif ch in DEV_CONSONANTS:
            c = DEV_CONSONANTS[ch]
            nxt = chars[i + 1] if i + 1 < n else ""
            if nxt == "्":
                out.append(c)
                i += 1
                had_prev_virama = True
            elif nxt in DEV_MATRAS:
                out.append(c + DEV_MATRAS[nxt])
                i += 1
                vowels_seen += 1
                had_prev_virama = False
            else:
                at_end = i == n - 1 or (i + 1 == n - 1 and chars[i + 1] in ("ं", "ँ", "ः"))
                if at_end and (out or vowels_seen > 0) and not had_prev_virama:
                    out.append(c)
                else:
                    out.append(c + "a")
                    vowels_seen += 1
                had_prev_virama = False
        elif ch in ("ं", "ँ"):
            nxt = chars[i + 1] if i + 1 < n else ""
            nxt_c = DEV_CONSONANTS.get(nxt, "")
            out.append("m" if re.match(r"^(?:[pb]h?|m)$", nxt_c) else "n")
            had_prev_virama = False
        elif ch == "ः":
            out.append("h")
        elif ch not in ("\u200d", "\u200c") and re.match(r"[a-z0-9]", ch, re.IGNORECASE):
            out.append(ch.lower())
        i += 1

    return "".join(out)


def expand_indic_variants(token: str, treat_as_indic_roman: bool) -> List[str]:
    lower = token.lower().strip()
    if not lower:
        return []
    seen = [lower]
    added = {lower}

    def push(val: str) -> None:
        if len(val) >= 2 and val not in added:
            added.add(val)
            seen.append(val)

    def add_indic_forms(roman: str) -> None:
        clean = (
            roman.replace("aa", "a")
            .replace("ee", "i")
            .replace("ii", "i")
            .replace("oo", "u")
            .replace("uu", "u")
        )
        push(clean)
        for base in (roman, clean):
            variants = [base]
            if "v" in base:
                variants.append(base.replace("v", "b"))
            if "w" in base:
                variants.append(base.replace("w", "b"))
            if "b" in base:
                variants.append(base.replace("b", "v"))
            for v in variants:
                push(v)
                if v.endswith("nath") and len(v) >= 8:
                    push(v[:-4])
                elif v.endswith(("ravindra", "rabindra")):
                    push(v + "nath")

    if contains_devanagari(lower):
        push(normalize_devanagari_nasal(lower))
        roman = transliterate_devanagari_word(lower)
        push(roman)
        if roman:
            add_indic_forms(roman)
    elif (
        treat_as_indic_roman
        or lower.startswith(("ravindr", "rabindr"))
        or lower.endswith(("natak", "nath", "chandra", "bharati", "sangeet", "lekhankan"))
    ):
        add_indic_forms(lower)

    return seen

ABBR_MAP = {
    "cs": "computer science",
    "cse": "computer science engineering",
    "ds": "data structures",
    "dsa": "data structures algorithms",
    "algo": "algorithms",
    "algos": "algorithms",
    "ml": "machine learning",
    "ai": "artificial intelligence",
    "dl": "deep learning",
    "dbms": "database management systems",
    "os": "operating systems",
    "cn": "computer networks",
    "py": "python programming",
    "cpp": "c++ programming",
    "oop": "object oriented programming",
    "btech": "btech undergraduate textbook",
    "mtech": "mtech graduate reference",
    "mech": "mechanical engineering",
    "eee": "electrical engineering",
    "ece": "electronics communication engineering",
    "chem": "chemistry chemical engineering",
    "math": "mathematics",
    "stats": "statistics",
    "fem": "finite element method",
}


def load_env(path: Path) -> Dict[str, str]:
    env: Dict[str, str] = {}
    if not path.exists():
        return env
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


ENV = load_env(ROOT_DIR / ".env")


class SearchEngineState:
    def __init__(self) -> None:
        npz = np.load(INDEX_NPZ, allow_pickle=True)
        self.biblionumbers: List[int] = npz["biblionumbers"].tolist()
        self.biblio_to_idx: Dict[int, int] = {b: i for i, b in enumerate(self.biblionumbers)}
        self.emb_matrix: np.ndarray = npz["embeddings"].astype(np.float32)  # (N, 768)

        terms_arr = npz["terms"].tolist()
        self.term_vecs: np.ndarray = npz["term_vectors"].astype(np.float32)
        self.term_idfs: np.ndarray = npz["term_idfs"].astype(np.float32)
        self.term_to_idx: Dict[str, int] = {str(t): i for i, t in enumerate(terms_arr)}

        raw_books = json.loads(META_JSON.read_text(encoding="utf-8"))
        self.books_by_id: Dict[int, Dict[str, Any]] = {int(b["biblionumber"]): b for b in raw_books}
        self.books: List[Dict[str, Any]] = [self.books_by_id[bid] for bid in self.biblionumbers]

        # Build fast in-memory BM25F inverted index & catalog vocabulary
        self._build_bm25f_index()
        self._refresh_covers_from_turso()

        # Neo4j config
        host = ENV.get("NEO4J_URI", "").replace("neo4j+s://", "").replace("neo4j://", "").rstrip("/")
        db = ENV.get("NEO4J_DATABASE") or ENV.get("NEO4J_USERNAME", "neo4j")
        self.neo_url = f"https://{host}/db/{db}/query/v2"
        auth = base64.b64encode(f"{ENV.get('NEO4J_USERNAME', '')}:{ENV.get('NEO4J_PASSWORD', '')}".encode()).decode()
        self.neo_headers = {
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    def _refresh_covers_from_turso(self) -> None:
        try:
            url = ENV["TURSO_DATABASE_URL"].replace("libsql://", "https://").rstrip("/") + "/v2/pipeline"
            headers = {"Authorization": f"Bearer {ENV['TURSO_AUTH_TOKEN']}", "Content-Type": "application/json"}
            r = requests.post(
                url,
                headers=headers,
                json={
                    "requests": [
                        {"type": "execute", "stmt": {"sql": "SELECT biblionumber, coalesce(cover_url, '') AS cover_url, coalesce(cover_fetched, 0) AS cover_fetched FROM books WHERE cover_fetched = 1"}},
                        {"type": "close"},
                    ]
                },
                timeout=10,
            )
            if r.status_code == 200:
                rows = r.json()["results"][0]["response"]["result"]["rows"]
                for row in rows:
                    bid = int(row[0]["value"])
                    if bid in self.books_by_id:
                        self.books_by_id[bid]["cover_url"] = row[1]["value"]
                        self.books_by_id[bid]["cover_fetched"] = int(row[2]["value"])
        except Exception as e:
            print("Warning: could not sync cover_url from Turso on startup:", e)

    def _build_bm25f_index(self) -> None:
        self.field_weights = {
            "identifiers": 12.0,
            "title": 10.0,
            "authors": 8.0,
            "subjects": 7.0,
            "discipline": 6.0,
            "subtitle": 5.0,
            "classification": 4.0,
            "publisher_series": 4.0,
            "abstract": 2.5,
            "branches": 2.0,
        }
        self.field_labels = {
            "identifiers": "Identifiers (12x)",
            "title": "Title (10x)",
            "authors": "Authors (8x)",
            "subjects": "Subjects (7x)",
            "discipline": "Discipline (6x)",
            "subtitle": "Subtitle (5x)",
            "classification": "Class (4x)",
            "publisher_series": "Publisher/Series (4x)",
            "abstract": "Abstract (2.5x)",
            "branches": "Branch/Collection (2x)",
        }

        n_docs = len(self.books)
        self.doc_fields: List[Dict[str, Counter]] = []
        self.term_docs: Dict[str, set] = defaultdict(set)
        self.avg_dl: Dict[str, float] = defaultdict(float)
        self.df: Counter = Counter()
        self.vocab: Counter = Counter()

        for doc_idx, b in enumerate(self.books):
            fields_raw = {
                "identifiers": f"{b['biblionumber']} {b['isbn']} {b['call_numbers']} {b['barcodes']}",
                "title": b["title"],
                "authors": b["all_authors"],
                "subjects": b["subjects"],
                "discipline": b["discipline_str"],
                "subtitle": b["subtitle"],
                "classification": f"{b['ddc']} {b['cn_class']}",
                "publisher_series": f"{b['publishercode']} {b['seriestitle']}",
                "abstract": f"{b['context_tags']} {b['abstract']}",
                "branches": f"{b['branches']} {b['collections']}",
            }
            doc_tf: Dict[str, Counter] = {}
            seen_in_doc = set()
            for fname, txt in fields_raw.items():
                raw_field_toks = tokenize_unicode(txt, 2)
                toks: List[str] = []
                for ft in raw_field_toks:
                    toks.append(ft)
                    if contains_devanagari(ft):
                        toks.extend(v for v in expand_indic_variants(ft, True) if v != ft)
                c = Counter(toks)
                doc_tf[fname] = c
                self.avg_dl[fname] += len(raw_field_toks)
                seen_in_doc.update(c.keys())
                if fname in ("title", "subtitle", "subjects", "authors", "publisher_series"):
                    for t in raw_field_toks:
                        if len(t) >= 3 and not t.isdigit() and not contains_devanagari(t):
                            self.vocab[t] += 1
            for t in seen_in_doc:
                self.df[t] += 1
                self.term_docs[t].add(doc_idx)
            self.doc_fields.append(doc_tf)

        for fname in self.avg_dl:
            self.avg_dl[fname] = max(1.0, self.avg_dl[fname] / max(1, n_docs))

    def neo_query(self, statement: str, parameters: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
        payload: Dict[str, Any] = {"statement": statement}
        if parameters:
            payload["parameters"] = parameters
        r = requests.post(self.neo_url, headers=self.neo_headers, json=payload, timeout=8)
        r.raise_for_status()
        data = r.json()
        if data.get("errors"):
            raise RuntimeError(str(data["errors"]))
        fields = data.get("data", {}).get("fields", [])
        values = data.get("data", {}).get("values", [])
        return [dict(zip(fields, row)) for row in values]

    def bm25f_search(self, terms: List[str], field_filter: str = "all", limit: int = 40) -> List[Tuple[int, float, List[str]]]:
        n_docs = len(self.books)
        k1 = 1.2
        b_param = 0.65

        clean_terms = list(dict.fromkeys([
            t.lower() for t in terms if len(t) >= 2 and t.lower() not in ALL_STOPWORDS
        ]))
        if not clean_terms:
            return []

        allowed_fields = None
        if field_filter == "title":
            allowed_fields = {"title", "subtitle"}
        elif field_filter == "author":
            allowed_fields = {"authors"}
        elif field_filter == "subject":
            allowed_fields = {"subjects", "discipline"}
        elif field_filter in ("isbn", "call_number"):
            allowed_fields = {"identifiers", "classification"}
        elif field_filter in ("publisher", "series"):
            allowed_fields = {"publisher_series"}
        elif field_filter == "branch":
            allowed_fields = {"branches"}

        candidate_indices = set()
        for term in clean_terms:
            if term in self.term_docs:
                candidate_indices.update(self.term_docs[term])
            elif len(term) >= 3:
                for k in self.term_docs:
                    if k.startswith(term):
                        candidate_indices.update(self.term_docs[k])

        scores: List[Tuple[int, float, List[str]]] = []
        for idx in candidate_indices:
            doc_tf = self.doc_fields[idx]
            total_score = 0.0
            matched_labels: List[str] = []
            for term in clean_terms:
                df_val = self.df.get(term, 0)
                if df_val == 0:
                    # prefix fallback
                    prefix_matches = [k for k in self.df if k.startswith(term)]
                    if not prefix_matches:
                        continue
                    df_val = max(self.df[k] for k in prefix_matches[:5])
                idf = math.log((n_docs - df_val + 0.5) / (df_val + 0.5) + 1.0)

                pseudo_tf = 0.0
                for fname, w in self.field_weights.items():
                    if allowed_fields and fname not in allowed_fields:
                        continue
                    tf_map = doc_tf[fname]
                    tf = tf_map.get(term, 0)
                    if tf == 0 and len(term) >= 3:
                        tf = sum(cnt for k, cnt in tf_map.items() if k.startswith(term)) * 0.7
                    if tf > 0:
                        dl = sum(tf_map.values())
                        norm_tf = tf / (1.0 - b_param + b_param * (dl / self.avg_dl[fname]))
                        pseudo_tf += w * norm_tf
                        lbl = self.field_labels[fname]
                        if lbl not in matched_labels:
                            matched_labels.append(lbl)

                if pseudo_tf > 0:
                    total_score += idf * ((pseudo_tf * (k1 + 1.0)) / (k1 + pseudo_tf))

            if total_score > 0:
                scores.append((self.biblionumbers[idx], total_score, matched_labels))

        scores.sort(key=lambda x: x[1], reverse=True)
        return scores[:limit]

    def semantic_search(self, query_text: str, seed_ids: List[int], limit: int = 40) -> Tuple[List[Tuple[int, float]], str]:
        # Build 768-dim compositional vector from indexed term_vectors (zero external quota!)
        words = [
            w for w in re.findall(r"[a-z0-9]{2,}", query_text.lower())
            if len(w) >= 3 and not w.isdigit() and w not in ALL_STOPWORDS
        ]
        bigrams = [f"{words[i]} {words[i+1]}" for i in range(len(words) - 1)]
        candidates = bigrams + words

        acc = np.zeros(768, dtype=np.float32)
        hits = 0
        for tok in candidates:
            t_idx = self.term_to_idx.get(tok)
            if t_idx is not None:
                weight = float(self.term_idfs[t_idx]) * (1.6 if " " in tok else 1.0)
                acc += self.term_vecs[t_idx] * weight
                hits += 1

        source = "python-term-vectors-768d"
        if hits == 0 and seed_ids:
            for sid in seed_ids[:4]:
                idx = self.biblio_to_idx.get(sid)
                if idx is not None:
                    acc += self.emb_matrix[idx]
            source = "python-rocchio-768d"

        norm = float(np.linalg.norm(acc))
        if norm == 0:
            return [], "none"
        qvec = acc / norm

        # Vectorized cosine similarity across all 1,000 books (<1ms!)
        sims = self.emb_matrix @ qvec
        top_idx = np.argsort(sims)[::-1][:limit]
        results = [(self.biblionumbers[i], float(max(0.0, min(1.0, sims[i])))) for i in top_idx if sims[i] > 0.25]
        return results, source

    def graph_rag_search(self, keywords: List[str], class_prefixes: List[str], author: Optional[str], prefer_tb: bool, limit: int = 40) -> List[Tuple[int, float, List[str]]]:
        kw_tokens = list(dict.fromkeys([k.lower().strip() for k in keywords if len(k.strip()) >= 2]))[:10]
        prefixes = [re.sub(r"[^0-9]", "", p) for p in class_prefixes if len(re.sub(r"[^0-9]", "", p)) >= 2][:8]
        author_tokens = re.findall(r"[a-z0-9]+", author.lower()) if author else []

        if not kw_tokens and not prefixes and not author_tokens:
            return []

        cypher = """
        CALL {
          WITH $kwTokens AS kws
          UNWIND (CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END) AS kw
          MATCH (b:Book)-[:HAS_SUBJECT]->(s:Subject)
          WHERE s.name_norm CONTAINS kw
          RETURN b, 3.0 AS w, 'Subject: ' + s.name AS reason
          UNION
          WITH $kwTokens AS kws
          UNWIND (CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END) AS kw
          MATCH (b:Book)-[:HAS_SUBJECT]->(s1:Subject)-[:RELATED_TO]-(s2:Subject)
          WHERE s1.name_norm CONTAINS kw
          RETURN b, 1.8 AS w, 'Related Subject: ' + s2.name AS reason
          UNION
          WITH $kwTokens AS kws
          UNWIND (CASE WHEN size(kws) > 0 THEN kws ELSE ['__none__'] END) AS kw
          MATCH (b:Book)-[:IN_DISCIPLINE]->(d:Discipline)
          WHERE d.name_norm CONTAINS kw
          RETURN b, 2.2 AS w, 'Discipline: ' + d.name AS reason
          UNION
          WITH $prefixes AS prefs
          UNWIND (CASE WHEN size(prefs) > 0 THEN prefs ELSE ['__none__'] END) AS pref
          MATCH (b:Book)-[:CLASSIFIED_AS]->(c:Classification)
          WHERE c.prefix3 STARTS WITH pref OR c.prefix2 = pref
          RETURN b, 2.5 AS w, 'Class: ' + c.code AS reason
          UNION
          WITH $authorTokens AS atoks
          MATCH (a:Author)-[:WROTE]->(b:Book)
          WHERE size(atoks) > 0 AND ALL(t IN atoks WHERE a.name_norm CONTAINS t)
          RETURN b, 4.0 AS w, 'Author: ' + a.name AS reason
        }
        WITH b, sum(w) AS rawScore, collect(DISTINCT reason)[0..4] AS reasons
        OPTIONAL MATCH (b)-[:IN_COLLECTION]->(col:Collection)
        WITH b, rawScore, reasons, collect(col.code) AS cols
        WITH b, rawScore + (CASE WHEN $preferTb AND 'TB' IN cols THEN 1.5 ELSE 0.0 END) AS totalScore, reasons
        RETURN b.biblionumber AS biblionumber, totalScore, reasons
        ORDER BY totalScore DESC
        LIMIT $limit
        """
        try:
            rows = self.neo_query(cypher, {
                "kwTokens": kw_tokens,
                "prefixes": prefixes,
                "authorTokens": author_tokens,
                "preferTb": prefer_tb,
                "limit": limit,
            })
            if not rows:
                return []
            max_s = max(float(r["totalScore"]) for r in rows) or 1.0
            return [
                (int(r["biblionumber"]), min(1.0, float(r["totalScore"]) / max_s), list(r.get("reasons") or []))
                for r in rows
            ]
        except Exception as e:
            print("Neo4j GraphRAG fallback:", e)
            return []

    def exact_access_point_search(self, query: str, limit: int = 20) -> List[Tuple[int, List[str]]]:
        q = query.strip().lower()
        q_digits = re.sub(r"[^0-9x]", "", q)
        hits: List[Tuple[int, List[str]]] = []
        for rec in self.books:
            matched: List[str] = []
            if q.isdigit() and str(rec["biblionumber"]) == q:
                matched.append("Biblionumber (Exact)")
            if len(q_digits) >= 4:
                isbn_digits = re.sub(r"[^0-9x]", "", str(rec.get("isbn", "")).lower())
                barcodes_digits = re.sub(r"[^0-9x ]", "", str(rec.get("barcodes", "")).lower())
                if isbn_digits and q_digits in isbn_digits:
                    matched.append("ISBN (Exact)")
                if barcodes_digits and q_digits in barcodes_digits:
                    matched.append("Barcode (Exact)")
            call_norm = str(rec.get("call_numbers", "")).lower()
            if len(q) >= 3 and q in call_norm:
                matched.append("Call Number (Exact)")
            title_norm = str(rec.get("title", "")).lower()
            if len(q) >= 4 and (title_norm == q or q in title_norm):
                matched.append("Title (Phrase)")
            if matched:
                hits.append((rec["biblionumber"], matched))
                if len(hits) >= limit:
                    break
        return hits


ENGINE = SearchEngineState()
print(f"Python GraphRAG Engine ready: {len(ENGINE.books)} books, {len(ENGINE.term_to_idx)} term vectors.")


def format_book_payload(rec: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "biblionumber": rec["biblionumber"],
        "title": rec["title"],
        "subtitle": rec["subtitle"],
        "author": rec["author"],
        "additional_authors": "",
        "all_authors": rec["all_authors"],
        "isbn": rec["isbn"],
        "publishercode": rec["publishercode"],
        "publication_place": "",
        "publicationyear": rec["publicationyear"],
        "editionstatement": "",
        "pages": "",
        "seriestitle": rec["seriestitle"],
        "series_volume": "",
        "language": "",
        "itemtype": "",
        "ddc_classification": rec["ddc"],
        "cn_class": rec["cn_class"],
        "subjects": rec["subjects"],
        "abstract": rec["abstract"],
        "bibliography_note": "",
        "electronic_url": "",
        "holdings_count": rec["holdings_count"],
        "available_holdings_count": rec["available_holdings_count"],
        "total_checkouts": rec["total_checkouts"],
        "home_branches": rec["branches"],
        "shelving_locations": "",
        "collection_codes": rec["collections"],
        "call_numbers": rec["call_numbers"],
        "barcodes": rec["barcodes"],
        "cover_url": rec.get("cover_url", ""),
        "cover_fetched": rec.get("cover_fetched", 0),
    }


def levenshtein(a: str, b: str) -> int:
    m, n = len(a), len(b)
    if abs(m - n) > 2:
        return 99
    # Optimal String Alignment (Damerau-Levenshtein) counts adjacent swaps like "pyhton" <-> "python" as 1
    dp = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m + 1):
        dp[i][0] = i
    for j in range(n + 1):
        dp[0][j] = j
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            val = min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                val = min(val, dp[i - 2][j - 2] + 1)
            dp[i][j] = val
    return dp[m][n]


def check_did_you_mean(query: str) -> Optional[str]:
    words = query.strip().split()
    changed = False
    out = []
    for raw in words:
        raw_lower = raw.lower()
        if contains_devanagari(raw_lower) or raw_lower in ALL_STOPWORDS:
            out.append(raw)
            continue
        clean = re.sub(r"[^a-z0-9]", "", raw_lower)
        if len(clean) < 4 or clean.isdigit() or clean in ALL_STOPWORDS or clean in ENGINE.vocab:
            out.append(raw)
            continue
        best = None
        best_dist = 3
        best_freq = 0
        for cand, freq in ENGINE.vocab.items():
            if abs(len(cand) - len(clean)) > 2:
                continue
            d = levenshtein(clean, cand)
            min_freq = 2 if d <= 1 else (5 if len(clean) >= 5 else 999)
            if d <= 2 and freq >= min_freq and (d < best_dist or (d == best_dist and freq > best_freq)):
                best_dist = d
                best = cand
                best_freq = freq
        if best:
            changed = True
            out.append(best)
        else:
            out.append(raw)
    if changed:
        cand_q = " ".join(out)
        if cand_q.lower() != query.strip().lower():
            return cand_q
    return None


@app.get("/health")
def health():
    return jsonify({
        "ok": True,
        "engine": "python-numpy-neo4j",
        "books": len(ENGINE.books),
        "term_vectors": len(ENGINE.term_to_idx),
    })


@app.get("/logs")
def engine_logs():
    return jsonify({"logs": list(reversed(RECENT_ENGINE_LOGS[-80:]))})


@app.post("/search")
def search():
    t0 = time.time()
    body = request.get_json(force=True) or {}
    query = str(body.get("query", "")).strip()
    filters = body.get("filters") or {}
    strategy = str(body.get("strategy", "hybrid")).lower()
    enable_graph = body.get("enableGraph", True) is not False
    weights_cfg = body.get("weights") or {}
    w_bm25 = float(weights_cfg.get("bm25f", 0.38))
    w_vec = float(weights_cfg.get("vector", 0.34))
    w_graph = float(weights_cfg.get("graph", 0.28))
    w_exact = float(weights_cfg.get("exact", 0.55))
    rrf_k = max(1.0, float(weights_cfg.get("rrfK", 40.0)))
    limit = min(30, int(body.get("limit", 20)))

    did_you_mean = check_did_you_mean(query)
    effective_query = did_you_mean or query

    raw_tokens = tokenize_unicode(effective_query, 1)
    has_devanagari = contains_devanagari(effective_query)
    has_hinglish = any(
        t in HINGLISH_STOPWORDS
        or t in HINDI_CONCEPT_HINTS
        or t.startswith(("ravindr", "rabindr"))
        for t in raw_tokens
    )
    treat_as_indic = has_devanagari or has_hinglish
    core_tokens = [t for t in raw_tokens if len(t) >= 2 and t not in ALL_STOPWORDS] or [
        t for t in raw_tokens if len(t) >= 2
    ]

    expanded_tokens: List[str] = []
    concept_tokens: List[str] = []
    query_groups: List[List[str]] = []
    for t in core_tokens:
        if t in ABBR_MAP:
            exp = ABBR_MAP[t].split()
            expanded_tokens.extend(exp)
            concept_tokens.extend(exp)
            query_groups.append([t, *exp])
            continue
        variants = expand_indic_variants(t, treat_as_indic)
        expanded_tokens.extend(variants)
        query_groups.append(variants)
        for v in variants:
            if not contains_devanagari(v):
                concept_tokens.append(v)
            if v in HINDI_CONCEPT_HINTS:
                concept_tokens.extend(HINDI_CONCEPT_HINTS[v])

    expanded_tokens = list(dict.fromkeys(expanded_tokens))
    concept_tokens = list(dict.fromkeys(concept_tokens))

    prefer_tb = any(w in effective_query.lower() for w in ["btech", "student", "undergraduate", "textbook", "course"])
    class_prefixes = []
    if any(w in expanded_tokens for w in ["computer", "algorithm", "algorithms", "python", "data", "programming", "software"]):
        class_prefixes = ["004", "005", "681", "519"]

    field_filter = filters.get("field", "all")
    exact_hits = ENGINE.exact_access_point_search(effective_query, limit=20) if strategy != "semantic" else []
    bm25_hits = ENGINE.bm25f_search(expanded_tokens or raw_tokens, field_filter=field_filter, limit=45) if strategy != "semantic" else []
    seed_ids = [h[0] for h in exact_hits[:3]] + [h[0] for h in bm25_hits[:4]]

    if strategy != "bm25f":
        vec_hits, vec_source = ENGINE.semantic_search(" ".join(concept_tokens) or effective_query, seed_ids, limit=45)
        graph_keywords = list(dict.fromkeys([*expanded_tokens, *concept_tokens]))
        graph_hits = ENGINE.graph_rag_search(graph_keywords, class_prefixes, None, prefer_tb, limit=45) if (strategy == "hybrid" and enable_graph) else []
    else:
        vec_hits, vec_source = [], "none"
        graph_hits = []

    max_bm25 = max((h[1] for h in bm25_hits), default=1.0) or 1.0
    buckets: Dict[int, Dict[str, Any]] = {}

    def ensure(bid: int) -> Dict[str, Any]:
        if bid not in buckets:
            buckets[bid] = {
                "bm25f": 0.0, "bm25_rank": None, "matched_fields": [],
                "vector": 0.0, "vec_rank": None,
                "graph": 0.0, "graph_rank": None, "exact": 0.0, "reasons": [],
            }
        return buckets[bid]

    for bid, exact_fields in exact_hits:
        b = ensure(bid)
        b["exact"] = 1.0
        for ef in exact_fields:
            if ef not in b["matched_fields"]:
                b["matched_fields"].append(ef)
        b["reasons"].append("Exact Access-Point")

    for idx, (bid, score, fields) in enumerate(bm25_hits, 1):
        b = ensure(bid)
        b["bm25f"] = score / max_bm25
        b["bm25_rank"] = idx
        for f in fields:
            if f not in b["matched_fields"]:
                b["matched_fields"].append(f)

    for idx, (bid, sim) in enumerate(vec_hits, 1):
        b = ensure(bid)
        b["vector"] = sim
        b["vec_rank"] = idx

    for idx, (bid, gscore, reasons) in enumerate(graph_hits, 1):
        b = ensure(bid)
        b["graph"] = gscore
        b["graph_rank"] = idx
        b["reasons"] = reasons

    scored_books: List[Dict[str, Any]] = []

    for bid, b in buckets.items():
        rec = ENGINE.books_by_id.get(bid)
        if not rec:
            continue
        # Apply sidebar filters
        if filters.get("availableOnly") and rec["available_holdings_count"] <= 0:
            continue
        if filters.get("author") and filters["author"] != "ALL" and filters["author"].lower() not in rec["all_authors"].lower():
            continue
        if filters.get("branch") and filters["branch"] != "ALL" and filters["branch"] not in rec["branches"]:
            continue
        if filters.get("collection") and filters["collection"] != "ALL" and filters["collection"] not in rec["collections"]:
            continue
        if filters.get("subject") and filters["subject"] != "ALL" and filters["subject"].lower() not in rec["subjects"].lower():
            continue
        if filters.get("publisher") and filters["publisher"] != "ALL" and filters["publisher"].lower() not in rec["publishercode"].lower():
            continue
        if filters.get("yearFrom") and rec["publicationyear"] < int(filters["yearFrom"]):
            continue
        if filters.get("yearTo") and rec["publicationyear"] > int(filters["yearTo"]):
            continue

        # Title match % (Unicode + Indic transliteration aware)
        title_words = tokenize_unicode(rec["title"], 1)
        sub_words = tokenize_unicode(rec["subtitle"], 1)
        matched_w = 0.0
        for group in query_groups:
            best_w = 0.0
            for qt in group:
                if qt in title_words:
                    best_w = 1.0
                    break
                if any(tw.startswith(qt) or (len(qt) >= 4 and qt in tw) for tw in title_words):
                    best_w = max(best_w, 0.85)
                elif qt in sub_words or any(sw.startswith(qt) for sw in sub_words):
                    best_w = max(best_w, 0.55)
            matched_w += best_w
        title_pct = min(100, round((matched_w / max(1, len(query_groups))) * 95)) if matched_w > 0 else 0

        rrf = (
            (1.15 / (rrf_k + b["bm25_rank"]) if b["bm25_rank"] else 0.0)
            + (1.0 / (rrf_k + b["vec_rank"]) if b["vec_rank"] else 0.0)
            + (0.85 / (rrf_k + b["graph_rank"]) if b["graph_rank"] else 0.0)
        ) * rrf_k
        direct = w_bm25 * b["bm25f"] + w_vec * b["vector"] + w_graph * b["graph"]
        avail_boost = (0.04 if rec["available_holdings_count"] > 0 else 0.0) + min(0.03, rec["total_checkouts"] * 0.002)
        exact_boost = w_exact * b["exact"]
        final_score = 0.42 * rrf + 0.58 * direct + exact_boost + (title_pct / 100.0) * 0.14 + avail_boost
        if b["exact"] >= 1.0:
            sim_pct = 100
        else:
            sim_pct = min(99, max(15, round(max(b["vector"] * 0.92, 0.36 * b["bm25f"] + 0.32 * b["vector"] + 0.20 * b["graph"] + 0.12 * (title_pct / 100.0)) * 100)))

        payload = format_book_payload(rec)
        payload["scores"] = {
            "bm25f": round(b["bm25f"], 4),
            "bm25fRaw": round(b["bm25f"] * max_bm25, 4),
            "vector": round(b["vector"], 4),
            "vectorSource": vec_source,
            "graph": round(b["graph"], 4),
            "exact": round(b["exact"], 4),
            "availabilityBoost": round(avail_boost, 4),
            "rrfScore": round(rrf, 4),
            "finalScore": round(final_score, 4),
            "similarityPercent": sim_pct,
            "titleMatchPercent": title_pct,
            "matchedFields": b["matched_fields"],
            "parametersSummary": f"Python BM25F+NumPy+Neo4j | Title={title_pct}%",
        }
        payload["matchReasons"] = b["reasons"][:5]
        scored_books.append(payload)

    sort_by = filters.get("sortBy", "relevance")
    if sort_by == "title_match":
        scored_books.sort(key=lambda x: (x["scores"]["titleMatchPercent"], x["scores"]["finalScore"]), reverse=True)
    elif sort_by == "year_desc":
        scored_books.sort(key=lambda x: (x["publicationyear"], x["scores"]["finalScore"]), reverse=True)
    elif sort_by == "popular":
        scored_books.sort(key=lambda x: (x["total_checkouts"], x["scores"]["finalScore"]), reverse=True)
    elif sort_by == "available":
        scored_books.sort(key=lambda x: (x["available_holdings_count"], x["scores"]["finalScore"]), reverse=True)
    else:
        scored_books.sort(key=lambda x: x["scores"]["finalScore"], reverse=True)

    # Facets from full scored pool
    author_c, branch_c, col_c, subj_c, pub_c, year_c = Counter(), Counter(), Counter(), Counter(), Counter(), Counter()
    avail_cnt = 0
    for b in scored_books:
        if b["available_holdings_count"] > 0:
            avail_cnt += 1
        for a in b["all_authors"].split("|"):
            if a.strip():
                author_c[a.strip()] += 1
        for br in b["home_branches"].split("|"):
            if br.strip():
                branch_c[br.strip()] += 1
        for c in b["collection_codes"].split("|"):
            if c.strip():
                col_c[c.strip()] += 1
        for s in b["subjects"].split("|"):
            if s.strip():
                subj_c[s.strip()] += 1
        if b["publishercode"]:
            pub_c[b["publishercode"]] += 1
        if b["publicationyear"] > 0:
            year_c[str(b["publicationyear"])] += 1

    to_buckets = lambda cnt, n=12: [{"value": k, "count": v} for k, v in cnt.most_common(n)]
    elapsed_ms = round((time.time() - t0) * 1000)
    push_engine_log("info", f"Search '{query}' -> {len(scored_books)} hits in {elapsed_ms}ms", {
        "strategy": strategy, "vectorSource": vec_source, "enableGraph": enable_graph
    })

    return jsonify({
        "query": query,
        "didYouMean": did_you_mean,
        "books": scored_books[:limit],
        "facets": {
            "totalResults": len(scored_books),
            "availableCount": avail_cnt,
            "authors": to_buckets(author_c, 15),
            "branches": to_buckets(branch_c, 12),
            "collections": to_buckets(col_c, 10),
            "subjects": to_buckets(subj_c, 12),
            "publishers": to_buckets(pub_c, 10),
            "years": [{"value": k, "count": v} for k, v in sorted(year_c.items(), key=lambda x: int(x[0]), reverse=True)[:10]],
        },
        "meta": {
            "strategy": strategy,
            "vectorSource": vec_source,
            "weights": {"bm25f": w_bm25, "vector": w_vec, "graph": w_graph, "exact": w_exact, "rrfK": rrf_k},
        },
        "tookMs": elapsed_ms,
    })


if __name__ == "__main__":
    port = int(os.environ.get("PYTHON_ENGINE_PORT", "8001"))
    app.run(host="127.0.0.1", port=port, threaded=True)
