import { getTursoClient } from "./turso";

export interface RuntimeSystemConfig {
  bm25fWeight: number;
  vectorWeight: number;
  graphWeight: number;
  exactWeight: number;
  rrfK: number;
  enablePythonEngine: boolean;
  enableNeo4jGraph: boolean;
  enableCoverEnrichment: boolean;
  enableSearchLogging: boolean;
  lowRatingThreshold: number;
  carouselSpeed: number;
  geminiModel: string;
  googleRedirectUri: string;
}

export function getDefaultSystemConfig(): RuntimeSystemConfig {
  return {
    bm25fWeight: 0.38,
    vectorWeight: 0.34,
    graphWeight: 0.28,
    exactWeight: 0.55,
    rrfK: 40,
    enablePythonEngine: true,
    enableNeo4jGraph: true,
    enableCoverEnrichment: true,
    enableSearchLogging: true,
    lowRatingThreshold: 3,
    carouselSpeed: 4,
    geminiModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    googleRedirectUri: (process.env.GOOGLE_REDIRECT_URI || "").trim(),
  };
}

let telemetryTablesReady = false;
let cachedConfig: RuntimeSystemConfig | null = null;
let cachedConfigLoadedAt = 0;

export async function ensureTelemetryTables(): Promise<void> {
  if (telemetryTablesReady) return;
  const db = getTursoClient();
  await db.batch(
    [
      {
        sql: `CREATE TABLE IF NOT EXISTS search_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          query TEXT NOT NULL,
          intent TEXT DEFAULT '',
          strategy TEXT DEFAULT 'hybrid',
          enhanced_query TEXT DEFAULT '',
          did_you_mean TEXT DEFAULT '',
          results_count INTEGER DEFAULT 0,
          top_biblionumber INTEGER DEFAULT 0,
          top_title TEXT DEFAULT '',
          engine_used TEXT DEFAULT '',
          vector_source TEXT DEFAULT '',
          latency_ms INTEGER DEFAULT 0,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )`,
        args: [],
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS backend_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          level TEXT NOT NULL DEFAULT 'info',
          source TEXT NOT NULL DEFAULT 'system',
          message TEXT NOT NULL,
          details TEXT DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )`,
        args: [],
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS system_config (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
          updated_by TEXT DEFAULT 'system'
        )`,
        args: [],
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS result_ratings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          query TEXT NOT NULL,
          biblionumber INTEGER NOT NULL,
          rating INTEGER NOT NULL,
          feedback_note TEXT DEFAULT '',
          results_count INTEGER DEFAULT 0,
          status TEXT DEFAULT 'open',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )`,
        args: [],
      },
    ],
    "write"
  );
  telemetryTablesReady = true;
}

export async function getRuntimeSystemConfig(forceRefresh = false): Promise<RuntimeSystemConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && now - cachedConfigLoadedAt < 15_000) {
    return cachedConfig;
  }

  const defaults = getDefaultSystemConfig();
  try {
    await ensureTelemetryTables();
    const db = getTursoClient();
    const res = await db.execute("SELECT key, value FROM system_config");
    const map = new Map<string, string>();
    for (const r of res.rows) {
      map.set(String(r.key), String(r.value));
    }

    const num = (k: string, fb: number) => {
      const v = Number(map.get(k));
      return Number.isFinite(v) ? v : fb;
    };
    const bool = (k: string, fb: boolean) => {
      if (!map.has(k)) return fb;
      return map.get(k) === "true" || map.get(k) === "1";
    };

    cachedConfig = {
      bm25fWeight: num("bm25fWeight", defaults.bm25fWeight),
      vectorWeight: num("vectorWeight", defaults.vectorWeight),
      graphWeight: num("graphWeight", defaults.graphWeight),
      exactWeight: num("exactWeight", defaults.exactWeight),
      rrfK: Math.max(1, num("rrfK", defaults.rrfK)),
      enablePythonEngine: bool("enablePythonEngine", defaults.enablePythonEngine),
      enableNeo4jGraph: bool("enableNeo4jGraph", defaults.enableNeo4jGraph),
      enableCoverEnrichment: bool("enableCoverEnrichment", defaults.enableCoverEnrichment),
      enableSearchLogging: bool("enableSearchLogging", defaults.enableSearchLogging),
      lowRatingThreshold: Math.min(4, Math.max(1, num("lowRatingThreshold", defaults.lowRatingThreshold))),
      carouselSpeed: Math.min(30, Math.max(0, num("carouselSpeed", defaults.carouselSpeed))),
      geminiModel: map.get("geminiModel")?.trim() || defaults.geminiModel,
      googleRedirectUri: map.has("googleRedirectUri")
        ? String(map.get("googleRedirectUri") ?? "").trim()
        : defaults.googleRedirectUri,
    };
    cachedConfigLoadedAt = now;
    return cachedConfig;
  } catch {
    return defaults;
  }
}

export async function saveRuntimeSystemConfig(
  patch: Partial<RuntimeSystemConfig>,
  updatedBy: string
): Promise<RuntimeSystemConfig> {
  await ensureTelemetryTables();
  const current = await getRuntimeSystemConfig(true);
  const next: RuntimeSystemConfig = { ...current, ...patch };
  const db = getTursoClient();
  const entries = Object.entries(next) as [keyof RuntimeSystemConfig, unknown][];
  await db.batch(
    entries.map(([key, val]) => ({
      sql: `INSERT INTO system_config (key, value, updated_at, updated_by)
            VALUES (?, ?, CURRENT_TIMESTAMP, ?)
            ON CONFLICT(key) DO UPDATE SET
              value = excluded.value,
              updated_at = CURRENT_TIMESTAMP,
              updated_by = excluded.updated_by`,
      args: [String(key), String(val), updatedBy],
    })),
    "write"
  );
  cachedConfig = next;
  cachedConfigLoadedAt = Date.now();
  return next;
}

export async function logSearchQuery(entry: {
  query: string;
  intent: string;
  strategy: string;
  enhancedQuery?: string | null;
  didYouMean?: string | null;
  resultsCount: number;
  topBiblionumber?: number | null;
  topTitle?: string | null;
  engineUsed: string;
  vectorSource: string;
  latencyMs: number;
}): Promise<void> {
  try {
    const cfg = await getRuntimeSystemConfig();
    if (!cfg.enableSearchLogging) return;
    await ensureTelemetryTables();
    const db = getTursoClient();
    await db.execute({
      sql: `INSERT INTO search_logs (
        query, intent, strategy, enhanced_query, did_you_mean,
        results_count, top_biblionumber, top_title, engine_used, vector_source, latency_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        entry.query.slice(0, 300),
        entry.intent,
        entry.strategy,
        (entry.enhancedQuery ?? "").slice(0, 300),
        (entry.didYouMean ?? "").slice(0, 300),
        entry.resultsCount,
        entry.topBiblionumber ?? 0,
        (entry.topTitle ?? "").slice(0, 240),
        entry.engineUsed,
        entry.vectorSource,
        Math.round(entry.latencyMs),
      ],
    });
  } catch {
    // Non-fatal logging failure
  }
}

export async function logBackendEvent(
  level: "info" | "warn" | "error",
  source: string,
  message: string,
  details?: unknown
): Promise<void> {
  try {
    await ensureTelemetryTables();
    const db = getTursoClient();
    const detailsStr =
      details === undefined
        ? ""
        : typeof details === "string"
        ? details.slice(0, 1200)
        : JSON.stringify(details).slice(0, 1200);
    await db.execute({
      sql: "INSERT INTO backend_logs (level, source, message, details) VALUES (?, ?, ?, ?)",
      args: [level, source.slice(0, 80), message.slice(0, 500), detailsStr],
    });
  } catch {
    // Non-fatal logging failure
  }
}
