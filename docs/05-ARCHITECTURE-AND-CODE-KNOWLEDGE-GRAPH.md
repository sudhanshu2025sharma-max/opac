# Study Notes 05: Codebase Knowledge Graph, UI Engineering & Admin Security

> **Study Goal**: Visualize the **entire Next.js + Python codebase as a typed Knowledge Graph** (where files are Nodes and imports/HTTP calls/SQL reads/custom events are Edges), trace a user interaction step by step across frontend components and backend modules, understand how our **Aurora Glassmorphism UI, Mobile Card Stack, and Zero-Freeze Navigation Loader** work, and learn every layer of **Admin Google SSO + Session Security**.

---

## 1. The Codebase Viewed as a Knowledge Graph

When a project grows beyond 35 files across React, Next.js API routes, TypeScript libraries, and Python scripts, memorizing isolated filenames does not help: you want to see **cause-and-effect edges** across layers:

### Layer Map: 5 Architectural Tiers
1. **Tier 1: Presentation & React Bits Primitives (`src/app/*.tsx`, `src/components/*.tsx`)**: Browser UI, carousel cache, glassmorphic cards, instant route overlay, and admin console.
2. **Tier 2: Next.js API Gateway (`src/app/api/**/route.ts`, 22 routes)**: Request validation, auth guards, SSE/JSON transport, and Python-vs-TypeScript delegation.
3. **Tier 3: Core Domain Engines (`src/lib/*.ts`)**: Search fusion (`search-engine.ts`), multilingual normalization (`multilingual.ts`), Turso SQL/Vectors (`turso.ts`), Neo4j Cypher (`neo4j.ts`), Gemini (`gemini.ts`), Google Books covers (`covers.ts`), Admin auth (`admin-auth.ts`), and runtime telemetry (`admin-telemetry.ts`).
4. **Tier 4: Python Acceleration Microservice (`python_engine/server.py`)**: Persistent NumPy RAM index + BM25F inverted lookup.
5. **Tier 5: Offline ETL & Enrichment Pipeline (`scripts/*.py`)**: CSV ingest, local 768d BGE+SVD embedding generation, Neo4j graph enrichment, and NPZ export.

### Diagram 1: Offline Ingestion & Python Service Dependency Graph
```mermaid
flowchart LR
  CSV["koha_10000_complete_metadata.csv (53 MARC cols)"] -->|PARSED_BY| Ingest["scripts/ingest.py"]
  Ingest -->|"BGE-small-384 + SVD-384 -> 768d"| EmbCache["scripts/.cache/embeddings_bge768.jsonl (69 MB)"]
  Ingest -->|"Batch /v2/pipeline HTTP"| Turso[(Turso LibSQL Cloud)]
  Ingest -->|"UNWIND MERGE (150/batch)"| Neo4j[(Neo4j AuraDB Cloud)]
  CSV -->|READ_BY| Enrich["scripts/enrich_graph_and_index.py"]
  EmbCache -->|LOADED_BY| Enrich
  Enrich -->|"SIMILAR_TO, RELATED_TO, COLLABORATED_WITH, IN_DISCIPLINE"| Neo4j
  Enrich -->|"term_vectors (20,461) + books_fts enrichment"| Turso
  Enrich -->|EXPORTS_BINARY| NPZ["scripts/.cache/search_index.npz (79 MB) + books_meta.json"]
  NPZ -->|MMAP_LOAD_AT_BOOT| PyServer["python_engine/server.py (Flask :8001)"]
  PyServer -->|CONTAINS_CYPHER| Neo4j
  PyServer -->|SYNC_COVERS_ON_BOOT| Turso
```

### Diagram 2: Live User Search, Book Details & Admin Dependency Graph
```mermaid
flowchart TD
  Layout["src/app/layout.tsx"] -->|MOUNTS_GLOBAL| RouteLoader["BookRouteLoader.tsx (custom DOM event)"]
  Layout -->|LOADS_TOKENS| CSS["src/app/globals.css (:root glass variables)"]

  HomePage["src/app/page.tsx"] -->|RENDERS_Z0_BG| Aurora["AuroraBackdrop.tsx -> SoftAurora.tsx"]
  HomePage -->|RENDERS_CAROUSEL| Showcase["BookFlipShowcase.tsx -> CircularCarousel.tsx"]
  HomePage -->|RENDERS_RESULTS| Card["BookCard.tsx -> SpotlightCard.tsx"]
  HomePage -->|RENDERS_FACETS| Sidebar["ScopusSidebar.tsx"]
  HomePage -->|RENDERS_GUIDE| SummaryMD["MarkdownRenderer.tsx"]
  HomePage -->|RENDERS_MODAL| Modal["BookDetailModal.tsx"]

  BookPage["src/app/books/[biblionumber]/page.tsx"] -->|RENDERS_Z0_BG| Aurora
  BookLoading["src/app/books/[biblionumber]/loading.tsx"] -->|STREAMS_FALLBACK| Skeletons["Skeletons.tsx (LatticeLoader)"]

  Showcase -.->|DISPATCHES book-nav-start| RouteLoader
  Card -.->|DISPATCHES book-nav-start| RouteLoader
  Modal -.->|DISPATCHES book-nav-start| RouteLoader

  HomePage -->|POST /api/chat| ApiChat["api/chat/route.ts"]
  HomePage -->|POST /api/enhance| ApiEnhance["api/enhance/route.ts"]
  HomePage -->|POST /api/summarize| ApiSumm["api/summarize/route.ts"]
  HomePage -->|GET/POST/PATCH /api/ratings| ApiRatings["api/ratings/route.ts"]
  BookPage -->|GET /api/books/[id]| ApiBook["api/books/[biblionumber]/route.ts"]

  ApiChat -->|CALLS| SearchEngine["src/lib/search-engine.ts"]
  ApiEnhance -->|USES| Multilingual["src/lib/multilingual.ts"]
  ApiEnhance -->|USES| Gemini["src/lib/gemini.ts"]
  ApiSumm -->|USES| Gemini

  SearchEngine -->|NORMALIZES| Multilingual
  SearchEngine -->|DELEGATES_3S_TIMEOUT| PyServer
  SearchEngine -->|FALLBACK_AND_HYDRATE| TursoLib["src/lib/turso.ts"]
  SearchEngine -->|GRAPHRAG_AND_COUNT| Neo4jLib["src/lib/neo4j.ts"]
  SearchEngine -->|LAZY_COVERS| Covers["src/lib/covers.ts"]
  SearchEngine -->|LOGS_AND_CONFIG| Telemetry["src/lib/admin-telemetry.ts"]

  AdminPage["src/app/admin/page.tsx"] -->|MOUNTS| AdminUI["AdminDashboardClient.tsx"]
  AdminUI -->|RENDERS_CANVAS| GraphViewer["Neo4jGraphViewer.tsx"]
  AdminUI -->|CALLS| AdminAPIs["api/admin/* & api/auth/*"]
  AdminAPIs -->|HMAC + SESSIONS| AdminAuth["src/lib/admin-auth.ts"]
  AdminAPIs -->|CONFIG + TELEMETRY| Telemetry
```

---

## 2. File-by-File Study Trace (What Each Module Actually Owns)

### Frontend Architecture (`src/app/` & `src/components/`)

| File | Core Responsibility & Key Mechanics |
| :--- | :--- |
| [src/app/globals.css](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/globals.css) | Sets `html, body { background-color: transparent; overflow-x: hidden; }` so `AuroraBackdrop` (`z-0`) is never covered by an opaque body! Defines `.glass-panel` (`--glass-panel-top: 0.86`, `--glass-panel-bottom: 0.74`) and `.glass-card` (`--glass-card-top: 0.84`, `--glass-card-bottom: 0.72`, `--glass-blur: 18px`, `--glass-saturation: 155%`). |
| [src/components/AuroraBackdrop.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/AuroraBackdrop.tsx) | Renders `fixed inset-0 z-0` container layering instant radial aurora washes + WebGL2 `SoftAurora` (`lightMode={true}`, `color1="#0ea5e9"`, `color2="#6366f1"`, `bandSpread={0.62}`, `opacity={0.65}`, `blur-[18px]`) + sheer daylight contrast veil. |
| [src/app/page.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/page.tsx) | Main UI state controller: caches featured covers in `localStorage` for `12h` (`CAROUSEL_CACHE_KEY`), runs hybrid search (`includeAnswer: false` for fast first paint), triggers on-demand `AI Reading Guide`, collapses `ScopusSidebar` into a mobile **`Refine & Filter Results`** accordion (`lg:hidden`), separates mobile `[Enhance]`/`[Search]` buttons below input (`< sm`), shows overall search `PeekRating` (`biblionumber: 0`) with automatic low-rating feedback prompt, and hosts `Dock` + drawers + discreet admin link (`tabIndex={-1}`). |
| [src/components/BookCard.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/BookCard.tsx) | Responsive dual layout inside React Bits `SpotlightCard`: **Mobile (`sm:hidden`)** renders centered cover (`h-44 w-30`) -> Title -> Author -> Availability pill -> full-width **`Read More`** button (`/books/[biblionumber]`). **Desktop (`hidden sm:flex`)** renders side-by-side thumbnail + Scopus metadata + Match%/Title% pills + Subject chips + Keyword/Topic/Subject Links breakdown + expandable `Match details` + `Open Book Page`. |
| [src/components/BookFlipShowcase.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/BookFlipShowcase.tsx) | Configures React Bits `CircularCarousel` (`preset="cylinder"`, `pauseOnHover={true}`, responsive `cardWidth={118}` on mobile vs `165` on desktop). Clicking any cover triggers `startBookNavigation(title)` and pushes `/books/[biblionumber]`. |
| [src/components/BookRouteLoader.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/BookRouteLoader.tsx) & [loading.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/books/%5Bbiblionumber%5D/loading.tsx) | Mounted globally in [layout.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/layout.tsx). Listens for `scholarsearch:book-nav-start` to display a frosted **"Opening Book Record"** `LatticeLoader` with **`0ms` click latency**, automatically hiding when `usePathname()` lands on `/books/[id]` where Next.js Suspense `loading.tsx` + `BookDetailPageSkeleton` take over until `/api/books/[id]` finishes! |
| [src/components/MarkdownRenderer.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/MarkdownRenderer.tsx) | Custom stateful parser turning AI summaries into rich visual blocks: absorbs `1. **Title**` + indented `- Author:` / `- Call Number:` / `- Availability:` / `- Why it fits:` lines into cohesive sub-cards with gradient rank badges, emerald/rose availability chips, and mono Call# tags; groups short `- Publisher: Count` lists into metric badge grids. |
| [src/components/Neo4jGraphViewer.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/components/Neo4jGraphViewer.tsx) | Dark Neo4j Aura-style interactive force-directed graph visualizer inside `/admin` supporting node drag, zoom/pan, Graph/Table/Raw mode toggles, preset Cypher queries, and node neighborhood expansion. |

---

## 3. Tracing One Full Search Request Through Every File

Suppose a user clicks **Search** for **`"Mujhe Python ki Books Chaiye"`**:

1. **`page.tsx` (`executeSearch`)**: Sends `POST /api/chat` with `{ query, filters, strategy: "hybrid", includeAnswer: false }`.
2. **`/api/chat/route.ts`**: Validates request and calls `runGraphRagChat()` in **`src/lib/search-engine.ts`**.
3. **`search-engine.ts` -> `multilingual.ts` (`analyzeMultilingualQuery`)**:
   - Detects Hinglish framing words (`mujhe`, `ki`, `books`, `chaiye`), strips stopwords, leaves `coreTokens = ["python"]`, sets `semanticQuery = "python"`, `classPrefixes = ["004", "005", "681", "519"]`, skips false `resolveDidYouMean` checks on Hindi stopwords, and skips external Gemini planner latency because word count `< 6` and not a count query!
4. **Python Fast Path (`tryPythonSearchEngine`)**:
   - Reads live weights from `admin-telemetry.ts` (`getRuntimeSystemConfig()` cached 15s in memory).
   - Calls `POST http://127.0.0.1:8001/search` (`python_engine/server.py`).
   - Python engine runs `exact_access_point_search`, `bm25f_search(["python"])`, `semantic_search("python")`, and Neo4j `graph_rag_search(["python"], ["004", "005", "681", "519"])`, computes RRF (`k=40`) + Direct + `TitleMatch%`, builds facets across all `81` matches, and returns top `20` books in ~15ms.
5. **Hydration & Cover Caching (`search-engine.ts` + `turso.ts` + `covers.ts`)**:
   - Fetches live copy counts & cached `cover_url` from Turso (`getBooksByBiblionumbers`), lazily resolves up to `12` missing covers via Google Books API (`enrichAndCacheBookCovers`) and saves them permanently to Turso `books`.
   - Fires non-blocking telemetry write `logSearchQuery()` into Turso `search_logs`.
6. **UI Rendering (`page.tsx`)**: Renders `ScopusSidebar` facets + `BookCard` list (`81` matched, exact same ordering as `"I want python books"`).
7. **On-Demand AI Summary (`POST /api/summarize` -> `gemini.ts`)**: When user clicks **`Get Reading Summary`**, `synthesizeLibraryAnswer()` sends only those top verified books to Gemini (`gemini-3.5-flash-lite`) returning clean Markdown parsed by `MarkdownRenderer.tsx`.

---

## 4. Admin Security & Google SSO Architecture (`/admin`)

Look at [src/lib/admin-auth.ts](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/lib/admin-auth.ts): why can't an unauthorized Gmail user break into `/admin` even if they complete Google Sign-In?

### Layer 1: Email Allowlist Enforcement (`admin_users`)
- Google OAuth proves **who** you are (`email` from Google OpenID Profile API), **NOT** that you are allowed in `/admin`.
- Both Google Callback (`/api/auth/google/callback`) and Passkey Login (`/api/auth/login`) call **`findAllowedAdmin(email)`**, querying Turso `SELECT ... FROM admin_users WHERE LOWER(email) = ? AND active = 1`.
- Any unlisted Gmail account is rejected immediately (`error=not_authorized`). Only existing administrators (`session.role === "admin"`) can add/remove staff via `POST`/`DELETE` on [`/api/admin/config`](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/api/admin/config/route.ts).

### Layer 2: HMAC-SHA256 Signed Cookie + Server-Side Revocable Sessions (`admin_sessions`)
- Pure JWT cookies cannot be revoked instantly if an admin loses a laptop or signs in on a public library kiosk.
- ScholarSearch uses **both**:
  1. **HMAC-SHA256 Signed Cookie (`scholar_admin_session`, `HttpOnly`)**: Contains `{ sessionId, email, name, role, provider, exp }`, verified in constant time via `crypto.timingSafeEqual`.
  2. **Database Session Table (`admin_sessions`)**: Stores every active login UUID (`session_id`, `user_agent`, `ip_address`, `last_seen_at`, `expires_at`, `revoked`). Every request to `/admin` or `/api/admin/*` validates BOTH the signature AND `revoked = 0` inside Turso! Administrators can click **Revoke** or **Revoke All Other Sessions** inside `/admin` -> **Config & Access** ([`/api/admin/sessions`](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/api/admin/sessions/route.ts)).

### Layer 3: Dynamic Redirect URI Resolution (`resolveGoogleRedirectUri`)
Google rejects private LAN callback URLs like `http://192.168.56.1:3000/api/auth/google/callback` because they are unreachable over the internet. `resolveGoogleRedirectUri()` checks sources in strict priority order:
1. Admin-saved URL in Turso `system_config.googleRedirectUri` (editable directly in `/admin` -> **Config & Access** without redeploying!).
2. Environment variable `process.env.GOOGLE_REDIRECT_URI`.
3. Auto-detected request `x-forwarded-host` (`https://libopac.vercel.app/api/auth/google/callback` on Vercel, with `isPrivateLanHost()` warning shown if tested on `192.168.x.x`).

### Layer 4: Discreet Patron-Invisible Access
No `"Admin Login"` banner clutters the public catalog. Instead, [src/app/page.tsx](file:///C:/Users/Prince%20Sharma/Desktop/GraphRAG/src/app/page.tsx) places a tiny, unfocused (`tabIndex={-1}`, `aria-hidden="true"`, `opacity-25`) `SlidersHorizontal` icon in the top-right header linking to `/admin`.

---

## 5. Quick Concept Check (Study Self-Test)

1. *Why do we put `background-color: transparent` on `body` in `globals.css`?*
   **Answer**: Because `AuroraBackdrop` is `fixed inset-0 z-0`. If `body` carries an opaque `#f8fafc` background, any backdrop layered beneath `<main>` at `-z-10` (or improperly stacked) gets hidden behind `body`. Transparent `body` + `z-0` backdrop + `z-10` content guarantees the Soft Aurora illuminates frosted glass cleanly.
2. *Why does `BookRouteLoader` listen to a custom window event (`scholarsearch:book-nav-start`) IN ADDITION to having `/books/[biblionumber]/loading.tsx`?*
   **Answer**: Before Next.js finishes downloading/compiling the destination `/books/[id]` JavaScript route segment, `loading.tsx` hasn't mounted yet. Firing the global `BookRouteLoader` overlay immediately on click ensures **0ms** visual responsiveness until `usePathname()` transitions to the destination route.
