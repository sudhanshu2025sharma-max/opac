# How the Codebase, UI, Search, and Admin Security Fit Together

## The main idea

You do not need to memorize every filename. Learn the **paths through the system**:

```text
A patron searches
   ↓
React page → Next.js API route → search coordinator
                                ├── Python engine, when reachable
                                ├── Turso
                                ├── Neo4j
                                └── optional cover and telemetry services
   ↓
Results return to the React page and are rendered as cards
```

Admin access follows a separate path:

```text
Admin signs in with Google
   ↓
Identity is checked against the admin allowlist
   ↓
A signed session is issued and stored server-side
   ↓
Each protected request checks that the session is still valid
```

There are also **two different kinds of knowledge graph** to keep separate:

1. The **library knowledge graph** connects books, authors, subjects, and publishers.
2. A **codebase dependency graph** connects files, routes, services, tables, events, and artifacts.

Your diagrams describe the second as an architectural map. Unless a script actually extracts the source code and stores those relationships somewhere, it is a **model of the codebase**, not automatically a Neo4j graph.

---

## 1. Seeing the codebase as a graph

Instead of thinking of a file as an isolated object, think of it as a node with typed connections to other nodes.

For example:

```text
page.tsx
   └── POSTs_TO → /api/chat
                    └── CALLS → search-engine.ts
                                    ├── CALLS → python_engine/server.py
                                    ├── READS → Turso
                                    └── QUERIES → neo4j.ts
```

Useful edge types include:

| Edge | Example |
|---|---|
| `IMPORTS` | `page.tsx` imports `BookCard.tsx` |
| `RENDERS` | `page.tsx` renders `BookCard` |
| `POSTS_TO` | A search form calls `/api/chat` |
| `CALLS` | An API route calls `runGraphRagChat()` |
| `READS` / `WRITES` | A library function reads `books` or writes `search_logs` |
| `DISPATCHES` / `LISTENS_FOR` | A card dispatches a navigation event; a loader listens |
| `READS_ARTIFACT` / `WRITES_ARTIFACT` | A Python engine loads an `.npz` index |
| `USES_CONFIG` | Search code reads ranking weights from `system_config` |

This view helps answer practical questions:

- “If I change this API route, which client calls it?”
- “If results have the wrong availability, where is that field loaded?”
- “Which files participate in book navigation?”
- “What can still work if Neo4j or the Python service is unavailable?”

A graph built only from imports will miss many important edges. HTTP calls, SQL queries, custom DOM events, and environment-dependent service choices often need to be found separately. Some relationships only appear at runtime.

---

## 2. The five architectural tiers

The tiers in your notes describe a useful separation of responsibilities.

### Tier 1: Presentation

The React components display information and respond to user actions:

- `page.tsx` coordinates page-level state.
- `BookCard.tsx` displays a result.
- `BookFlipShowcase.tsx` displays featured books.
- `BookRouteLoader.tsx` handles the early part of book navigation.
- `Neo4jGraphViewer.tsx` presents graph data in the admin area.

The UI should not be responsible for deciding whether a person is authorized to use an admin API. That decision belongs on the server.

### Tier 2: API routes

A Next.js route is the boundary between the browser and server-side code. It typically:

1. Reads the incoming request.
2. Validates its shape and size.
3. Checks authentication and authorization if required.
4. Calls domain logic.
5. Returns JSON, a stream, or an error response.

This boundary is important even when the frontend already validates inputs: a user can call an API route directly without using the page.

### Tier 3: Domain and integration libraries

Files such as `search-engine.ts`, `turso.ts`, `neo4j.ts`, `gemini.ts`, and `admin-auth.ts` contain reusable application logic.

For example, the search coordinator may decide which engines to call, while `turso.ts` handles SQL and `neo4j.ts` handles Cypher. Keeping those responsibilities separate makes the system easier to test and change.

### Tier 4: Python search service

A long-running Python process can keep its search data in memory and use NumPy for vector calculations. It is an optional accelerator, not the only way the application can search.

A connection to `127.0.0.1` works only when the Next.js process and Python process can reach each other on the same host or network namespace. On Vercel, `127.0.0.1` refers to the serverless function’s own environment—not your development computer. Unless there is a separate reachable Python service, the application must use its fallback.

One artifact detail worth checking: `.npz` files are ZIP containers. In typical usage, loading an array from a compressed `.npz` materializes it in memory; `mmap_mode` is generally associated with `.npy` files. If the code describes the `.npz` as memory-mapped, verify that the format and loading code really support that.

### Tier 5: Offline pipeline

Ingestion and enrichment are generally **build-time or maintenance operations**, not steps repeated for each search:

```text
CSV → clean records → build vectors and graph → export indexes
```

They prepare the data that the live application later uses.

---

## 3. How the UI is assembled

### Aurora glass effect: layers matter

The backdrop and glass panels are a layering arrangement:

```text
background colors / Aurora effect
                ↓
semi-transparent glass panel
                ↓
text, buttons, and content
```

A glass panel usually combines:

- A translucent background color
- `backdrop-filter: blur(...)`
- Optional saturation or border styling

The blur applies to what is **behind** the panel; the panel itself needs some transparency for that background to show through.

A `fixed inset-0 z-0` backdrop can fill the viewport, while the page’s main content sits above it. A transparent `body` can help avoid an opaque body background covering the effect, but it is not by itself a complete layering guarantee. Stacking contexts created by `transform`, `filter`, `isolation`, or positioned elements can affect `z-index`.

WebGL effects also need fallbacks. The visual treatment should remain usable if WebGL is unavailable, motion is reduced, or a low-powered device struggles to render it. Text contrast must remain strong over changing backgrounds.

### Responsive book cards

The mobile and desktop layouts show the same underlying book data differently:

- **Mobile:** vertical stack—cover, title, author, availability, and a full-width action.
- **Desktop:** side-by-side metadata, with additional relevance details and subject chips.

CSS breakpoints such as `sm:hidden` and `hidden sm:flex` make the layout change without changing the search result itself. A collapsible filter panel gives mobile users access to facets without permanently taking up screen width.

When reviewing this, check that controls have usable touch targets, that keyboard focus remains visible, and that responsive duplicates do not create duplicate HTML IDs or confusing screen-reader output.

### Carousel and browser storage

If the carousel stores cover results in `localStorage`, the cache is in the user’s browser, not in Turso. A 12-hour timestamp can determine whether a cached entry is still usable.

Because `localStorage` is browser-only, code that reads it during server rendering can cause errors or hydration differences. It is usually accessed after the component mounts in the browser.

### Markdown rendering

A custom Markdown renderer can turn a Gemini response into structured cards or badges. If it renders text through normal React elements, React escapes text by default. If it uses `dangerouslySetInnerHTML` or a third-party HTML renderer, sanitize the output and do not assume the model’s response is safe.

---

## 4. Tracing one search request

Take the query:

```text
Mujhe Python ki Books Chaiye
```

The exact results and timing depend on the implementation, but the intended flow is:

### Step 1: The page sends the request

`page.tsx` handles the search action and sends a request to `/api/chat`. With `includeAnswer: false`, the initial search can return records without asking Gemini to generate a prose answer.

That does **not** mean the search is free of all computation or network calls. It means the optional language-model summary is not being requested in that search action.

### Step 2: The API route validates and delegates

`/api/chat/route.ts` receives the request, checks its inputs, and calls the search coordinator. This is the point where the browser-facing API meets server-side logic.

### Step 3: The query is normalized

The multilingual code may:

- Tokenize Latin and Devanagari text.
- Remove conversational terms such as `mujhe`, `ki`, or `chaiye`.
- Keep the important topic term, `python`.
- Add spelling, transliteration, or concept variants when applicable.

The notes also claim particular classification prefixes are generated for this query. Treat those prefixes as an implementation-specific heuristic and confirm them in the code; a generic query for Python does not inherently imply a fixed set of classifications.

### Step 4: The search coordinator chooses a path

Locally, if the Python service is reachable, Next.js can send it a search request. The Python process can search its in-memory text and vector indexes and may query Neo4j.

If Python is unavailable—or the application is deployed without a reachable Python service—the TypeScript path can search through Turso and Neo4j instead.

Those paths may use the same catalog but can still differ in query processing or scoring. Matching behavior between them should be tested rather than assumed.

### Step 5: Candidate results are combined

The search methods return candidate `biblionumber` values. The application combines those results using its ranking logic—for example, lexical, vector, graph, and exact-match evidence.

The graph’s contribution here is related to catalog structure. It does not replace full-text or vector search.

### Step 6: Book data is hydrated

The search index may return IDs and scores. The application then uses those IDs to fetch book details from Turso, such as availability and cached covers.

This separation is useful:

> The search engine identifies candidate records; the database supplies the information the UI needs to display them.

The application may then look up missing covers externally. Search results remain library records; a cover provider is supplementary metadata.

### Step 7: Telemetry is recorded

The application can log query and performance information for diagnostics or analytics. “Non-blocking” logging means the UI response should not have to wait for the write to finish; check that errors from that background task are handled.

### Step 8: React displays the response

The page updates its result and facet state and renders cards and filters. A count such as “81 matches” depends on the search definition and current dataset; it is not a promise that every engine or query variant will return that number.

### Step 9: An optional summary is generated

If the user requests a reading guide, the application can send retrieved book records to Gemini and render its response. The reliable source for titles, authors, call numbers, and counts should still be the catalog—not the model’s memory.

---

## 5. The navigation loader: faster feedback, not literal zero time

The custom event and Next.js `loading.tsx` address two different moments in navigation.

### What the custom event does

When a user clicks a book link, the component can:

1. Dispatch `scholarsearch:book-nav-start`.
2. Show a global “Opening Book Record” overlay.
3. Start navigation to `/books/[biblionumber]`.

Because the event is dispatched in the click handler, it can show feedback before the destination route’s loading UI has appeared.

### What `loading.tsx` does

Next.js can show a route-segment fallback while the destination page is loading or suspended. That fallback might contain a skeleton or lattice loader.

The desired handoff is:

```text
Click
  → immediate global overlay
  → destination route starts loading
  → route skeleton appears if needed
  → book data finishes loading
  → complete page appears
```

“0 ms” is best understood as **feedback triggered in the click interaction**, not as a measurable guarantee that pixels change at exactly zero milliseconds. React rendering, the browser’s next paint, and route timing still take time. A fast prefetched route may not show `loading.tsx` at all.

Also plan for cases where navigation does not complete: cancelled navigation, an error, a click on the current route, browser back/forward, or a link that does not dispatch the custom event. The loader should not remain stuck. Accessibility matters too: announce meaningful loading status without repeatedly interrupting screen-reader users.

---

## 6. Admin login: identity, permission, and session are separate checks

A helpful distinction is:

- **Authentication:** Who signed in?
- **Authorization:** Is that person allowed to administer ScholarSearch?
- **Session validation:** Is this login still active now?

A Google sign-in is not itself an allowlist. A user can have a valid Google account but still lack permission to administer the application.

### Step 1: Google establishes identity

A typical secure sign-in flow should:

1. Start an authorization flow using a registered redirect URI.
2. Validate the callback’s `state` value to prevent login CSRF.
3. Exchange the authorization code on the server.
4. Obtain and validate identity information from Google.

If the implementation uses OpenID Connect, validate the ID token’s signature, issuer, audience, expiry, and nonce where applicable. If it uses an access token to call Google’s profile endpoint, use the profile response associated with that server-held token and check relevant properties such as email verification. OAuth by itself is primarily an authorization framework; OIDC adds an identity layer.

### Step 2: The app checks the allowlist

The application normalizes the email and checks whether it is an active administrator in `admin_users`.

```text
Valid Google identity ≠ authorized ScholarSearch admin
```

An unlisted account should be rejected even if Google authentication succeeded. The browser must not be trusted to supply its own role or authorization decision.

### Step 3: The server creates a session

The described design uses both a signed cookie and a database session record.

Conceptually, a signed cookie might contain a payload plus:

\[
\operatorname{HMAC}_{SHA256}(\text{secret},\text{payload})
\]

The signature helps detect tampering. `timingSafeEqual` can prevent timing-based comparison leaks, but code must also handle signature lengths safely before comparing.

**A signed cookie is not necessarily encrypted.** A user may be unable to alter it, while still being able to see its contents in browser storage or network tools. Do not put secrets in a merely signed payload.

The cookie should also have appropriate options, typically including:

- `HttpOnly`: browser JavaScript cannot read it.
- `Secure`: send it only over HTTPS in production.
- A deliberate `SameSite` setting.
- An appropriate `Path`, expiry, and lifetime.

### Step 4: Server-side state makes revocation possible

The `admin_sessions` table records whether a session is active, expired, or revoked. On a protected request, the server should verify the signature and then check the session record.

This allows an administrator to revoke a lost or public-computer session without waiting for the cookie’s natural expiry. A signed cookie alone cannot provide that immediate server-controlled revocation.

The server should treat the database as the authority for current access. If a role is present in the cookie, check whether the account’s current role still authorizes the request. If the session database is unavailable, protected routes should normally fail closed rather than silently allow access.

### Step 5: Protect every admin API

Hiding or obscuring a link to `/admin` is not a security control. A user can type the URL or call an API directly.

Every `/api/admin/*` route must enforce authorization on the server. State-changing routes that rely on cookies also need protection against CSRF, such as appropriate `SameSite` settings plus origin checks or a CSRF token strategy.

If the admin graph viewer can run “raw” Cypher, its API must not blindly accept arbitrary queries from a client. Protect it with server-side authorization, limits, timeouts, and preferably a restricted set of read-only operations.

### Redirect URI caution

The registered redirect URI must match the OAuth client configuration. A fixed canonical production URL is usually safer than constructing the callback from arbitrary request headers.

If the app uses `x-forwarded-host`, trust that value only when it comes from a trusted proxy. Otherwise, a client may be able to influence host information. An admin-editable redirect URL should also be validated and restricted to approved HTTPS hosts.

### The discreet admin link

The tiny, low-visibility icon described in your notes may make the public catalog look less cluttered, but `aria-hidden="true"` and `tabIndex={-1}` also make it unavailable to assistive technology and keyboard navigation.

That may be a poor accessibility tradeoff. In any case, the link’s visibility does not protect the admin page; server-side authorization does.

### Passkeys need their own verification

If `/api/auth/login` supports passkeys, verify that it performs the WebAuthn checks: challenge validation, origin and relying-party ID validation, credential lookup, and signature verification. A route name or a button labelled “passkey” does not establish that the cryptographic protocol is correctly implemented.

---

## 7. A practical checklist for understanding your own code

Trace one request using the same book ID and query across the layers:

1. **Browser:** What handler runs when Search is clicked?
2. **Network:** What request goes to `/api/chat`?
3. **API route:** What validates the body and calls the search code?
4. **Search coordinator:** Does it select Python or TypeScript?
5. **Retrieval:** Which methods produce the candidate IDs?
6. **Hydration:** Which function loads book details from Turso?
7. **UI:** Which component renders each returned field?
8. **Navigation:** Which component dispatches the loader event?
9. **Admin:** Does a direct request to an admin API fail without an active session?

For security, test that:

- A valid but non-allowlisted Google account is rejected.
- A modified cookie is rejected.
- An expired or revoked session is rejected on the next protected request.
- Calling an admin API directly without authorization is rejected.
- A hostile or untrusted host header cannot change the OAuth callback.
- Cookie-authenticated state-changing routes have CSRF protections.

## Takeaway

> The codebase is easiest to understand as a set of typed connections: UI components call API routes, routes call domain libraries, and those libraries talk to databases or optional services. The search page, loading UI, and admin console are different front doors into that architecture. Visual design improves usability; server-side checks provide security. The Python engine can accelerate local search, while the application’s fallback path keeps the service from depending on that process being present.