"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Database,
  History,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  Network,
  RefreshCw,
  Save,
  Search,
  Settings,
  Shield,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { LibraryLogo } from "@/components/LibraryLogo";
import {
  Neo4jGraphViewer,
  type GraphVisEdge,
  type GraphVisNode,
} from "@/components/Neo4jGraphViewer";
import {
  AdminGraphSkeleton,
  AdminListSkeleton,
  AdminOverviewSkeleton,
  AdminTableSkeleton,
} from "@/components/Skeletons";
import CountUp from "@/components/reactbits/CountUp";

type TabId =
  | "overview"
  | "database"
  | "vectors"
  | "graph"
  | "searches"
  | "ratings"
  | "logs"
  | "config";

interface SessionUser {
  email: string;
  name: string;
  role: "admin" | "staff";
  provider: "google" | "passkey";
}

interface SessionState {
  authenticated: boolean;
  user: SessionUser | null;
  googleSsoConfigured: boolean;
  passkeyConfigured: boolean;
  callbackUrl: string;
  callbackIsPrivateIp?: boolean;
}

interface OverviewData {
  session: SessionUser;
  turso: {
    books: number;
    availableCopies: number;
    totalCopies: number;
    booksWithCovers: number;
    termVectors: number;
    cachedQueryEmbeddings: number;
    totalSearchesLogged: number;
    avgSearchLatencyMs: number;
  };
  ratings: {
    totalOverallRatings: number;
    averageOverallRating: number;
    lowRatingsCount: number;
    distribution: { rating: number; count: number }[];
  };
  neo4j: {
    connected: boolean;
    totalNodes: number;
    totalRelationships: number;
    labels: { label: string; count: number }[];
    relationships: { type: string; count: number }[];
  };
  pythonEngine: {
    ok: boolean;
    configured?: boolean;
    books?: number;
    term_vectors?: number;
    engine?: string;
  };
  logs: { info: number; warn: number; error: number };
  config: SystemConfig;
}

type LlmProvider = "gemini" | "openai" | "anthropic" | "openai_compatible";

interface SystemConfig {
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

interface ActiveSessionRow {
  session_id: string;
  email: string;
  name: string;
  role: "admin" | "staff";
  provider: string;
  user_agent: string;
  ip_address: string;
  created_at: string;
  last_seen_at: string;
  expires_at: number;
  revoked: number;
}

interface AllowlistUser {
  id: number;
  email: string;
  name: string;
  role: "admin" | "staff";
  added_by: string;
  active: number;
  hasCustomPassword?: boolean;
  created_at: string;
}

interface VaultSecretSummaryRow {
  name: string;
  configured: boolean;
  source: "admin" | "env" | "none";
  maskedValue: string;
  updatedBy: string | null;
  updatedAt: string | null;
  builtIn: boolean;
}

export function AdminDashboardClient({
  initialSession,
  authError,
  deniedEmail,
  initialIpLockout,
}: {
  initialSession: SessionState;
  authError?: string | null;
  deniedEmail?: string | null;
  initialIpLockout?: {
    blocked: boolean;
    failedAttempts: number;
    retryAfterSec: number;
  } | null;
}) {
  const [session, setSession] = useState<SessionState>(initialSession);
  const [activeTab, setActiveTab] = useState<TabId>("overview");

  // Login state
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPasscode, setLoginPasscode] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [ipBlockedState, setIpBlockedState] = useState<{
    blocked: boolean;
    failedAttempts: number;
    retryAfterSec: number;
  } | null>(initialIpLockout ?? null);

  // Overview state
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);

  // Database explorer state
  const [dbTable, setDbTable] = useState("books");
  const [dbSearch, setDbSearch] = useState("");
  const [dbPage, setDbPage] = useState(1);
  const [dbData, setDbData] = useState<{
    tables: { name: string; label: string; count: number }[];
    columns: string[];
    rows: Record<string, unknown>[];
    totalRows: number;
    page: number;
    pageSize: number;
  } | null>(null);
  const [dbLoading, setDbLoading] = useState(false);
  const [dbNotice, setDbNotice] = useState<string | null>(null);

  // Vector DB explorer state
  const [vecData, setVecData] = useState<{
    dimensions: number;
    indexName: string;
    bookVectors: { totalBooks: number; embeddedBooks: number };
    termVectors: {
      totalTerms: number;
      avgDocumentFrequency: number;
      maxIdf: number;
      terms: Record<string, unknown>[];
    };
    cachedQueryEmbeddings: Record<string, unknown>[];
  } | null>(null);
  const [vecLoading, setVecLoading] = useState(false);
  const [vecTermFilter, setVecTermFilter] = useState("");
  const [vecTestQuery, setVecTestQuery] = useState("machine learning algorithms python");
  const [vecTestResult, setVecTestResult] = useState<{
    tookMs: number;
    vectorBuilt: boolean;
    hits: {
      biblionumber: number;
      title: string;
      author: string;
      subjects: string;
      similarity: number;
      similarityPercent: number;
    }[];
  } | null>(null);
  const [vecTesting, setVecTesting] = useState(false);

  // GraphRAG explorer state
  const [graphQuery, setGraphQuery] = useState("");
  const [graphPreset, setGraphPreset] = useState<
    "held_at" | "in_discipline" | "similar_to" | "related_to" | "wrote"
  >("held_at");
  const [graphLoading, setGraphLoading] = useState(false);
  const [graphData, setGraphData] = useState<{
    mode?: string;
    presetTitle?: string;
    displayCypher?: string;
    graph?: { nodes: GraphVisNode[]; edges: GraphVisEdge[] };
    books?: { biblionumber: number; title: string; authors: string[] }[];
    edges?: {
      sourceLabel: string;
      sourceName: string;
      relType: string;
      targetLabel: string;
      targetName: string;
      targetBiblio?: number | null;
    }[];
    disciplines?: { name: string; books: number }[];
    relatedSubjects?: { from: string; to: string; weight: number }[];
    similarBooks?: {
      fromId: number;
      fromTitle: string;
      toId: number;
      toTitle: string;
      score: number;
    }[];
  } | null>(null);
  const [selectedBookGraph, setSelectedBookGraph] = useState<{
    biblionumber: number;
    displayCypher?: string;
    graph?: { nodes: GraphVisNode[]; edges: GraphVisEdge[] };
    edges: {
      sourceLabel: string;
      sourceName: string;
      relType: string;
      targetLabel: string;
      targetName: string;
      targetBiblio: number | null;
    }[];
  } | null>(null);
  const [cypherInput, setCypherInput] = useState(
    "MATCH (b:Book)-[:IN_DISCIPLINE]->(d:Discipline) RETURN d.name AS discipline, count(b) AS books ORDER BY books DESC LIMIT 12"
  );
  const [cypherResult, setCypherResult] = useState<{
    rows?: Record<string, unknown>[];
    error?: string;
  } | null>(null);

  // Search Logs, Ratings, Backend Logs state
  const [logsSearch, setLogsSearch] = useState("");
  const [logLevelFilter, setLogLevelFilter] = useState("all");
  const [onlyLowRatings, setOnlyLowRatings] = useState(false);
  const [logsPayload, setLogsPayload] = useState<{
    searchLogs: Record<string, unknown>[];
    ratings: Record<string, unknown>[];
    backendLogs: Record<string, unknown>[];
    pythonLogs: Record<string, unknown>[];
  } | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);

  // Config, Sessions & Allowlist state
  const [configDraft, setConfigDraft] = useState<SystemConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [allowlist, setAllowlist] = useState<AllowlistUser[]>([]);
  const [sessionsList, setSessionsList] = useState<{
    currentSessionId: string;
    sessions: ActiveSessionRow[];
  } | null>(null);
  const [oauthInfo, setOauthInfo] = useState<{
    configured: boolean;
    clientIdPreview: string;
    redirectUri: string;
    redirectSource?: string;
    isPrivateIp?: boolean;
    detectedOriginUri?: string;
  } | null>(null);
  const [redirectUriDraft, setRedirectUriDraft] = useState("");
  const [savingRedirectUri, setSavingRedirectUri] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState("");
  const [newAdminName, setNewAdminName] = useState("");
  const [newAdminRole, setNewAdminRole] = useState<"admin" | "staff">("staff");
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);
  const [geminiStatus, setGeminiStatus] = useState<{
    provider?: LlmProvider;
    baseUrl?: string;
    model: string;
    embedModel: string;
    configured: boolean;
    embedConfigured?: boolean;
    source: "admin" | "env" | "none";
    maskedKey: string;
  } | null>(null);
  const [geminiKeyDraft, setGeminiKeyDraft] = useState("");
  const [geminiSaving, setGeminiSaving] = useState(false);
  const [geminiTesting, setGeminiTesting] = useState(false);
  const [geminiTestResult, setGeminiTestResult] = useState<{
    ok: boolean;
    provider?: string;
    modelUsed: string;
    source: string;
    latencyMs: number;
    replyPreview?: string;
    error?: string;
  } | null>(null);
  const [vaultSecrets, setVaultSecrets] = useState<VaultSecretSummaryRow[]>([]);
  const [vaultKeyName, setVaultKeyName] = useState("OPENAI_API_KEY");
  const [vaultKeyValue, setVaultKeyValue] = useState("");
  const [vaultBusy, setVaultBusy] = useState(false);
  const [masterPasskeyStatus, setMasterPasskeyStatus] = useState<{
    configured: boolean;
    source: "admin" | "env" | "none";
  } | null>(null);
  const [masterPasskeyDraft, setMasterPasskeyDraft] = useState("");
  const [masterPasskeyBusy, setMasterPasskeyBusy] = useState(false);
  const [ownCurrentPwd, setOwnCurrentPwd] = useState("");
  const [ownNewPwd, setOwnNewPwd] = useState("");
  const [ownRevokeOthers, setOwnRevokeOthers] = useState(true);
  const [ownPwdBusy, setOwnPwdBusy] = useState(false);
  const [newAdminPassword, setNewAdminPassword] = useState("");
  const [userPwdEditingId, setUserPwdEditingId] = useState<number | null>(null);
  const [userPwdDraft, setUserPwdDraft] = useState("");
  const [userPwdBusy, setUserPwdBusy] = useState(false);
  const [manualUnblockIp, setManualUnblockIp] = useState("");
  const [currentClientIp, setCurrentClientIp] = useState<string>("");
  const [ipLockouts, setIpLockouts] = useState<
    {
      ip: string;
      failedAttempts: number;
      firstFailedAt: number;
      lastFailedAt: number;
      blockedUntil: number;
      isCurrentlyBlocked: boolean;
      lastReason: string | null;
      lastEmail: string | null;
    }[]
  >([]);
  const [unblockingIp, setUnblockingIp] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const r = await fetch("/api/admin/overview", { cache: "no-store" });
      if (r.status === 401) {
        setSession((s) => ({ ...s, authenticated: false, user: null }));
        return;
      }
      if (r.ok) {
        const d = (await r.json()) as OverviewData;
        setOverview(d);
      }
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const loadDatabase = useCallback(async () => {
    setDbLoading(true);
    try {
      const params = new URLSearchParams({
        table: dbTable,
        page: String(dbPage),
        limit: "25",
      });
      if (dbSearch.trim()) params.set("q", dbSearch.trim());
      const r = await fetch(`/api/admin/database?${params.toString()}`, { cache: "no-store" });
      if (r.ok) setDbData(await r.json());
    } finally {
      setDbLoading(false);
    }
  }, [dbTable, dbPage, dbSearch]);

  const loadVectors = useCallback(async () => {
    setVecLoading(true);
    try {
      const params = new URLSearchParams();
      if (vecTermFilter.trim()) params.set("q", vecTermFilter.trim());
      const r = await fetch(`/api/admin/vectors?${params.toString()}`, { cache: "no-store" });
      if (r.ok) setVecData(await r.json());
    } finally {
      setVecLoading(false);
    }
  }, [vecTermFilter]);

  const loadGraph = useCallback(
    async (q = "", preset = graphPreset) => {
      setGraphLoading(true);
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set("q", q.trim());
        else params.set("preset", preset);
        const r = await fetch(`/api/admin/graph?${params.toString()}`, { cache: "no-store" });
        if (r.ok) setGraphData(await r.json());
      } finally {
        setGraphLoading(false);
      }
    },
    [graphPreset]
  );

  const loadLogs = useCallback(
    async (kind: "search" | "ratings" | "backend") => {
      setLogsLoading(true);
      try {
        const params = new URLSearchParams({ kind });
        if (logsSearch.trim()) params.set("q", logsSearch.trim());
        if (kind === "backend" && logLevelFilter !== "all") params.set("level", logLevelFilter);
        if (kind === "ratings" && onlyLowRatings) {
          params.set("maxRating", String(overview?.config?.lowRatingThreshold ?? 3));
        }
        const r = await fetch(`/api/admin/logs?${params.toString()}`, { cache: "no-store" });
        if (r.ok) setLogsPayload(await r.json());
      } finally {
        setLogsLoading(false);
      }
    },
    [logsSearch, logLevelFilter, onlyLowRatings, overview?.config?.lowRatingThreshold]
  );

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    try {
      const [cfgRes, sessRes] = await Promise.all([
        fetch("/api/admin/config", { cache: "no-store" }),
        fetch("/api/admin/sessions", { cache: "no-store" }),
      ]);
      if (cfgRes.ok) {
        const d = await cfgRes.json();
        setConfigDraft(d.config);
        setAllowlist(d.allowlist || []);
        setOauthInfo(d.oauth || null);
        setGeminiStatus(d.gemini || null);
        setVaultSecrets(d.vaultSecrets || []);
        setMasterPasskeyStatus(d.masterPasskey || null);
        setIpLockouts(d.ipLockouts || []);
        setCurrentClientIp(d.currentClientIp || "");
        setRedirectUriDraft(d.config?.googleRedirectUri || d.oauth?.redirectUri || "");
      }
      if (sessRes.ok) {
        setSessionsList(await sessRes.json());
      }
    } finally {
      setConfigLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!session.authenticated) return;
    if (activeTab === "overview") loadOverview();
    if (activeTab === "database") loadDatabase();
    if (activeTab === "vectors") loadVectors();
    if (activeTab === "graph") loadGraph(graphQuery, graphPreset);
    if (activeTab === "searches") loadLogs("search");
    if (activeTab === "ratings") loadLogs("ratings");
    if (activeTab === "logs") loadLogs("backend");
    if (activeTab === "config") loadConfig();
  }, [
    session.authenticated,
    activeTab,
    loadOverview,
    loadDatabase,
    loadVectors,
    loadGraph,
    loadLogs,
    loadConfig,
    graphQuery,
    graphPreset,
  ]);

  async function handlePasskeyLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: loginEmail, passcode: loginPasscode }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === "IP_BLOCKED" || data.blocked) {
          setIpBlockedState({
            blocked: true,
            failedAttempts: Number(data.failedAttempts ?? 5),
            retryAfterSec: Number(data.retryAfterSec ?? 86400),
          });
        }
        setLoginError(data.error || "Sign in failed");
        return;
      }
      setIpBlockedState(null);
      setSession((s) => ({ ...s, authenticated: true, user: data.user }));
      setLoginPasscode("");
    } catch {
      setLoginError("Network error during login");
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setSession((s) => ({ ...s, authenticated: false, user: null }));
    setOverview(null);
  }

  async function runVectorTest(e: React.FormEvent) {
    e.preventDefault();
    if (!vecTestQuery.trim()) return;
    setVecTesting(true);
    try {
      const res = await fetch("/api/admin/vectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: vecTestQuery, limit: 8 }),
      });
      if (res.ok) setVecTestResult(await res.json());
    } finally {
      setVecTesting(false);
    }
  }

  async function inspectBookSubgraph(biblio: number) {
    const r = await fetch(`/api/admin/graph?biblionumber=${biblio}`, { cache: "no-store" });
    if (r.ok) {
      setSelectedBookGraph(await r.json());
    }
  }

  async function runCypherConsole(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/admin/graph", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cypher: cypherInput }),
    });
    const d = await res.json();
    setCypherResult(res.ok ? { rows: d.rows } : { error: d.error });
  }

  async function runDbMaintenance(action: string) {
    setDbNotice(null);
    const res = await fetch("/api/admin/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const d = await res.json();
    setDbNotice(d.message || d.error || "Completed");
    loadDatabase();
    loadOverview();
  }

  async function toggleRatingStatus(ratingId: number, currentStatus: string) {
    const next = currentStatus === "resolved" ? "open" : "resolved";
    const res = await fetch("/api/admin/logs", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ratingId, status: next }),
    });
    if (res.ok) loadLogs("ratings");
  }

  async function saveConfigChanges(e: React.FormEvent) {
    e.preventDefault();
    if (!configDraft) return;
    setConfigNotice(null);
    const res = await fetch("/api/admin/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(configDraft),
    });
    const d = await res.json();
    if (res.ok) {
      setConfigDraft(d.config);
      if (d.gemini) setGeminiStatus(d.gemini);
      setConfigNotice("Runtime configuration saved and active immediately.");
    } else {
      setConfigNotice(d.error || "Failed to update config");
    }
  }

  async function resetAllConfigDefaults() {
    setConfigNotice(null);
    const res = await fetch("/api/admin/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resetDefaults: true }),
    });
    const d = await res.json();
    if (res.ok) {
      setConfigDraft(d.config);
      if (d.gemini) setGeminiStatus(d.gemini);
      setRedirectUriDraft(d.config?.googleRedirectUri || "");
      setConfigNotice("Restored all runtime settings to factory defaults (encrypted API keys preserved).");
    } else {
      setConfigNotice(d.error || "Failed to reset defaults");
    }
  }

  async function saveRedirectUri(e: React.FormEvent) {
    e.preventDefault();
    setSavingRedirectUri(true);
    setConfigNotice(null);
    try {
      const cleaned = redirectUriDraft.trim();
      const res = await fetch("/api/admin/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ googleRedirectUri: cleaned }),
      });
      const d = await res.json();
      if (res.ok) {
        setConfigDraft(d.config);
        await loadConfig();
        setConfigNotice(
          cleaned
            ? "Saved custom Google OAuth Redirect URI. Register this exact URL in Google Cloud Console."
            : "Reset Google OAuth Redirect URI to auto-detect from deployment domain."
        );
      } else {
        setConfigNotice(d.error || "Failed to update Redirect URI");
      }
    } finally {
      setSavingRedirectUri(false);
    }
  }

  async function revokeSession(sessionId: string) {
    const res = await fetch(`/api/admin/sessions?sessionId=${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      const d = await res.json();
      setSessionsList({ currentSessionId: d.currentSessionId, sessions: d.sessions });
      setConfigNotice("Session revoked.");
    }
  }

  async function revokeOtherSessions() {
    const res = await fetch("/api/admin/sessions?mode=others", { method: "DELETE" });
    if (res.ok) {
      const d = await res.json();
      setSessionsList({ currentSessionId: d.currentSessionId, sessions: d.sessions });
      setConfigNotice("All other active sessions have been revoked.");
    }
  }

  async function addAllowlistMember(e: React.FormEvent) {
    e.preventDefault();
    setConfigNotice(null);
    const res = await fetch("/api/admin/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: newAdminEmail,
        name: newAdminName,
        role: newAdminRole,
        initialPassword: newAdminPassword.trim() || undefined,
      }),
    });
    const d = await res.json();
    if (res.ok) {
      setAllowlist(d.allowlist || []);
      setNewAdminEmail("");
      setNewAdminName("");
      setNewAdminPassword("");
      setConfigNotice("Authorized account added to allowlist.");
    } else {
      setConfigNotice(d.error || "Failed to add member");
    }
  }

  async function toggleMemberActive(id: number, active: boolean) {
    const res = await fetch("/api/admin/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, active: !active }),
    });
    const d = await res.json();
    if (res.ok) setAllowlist(d.allowlist || []);
    else setConfigNotice(d.error || "Update failed");
  }

  async function removeMember(id: number) {
    const res = await fetch(`/api/admin/config?id=${id}`, { method: "DELETE" });
    const d = await res.json();
    if (res.ok) setAllowlist(d.allowlist || []);
    else setConfigNotice(d.error || "Delete failed");
  }

  async function saveGeminiSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!configDraft) return;
    setGeminiSaving(true);
    setConfigNotice(null);
    try {
      const payload: Record<string, unknown> = {
        llmProvider: configDraft.llmProvider,
        llmBaseUrl: configDraft.llmBaseUrl,
        geminiModel: configDraft.geminiModel,
        embedModel: configDraft.embedModel,
      };
      if (geminiKeyDraft.trim()) {
        payload.geminiApiKey = geminiKeyDraft.trim();
      }
      const res = await fetch("/api/admin/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await res.json();
      if (res.ok) {
        setConfigDraft(d.config);
        setGeminiStatus(d.gemini || null);
        if (d.vaultSecrets) setVaultSecrets(d.vaultSecrets);
        setGeminiKeyDraft("");
        setConfigNotice(
          geminiKeyDraft.trim()
            ? `Encrypted API key, provider (${d.config.llmProvider}), and model saved.`
            : `Updated AI provider (${d.config.llmProvider}) and model settings.`
        );
      } else {
        setConfigNotice(d.error || "Failed to save AI provider settings");
      }
    } finally {
      setGeminiSaving(false);
    }
  }

  async function clearSavedGeminiKey() {
    setGeminiSaving(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearGeminiApiKey: true }),
      });
      const d = await res.json();
      if (res.ok) {
        setGeminiStatus(d.gemini || null);
        if (d.vaultSecrets) setVaultSecrets(d.vaultSecrets);
        setGeminiKeyDraft("");
        setConfigNotice("Removed stored primary API key override (using Vault or .env fallback).");
      } else {
        setConfigNotice(d.error || "Failed to clear API key");
      }
    } finally {
      setGeminiSaving(false);
    }
  }

  async function handleTestGeminiConnection() {
    setGeminiTesting(true);
    setGeminiTestResult(null);
    try {
      const res = await fetch("/api/admin/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test_gemini",
          provider: configDraft?.llmProvider || undefined,
          baseUrl: configDraft?.llmBaseUrl || undefined,
          apiKey: geminiKeyDraft.trim() || undefined,
          model: configDraft?.geminiModel || undefined,
        }),
      });
      const d = await res.json();
      if (d.result) {
        setGeminiTestResult(d.result);
      } else {
        setGeminiTestResult({
          ok: false,
          provider: configDraft?.llmProvider,
          modelUsed: configDraft?.geminiModel || "unknown",
          source: "none",
          latencyMs: 0,
          error: d.error || "Test failed",
        });
      }
    } catch {
      setGeminiTestResult({
        ok: false,
        provider: configDraft?.llmProvider,
        modelUsed: configDraft?.geminiModel || "unknown",
        source: "none",
        latencyMs: 0,
        error: "Network error while testing LLM connection",
      });
    } finally {
      setGeminiTesting(false);
    }
  }

  async function handleSaveVaultSecret(e: React.FormEvent) {
    e.preventDefault();
    if (!vaultKeyName.trim() || !vaultKeyValue.trim()) return;
    setVaultBusy(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_vault_secret",
          secretName: vaultKeyName.trim(),
          secretValue: vaultKeyValue.trim(),
        }),
      });
      const d = await res.json();
      if (res.ok) {
        setVaultSecrets(d.vaultSecrets || []);
        if (d.gemini) setGeminiStatus(d.gemini);
        setVaultKeyValue("");
        setConfigNotice(`Encrypted secret ${vaultKeyName.trim().toUpperCase()} saved to Vault.`);
      } else {
        setConfigNotice(d.error || "Failed to store Vault secret");
      }
    } finally {
      setVaultBusy(false);
    }
  }

  async function handleDeleteVaultSecret(secretName: string) {
    setVaultBusy(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_vault_secret", secretName }),
      });
      const d = await res.json();
      if (res.ok) {
        setVaultSecrets(d.vaultSecrets || []);
        if (d.gemini) setGeminiStatus(d.gemini);
        setConfigNotice(`Cleared stored DB secret for ${secretName}.`);
      } else {
        setConfigNotice(d.error || "Failed to delete Vault secret");
      }
    } finally {
      setVaultBusy(false);
    }
  }

  async function handleChangeOwnPassword(e: React.FormEvent) {
    e.preventDefault();
    setOwnPwdBusy(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "change_own",
          currentPassword: ownCurrentPwd,
          newPassword: ownNewPwd,
          revokeOthers: ownRevokeOthers,
        }),
      });
      const d = await res.json();
      if (res.ok) {
        setOwnCurrentPwd("");
        setOwnNewPwd("");
        if (d.allowlist) setAllowlist(d.allowlist);
        setConfigNotice(d.message || "Your password was updated.");
      } else {
        setConfigNotice(d.error || "Password update failed");
      }
    } finally {
      setOwnPwdBusy(false);
    }
  }

  async function handleSetUserPassword(userId: number, clearPassword = false) {
    setUserPwdBusy(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_user_password",
          userId,
          newPassword: clearPassword ? undefined : userPwdDraft,
          clearPassword,
          revokeSessions: true,
        }),
      });
      const d = await res.json();
      if (res.ok) {
        if (d.allowlist) setAllowlist(d.allowlist);
        setUserPwdEditingId(null);
        setUserPwdDraft("");
        setConfigNotice(d.message || "User password updated.");
      } else {
        setConfigNotice(d.error || "Failed to update user password");
      }
    } finally {
      setUserPwdBusy(false);
    }
  }

  async function handleSaveMasterPasskey(e: React.FormEvent) {
    e.preventDefault();
    if (!masterPasskeyDraft.trim()) return;
    setMasterPasskeyBusy(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_master_passkey",
          newPasskey: masterPasskeyDraft,
        }),
      });
      const d = await res.json();
      if (res.ok) {
        setMasterPasskeyStatus(d.masterPasskey || null);
        setMasterPasskeyDraft("");
        setConfigNotice(d.message || "Global Master Passkey updated.");
      } else {
        setConfigNotice(d.error || "Failed to update Master Passkey");
      }
    } finally {
      setMasterPasskeyBusy(false);
    }
  }

  async function handleClearMasterPasskey() {
    setMasterPasskeyBusy(true);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear_master_passkey" }),
      });
      const d = await res.json();
      if (res.ok) {
        setMasterPasskeyStatus(d.masterPasskey || null);
        setConfigNotice(d.message || "Cleared DB Master Passkey override.");
      } else {
        setConfigNotice(d.error || "Failed to clear Master Passkey override");
      }
    } finally {
      setMasterPasskeyBusy(false);
    }
  }

  async function handleUnblockAllIps() {
    setConfigNotice(null);
    const res = await fetch("/api/admin/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "unblock_all_ips" }),
    });
    const d = await res.json();
    if (res.ok) {
      setIpLockouts([]);
      setConfigNotice(`Cleared ${d.clearedCount ?? 0} IP lockout records.`);
    } else {
      setConfigNotice(d.error || "Failed to clear all IP lockouts");
    }
  }

  async function handleUnblockIp(ip: string) {
    setUnblockingIp(ip);
    setConfigNotice(null);
    try {
      const res = await fetch("/api/admin/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unblock_ip", ip }),
      });
      const d = await res.json();
      if (res.ok) {
        setIpLockouts(d.ipLockouts || []);
        setConfigNotice(`Unblocked IP address ${ip}.`);
      } else {
        setConfigNotice(d.error || "Failed to unblock IP");
      }
    } finally {
      setUnblockingIp(null);
    }
  }

  // Unauthenticated View (Restricted Auth Gate)
  if (!session.authenticated) {
    const isIpLocked = Boolean(ipBlockedState?.blocked) || authError === "ip_blocked";
    const lockHoursLeft = Math.max(
      1,
      Math.ceil((ipBlockedState?.retryAfterSec || 86400) / 3600)
    );
    const friendlyAuthError =
      isIpLocked
        ? `This IP address is blocked for 24 hours after 5 failed login attempts. No account login (Passkey or Google SSO) is permitted from this IP for ~${lockHoursLeft}h.`
        : authError === "rate_limited"
        ? "Too many authentication requests from this IP. Please wait a few minutes."
        : authError === "not_authorized"
        ? `Access denied: ${deniedEmail || "that Google account"} is not on the authorized library staff allowlist.`
        : authError === "google_not_configured"
        ? "Google OAuth environment credentials are not configured yet."
        : authError
        ? `Sign-in error: ${authError.replace(/_/g, " ")}`
        : null;

    return (
      <div className="min-h-screen bg-slate-50 px-4 py-12 text-slate-900">
        <div className="mx-auto max-w-md">
          <div className="mb-6 flex items-center justify-between">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-[#0f2942]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Return to Catalog
            </Link>
            <LibraryLogo size={32} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
            <div className="mb-5 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0f2942] text-white">
                <Shield className="h-5 w-5" />
              </div>
              <div>
                <h1 className="font-serif text-xl font-bold text-slate-950">
                  Restricted Operations Console
                </h1>
                <p className="text-xs text-slate-600">
                  Authorized university library staff and administrators only.
                </p>
              </div>
            </div>

            {(friendlyAuthError || loginError) && (
              <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-900">
                {friendlyAuthError || loginError}
              </div>
            )}

            {session.googleSsoConfigured && !isIpLocked && (
              <div className="mb-5">
                <a
                  href="/api/auth/google"
                  className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 shadow-xs transition hover:bg-slate-50"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                  Continue with Google SSO
                </a>
                <p className="mt-2 text-center text-[11px] text-slate-500">
                  Restricted by email allowlist: unauthorized Gmail accounts are rejected.
                </p>
              </div>
            )}

            {session.passkeyConfigured && !isIpLocked && (
              <form
                onSubmit={handlePasskeyLogin}
                className="space-y-3 border-t border-slate-200 pt-4"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <KeyRound className="h-3.5 w-3.5 text-[#0f2942]" />
                  Staff Email & Passkey Sign-In
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Authorized Email
                  </label>
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="staff@university.edu"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-950 focus:border-[#0f2942] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Admin Passkey
                  </label>
                  <input
                    type="password"
                    required
                    value={loginPasscode}
                    onChange={(e) => setLoginPasscode(e.target.value)}
                    placeholder="Enter admin passkey"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-950 focus:border-[#0f2942] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loginBusy}
                  className="w-full rounded-xl bg-[#0f2942] py-2.5 text-sm font-semibold text-white transition hover:bg-[#173b5e] disabled:opacity-50"
                >
                  {loginBusy ? "Verifying..." : "Sign In"}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  const NAV_TABS: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: "overview", label: "System Overview", icon: <Activity className="h-4 w-4" /> },
    { id: "database", label: "Database Tables", icon: <Database className="h-4 w-4" /> },
    { id: "vectors", label: "Vector Index (768d)", icon: <Sparkles className="h-4 w-4" /> },
    { id: "graph", label: "GraphRAG Nodes", icon: <Network className="h-4 w-4" /> },
    { id: "searches", label: "Search History", icon: <History className="h-4 w-4" /> },
    { id: "ratings", label: "Ratings & Feedback", icon: <Star className="h-4 w-4" /> },
    { id: "logs", label: "Backend Logs", icon: <Terminal className="h-4 w-4" /> },
    { id: "config", label: "Config & Access", icon: <Settings className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Admin Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Catalog
            </Link>
            <div className="flex items-center gap-2">
              <LibraryLogo size={30} />
              <div>
                <h1 className="font-serif text-base font-bold text-slate-950">
                  ScholarSearch Operations Console
                </h1>
                <p className="text-[11px] text-slate-500">
                  Turso LibSQL + 768d Vectors + Neo4j GraphRAG + Python Engine
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <div className="hidden text-right sm:block">
              <div className="font-semibold text-slate-900">{session.user?.email}</div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500">
                {session.user?.role} ({session.user?.provider})
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
        {/* Sidebar Navigation */}
        <aside className="w-full shrink-0 lg:w-56">
          <nav className="flex flex-wrap gap-1.5 lg:sticky lg:top-20 lg:flex-col">
            {NAV_TABS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                    active
                      ? "bg-[#0f2942] text-white shadow-xs"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 lg:border-transparent lg:bg-transparent"
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Content Panel */}
        <main className="min-w-0 flex-1 space-y-6">
          {/* TAB 1: OVERVIEW */}
          {activeTab === "overview" && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-xl font-bold text-slate-950">System Telemetry</h2>
                <button
                  type="button"
                  onClick={loadOverview}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${overviewLoading ? "animate-spin" : ""}`} />
                  Refresh
                </button>
              </div>

              {overviewLoading && !overview && <AdminOverviewSkeleton />}

              {overview && (
                <>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="text-xs font-semibold text-slate-500">Catalog Volumes</div>
                      <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                        <CountUp to={overview.turso.books} duration={0.9} />
                      </div>
                      <div className="mt-1 text-xs text-slate-600">
                        {overview.turso.availableCopies}/{overview.turso.totalCopies} copies available ·{" "}
                        {overview.turso.booksWithCovers} covers cached
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="text-xs font-semibold text-slate-500">768d Vector Index</div>
                      <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                        <CountUp to={overview.turso.termVectors} duration={1.1} /> terms
                      </div>
                      <div className="mt-1 text-xs text-slate-600">
                        {overview.turso.cachedQueryEmbeddings} cached query vectors
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="text-xs font-semibold text-slate-500">Neo4j GraphRAG</div>
                      <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                        <CountUp to={overview.neo4j.totalNodes} duration={1.1} /> nodes
                      </div>
                      <div className="mt-1 text-xs text-slate-600">
                        <CountUp to={overview.neo4j.totalRelationships} duration={1.2} /> semantic & citation links
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="text-xs font-semibold text-slate-500">Search Relevancy</div>
                      <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                        {overview.ratings.averageOverallRating || "N/A"}{" "}
                        <span className="text-sm font-normal text-slate-500">/ 5</span>
                      </div>
                      <div className="mt-1 text-xs text-slate-600">
                        <CountUp to={overview.ratings.totalOverallRatings} duration={0.8} /> ratings ·{" "}
                        <span className="font-semibold text-amber-700">
                          {overview.ratings.lowRatingsCount} low-rating alerts
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Runtime Services Row */}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wide text-slate-600">
                          Python GraphRAG Engine
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                            overview.pythonEngine.ok
                              ? "bg-emerald-50 text-emerald-800"
                              : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          {overview.pythonEngine.ok ? "Online (127.0.0.1:8001)" : "Turso Fallback Active"}
                        </span>
                      </div>
                      <p className="mt-2 text-xs text-slate-600">
                        {overview.pythonEngine.ok
                          ? `Serving ${overview.pythonEngine.books} books and ${overview.pythonEngine.term_vectors?.toLocaleString()} in-memory NumPy vectors.`
                          : "Local Python service inactive. TypeScript + Turso Term Vectors fallback handles searches automatically."}
                      </p>
                      <div className="mt-3 text-xs text-slate-700">
                        Logged Searches: <strong>{overview.turso.totalSearchesLogged}</strong> · Avg Latency:{" "}
                        <strong>{overview.turso.avgSearchLatencyMs}ms</strong>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                        Neo4j Node Labels
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {overview.neo4j.labels.map((l) => (
                          <span
                            key={l.label}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-800"
                          >
                            {l.label}: <strong>{l.count.toLocaleString()}</strong>
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-slate-200 bg-white p-4">
                      <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                        Neo4j Relationship Types
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {overview.neo4j.relationships.map((r) => (
                          <span
                            key={r.type}
                            className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-xs font-medium text-[#0f2942]"
                          >
                            {r.type}: <strong>{r.count.toLocaleString()}</strong>
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 2: DATABASE TABLES EXPLORER */}
          {activeTab === "database" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-serif text-xl font-bold text-slate-950">
                  Turso Relational & Index Tables
                </h2>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => runDbMaintenance("clear_query_embeddings")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear Query Embedding Cache
                  </button>
                  <button
                    type="button"
                    onClick={() => runDbMaintenance("clear_old_backend_logs")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Trim Logs (Keep 100)
                  </button>
                </div>
              </div>

              {dbNotice && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-900">
                  {dbNotice}
                </div>
              )}

              {/* Table Selector */}
              <div className="flex flex-wrap gap-2">
                {(dbData?.tables || []).map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => {
                      setDbTable(t.name);
                      setDbPage(1);
                    }}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      dbTable === t.name
                        ? "border-[#0f2942] bg-[#0f2942] text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {t.name} ({t.count.toLocaleString()})
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setDbPage(1);
                  loadDatabase();
                }}
                className="flex gap-2"
              >
                <div className="relative flex-1">
                  <Search className="absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={dbSearch}
                    onChange={(e) => setDbSearch(e.target.value)}
                    placeholder={`Filter rows in ${dbTable}...`}
                    className="w-full rounded-xl border border-slate-300 bg-white py-2 pr-3 pl-9 text-xs text-slate-900 focus:border-[#0f2942] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white"
                >
                  Filter
                </button>
              </form>

              {dbLoading && <AdminTableSkeleton rows={8} />}

              {!dbLoading && dbData && (
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-700">
                        <tr>
                          {dbData.columns.map((col) => (
                            <th key={col} className="whitespace-nowrap px-3.5 py-2.5">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dbData.rows.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/70">
                            {dbData.columns.map((col) => (
                              <td
                                key={col}
                                className="max-w-xs truncate px-3.5 py-2 font-mono text-[11px] text-slate-800"
                                title={String(row[col] ?? "")}
                              >
                                {String(row[col] ?? "")}
                              </td>
                            ))}
                          </tr>
                        ))}
                        {dbData.rows.length === 0 && (
                          <tr>
                            <td
                              colSpan={Math.max(1, dbData.columns.length)}
                              className="px-4 py-8 text-center text-slate-500"
                            >
                              No rows found in {dbTable}.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                    <span>
                      Total matching rows: <strong>{dbData.totalRows.toLocaleString()}</strong>
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={dbPage <= 1}
                        onClick={() => setDbPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold disabled:opacity-40"
                      >
                        Prev
                      </button>
                      <span>Page {dbData.page}</span>
                      <button
                        type="button"
                        disabled={dbPage * dbData.pageSize >= dbData.totalRows}
                        onClick={() => setDbPage((p) => p + 1)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: VECTOR DATABASE INSPECTOR */}
          {activeTab === "vectors" && (
            <div className="space-y-5">
              <h2 className="font-serif text-xl font-bold text-slate-950">
                Vector Index Inspector (768-Dim Embeddings)
              </h2>

              {vecLoading && !vecData && <AdminOverviewSkeleton />}

              {vecData && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <div className="text-xs font-semibold text-slate-500">Book Document Vectors</div>
                    <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                      {vecData.bookVectors.embeddedBooks} / {vecData.bookVectors.totalBooks}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">
                      Index: <span className="font-mono">{vecData.indexName}</span> ({vecData.dimensions}d float32)
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <div className="text-xs font-semibold text-slate-500">Semantic Term Vectors</div>
                    <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                      {vecData.termVectors.totalTerms.toLocaleString()}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">
                      Avg DF: {vecData.termVectors.avgDocumentFrequency} · Max IDF: {vecData.termVectors.maxIdf}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <div className="text-xs font-semibold text-slate-500">Cached Query Vectors</div>
                    <div className="mt-1 font-serif text-2xl font-bold text-slate-950">
                      {vecData.cachedQueryEmbeddings.length}
                    </div>
                    <div className="mt-1 text-xs text-slate-600">Zero-quota Turso semantic hits</div>
                  </div>
                </div>
              )}

              {/* Live Vector Similarity Probe */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-bold text-slate-900">
                  Live 768d Semantic Cosine Similarity Probe
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Tests compositional `term_vectors` projection + `vector_top_k` nearest neighbor retrieval.
                </p>
                <form onSubmit={runVectorTest} className="mt-3 flex gap-2">
                  <input
                    type="text"
                    value={vecTestQuery}
                    onChange={(e) => setVecTestQuery(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#0f2942] focus:outline-none"
                    placeholder="Enter any concept or phrase..."
                  />
                  <button
                    type="submit"
                    disabled={vecTesting}
                    className="rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white"
                  >
                    {vecTesting ? "Computing..." : "Probe Vector Index"}
                  </button>
                </form>

                {vecTestResult && (
                  <div className="mt-4 space-y-2">
                    <div className="text-xs font-medium text-slate-600">
                      Query projected in <strong>{vecTestResult.tookMs}ms</strong> · Vector built:{" "}
                      <strong>{vecTestResult.vectorBuilt ? "Yes (768d)" : "No matching terms"}</strong>
                    </div>
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                      {vecTestResult.hits.map((h) => (
                        <div key={h.biblionumber} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-950">{h.title}</div>
                            <div className="truncate text-slate-500">
                              {h.author} · #{h.biblionumber}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-md bg-sky-50 px-2 py-1 font-mono text-xs font-bold text-[#0f2942]">
                            {h.similarityPercent}% ({h.similarity.toFixed(4)})
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Term Vectors Browser */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Indexed Semantic Terms</h3>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      loadVectors();
                    }}
                    className="flex gap-2"
                  >
                    <input
                      type="text"
                      value={vecTermFilter}
                      onChange={(e) => setVecTermFilter(e.target.value)}
                      placeholder="Filter term..."
                      className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white"
                    >
                      Search
                    </button>
                  </form>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(vecData?.termVectors.terms || []).map((t) => (
                    <span
                      key={String(t.term)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800"
                    >
                      <strong className="font-mono">{String(t.term)}</strong>{" "}
                      <span className="text-slate-500">df={String(t.df)} idf={String(t.idf)}</span>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: GRAPHRAG EXPLORER */}
          {activeTab === "graph" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-serif text-xl font-bold text-slate-950">
                  Neo4j GraphRAG Topology & Node Explorer
                </h2>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    loadGraph(graphQuery);
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={graphQuery}
                    onChange={(e) => setGraphQuery(e.target.value)}
                    placeholder="Search topic, author, or book node..."
                    className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-[#0f2942] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-[#0f2942] px-3.5 py-1.5 text-xs font-semibold text-white"
                  >
                    Inspect Graph
                  </button>
                  {graphQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setGraphQuery("");
                        setSelectedBookGraph(null);
                      }}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                    >
                      Overview
                    </button>
                  )}
                </form>
              </div>

              {/* Graph Presets matching Neo4j Aura Studio */}
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: "held_at", label: "Branch Holdings (:HELD_AT)" },
                    { id: "in_discipline", label: "Disciplines (:IN_DISCIPLINE)" },
                    { id: "similar_to", label: "Similar Books (:SIMILAR_TO)" },
                    { id: "related_to", label: "Related Subjects (:RELATED_TO)" },
                    { id: "wrote", label: "Authorship (:WROTE)" },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setGraphQuery("");
                      setSelectedBookGraph(null);
                      setGraphPreset(p.id);
                    }}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      !graphQuery && graphPreset === p.id
                        ? "border-[#0f2942] bg-[#0f2942] text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {graphLoading && <AdminGraphSkeleton />}

              {!graphLoading && selectedBookGraph && selectedBookGraph.graph && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-950">
                      1-Hop Graph Neighborhood for Book #{selectedBookGraph.biblionumber}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setSelectedBookGraph(null)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Close Subgraph
                    </button>
                  </div>
                  <Neo4jGraphViewer
                    title={`Book #${selectedBookGraph.biblionumber} Subgraph`}
                    cypherQuery={
                      selectedBookGraph.displayCypher ||
                      `MATCH p=(:Book {biblionumber: ${selectedBookGraph.biblionumber}})-[]-() RETURN p LIMIT 45`
                    }
                    nodes={selectedBookGraph.graph.nodes}
                    edges={selectedBookGraph.graph.edges}
                    onSelectNode={(n) => {
                      if (n.biblionumber) inspectBookSubgraph(n.biblionumber);
                    }}
                  />
                </div>
              )}

              {!graphLoading && !selectedBookGraph && graphData?.graph && graphData.graph.nodes.length > 0 && (
                <Neo4jGraphViewer
                  title={graphData.presetTitle || "Neo4j Knowledge Graph Canvas"}
                  cypherQuery={graphData.displayCypher || "MATCH p=()-[r]->() RETURN p LIMIT 25"}
                  nodes={graphData.graph.nodes}
                  edges={graphData.graph.edges}
                  onSelectNode={(n) => {
                    if (n.biblionumber) inspectBookSubgraph(n.biblionumber);
                  }}
                />
              )}

              {graphData && graphData.mode === "overview" && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-600">
                      Academic Disciplines (IN_DISCIPLINE)
                    </h3>
                    <div className="space-y-1.5 text-xs">
                      {((graphData.disciplines as { name: string; books: number }[]) || []).map((d) => (
                        <div key={d.name} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5">
                          <span className="font-medium text-slate-900">{d.name}</span>
                          <span className="font-mono font-bold text-[#0f2942]">{d.books} books</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-600">
                      Top Co-Occurring Subjects (RELATED_TO)
                    </h3>
                    <div className="space-y-1.5 text-xs">
                      {((graphData.relatedSubjects as { from: string; to: string; weight: number }[]) || []).map((r, idx) => (
                        <div key={idx} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5">
                          <span className="truncate text-slate-900">
                            {r.from} &harr; {r.to}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] font-bold text-emerald-700">
                            w={r.weight}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white p-4 lg:col-span-2">
                    <h3 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-600">
                      Strongest Semantic Book Links (SIMILAR_TO)
                    </h3>
                    <div className="space-y-1.5 text-xs">
                      {((graphData.similarBooks as { fromId: number; fromTitle: string; toId: number; toTitle: string; score: number }[]) || []).map((s, idx) => (
                        <div key={idx} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                          <button
                            type="button"
                            onClick={() => inspectBookSubgraph(s.fromId)}
                            className="font-semibold text-[#0f2942] hover:underline"
                          >
                            {s.fromTitle}
                          </button>
                          <span className="font-mono text-[11px] text-slate-500">
                            SIMILAR_TO ({Number(s.score).toFixed(3)})
                          </span>
                          <button
                            type="button"
                            onClick={() => inspectBookSubgraph(s.toId)}
                            className="font-semibold text-[#0f2942] hover:underline"
                          >
                            {s.toTitle}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {graphData && graphData.mode === "search" && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                      Matched Book Nodes (Click to view 1-hop links)
                    </h3>
                    <div className="space-y-1.5 text-xs">
                      {((graphData.books as { biblionumber: number; title: string; authors: string[] }[]) || []).map((b) => (
                        <button
                          key={b.biblionumber}
                          type="button"
                          onClick={() => inspectBookSubgraph(b.biblionumber)}
                          className="block w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left hover:border-[#0f2942]"
                        >
                          <div className="font-semibold text-slate-950">{b.title}</div>
                          <div className="text-[11px] text-slate-500">
                            #{b.biblionumber} · {b.authors?.join(", ")}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4">
                    <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                      Connected Graph Edges
                    </h3>
                    <div className="max-h-80 space-y-1.5 overflow-y-auto text-xs">
                      {((graphData.edges as { sourceLabel: string; sourceName: string; relType: string; targetLabel: string; targetName: string }[]) || []).map((e, i) => (
                        <div key={i} className="rounded-lg bg-slate-50 px-3 py-1.5 text-slate-800">
                          <span className="font-semibold">{e.sourceName}</span>{" "}
                          <span className="font-mono text-[11px] text-[#0f2942]">[{e.relType}]</span>{" "}
                          <span className="font-medium">{e.targetName}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Read-Only Cypher Explorer */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <h3 className="text-sm font-bold text-slate-900">Read-Only Cypher Query Console</h3>
                <form onSubmit={runCypherConsole} className="mt-2 space-y-2">
                  <textarea
                    rows={3}
                    value={cypherInput}
                    onChange={(e) => setCypherInput(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-900 focus:border-[#0f2942] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Execute Read-Only Cypher
                  </button>
                </form>
                {cypherResult?.error && (
                  <div className="mt-3 rounded-lg bg-rose-50 p-3 text-xs text-rose-800">
                    {cypherResult.error}
                  </div>
                )}
                {cypherResult?.rows && (
                  <pre className="mt-3 max-h-64 overflow-auto rounded-xl bg-slate-900 p-3 font-mono text-[11px] text-slate-100">
                    {JSON.stringify(cypherResult.rows, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: SEARCH HISTORY */}
          {activeTab === "searches" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-serif text-xl font-bold text-slate-950">User Search History</h2>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={logsSearch}
                    onChange={(e) => setLogsSearch(e.target.value)}
                    placeholder="Filter query or matched title..."
                    className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => loadLogs("search")}
                    className="rounded-xl bg-[#0f2942] px-3.5 py-1.5 text-xs font-semibold text-white"
                  >
                    Filter
                  </button>
                </div>
              </div>

              {logsLoading ? (
                <AdminTableSkeleton rows={6} />
              ) : (
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-700">
                      <tr>
                        <th className="px-3.5 py-2.5">Query</th>
                        <th className="px-3.5 py-2.5">Intent</th>
                        <th className="px-3.5 py-2.5">Hits</th>
                        <th className="px-3.5 py-2.5">Top Book</th>
                        <th className="px-3.5 py-2.5">Engine / Vector</th>
                        <th className="px-3.5 py-2.5">Latency</th>
                        <th className="px-3.5 py-2.5">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(logsPayload?.searchLogs || []).map((row) => (
                        <tr key={String(row.id)} className="hover:bg-slate-50">
                          <td className="max-w-[200px] truncate px-3.5 py-2 font-semibold text-slate-950">
                            {String(row.query)}
                          </td>
                          <td className="px-3.5 py-2 font-mono text-[11px] text-slate-700">
                            {String(row.intent)}
                          </td>
                          <td className="px-3.5 py-2">{String(row.results_count)}</td>
                          <td className="max-w-[220px] truncate px-3.5 py-2 text-slate-700">
                            {String(row.top_title || "-")}
                          </td>
                          <td className="px-3.5 py-2 font-mono text-[11px] text-slate-600">
                            {String(row.engine_used)} · {String(row.vector_source)}
                          </td>
                          <td className="px-3.5 py-2 font-mono text-[11px]">
                            {String(row.latency_ms)}ms
                          </td>
                          <td className="whitespace-nowrap px-3.5 py-2 text-[11px] text-slate-500">
                            {String(row.created_at)}
                          </td>
                        </tr>
                      ))}
                      {(logsPayload?.searchLogs || []).length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                            No search history logged yet. Searches run on the catalog will appear here automatically.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}
            </div>
          )}

          {/* TAB 6: RATINGS & LOW-RATING FEEDBACK */}
          {activeTab === "ratings" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-serif text-xl font-bold text-slate-950">
                  Search Relevancy Ratings & Low-Score Feedback
                </h2>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={onlyLowRatings}
                      onChange={(e) => setOnlyLowRatings(e.target.checked)}
                    />
                    Low Ratings Only (&le; {overview?.config?.lowRatingThreshold ?? 3} stars)
                  </label>
                  <button
                    type="button"
                    onClick={() => loadLogs("ratings")}
                    className="rounded-xl bg-[#0f2942] px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Apply
                  </button>
                </div>
              </div>

              {logsLoading ? (
                <AdminListSkeleton count={4} />
              ) : (
              <div className="space-y-3">
                {(logsPayload?.ratings || []).map((r) => {
                  const ratingVal = Number(r.rating);
                  const isLow = ratingVal <= (overview?.config?.lowRatingThreshold ?? 3);
                  const status = String(r.status || "open");
                  return (
                    <div
                      key={String(r.id)}
                      className={`rounded-2xl border bg-white p-4 ${
                        isLow && status !== "resolved" ? "border-amber-300" : "border-slate-200"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold ${
                                isLow
                                  ? "bg-amber-50 text-amber-800"
                                  : "bg-emerald-50 text-emerald-800"
                              }`}
                            >
                              <Star className="h-3 w-3 fill-current" />
                              {ratingVal} / 5
                            </span>
                            <span className="text-sm font-bold text-slate-950">
                              Query: &ldquo;{String(r.query)}&rdquo;
                            </span>
                          </div>
                          {String(r.feedback_note || "").trim() ? (
                            <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-800">
                              Feedback: {String(r.feedback_note)}
                            </p>
                          ) : (
                            <p className="mt-1 text-xs italic text-slate-500">
                              No written comment attached ({String(r.results_count || 0)} results shown).
                            </p>
                          )}
                        </div>
                        <div className="flex flex-col items-end gap-1.5 text-xs">
                          <span className="text-[11px] text-slate-500">{String(r.created_at)}</span>
                          <button
                            type="button"
                            onClick={() => toggleRatingStatus(Number(r.id), status)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                              status === "resolved"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                            }`}
                          >
                            {status === "resolved" ? (
                              <>
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Reviewed
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                                Mark Reviewed
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {(logsPayload?.ratings || []).length === 0 && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                    No user ratings match the current filter.
                  </div>
                )}
              </div>
              )}
            </div>
          )}

          {/* TAB 7: BACKEND LOGS */}
          {activeTab === "logs" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-serif text-xl font-bold text-slate-950">
                  Backend & Search Engine Logs
                </h2>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={logLevelFilter}
                    onChange={(e) => setLogLevelFilter(e.target.value)}
                    className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <option value="all">All Levels</option>
                    <option value="info">Info</option>
                    <option value="warn">Warnings</option>
                    <option value="error">Errors</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => loadLogs("backend")}
                    className="rounded-xl bg-[#0f2942] px-3.5 py-1.5 text-xs font-semibold text-white"
                  >
                    Refresh Logs
                  </button>
                </div>
              </div>

              {logsLoading && <AdminListSkeleton count={4} />}

              {!logsLoading && (logsPayload?.pythonLogs || []).length > 0 && (
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                    Live Python Engine Stream (127.0.0.1:8001)
                  </h3>
                  <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] text-slate-100">
                    {logsPayload?.pythonLogs.map((l, idx) => (
                      <div key={idx}>
                        <span className="text-slate-400">[{String(l.timestamp)}]</span>{" "}
                        <span className="text-sky-400">{String(l.message)}</span>{" "}
                        <span className="text-slate-400">{String(l.details)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {logsLoading ? (
                <AdminTableSkeleton rows={6} />
              ) : (
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="divide-y divide-slate-100">
                  {(logsPayload?.backendLogs || []).map((l) => {
                    const lvl = String(l.level || "info");
                    return (
                      <div key={String(l.id)} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-xs">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                lvl === "error"
                                  ? "bg-rose-100 text-rose-800"
                                  : lvl === "warn"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {lvl}
                            </span>
                            <span className="font-mono text-[11px] font-semibold text-[#0f2942]">
                              {String(l.source)}
                            </span>
                            <span className="font-medium text-slate-900">{String(l.message)}</span>
                          </div>
                          {String(l.details || "") && (
                            <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                              {String(l.details)}
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400">
                          {String(l.created_at)}
                        </span>
                      </div>
                    );
                  })}
                  {(logsPayload?.backendLogs || []).length === 0 && (
                    <div className="px-4 py-8 text-center text-xs text-slate-500">
                      No backend events logged yet.
                    </div>
                  )}
                </div>
              </div>
              )}
            </div>
          )}

          {/* TAB 8: SYSTEM CONFIGURATION & ADMIN ALLOWLIST */}
          {activeTab === "config" && (
            <div className="space-y-6">
              <h2 className="font-serif text-xl font-bold text-slate-950">
                Engine Configuration & Staff Google SSO Access Control
              </h2>

              {configNotice && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
                  {configNotice}
                </div>
              )}

              {configLoading && !configDraft && <AdminOverviewSkeleton />}

              {/* Google OAuth Info & Editable Redirect URI */}
              {oauthInfo && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">
                        Google SSO OAuth Client & Callback Domain
                      </h3>
                      <p className="text-xs text-slate-600">
                        Client ID: <span className="font-mono">{oauthInfo.clientIdPreview}</span> ·
                        Only emails listed below can enter `/admin` after Google authenticates them.
                      </p>
                    </div>
                    <span
                      className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                        oauthInfo.configured
                          ? "bg-emerald-50 text-emerald-800"
                          : "bg-amber-50 text-amber-800"
                      }`}
                    >
                      {oauthInfo.configured ? "OAuth Client Ready" : "Missing Env Client"}
                    </span>
                  </div>

                  {oauthInfo.isPrivateIp && (
                    <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                      <strong>Private LAN IP Detected:</strong> Google OAuth rejects private IP addresses such as{" "}
                      <span className="font-mono">{oauthInfo.redirectUri}</span> because they are unreachable over the internet. Deploy to Vercel to get your public{" "}
                      <span className="font-mono">https://*.vercel.app</span> domain and save it below, or browse locally via{" "}
                      <span className="font-mono">http://localhost:3000</span>.
                    </div>
                  )}

                  <form onSubmit={saveRedirectUri} className="mt-3 space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Editable Authorized Google OAuth Redirect URI (saved in database)
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="url"
                        value={redirectUriDraft}
                        onChange={(e) => setRedirectUriDraft(e.target.value)}
                        placeholder="https://your-opac-app.vercel.app/api/auth/google/callback"
                        className="min-w-[260px] flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-[#0f2942] focus:border-[#0f2942] focus:bg-white focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={savingRedirectUri}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f2942] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {savingRedirectUri ? "Saving..." : "Save URI"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(redirectUriDraft || oauthInfo.redirectUri);
                          setCopiedUri(true);
                          setTimeout(() => setCopiedUri(false), 2000);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {copiedUri ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                      <span>
                        Active source: <strong className="font-mono">{oauthInfo.redirectSource || "auto"}</strong>
                      </span>
                      {oauthInfo.detectedOriginUri && (
                        <button
                          type="button"
                          onClick={() => setRedirectUriDraft(oauthInfo.detectedOriginUri || "")}
                          className="text-[#0f2942] underline"
                        >
                          Fill current browser origin ({oauthInfo.detectedOriginUri})
                        </button>
                      )}
                      {redirectUriDraft && (
                        <button
                          type="button"
                          onClick={() => setRedirectUriDraft("")}
                          className="text-slate-600 underline"
                        >
                          Clear override (use auto domain)
                        </button>
                      )}
                    </div>
                  </form>
                </div>
              )}

              {/* Server-Side Login Sessions Layer */}
              {sessionsList && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MonitorSmartphone className="h-4 w-4 text-[#0f2942]" />
                      <h3 className="text-sm font-bold text-slate-950">
                        Active & Recent Login Sessions ({sessionsList.sessions.filter((s) => s.revoked === 0).length} active)
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={revokeOtherSessions}
                      className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      Revoke All Other Sessions
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {sessionsList.sessions.map((s) => {
                      const isCurrent = s.session_id === sessionsList.currentSessionId;
                      const isRevoked = s.revoked === 1;
                      return (
                        <div
                          key={s.session_id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-950">{s.email}</span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-700">
                                {s.provider}
                              </span>
                              {isCurrent && (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                                  Current Session
                                </span>
                              )}
                              {isRevoked && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                  Revoked
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-slate-500">
                              IP: {s.ip_address} · Last active: {s.last_seen_at} · {s.user_agent}
                            </div>
                          </div>
                          {!isRevoked && !isCurrent && (
                            <button
                              type="button"
                              onClick={() => revokeSession(s.session_id)}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Runtime Search, Engine URL & Security Policy Controls (100% Admin Control) */}
              {configDraft && session.user?.role === "admin" && (
                <form
                  onSubmit={saveConfigChanges}
                  className="rounded-2xl border border-slate-200 bg-white p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">
                        100% Runtime Engine, Ranking & Security Policy Settings
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-600">
                        Full control without relying on .env files. Changes take effect immediately across Vercel & local services.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={resetAllConfigDefaults}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Reset Settings to Defaults
                    </button>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        BM25F Lexical Weight
                      </label>
                      <input
                        type="number"
                        step="0.02"
                        min="0"
                        max="10"
                        value={configDraft.bm25fWeight}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, bm25fWeight: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Vector Semantic Weight
                      </label>
                      <input
                        type="number"
                        step="0.02"
                        min="0"
                        max="10"
                        value={configDraft.vectorWeight}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, vectorWeight: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Neo4j GraphRAG Weight
                      </label>
                      <input
                        type="number"
                        step="0.02"
                        min="0"
                        max="10"
                        value={configDraft.graphWeight}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, graphWeight: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Exact Match Boost
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        max="10"
                        value={configDraft.exactWeight}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, exactWeight: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        RRF Constant (k)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="200"
                        value={configDraft.rrfK}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, rrfK: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Carousel Speed (deg/sec)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="60"
                        value={configDraft.carouselSpeed}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, carouselSpeed: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Low-Rating Feedback Prompt (&le; stars)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="4"
                        value={configDraft.lowRatingThreshold}
                        onChange={(e) =>
                          setConfigDraft({
                            ...configDraft,
                            lowRatingThreshold: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Login Max Failed Tries (before IP Ban)
                      </label>
                      <input
                        type="number"
                        min="3"
                        max="20"
                        value={configDraft.loginMaxFailures ?? 5}
                        onChange={(e) =>
                          setConfigDraft({
                            ...configDraft,
                            loginMaxFailures: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        IP Lockout Duration (Hours)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="168"
                        value={configDraft.loginLockoutHours ?? 24}
                        onChange={(e) =>
                          setConfigDraft({
                            ...configDraft,
                            loginLockoutHours: Number(e.target.value),
                          })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Python GraphRAG Engine URL Override (PYTHON_ENGINE_URL)
                      </label>
                      <input
                        type="url"
                        value={configDraft.pythonEngineUrl ?? ""}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, pythonEngineUrl: e.target.value })
                        }
                        placeholder="http://127.0.0.1:8001 or public ngrok/cloud URL"
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Embedding Model (768d)
                      </label>
                      <input
                        type="text"
                        value={configDraft.embedModel ?? "gemini-embedding-001"}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, embedModel: e.target.value })
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium">
                      <input
                        type="checkbox"
                        checked={configDraft.enablePythonEngine}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, enablePythonEngine: e.target.checked })
                        }
                      />
                      Prefer Python NumPy/GraphRAG Engine when online
                    </label>
                    <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium">
                      <input
                        type="checkbox"
                        checked={configDraft.enableNeo4jGraph}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, enableNeo4jGraph: e.target.checked })
                        }
                      />
                      Enable Neo4j Knowledge Graph traversal
                    </label>
                    <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium">
                      <input
                        type="checkbox"
                        checked={configDraft.enableCoverEnrichment}
                        onChange={(e) =>
                          setConfigDraft({
                            ...configDraft,
                            enableCoverEnrichment: e.target.checked,
                          })
                        }
                      />
                      Auto-fetch missing Google Books cover URLs
                    </label>
                    <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium">
                      <input
                        type="checkbox"
                        checked={configDraft.enableSearchLogging}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, enableSearchLogging: e.target.checked })
                        }
                      />
                      Record anonymized queries in Search History
                    </label>
                  </div>

                  <div className="mt-4 flex justify-end">
                    <button
                      type="submit"
                      className="rounded-xl bg-[#0f2942] px-5 py-2 text-xs font-semibold text-white hover:bg-[#173b5e]"
                    >
                      Save Configuration
                    </button>
                  </div>
                </form>
              )}

              {/* Universal Multi-Provider AI Studio (Any API Key / Any Provider) */}
              {configDraft && session.user?.role === "admin" && (
                <form
                  onSubmit={saveGeminiSettings}
                  className="rounded-2xl border border-slate-200 bg-white p-5"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">
                        Universal AI Provider, Any API Key & Live Model Tester
                      </h3>
                      <p className="text-xs text-slate-600">
                        Works with Google Gemini, OpenAI, Anthropic Claude, Groq, OpenRouter, DeepSeek, or custom OpenAI-compatible endpoints. Keys are AES-256-GCM encrypted in Turso.
                      </p>
                    </div>
                    <span
                      className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                        geminiStatus?.configured
                          ? geminiStatus.source === "admin"
                            ? "bg-emerald-50 text-emerald-800"
                            : "bg-sky-50 text-sky-800"
                          : "bg-rose-50 text-rose-800"
                      }`}
                    >
                      {geminiStatus?.source === "admin"
                        ? `Encrypted DB Key (${geminiStatus.maskedKey})`
                        : geminiStatus?.source === "env"
                          ? `.env Fallback (${geminiStatus.maskedKey})`
                          : "No Key Configured"}
                    </span>
                  </div>

                  {/* Quick Provider + Endpoint Presets */}
                  <div className="mb-3 flex flex-wrap gap-1.5">
                    {[
                      { label: "Google Gemini", provider: "gemini" as const, baseUrl: "", model: "gemini-2.5-flash" },
                      { label: "OpenAI", provider: "openai" as const, baseUrl: "", model: "gpt-4o-mini" },
                      { label: "Anthropic Claude", provider: "anthropic" as const, baseUrl: "", model: "claude-3-5-haiku-latest" },
                      { label: "Groq", provider: "openai_compatible" as const, baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
                      { label: "OpenRouter", provider: "openai_compatible" as const, baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
                      { label: "DeepSeek", provider: "openai_compatible" as const, baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
                      { label: "Local Ollama", provider: "openai_compatible" as const, baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2" },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setConfigDraft({
                            ...configDraft,
                            llmProvider: preset.provider,
                            llmBaseUrl: preset.baseUrl,
                            geminiModel: preset.model,
                          })
                        }
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                          configDraft.llmProvider === preset.provider &&
                          (configDraft.llmBaseUrl || "") === preset.baseUrl
                            ? "border-[#0f2942] bg-[#0f2942] text-white"
                            : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Active AI Provider Protocol
                      </label>
                      <select
                        value={configDraft.llmProvider || "gemini"}
                        onChange={(e) =>
                          setConfigDraft({
                            ...configDraft,
                            llmProvider: e.target.value as LlmProvider,
                          })
                        }
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-[#0f2942] focus:border-[#0f2942] focus:bg-white focus:outline-none"
                      >
                        <option value="gemini">Google Gemini (generativelanguage.googleapis.com)</option>
                        <option value="openai">OpenAI (api.openai.com)</option>
                        <option value="anthropic">Anthropic Claude (api.anthropic.com)</option>
                        <option value="openai_compatible">OpenAI-Compatible (Groq / OpenRouter / Custom Base URL)</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Active Chat Model Name
                      </label>
                      <input
                        type="text"
                        value={configDraft.geminiModel}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, geminiModel: e.target.value })
                        }
                        placeholder="gemini-2.5-flash / gpt-4o-mini / claude-3-5-haiku-latest"
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-[#0f2942] focus:border-[#0f2942] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Active API Key (Any Key Format - Write-Only Encrypted Storage)
                      </label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={geminiKeyDraft}
                        onChange={(e) => setGeminiKeyDraft(e.target.value)}
                        placeholder={
                          geminiStatus?.configured
                            ? `Active (${geminiStatus.maskedKey}) - paste any new API key to replace`
                            : "Paste AIza..., sk-..., sk-ant-..., gsk_..., or custom key"
                        }
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-[#0f2942] focus:border-[#0f2942] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Custom API Base URL (Required for OpenRouter / Groq / Ollama)
                      </label>
                      <input
                        type="url"
                        value={configDraft.llmBaseUrl ?? ""}
                        onChange={(e) =>
                          setConfigDraft({ ...configDraft, llmBaseUrl: e.target.value })
                        }
                        placeholder="Optional: https://api.groq.com/openai/v1"
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-[#0f2942] focus:border-[#0f2942] focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>

                  {geminiTestResult && (
                    <div
                      className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs ${
                        geminiTestResult.ok
                          ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                          : "border-rose-200 bg-rose-50 text-rose-950"
                      }`}
                    >
                      {geminiTestResult.ok ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">
                            Model Probe Passed ({geminiTestResult.provider || configDraft.llmProvider}):{" "}
                            <span className="font-mono">{geminiTestResult.modelUsed}</span> replied &quot;
                            {geminiTestResult.replyPreview}&quot;
                          </span>
                          <span className="font-mono text-[11px] font-bold">
                            {geminiTestResult.latencyMs}ms · source: {geminiTestResult.source}
                          </span>
                        </div>
                      ) : (
                        <div>
                          <span className="font-semibold">
                            Model Probe Failed ({geminiTestResult.provider || configDraft.llmProvider} /{" "}
                            {geminiTestResult.modelUsed}):
                          </span>{" "}
                          {geminiTestResult.error}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      {geminiStatus?.source === "admin" && (
                        <button
                          type="button"
                          disabled={geminiSaving}
                          onClick={clearSavedGeminiKey}
                          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          Clear Saved Primary Key
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={geminiTesting}
                        onClick={handleTestGeminiConnection}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-[#0f2942]" />
                        {geminiTesting ? "Testing Model..." : "Test Model Connection"}
                      </button>
                      <button
                        type="submit"
                        disabled={geminiSaving}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {geminiSaving ? "Encrypting & Saving..." : "Save Provider, Model & Key"}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {/* Encrypted Any-API-Key & Secrets Vault (Admin Only) */}
              {session.user?.role === "admin" && (
                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">
                        Encrypted API Keys & Environment Secrets Vault
                      </h3>
                      <p className="text-xs text-slate-600">
                        Add or rotate any key (Gemini, OpenAI, Anthropic, Groq, OpenRouter, Google Books, or custom keys) without editing .env files. Raw values are never sent back to the browser.
                      </p>
                    </div>
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
                      AES-256-GCM Encrypted
                    </span>
                  </div>

                  <form
                    onSubmit={handleSaveVaultSecret}
                    className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-5"
                  >
                    <input
                      type="text"
                      required
                      value={vaultKeyName}
                      onChange={(e) => setVaultKeyName(e.target.value)}
                      placeholder="KEY_NAME (e.g. OPENAI_API_KEY)"
                      className="rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs uppercase sm:col-span-2"
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      required
                      value={vaultKeyValue}
                      onChange={(e) => setVaultKeyValue(e.target.value)}
                      placeholder="Paste any API key or token value"
                      className="rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs sm:col-span-2"
                    />
                    <button
                      type="submit"
                      disabled={vaultBusy}
                      className="rounded-xl bg-[#0f2942] px-3 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                    >
                      {vaultBusy ? "Encrypting..." : "Store Key"}
                    </button>
                  </form>

                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {vaultSecrets.map((s) => (
                      <div
                        key={s.name}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                      >
                        <div>
                          <span className="font-mono font-bold text-slate-950">{s.name}</span>
                          {s.source === "admin" ? (
                            <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                              DB Vault ({s.maskedValue})
                            </span>
                          ) : s.source === "env" ? (
                            <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                              .env ({s.maskedValue})
                            </span>
                          ) : (
                            <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                              Not Set
                            </span>
                          )}
                          {s.updatedBy && (
                            <span className="ml-2 text-[11px] text-slate-500">
                              Updated by {s.updatedBy}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setVaultKeyName(s.name)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          {s.source === "admin" && (
                            <button
                              type="button"
                              disabled={vaultBusy}
                              onClick={() => handleDeleteVaultSecret(s.name)}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                            >
                              Delete DB Key
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Account Passwords & Master Passkey (Self-Service for ALL Users + Admin Override) */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="mb-3 flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[#0f2942]" />
                  <div>
                    <h3 className="text-sm font-bold text-slate-950">
                      Password & Passkey Management
                    </h3>
                    <p className="text-xs text-slate-600">
                      Update your personal account password ({session.user?.email}). Administrators can also rotate the Global Master Passkey and set passwords for any user below.
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={handleChangeOwnPassword}
                  className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3"
                >
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Current Password / Passkey
                    </label>
                    <input
                      type="password"
                      required
                      value={ownCurrentPwd}
                      onChange={(e) => setOwnCurrentPwd(e.target.value)}
                      placeholder="Current password"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      New Personal Password (min 8 chars)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={ownNewPwd}
                      onChange={(e) => setOwnNewPwd(e.target.value)}
                      placeholder="New password"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="flex flex-col justify-end gap-2">
                    <label className="flex items-center gap-2 text-[11px] font-medium text-slate-700">
                      <input
                        type="checkbox"
                        checked={ownRevokeOthers}
                        onChange={(e) => setOwnRevokeOthers(e.target.checked)}
                      />
                      Sign out my other sessions
                    </label>
                    <button
                      type="submit"
                      disabled={ownPwdBusy}
                      className="rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                    >
                      {ownPwdBusy ? "Updating..." : "Change My Password"}
                    </button>
                  </div>
                </form>

                {session.user?.role === "admin" && (
                  <form
                    onSubmit={handleSaveMasterPasskey}
                    className="mt-4 flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 p-4"
                  >
                    <div className="min-w-[240px] flex-1">
                      <div className="mb-1 flex items-center gap-2">
                        <label className="text-xs font-semibold text-slate-800">
                          Global Shared Master Passkey (for users without a custom password)
                        </label>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                          {masterPasskeyStatus?.source === "admin"
                            ? "DB Scrypt Override Active"
                            : masterPasskeyStatus?.source === "env"
                              ? ".env ADMIN_PASSCODE Active"
                              : "Not Set"}
                        </span>
                      </div>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={masterPasskeyDraft}
                        onChange={(e) => setMasterPasskeyDraft(e.target.value)}
                        placeholder="Enter new shared Master Passkey (min 8 chars)"
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      {masterPasskeyStatus?.source === "admin" && (
                        <button
                          type="button"
                          disabled={masterPasskeyBusy}
                          onClick={handleClearMasterPasskey}
                          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          Revert to .env
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={masterPasskeyBusy}
                        className="rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                      >
                        {masterPasskeyBusy ? "Saving..." : "Set Master Passkey"}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Authorized Gmail / Staff Allowlist (Admin Only) */}
              {session.user?.role === "admin" && (
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="mb-3 flex items-center gap-2">
                  <Users className="h-4 w-4 text-[#0f2942]" />
                  <h3 className="text-sm font-bold text-slate-950">
                    Authorized Admin & Staff Users (Google SSO + Password Management)
                  </h3>
                </div>

                <form
                  onSubmit={addAllowlistMember}
                  className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-5"
                >
                  <input
                    type="email"
                    required
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(e.target.value)}
                    placeholder="librarian@gmail.com"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:col-span-2"
                  />
                  <input
                    type="text"
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    placeholder="Staff Name"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={newAdminPassword}
                    onChange={(e) => setNewAdminPassword(e.target.value)}
                    placeholder="Initial password (opt.)"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                  <div className="flex gap-2">
                    <select
                      value={newAdminRole}
                      onChange={(e) => setNewAdminRole(e.target.value as "admin" | "staff")}
                      className="rounded-xl border border-slate-300 px-2 py-2 text-xs font-semibold"
                    >
                      <option value="staff">Staff</option>
                      <option value="admin">Admin</option>
                    </select>
                    <button
                      type="submit"
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#0f2942] px-3 py-2 text-xs font-semibold text-white"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      Add
                    </button>
                  </div>
                </form>

                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {allowlist.map((u) => (
                    <div key={u.id} className="px-3.5 py-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-slate-950">
                            {u.email}{" "}
                            <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                              {u.role}
                            </span>
                            {u.hasCustomPassword ? (
                              <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                                Custom Password
                              </span>
                            ) : (
                              <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                                Uses Master Passkey
                              </span>
                            )}
                            {u.active === 0 && (
                              <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                Disabled
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {u.name || "Unnamed"} · Added by {u.added_by}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (userPwdEditingId === u.id) {
                                setUserPwdEditingId(null);
                                setUserPwdDraft("");
                              } else {
                                setUserPwdEditingId(u.id);
                                setUserPwdDraft("");
                              }
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                          >
                            {userPwdEditingId === u.id ? "Cancel" : "Set Password"}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleMemberActive(u.id, u.active === 1)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            {u.active === 1 ? "Disable" : "Enable"}
                          </button>
                          {u.email !== session.user?.email && (
                            <button
                              type="button"
                              onClick={() => removeMember(u.id)}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>

                      {userPwdEditingId === u.id && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={userPwdDraft}
                            onChange={(e) => setUserPwdDraft(e.target.value)}
                            placeholder={`New password for ${u.email} (min 8 chars)`}
                            className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            disabled={userPwdBusy || userPwdDraft.trim().length < 8}
                            onClick={() => handleSetUserPassword(u.id, false)}
                            className="rounded-lg bg-[#0f2942] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                          >
                            {userPwdBusy ? "Saving..." : "Save Password"}
                          </button>
                          {u.hasCustomPassword && (
                            <button
                              type="button"
                              disabled={userPwdBusy}
                              onClick={() => handleSetUserPassword(u.id, true)}
                              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                            >
                              Reset to Master Passkey
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
              )}

              {/* Brute-Force IP Lockouts & Manual Unblock (Admin Only) */}
              {session.user?.role === "admin" && (
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-[#0f2942]" />
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">
                        Login IP Lockouts & Manual Unblock ({configDraft?.loginMaxFailures ?? 5} Strikes = {configDraft?.loginLockoutHours ?? 24}h Block)
                      </h3>
                      <p className="text-xs text-slate-600">
                        Your current IP: <span className="font-mono font-semibold">{currentClientIp || "local"}</span>. Blocked IPs cannot log into any account until unblocked below or the timer expires.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">
                      {ipLockouts.filter((r) => r.isCurrentlyBlocked).length} active bans
                    </span>
                    {ipLockouts.length > 0 && (
                      <button
                        type="button"
                        onClick={handleUnblockAllIps}
                        className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                      >
                        Unblock All
                      </button>
                    )}
                  </div>
                </div>

                {/* Manual Unblock Any IP */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!manualUnblockIp.trim()) return;
                    void handleUnblockIp(manualUnblockIp.trim());
                    setManualUnblockIp("");
                  }}
                  className="mb-3 flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    value={manualUnblockIp}
                    onChange={(e) => setManualUnblockIp(e.target.value)}
                    placeholder="Enter any IPv4 / IPv6 address to unblock (e.g. 203.0.113.42)"
                    className="min-w-[240px] flex-1 rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                  <button
                    type="submit"
                    disabled={!manualUnblockIp.trim() || Boolean(unblockingIp)}
                    className="rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                  >
                    Unblock Any IP
                  </button>
                </form>

                {ipLockouts.length === 0 ? (
                  <p className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600">
                    No failed login watch entries or blocked IP addresses right now.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {ipLockouts.map((row) => {
                      const hrsLeft = row.isCurrentlyBlocked
                        ? Math.max(
                            1,
                            Math.ceil((row.blockedUntil - Math.floor(Date.now() / 1000)) / 3600)
                          )
                        : 0;
                      return (
                        <div
                          key={row.ip}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                        >
                          <div>
                            <div className="font-mono font-semibold text-slate-950">
                              {row.ip}{" "}
                              {row.isCurrentlyBlocked ? (
                                <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 font-sans text-[10px] font-bold text-rose-800">
                                  BLOCKED (~{hrsLeft}h left)
                                </span>
                              ) : (
                                <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-bold text-amber-800">
                                  {row.failedAttempts}/{configDraft?.loginMaxFailures ?? 5} failures
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {row.lastReason || "Failed login"}
                              {row.lastEmail ? ` · Last email: ${row.lastEmail}` : ""}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={unblockingIp === row.ip}
                            onClick={() => handleUnblockIp(row.ip)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {unblockingIp === row.ip
                              ? "Clearing..."
                              : row.isCurrentlyBlocked
                                ? "Unblock IP"
                                : "Clear Counter"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
