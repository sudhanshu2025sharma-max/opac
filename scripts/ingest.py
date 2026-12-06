#!/usr/bin/env python3
"""
Ingest Koha library metadata CSV into:
  1. Turso (LibSQL): `books` table + `books_fts` (FTS5 BM25F) + `books_vec_idx` (768-dim DiskANN) + `book_authors`
  2. Neo4j AuraDB: Knowledge Graph (Book, Author, Publisher, Subject, Classification, Series, Branch, Collection)

Usage:
  python scripts/ingest.py --limit 1000 --reset
"""

import argparse
import base64
import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd
import requests


ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CSV = ROOT_DIR / "koha_10000_complete_metadata.csv"
CACHE_DIR = ROOT_DIR / "scripts" / ".cache"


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
    parts = [re.sub(r"\s+", " ", p).strip() for p in s.split("|")]
    seen = set()
    out = []
    for p in parts:
        if p and p not in seen:
            seen.add(p)
            out.append(p)
    return out


def normalize_text(s: str) -> str:
    s = s.lower()
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def author_display_norm(name: str) -> str:
    """Convert 'Last, First' -> 'first last' normalized, plus original normalized."""
    raw_norm = normalize_text(name)
    if "," in name:
        parts = [p.strip() for p in name.split(",", 1)]
        if len(parts) == 2 and parts[1]:
            flipped = normalize_text(f"{parts[1]} {parts[0]}")
            return f"{flipped} | {raw_norm}" if flipped != raw_norm else raw_norm
    return raw_norm


def extract_class_prefixes(ddc: str, cn_class: str) -> Tuple[str, str, str]:
    code = cn_class or ddc
    code_clean = code.split(":")[0].strip()
    m = re.match(r"(\d{2,3})", code_clean)
    if not m:
        return code, "", ""
    digits = m.group(1)
    p2 = digits[:2] if len(digits) >= 2 else digits
    p3 = digits[:3] if len(digits) >= 3 else digits
    return code, p2, p3


def build_search_document(row: Dict[str, Any]) -> str:
    parts = [
        f"Title: {row['title']}",
        f"Subtitle: {row['subtitle']}" if row["subtitle"] else "",
        f"Authors: {row['all_authors']}" if row["all_authors"] else "",
        f"Subjects: {row['subjects']}" if row["subjects"] else "",
        f"Classification: {row['cn_class']} {row['ddc_classification']}".strip(),
        f"Publisher: {row['publishercode']} ({row['publicationyear']})" if row["publishercode"] else "",
        f"Series: {row['seriestitle']}" if row["seriestitle"] else "",
        f"Abstract: {row['abstract'][:1200]}" if row["abstract"] else "",
        f"Bibliography: {row['bibliography_note']}" if row["bibliography_note"] else "",
        f"Branches: {row['home_branches']} | Collection: {row['collection_codes']}",
    ]
    return "\n".join(p for p in parts if p)


def prepare_records(csv_path: Path, limit: int) -> List[Dict[str, Any]]:
    df = pd.read_csv(csv_path, low_memory=False)
    if limit > 0:
        df = df.head(limit)

    records: List[Dict[str, Any]] = []
    for _, r in df.iterrows():
        biblio = clean_int(r.get("biblionumber"))
        if biblio <= 0:
            continue

        primary_author = clean_str(r.get("author"))
        add_authors = split_pipe(r.get("additional_authors_700a"))
        all_authors_list = ([primary_author] if primary_author else []) + [
            a for a in add_authors if a != primary_author
        ]
        all_authors = " | ".join(all_authors_list)
        authors_norm = " | ".join(author_display_norm(a) for a in all_authors_list)

        publisher = clean_str(r.get("publishercode"))
        subjects_list = split_pipe(r.get("subjects_topical_650a"))
        subjects = " | ".join(subjects_list)

        branches_list = split_pipe(r.get("home_branches"))
        collections_list = split_pipe(r.get("collection_codes"))

        ddc = clean_str(r.get("ddc_classification_082a"))
        cn_class = clean_str(r.get("cn_class"))
        class_code, class_p2, class_p3 = extract_class_prefixes(ddc, cn_class)

        rec: Dict[str, Any] = {
            "biblionumber": biblio,
            "biblioitemnumber": clean_int(r.get("biblioitemnumber"), biblio),
            "title": clean_str(r.get("title")),
            "subtitle": clean_str(r.get("subtitle")),
            "statement_of_responsibility": clean_str(r.get("statement_of_responsibility_245c")),
            "author": primary_author,
            "additional_authors": " | ".join(add_authors),
            "all_authors": all_authors,
            "authors_norm": authors_norm,
            "author_entries": (
                [{"name": primary_author, "role": "primary"}] if primary_author else []
            )
            + [{"name": a, "role": "coauthor"} for a in add_authors if a != primary_author],
            "isbn": clean_str(r.get("isbn")),
            "publishercode": publisher,
            "publisher_norm": normalize_text(publisher),
            "publication_place": clean_str(r.get("publication_place")),
            "publicationyear": clean_int(r.get("publicationyear"), 0),
            "editionstatement": clean_str(r.get("editionstatement")),
            "pages": clean_str(r.get("pages")),
            "seriestitle": clean_str(r.get("seriestitle")),
            "series_volume": clean_str(r.get("series_volume")),
            "language": clean_str(r.get("language")),
            "itemtype": clean_str(r.get("itemtype")),
            "ddc_classification": ddc,
            "cn_class": cn_class,
            "cn_sort": clean_str(r.get("cn_sort")),
            "class_code": class_code,
            "class_p2": class_p2,
            "class_p3": class_p3,
            "subjects": subjects,
            "subjects_list": subjects_list,
            "abstract": clean_str(r.get("abstract_summary_520a")),
            "bibliography_note": clean_str(r.get("bibliography_note_504a")),
            "general_notes": clean_str(r.get("general_notes_500a")),
            "electronic_url": clean_str(r.get("electronic_url_856u")),
            "holdings_count": clean_int(r.get("holdings_count"), 0),
            "available_holdings_count": clean_int(r.get("available_holdings_count"), 0),
            "total_checkouts": clean_int(r.get("total_checkouts"), 0),
            "home_branches": " | ".join(branches_list),
            "branches_list": branches_list,
            "shelving_locations": " | ".join(split_pipe(r.get("shelving_locations"))),
            "collection_codes": " | ".join(collections_list),
            "collections_list": collections_list,
            "call_numbers": " | ".join(split_pipe(r.get("call_numbers"))),
            "barcodes": " | ".join(split_pipe(r.get("barcodes"))),
        }
        rec["search_document"] = build_search_document(rec)
        records.append(rec)
    return records


# ------------------ GEMINI EMBEDDINGS ------------------

def load_embedding_cache(cache_file: Path) -> Dict[int, List[float]]:
    cache: Dict[int, List[float]] = {}
    if not cache_file.exists():
        return cache
    with cache_file.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            cache[int(obj["biblionumber"])] = obj["embedding"]
    return cache


def generate_embeddings(
    records: List[Dict[str, Any]],
    api_key: str,
    model: str,
    dim: int,
    cache_file: Path,
    batch_size: int = 10,
) -> Dict[int, List[float]]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache = load_embedding_cache(cache_file)
    missing = [r for r in records if r["biblionumber"] not in cache]
    print(f"Embeddings: {len(cache)} cached, {len(missing)} remaining to compute (dim={dim}).")

    if not missing:
        return cache

    batch_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:batchEmbedContents"
    single_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:embedContent"

    with cache_file.open("a", encoding="utf-8") as out_f:
        for i in range(0, len(missing), batch_size):
            batch = missing[i : i + batch_size]
            payload = {
                "requests": [
                    {
                        "model": f"models/{model}",
                        "content": {"parts": [{"text": rec["search_document"][:2000]}]},
                        "taskType": "RETRIEVAL_DOCUMENT",
                        "title": rec["title"][:200],
                        "outputDimensionality": dim,
                    }
                    for rec in batch
                ]
            }
            done_batch = False
            for attempt in range(4):
                resp = requests.post(batch_url, params={"key": api_key}, json=payload, timeout=60)
                if resp.status_code == 200:
                    embs = resp.json().get("embeddings", [])
                    for rec, emb_obj in zip(batch, embs):
                        vec = emb_obj["values"]
                        cache[rec["biblionumber"]] = vec
                        out_f.write(
                            json.dumps({"biblionumber": rec["biblionumber"], "embedding": vec}) + "\n"
                        )
                    out_f.flush()
                    done = min(i + batch_size, len(missing))
                    print(f"  Embedded {done}/{len(missing)} remaining (total cached={len(cache)})...")
                    done_batch = True
                    break
                elif resp.status_code in (429, 500, 503):
                    print(f"  Batch limit ({resp.status_code}): {resp.text[:350]}")
                    time.sleep(15 * (attempt + 1))
                else:
                    raise RuntimeError(f"Gemini batchEmbedContents failed: {resp.status_code} {resp.text[:400]}")

            if not done_batch:
                # Fallback to single embedContent per item
                for rec in batch:
                    single_payload = {
                        "model": f"models/{model}",
                        "content": {"parts": [{"text": rec["search_document"][:2000]}]},
                        "taskType": "RETRIEVAL_DOCUMENT",
                        "title": rec["title"][:200],
                        "outputDimensionality": dim,
                    }
                    for s_att in range(5):
                        sr = requests.post(single_url, params={"key": api_key}, json=single_payload, timeout=30)
                        if sr.status_code == 200:
                            vec = sr.json()["embedding"]["values"]
                            cache[rec["biblionumber"]] = vec
                            out_f.write(
                                json.dumps({"biblionumber": rec["biblionumber"], "embedding": vec}) + "\n"
                            )
                            out_f.flush()
                            break
                        elif sr.status_code in (429, 500, 503):
                            time.sleep(10 * (s_att + 1))
                        else:
                            raise RuntimeError(f"Gemini embedContent failed: {sr.status_code} {sr.text[:300]}")
                    else:
                        raise RuntimeError("Exceeded retry limit on single embedContent")
                    time.sleep(0.5)
                print(f"  Fallback single-embedded batch (total cached={len(cache)})...")
            time.sleep(1.5)

    return cache


# ------------------ TURSO (LIBSQL) ------------------

class TursoClient:
    def __init__(self, db_url: str, auth_token: str):
        self.http_url = db_url.replace("libsql://", "https://").rstrip("/")
        self.headers = {
            "Authorization": f"Bearer {auth_token}",
            "Content-Type": "application/json",
        }

    def execute_batch(self, stmts: List[Tuple[str, List[Any]]]) -> List[Dict[str, Any]]:
        requests_payload = []
        for sql, args in stmts:
            typed_args = []
            for a in args:
                if a is None:
                    typed_args.append({"type": "null"})
                elif isinstance(a, bool):
                    typed_args.append({"type": "integer", "value": "1" if a else "0"})
                elif isinstance(a, int):
                    typed_args.append({"type": "integer", "value": str(a)})
                elif isinstance(a, float):
                    typed_args.append({"type": "float", "value": a})
                else:
                    typed_args.append({"type": "text", "value": str(a)})
            requests_payload.append({"type": "execute", "stmt": {"sql": sql, "args": typed_args}})
        requests_payload.append({"type": "close"})

        for attempt in range(4):
            r = requests.post(
                f"{self.http_url}/v2/pipeline",
                headers=self.headers,
                json={"requests": requests_payload},
                timeout=60,
            )
            if r.status_code == 200:
                res = r.json()
                for idx, item in enumerate(res["results"][:-1]):
                    if item["type"] != "ok":
                        raise RuntimeError(
                            f"Turso SQL error at idx {idx}: {item.get('error')} | SQL: {stmts[idx][0][:120]}"
                        )
                return res["results"][:-1]
            if r.status_code in (429, 502, 503, 504):
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"Turso HTTP error {r.status_code}: {r.text[:400]}")
        raise RuntimeError("Turso batch failed after retries")


def init_turso_schema(turso: TursoClient, dim: int, reset: bool) -> None:
    stmts: List[Tuple[str, List[Any]]] = []
    if reset:
        stmts.extend([
            ("DROP TABLE IF EXISTS book_authors;", []),
            ("DROP TABLE IF EXISTS books_fts;", []),
            ("DROP INDEX IF EXISTS books_vec_idx;", []),
            ("DROP TABLE IF EXISTS books;", []),
            ("DROP TABLE IF EXISTS system_meta;", []),
        ])

    stmts.extend([
        (
            f"""
            CREATE TABLE IF NOT EXISTS books (
                biblionumber INTEGER PRIMARY KEY,
                biblioitemnumber INTEGER,
                title TEXT NOT NULL,
                subtitle TEXT DEFAULT '',
                statement_of_responsibility TEXT DEFAULT '',
                author TEXT DEFAULT '',
                additional_authors TEXT DEFAULT '',
                all_authors TEXT DEFAULT '',
                authors_norm TEXT DEFAULT '',
                isbn TEXT DEFAULT '',
                publishercode TEXT DEFAULT '',
                publisher_norm TEXT DEFAULT '',
                publication_place TEXT DEFAULT '',
                publicationyear INTEGER DEFAULT 0,
                editionstatement TEXT DEFAULT '',
                pages TEXT DEFAULT '',
                seriestitle TEXT DEFAULT '',
                series_volume TEXT DEFAULT '',
                language TEXT DEFAULT '',
                itemtype TEXT DEFAULT '',
                ddc_classification TEXT DEFAULT '',
                cn_class TEXT DEFAULT '',
                cn_sort TEXT DEFAULT '',
                subjects TEXT DEFAULT '',
                abstract TEXT DEFAULT '',
                bibliography_note TEXT DEFAULT '',
                general_notes TEXT DEFAULT '',
                electronic_url TEXT DEFAULT '',
                holdings_count INTEGER DEFAULT 0,
                available_holdings_count INTEGER DEFAULT 0,
                total_checkouts INTEGER DEFAULT 0,
                home_branches TEXT DEFAULT '',
                shelving_locations TEXT DEFAULT '',
                collection_codes TEXT DEFAULT '',
                call_numbers TEXT DEFAULT '',
                barcodes TEXT DEFAULT '',
                cover_url TEXT DEFAULT '',
                cover_fetched INTEGER DEFAULT 0,
                search_document TEXT NOT NULL,
                embedding F32_BLOB({dim})
            );
            """,
            [],
        ),
        (
            f"""
            CREATE TABLE IF NOT EXISTS query_embeddings (
                query_norm TEXT PRIMARY KEY,
                embedding F32_BLOB({dim}),
                model TEXT DEFAULT 'gemini-embedding-001',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            """,
            [],
        ),
        ("CREATE INDEX IF NOT EXISTS idx_books_isbn ON books(isbn);", []),
        ("CREATE INDEX IF NOT EXISTS idx_books_pub_norm ON books(publisher_norm);", []),
        ("CREATE INDEX IF NOT EXISTS idx_books_year ON books(publicationyear);", []),
        ("CREATE INDEX IF NOT EXISTS idx_books_avail ON books(available_holdings_count);", []),
        ("CREATE INDEX IF NOT EXISTS books_vec_idx ON books(libsql_vector_idx(embedding));", []),
        (
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS books_fts USING fts5(
                biblionumber UNINDEXED,
                title,
                subtitle,
                all_authors,
                subjects,
                abstract,
                classification,
                publisher_series,
                identifiers,
                branches,
                tokenize='unicode61 remove_diacritics 2'
            );
            """,
            [],
        ),
        (
            """
            CREATE TABLE IF NOT EXISTS book_authors (
                biblionumber INTEGER NOT NULL,
                author_name TEXT NOT NULL,
                author_norm TEXT NOT NULL,
                role TEXT NOT NULL,
                PRIMARY KEY (biblionumber, author_name, role)
            );
            """,
            [],
        ),
        ("CREATE INDEX IF NOT EXISTS idx_book_authors_norm ON book_authors(author_norm);", []),
        (
            """
            CREATE TABLE IF NOT EXISTS system_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            """,
            [],
        ),
    ])
    turso.execute_batch(stmts)
    print("Turso schema initialized.")


def ingest_turso(
    turso: TursoClient,
    records: List[Dict[str, Any]],
    embeddings: Dict[int, List[float]],
    batch_size: int = 25,
) -> None:
    print(f"Ingesting {len(records)} books into Turso...")
    for i in range(0, len(records), batch_size):
        batch = records[i : i + batch_size]
        stmts: List[Tuple[str, List[Any]]] = []
        for rec in batch:
            vec = embeddings[rec["biblionumber"]]
            vec_json = json.dumps(vec)
            stmts.append(
                (
                    """
                    INSERT OR REPLACE INTO books (
                        biblionumber, biblioitemnumber, title, subtitle, statement_of_responsibility,
                        author, additional_authors, all_authors, authors_norm, isbn,
                        publishercode, publisher_norm, publication_place, publicationyear, editionstatement,
                        pages, seriestitle, series_volume, language, itemtype,
                        ddc_classification, cn_class, cn_sort, subjects, abstract,
                        bibliography_note, general_notes, electronic_url, holdings_count, available_holdings_count,
                        total_checkouts, home_branches, shelving_locations, collection_codes, call_numbers,
                        barcodes, search_document, embedding
                    ) VALUES (
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?,
                        ?, ?, vector32(?)
                    );
                    """,
                    [
                        rec["biblionumber"],
                        rec["biblioitemnumber"],
                        rec["title"],
                        rec["subtitle"],
                        rec["statement_of_responsibility"],
                        rec["author"],
                        rec["additional_authors"],
                        rec["all_authors"],
                        rec["authors_norm"],
                        rec["isbn"],
                        rec["publishercode"],
                        rec["publisher_norm"],
                        rec["publication_place"],
                        rec["publicationyear"],
                        rec["editionstatement"],
                        rec["pages"],
                        rec["seriestitle"],
                        rec["series_volume"],
                        rec["language"],
                        rec["itemtype"],
                        rec["ddc_classification"],
                        rec["cn_class"],
                        rec["cn_sort"],
                        rec["subjects"],
                        rec["abstract"],
                        rec["bibliography_note"],
                        rec["general_notes"],
                        rec["electronic_url"],
                        rec["holdings_count"],
                        rec["available_holdings_count"],
                        rec["total_checkouts"],
                        rec["home_branches"],
                        rec["shelving_locations"],
                        rec["collection_codes"],
                        rec["call_numbers"],
                        rec["barcodes"],
                        rec["search_document"],
                        vec_json,
                    ],
                )
            )
            stmts.append(("DELETE FROM books_fts WHERE rowid = ?;", [rec["biblionumber"]]))
            stmts.append(
                (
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
                        rec["subjects"],
                        rec["abstract"],
                        f"{rec['ddc_classification']} {rec['cn_class']}".strip(),
                        f"{rec['publishercode']} {rec['seriestitle']}".strip(),
                        f"{rec['biblionumber']} {rec['isbn']} {rec['call_numbers']} {rec['barcodes']}".strip(),
                        f"{rec['home_branches']} {rec['shelving_locations']} {rec['collection_codes']}".strip(),
                    ],
                )
            )
            stmts.append(("DELETE FROM book_authors WHERE biblionumber = ?;", [rec["biblionumber"]]))
            for ae in rec["author_entries"]:
                stmts.append(
                    (
                        "INSERT OR IGNORE INTO book_authors (biblionumber, author_name, author_norm, role) VALUES (?, ?, ?, ?);",
                        [rec["biblionumber"], ae["name"], author_display_norm(ae["name"]), ae["role"]],
                    )
                )
        turso.execute_batch(stmts)
        done = min(i + batch_size, len(records))
        if done % 100 == 0 or done == len(records):
            print(f"  Turso ingested {done}/{len(records)} books...")

    turso.execute_batch([
        (
            "INSERT OR REPLACE INTO system_meta (key, value, updated_at) VALUES ('ingested_count', ?, CURRENT_TIMESTAMP);",
            [str(len(records))],
        )
    ])


# ------------------ NEO4J AURADB ------------------

class Neo4jClient:
    def __init__(self, uri: str, username: str, password: str, database: str):
        host = uri.replace("neo4j+s://", "").replace("neo4j://", "").rstrip("/")
        self.url = f"https://{host}/db/{database}/query/v2"
        auth_b64 = base64.b64encode(f"{username}:{password}".encode()).decode()
        self.headers = {
            "Authorization": f"Basic {auth_b64}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    def query(self, statement: str, parameters: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"statement": statement}
        if parameters:
            payload["parameters"] = parameters
        for attempt in range(4):
            r = requests.post(self.url, headers=self.headers, json=payload, timeout=60)
            if r.status_code in (200, 202):
                data = r.json()
                if data.get("errors"):
                    raise RuntimeError(f"Neo4j Cypher error: {data['errors']}")
                return data
            if r.status_code in (429, 502, 503, 504):
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"Neo4j HTTP {r.status_code}: {r.text[:400]}")
        raise RuntimeError("Neo4j query failed after retries")


def init_neo4j_schema(neo: Neo4jClient, reset: bool) -> None:
    if reset:
        # Drop existing constraints and wipe graph
        res = neo.query("SHOW CONSTRAINTS YIELD name")
        for row in res.get("data", {}).get("values", []):
            neo.query(f"DROP CONSTRAINT `{row[0]}` IF EXISTS")
        neo.query("MATCH (n) DETACH DELETE n")

    constraints = [
        "CREATE CONSTRAINT book_biblio_unique IF NOT EXISTS FOR (b:Book) REQUIRE b.biblionumber IS UNIQUE",
        "CREATE CONSTRAINT author_norm_unique IF NOT EXISTS FOR (a:Author) REQUIRE a.name_key IS UNIQUE",
        "CREATE CONSTRAINT publisher_norm_unique IF NOT EXISTS FOR (p:Publisher) REQUIRE p.name_norm IS UNIQUE",
        "CREATE CONSTRAINT subject_norm_unique IF NOT EXISTS FOR (s:Subject) REQUIRE s.name_norm IS UNIQUE",
        "CREATE CONSTRAINT class_code_unique IF NOT EXISTS FOR (c:Classification) REQUIRE c.code IS UNIQUE",
        "CREATE CONSTRAINT series_norm_unique IF NOT EXISTS FOR (sr:Series) REQUIRE sr.name_norm IS UNIQUE",
        "CREATE CONSTRAINT branch_code_unique IF NOT EXISTS FOR (br:Branch) REQUIRE br.code IS UNIQUE",
        "CREATE CONSTRAINT collection_code_unique IF NOT EXISTS FOR (col:Collection) REQUIRE col.code IS UNIQUE",
    ]
    for c in constraints:
        neo.query(c)

    indexes = [
        "CREATE INDEX book_title_idx IF NOT EXISTS FOR (b:Book) ON (b.title)",
        "CREATE INDEX author_name_idx IF NOT EXISTS FOR (a:Author) ON (a.name)",
        "CREATE INDEX publisher_name_idx IF NOT EXISTS FOR (p:Publisher) ON (p.name)",
        "CREATE INDEX subject_name_idx IF NOT EXISTS FOR (s:Subject) ON (s.name)",
        "CREATE INDEX class_p3_idx IF NOT EXISTS FOR (c:Classification) ON (c.prefix3)",
    ]
    for idx in indexes:
        neo.query(idx)
    print("Neo4j constraints and indexes initialized.")


def ingest_neo4j(neo: Neo4jClient, records: List[Dict[str, Any]], batch_size: int = 100) -> None:
    print(f"Ingesting {len(records)} books into Neo4j...")
    cypher = """
    UNWIND $rows AS row
    MERGE (b:Book {biblionumber: row.biblionumber})
    SET b.title = row.title,
        b.subtitle = row.subtitle,
        b.isbn = row.isbn,
        b.publicationyear = row.publicationyear,
        b.edition = row.editionstatement,
        b.language = row.language,
        b.itemtype = row.itemtype,
        b.call_numbers = row.call_numbers,
        b.ddc_class = row.ddc_classification,
        b.cn_class = row.cn_class,
        b.holdings_count = row.holdings_count,
        b.available_holdings_count = row.available_holdings_count,
        b.total_checkouts = row.total_checkouts,
        b.abstract = row.abstract,
        b.all_authors = row.all_authors,
        b.publishercode = row.publishercode,
        b.home_branches = row.home_branches

    FOREACH (ae IN row.authors |
      MERGE (a:Author {name_key: ae.name_key})
      ON CREATE SET a.name = ae.name, a.name_norm = ae.name_norm
      MERGE (a)-[r:WROTE]->(b)
      SET r.role = ae.role
    )

    FOREACH (_ IN CASE WHEN row.publisher_norm <> '' THEN [1] ELSE [] END |
      MERGE (p:Publisher {name_norm: row.publisher_norm})
      ON CREATE SET p.name = row.publishercode
      MERGE (b)-[:PUBLISHED_BY]->(p)
    )

    FOREACH (subj IN row.subjects |
      MERGE (s:Subject {name_norm: subj.name_norm})
      ON CREATE SET s.name = subj.name
      MERGE (b)-[:HAS_SUBJECT]->(s)
    )

    FOREACH (_ IN CASE WHEN row.class_code <> '' THEN [1] ELSE [] END |
      MERGE (c:Classification {code: row.class_code})
      ON CREATE SET c.prefix2 = row.class_p2, c.prefix3 = row.class_p3
      MERGE (b)-[:CLASSIFIED_AS]->(c)
    )

    FOREACH (_ IN CASE WHEN row.series_norm <> '' THEN [1] ELSE [] END |
      MERGE (sr:Series {name_norm: row.series_norm})
      ON CREATE SET sr.name = row.seriestitle
      MERGE (b)-[rel:IN_SERIES]->(sr)
      SET rel.volume = row.series_volume
    )

    FOREACH (br_code IN row.branches |
      MERGE (br:Branch {code: br_code})
      MERGE (b)-[:HELD_AT]->(br)
    )

    FOREACH (col_code IN row.collections |
      MERGE (col:Collection {code: col_code})
      MERGE (b)-[:IN_COLLECTION]->(col)
    )
    """

    for i in range(0, len(records), batch_size):
        batch = records[i : i + batch_size]
        rows_payload = []
        for rec in batch:
            authors_payload = []
            for ae in rec["author_entries"]:
                nk = normalize_text(ae["name"])
                if not nk:
                    continue
                authors_payload.append(
                    {
                        "name": ae["name"],
                        "name_key": nk,
                        "name_norm": author_display_norm(ae["name"]),
                        "role": ae["role"],
                    }
                )
            subjects_payload = [
                {"name": s, "name_norm": normalize_text(s)}
                for s in rec["subjects_list"]
                if normalize_text(s)
            ]
            rows_payload.append(
                {
                    "biblionumber": rec["biblionumber"],
                    "title": rec["title"],
                    "subtitle": rec["subtitle"],
                    "isbn": rec["isbn"],
                    "publicationyear": rec["publicationyear"],
                    "editionstatement": rec["editionstatement"],
                    "language": rec["language"],
                    "itemtype": rec["itemtype"],
                    "call_numbers": rec["call_numbers"],
                    "ddc_classification": rec["ddc_classification"],
                    "cn_class": rec["cn_class"],
                    "holdings_count": rec["holdings_count"],
                    "available_holdings_count": rec["available_holdings_count"],
                    "total_checkouts": rec["total_checkouts"],
                    "abstract": rec["abstract"][:1200],
                    "all_authors": rec["all_authors"],
                    "publishercode": rec["publishercode"],
                    "home_branches": rec["home_branches"],
                    "authors": authors_payload,
                    "publisher_norm": rec["publisher_norm"],
                    "subjects": subjects_payload,
                    "class_code": rec["class_code"],
                    "class_p2": rec["class_p2"],
                    "class_p3": rec["class_p3"],
                    "series_norm": normalize_text(rec["seriestitle"]),
                    "seriestitle": rec["seriestitle"],
                    "series_volume": rec["series_volume"],
                    "branches": rec["branches_list"],
                    "collections": rec["collections_list"],
                }
            )
        neo.query(cypher, {"rows": rows_payload})
        done = min(i + batch_size, len(records))
        print(f"  Neo4j ingested {done}/{len(records)} books...")

    neo.query(
        "MERGE (k:SystemKeepalive {id: 'heartbeat'}) SET k.lastPing = datetime(), k.source = 'ingest'"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest Koha metadata into Turso + Neo4j")
    parser.add_argument("--csv", type=Path, default=DEFAULT_CSV)
    parser.add_argument("--limit", type=int, default=1000, help="Number of rows to ingest (0 = all)")
    parser.add_argument("--reset", action="store_true", help="Drop & recreate tables/graph before ingest")
    args = parser.parse_args()

    env = load_env(ROOT_DIR / ".env")
    gemini_key = env.get("GEMINI_API_KEY") or os.environ.get("GEMINI_API_KEY", "")
    embed_model = env.get("GEMINI_EMBED_MODEL", "gemini-embedding-001")
    embed_dim = int(env.get("GEMINI_EMBED_DIM", "768"))

    turso_url = env.get("TURSO_DATABASE_URL", "")
    turso_token = env.get("TURSO_AUTH_TOKEN", "")
    neo4j_uri = env.get("NEO4J_URI", "")
    neo4j_user = env.get("NEO4J_USERNAME", "")
    neo4j_pass = env.get("NEO4J_PASSWORD", "")
    neo4j_db = env.get("NEO4J_DATABASE") or neo4j_user

    if not all([gemini_key, turso_url, turso_token, neo4j_uri, neo4j_user, neo4j_pass]):
        print("Missing required env credentials in .env", file=sys.stderr)
        sys.exit(1)

    print(f"Loading CSV from {args.csv} (limit={args.limit})...")
    records = prepare_records(args.csv, args.limit)
    print(f"Prepared {len(records)} book records.")

    cache_file = CACHE_DIR / f"embeddings_{embed_dim}.jsonl"
    embeddings = generate_embeddings(records, gemini_key, embed_model, embed_dim, cache_file)

    turso = TursoClient(turso_url, turso_token)
    init_turso_schema(turso, embed_dim, reset=args.reset)
    ingest_turso(turso, records, embeddings)

    neo = Neo4jClient(neo4j_uri, neo4j_user, neo4j_pass, neo4j_db)
    init_neo4j_schema(neo, reset=args.reset)
    ingest_neo4j(neo, records)

    # Print final summary counts
    t_cnt = turso.execute_batch([("SELECT COUNT(*) FROM books;", [])])[0]["response"]["result"]["rows"][0][0]["value"]
    n_cnt = neo.query("MATCH (n) RETURN labels(n)[0] AS label, count(n) AS count")
    print(f"\nDONE! Turso books={t_cnt}")
    print("Neo4j node counts:", n_cnt["data"]["values"])


if __name__ == "__main__":
    main()
