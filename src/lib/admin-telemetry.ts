import { getTursoClient } from "./turso";

import {
  decryptSecret,
  encryptSecret,
  invalidateSecurityPolicyCache,
  maskSecret,
} from "./security";

export const GEMINI_SECRET_CONFIG_KEYS = new Set([
  "geminiApiKeyEnc",
  "adminMasterPasscodeHash",
]);

export function isSecretConfigKey(key: string): boolean {
  return GEMINI_SECRET_CONFIG_KEYS.has(key) || key.startsWith("vault:");
}

export type LlmProvider = "gemini" | "openai" | "anthropic" | "openai_compatible";

export const BUILT_IN_VAULT_SECRET_NAMES = [
  "LLM_API_KEY",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "GOOGLE_BOOKS_API_KEY",
  "PYTHON_ENGINE_SECRET",
] as const;

export interface VaultSecretSummary {
  name: string;
  configured: boolean;
  source: "admin" | "env" | "none";
  maskedValue: string;
  updatedBy: string | null;
  updatedAt: string | null;
  builtIn: boolean;
}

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
  llmProvider: LlmProvider;
  llmBaseUrl: string;
  geminiModel: string;
  embedModel: string;
  pythonEngineUrl: string;
  googleRedirectUri: string;
  loginMaxFailures: number;
  loginLockoutHours: number;
}

export interface GeminiCredentialsSummary {
  provider: LlmProvider;
  baseUrl: string;
  model: string;
  embedModel: string;
  configured: boolean;
  embedConfigured: boolean;
  source: "admin" | "env" | "none";
  maskedKey: string;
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
    llmProvider: ((): LlmProvider => {
      const p = (process.env.LLM_PROVIDER || "gemini").trim().toLowerCase();
      if (p === "openai" || p === "anthropic" || p === "openai_compatible") return p;
      return "gemini";
    })(),
    llmBaseUrl: (process.env.LLM_BASE_URL || "").trim(),
    geminiModel: process.env.LLM_MODEL || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    embedModel: process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001",
    pythonEngineUrl: (process.env.PYTHON_ENGINE_URL || "").trim(),
    googleRedirectUri: (process.env.GOOGLE_REDIRECT_URI || "").trim(),
    loginMaxFailures: 5,
    loginLockoutHours: 24,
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

    const rawProvider = String(map.get("llmProvider") || defaults.llmProvider).trim().toLowerCase();
    const llmProvider: LlmProvider =
      rawProvider === "openai" || rawProvider === "anthropic" || rawProvider === "openai_compatible"
        ? rawProvider
        : "gemini";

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
      carouselSpeed: Math.min(60, Math.max(0, num("carouselSpeed", defaults.carouselSpeed))),
      llmProvider,
      llmBaseUrl: map.has("llmBaseUrl")
        ? String(map.get("llmBaseUrl") ?? "").trim()
        : defaults.llmBaseUrl,
      geminiModel: map.get("geminiModel")?.trim() || defaults.geminiModel,
      embedModel: map.get("embedModel")?.trim() || defaults.embedModel,
      pythonEngineUrl: map.has("pythonEngineUrl")
        ? String(map.get("pythonEngineUrl") ?? "").trim()
        : defaults.pythonEngineUrl,
      googleRedirectUri: map.has("googleRedirectUri")
        ? String(map.get("googleRedirectUri") ?? "").trim()
        : defaults.googleRedirectUri,
      loginMaxFailures: Math.min(20, Math.max(3, Math.round(num("loginMaxFailures", defaults.loginMaxFailures)))),
      loginLockoutHours: Math.min(168, Math.max(1, Math.round(num("loginLockoutHours", defaults.loginLockoutHours)))),
    };
    cachedConfigLoadedAt = now;
    return cachedConfig;
  } catch {
    return defaults;
  }
}

function clampFinite(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeModelName(val: unknown, fallback: string): string {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  if (!trimmed) return fallback;
  if (!/^[a-zA-Z0-9._:/@-]{2,120}$/.test(trimmed)) return fallback;
  return trimmed;
}

function sanitizeHttpUrl(val: unknown, fallback: string): string {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return fallback;
    }
    return trimmed.slice(0, 300);
  } catch {
    return fallback;
  }
}

function sanitizeProvider(val: unknown, fallback: LlmProvider): LlmProvider {
  if (typeof val !== "string") return fallback;
  const p = val.trim().toLowerCase();
  if (p === "gemini" || p === "openai" || p === "anthropic" || p === "openai_compatible") {
    return p;
  }
  return fallback;
}

export async function saveRuntimeSystemConfig(
  patch: Partial<RuntimeSystemConfig>,
  updatedBy: string
): Promise<RuntimeSystemConfig> {
  await ensureTelemetryTables();
  const current = await getRuntimeSystemConfig(true);

  const next: RuntimeSystemConfig = {
    bm25fWeight:
      patch.bm25fWeight !== undefined
        ? clampFinite(patch.bm25fWeight, current.bm25fWeight, 0, 10)
        : current.bm25fWeight,
    vectorWeight:
      patch.vectorWeight !== undefined
        ? clampFinite(patch.vectorWeight, current.vectorWeight, 0, 10)
        : current.vectorWeight,
    graphWeight:
      patch.graphWeight !== undefined
        ? clampFinite(patch.graphWeight, current.graphWeight, 0, 10)
        : current.graphWeight,
    exactWeight:
      patch.exactWeight !== undefined
        ? clampFinite(patch.exactWeight, current.exactWeight, 0, 10)
        : current.exactWeight,
    rrfK:
      patch.rrfK !== undefined
        ? Math.round(clampFinite(patch.rrfK, current.rrfK, 1, 200))
        : current.rrfK,
    enablePythonEngine:
      typeof patch.enablePythonEngine === "boolean"
        ? patch.enablePythonEngine
        : current.enablePythonEngine,
    enableNeo4jGraph:
      typeof patch.enableNeo4jGraph === "boolean"
        ? patch.enableNeo4jGraph
        : current.enableNeo4jGraph,
    enableCoverEnrichment:
      typeof patch.enableCoverEnrichment === "boolean"
        ? patch.enableCoverEnrichment
        : current.enableCoverEnrichment,
    enableSearchLogging:
      typeof patch.enableSearchLogging === "boolean"
        ? patch.enableSearchLogging
        : current.enableSearchLogging,
    lowRatingThreshold:
      patch.lowRatingThreshold !== undefined
        ? Math.round(clampFinite(patch.lowRatingThreshold, current.lowRatingThreshold, 1, 4))
        : current.lowRatingThreshold,
    carouselSpeed:
      patch.carouselSpeed !== undefined
        ? clampFinite(patch.carouselSpeed, current.carouselSpeed, 0, 60)
        : current.carouselSpeed,
    llmProvider:
      patch.llmProvider !== undefined
        ? sanitizeProvider(patch.llmProvider, current.llmProvider)
        : current.llmProvider,
    llmBaseUrl:
      patch.llmBaseUrl !== undefined
        ? sanitizeHttpUrl(patch.llmBaseUrl, current.llmBaseUrl)
        : current.llmBaseUrl,
    geminiModel:
      patch.geminiModel !== undefined
        ? sanitizeModelName(patch.geminiModel, current.geminiModel)
        : current.geminiModel,
    embedModel:
      patch.embedModel !== undefined
        ? sanitizeModelName(patch.embedModel, current.embedModel)
        : current.embedModel,
    pythonEngineUrl:
      patch.pythonEngineUrl !== undefined
        ? sanitizeHttpUrl(patch.pythonEngineUrl, current.pythonEngineUrl)
        : current.pythonEngineUrl,
    googleRedirectUri:
      patch.googleRedirectUri !== undefined
        ? sanitizeHttpUrl(patch.googleRedirectUri, current.googleRedirectUri)
        : current.googleRedirectUri,
    loginMaxFailures:
      patch.loginMaxFailures !== undefined
        ? Math.round(clampFinite(patch.loginMaxFailures, current.loginMaxFailures, 3, 20))
        : current.loginMaxFailures,
    loginLockoutHours:
      patch.loginLockoutHours !== undefined
        ? Math.round(clampFinite(patch.loginLockoutHours, current.loginLockoutHours, 1, 168))
        : current.loginLockoutHours,
  };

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
  cachedGeminiCredsLoadedAt = 0;
  invalidateSecurityPolicyCache();
  return next;
}

let cachedGeminiCreds: {
  provider: LlmProvider;
  baseUrl: string;
  apiKey: string;
  embedApiKey: string;
  model: string;
  embedModel: string;
  embedDim: number;
  source: "admin" | "env" | "none";
  maskedKey: string;
} | null = null;
let cachedGeminiCredsLoadedAt = 0;

function normalizeVaultName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 64);
  if (!cleaned || cleaned.length < 2) {
    throw new Error("Secret key name must be 2-64 alphanumeric/underscore characters");
  }
  return cleaned;
}

function getEnvSecretFallback(name: string): string {
  const aliases: Record<string, string[]> = {
    GEMINI_API_KEY: ["GEMINI_API_KEY", "gemini_api_key"],
    GOOGLE_BOOKS_API_KEY: ["GOOGLE_BOOKS_API_KEY", "Google_Books_API_KEY"],
    LLM_API_KEY: ["LLM_API_KEY"],
    OPENAI_API_KEY: ["OPENAI_API_KEY"],
    ANTHROPIC_API_KEY: ["ANTHROPIC_API_KEY"],
    OPENROUTER_API_KEY: ["OPENROUTER_API_KEY"],
    GROQ_API_KEY: ["GROQ_API_KEY"],
    PYTHON_ENGINE_SECRET: ["PYTHON_ENGINE_SECRET"],
  };
  const candidates = aliases[name] || [name];
  for (const k of candidates) {
    const val = (process.env[k] || "").trim();
    if (val) return val;
  }
  return "";
}

export async function saveEncryptedVaultSecret(
  rawName: string,
  value: string | null,
  updatedBy: string
): Promise<void> {
  await ensureTelemetryTables();
  const db = getTursoClient();
  const name = normalizeVaultName(rawName);
  const key = `vault:${name}`;
  const trimmed = (value ?? "").trim();

  if (!trimmed) {
    await db.execute({ sql: "DELETE FROM system_config WHERE key = ?", args: [key] });
    if (name === "GEMINI_API_KEY") {
      await db.execute({ sql: "DELETE FROM system_config WHERE key = 'geminiApiKeyEnc'", args: [] });
    }
  } else {
    const encrypted = encryptSecret(trimmed);
    await db.execute({
      sql: `INSERT INTO system_config (key, value, updated_at, updated_by)
            VALUES (?, ?, CURRENT_TIMESTAMP, ?)
            ON CONFLICT(key) DO UPDATE SET
              value = excluded.value,
              updated_at = CURRENT_TIMESTAMP,
              updated_by = excluded.updated_by`,
      args: [key, encrypted, updatedBy],
    });
    if (name === "GEMINI_API_KEY") {
      await db.execute({
        sql: `INSERT INTO system_config (key, value, updated_at, updated_by)
              VALUES ('geminiApiKeyEnc', ?, CURRENT_TIMESTAMP, ?)
              ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = CURRENT_TIMESTAMP,
                updated_by = excluded.updated_by`,
        args: [encrypted, updatedBy],
      });
    }
  }

  cachedGeminiCredsLoadedAt = 0;
}

export async function resolveEncryptedVaultSecret(
  rawName: string
): Promise<{ value: string; source: "admin" | "env" | "none" }> {
  const name = normalizeVaultName(rawName);
  try {
    await ensureTelemetryTables();
    const db = getTursoClient();
    const keysToCheck =
      name === "GEMINI_API_KEY" ? [`vault:${name}`, "geminiApiKeyEnc"] : [`vault:${name}`];
    const placeholders = keysToCheck.map(() => "?").join(", ");
    const res = await db.execute({
      sql: `SELECT key, value FROM system_config WHERE key IN (${placeholders})`,
      args: keysToCheck,
    });
    const map = new Map(res.rows.map((r) => [String(r.key), String(r.value)]));
    const dbRaw = map.get(`vault:${name}`) || (name === "GEMINI_API_KEY" ? map.get("geminiApiKeyEnc") : "") || "";
    const decrypted = decryptSecret(dbRaw);
    if (decrypted) {
      return { value: decrypted, source: "admin" };
    }
  } catch {
    // Fall back to env cleanly
  }

  const envVal = getEnvSecretFallback(name);
  return {
    value: envVal,
    source: envVal ? "env" : "none",
  };
}

export async function listVaultSecretSummaries(): Promise<VaultSecretSummary[]> {
  await ensureTelemetryTables();
  const db = getTursoClient();
  const res = await db.execute(
    "SELECT key, value, updated_by, updated_at FROM system_config WHERE key LIKE 'vault:%' OR key = 'geminiApiKeyEnc'"
  );

  const dbSecrets = new Map<
    string,
    { decrypted: string; updatedBy: string | null; updatedAt: string | null }
  >();

  for (const r of res.rows) {
    const k = String(r.key);
    const name = k === "geminiApiKeyEnc" ? "GEMINI_API_KEY" : k.slice("vault:".length);
    const decrypted = decryptSecret(String(r.value ?? ""));
    if (!decrypted) continue;
    if (!dbSecrets.has(name) || k.startsWith("vault:")) {
      dbSecrets.set(name, {
        decrypted,
        updatedBy: r.updated_by ? String(r.updated_by) : null,
        updatedAt: r.updated_at ? String(r.updated_at) : null,
      });
    }
  }

  const allNames = new Set<string>([
    ...BUILT_IN_VAULT_SECRET_NAMES,
    ...dbSecrets.keys(),
  ]);

  const builtInSet = new Set<string>(BUILT_IN_VAULT_SECRET_NAMES);
  return Array.from(allNames).map((name) => {
    const dbEntry = dbSecrets.get(name);
    if (dbEntry) {
      return {
        name,
        configured: true,
        source: "admin" as const,
        maskedValue: maskSecret(dbEntry.decrypted),
        updatedBy: dbEntry.updatedBy,
        updatedAt: dbEntry.updatedAt,
        builtIn: builtInSet.has(name),
      };
    }
    const envVal = getEnvSecretFallback(name);
    return {
      name,
      configured: Boolean(envVal),
      source: envVal ? ("env" as const) : ("none" as const),
      maskedValue: maskSecret(envVal),
      updatedBy: null,
      updatedAt: null,
      builtIn: builtInSet.has(name),
    };
  });
}

export async function saveGeminiApiKeySecret(
  apiKey: string | null,
  updatedBy: string
): Promise<GeminiCredentialsSummary> {
  await saveEncryptedVaultSecret("LLM_API_KEY", apiKey, updatedBy);
  if (!apiKey || !apiKey.trim() || apiKey.trim().startsWith("AIza")) {
    await saveEncryptedVaultSecret("GEMINI_API_KEY", apiKey, updatedBy);
  }
  return getGeminiSettingsSummary(true);
}

export async function resolveRuntimeGeminiCredentials(forceRefresh = false): Promise<{
  provider: LlmProvider;
  baseUrl: string;
  apiKey: string;
  embedApiKey: string;
  model: string;
  embedModel: string;
  embedDim: number;
  source: "admin" | "env" | "none";
  maskedKey: string;
}> {
  const now = Date.now();
  if (!forceRefresh && cachedGeminiCreds && now - cachedGeminiCredsLoadedAt < 15_000) {
    return cachedGeminiCreds;
  }

  const config = await getRuntimeSystemConfig(forceRefresh);

  const [llmGeneric, geminiSec, openaiSec, anthropicSec, openrouterSec, groqSec] =
    await Promise.all([
      resolveEncryptedVaultSecret("LLM_API_KEY"),
      resolveEncryptedVaultSecret("GEMINI_API_KEY"),
      resolveEncryptedVaultSecret("OPENAI_API_KEY"),
      resolveEncryptedVaultSecret("ANTHROPIC_API_KEY"),
      resolveEncryptedVaultSecret("OPENROUTER_API_KEY"),
      resolveEncryptedVaultSecret("GROQ_API_KEY"),
    ]);

  let picked: { value: string; source: "admin" | "env" | "none" } = { value: "", source: "none" };
  const candidatesByProvider: Record<LlmProvider, { value: string; source: "admin" | "env" | "none" }[]> = {
    gemini: [llmGeneric, geminiSec],
    openai: [llmGeneric, openaiSec, geminiSec],
    anthropic: [llmGeneric, anthropicSec, geminiSec],
    openai_compatible: [llmGeneric, groqSec, openrouterSec, openaiSec, geminiSec],
  };

  for (const c of candidatesByProvider[config.llmProvider]) {
    if (c.value) {
      picked = c;
      break;
    }
  }

  const embedApiKey =
    geminiSec.value ||
    (config.llmProvider === "gemini" || picked.value.startsWith("AIza") ? picked.value : "");

  cachedGeminiCreds = {
    provider: config.llmProvider,
    baseUrl: config.llmBaseUrl,
    apiKey: picked.value,
    embedApiKey,
    model: config.geminiModel || process.env.LLM_MODEL || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    embedModel: config.embedModel || process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001",
    embedDim: Number(process.env.GEMINI_EMBED_DIM || "768"),
    source: picked.source,
    maskedKey: maskSecret(picked.value),
  };
  cachedGeminiCredsLoadedAt = Date.now();
  return cachedGeminiCreds;
}

export const resolveRuntimeLlmCredentials = resolveRuntimeGeminiCredentials;

export async function getGeminiSettingsSummary(
  forceRefresh = false
): Promise<GeminiCredentialsSummary> {
  const creds = await resolveRuntimeGeminiCredentials(forceRefresh);
  return {
    provider: creds.provider,
    baseUrl: creds.baseUrl,
    model: creds.model,
    embedModel: creds.embedModel,
    configured: Boolean(creds.apiKey),
    embedConfigured: Boolean(creds.embedApiKey),
    source: creds.source,
    maskedKey: creds.maskedKey,
  };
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
