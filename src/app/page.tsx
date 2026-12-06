"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUp,
  BarChart3,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Home,
  Search,
  SlidersHorizontal,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { BookCard } from "@/components/BookCard";
import { BookDetailModal } from "@/components/BookDetailModal";
import { BookFlipShowcase } from "@/components/BookFlipShowcase";
import { LibraryLogo } from "@/components/LibraryLogo";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { ScopusSidebar } from "@/components/ScopusSidebar";
import {
  BookCardSkeleton,
  FeaturedShowcaseSkeleton,
  SidebarSkeleton,
} from "@/components/Skeletons";
import CountUp from "@/components/reactbits/CountUp";
import Dock, { type DockItemData } from "@/components/reactbits/Dock";
import FadeContent from "@/components/reactbits/FadeContent";
import JellyRadio from "@/components/reactbits/JellyRadio";
import LatticeLoader from "@/components/reactbits/LatticeLoader";
import PeekRating from "@/components/reactbits/PeekRating";
import type {
  AccessPointField,
  BookRecord,
  ChatResponse,
  SearchFilters,
  SortOption,
} from "@/lib/types";

const CAROUSEL_CACHE_KEY = "scholarsearch_carousel_books_v1";
const CAROUSEL_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

interface SavedBookItem {
  biblionumber: number;
  title: string;
  author: string;
  call_numbers: string;
}

const EXAMPLE_QUERIES = [
  "I want books on python",
  "cs btech",
  "Suggest any books related to computer science for BTech student",
  "How many books are there of author Kip S Thorne?",
  "How many publications of Shiban Kishen Koul in Springer?",
  "I want boks on pyhton",
  "9783030754389",
];

const ACCESS_FIELDS: { value: AccessPointField; label: string }[] = [
  { value: "all", label: "All Fields" },
  { value: "title", label: "Title" },
  { value: "author", label: "Author" },
  { value: "subject", label: "Subject" },
  { value: "isbn", label: "ISBN / Barcode" },
  { value: "call_number", label: "Call Number" },
  { value: "publisher", label: "Publisher / Series" },
  { value: "branch", label: "Branch / Shelf" },
];

const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: "relevance", label: "Overall Match" },
  { value: "title_match", label: "Title Match" },
  { value: "year_desc", label: "Newest" },
  { value: "popular", label: "Most Borrowed" },
  { value: "available", label: "Available" },
];

const DEFAULT_FILTERS: SearchFilters = {
  field: "all",
  author: "ALL",
  branch: "ALL",
  collection: "ALL",
  subject: "ALL",
  publisher: "ALL",
  availableOnly: false,
  sortBy: "relevance",
};

export default function HomePage() {
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [filters, setFilters] = useState<SearchFilters>(DEFAULT_FILTERS);

  const [loading, setLoading] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChatResponse | null>(null);

  const [summaryText, setSummaryText] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(true);

  // Overall search relevancy rating state (for the whole search result set)
  const [overallRating, setOverallRating] = useState(0);
  const [overallRatingId, setOverallRatingId] = useState<number | null>(null);
  const [overallSaving, setOverallSaving] = useState(false);
  const [overallStats, setOverallStats] = useState<{ avg: number; count: number } | null>(null);
  const [lowRatingFeedback, setLowRatingFeedback] = useState("");
  const [showFeedbackPrompt, setShowFeedbackPrompt] = useState(false);
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState(false);
  const [carouselSpeed, setCarouselSpeed] = useState(4);
  const [lowRatingThreshold, setLowRatingThreshold] = useState(3);
  const [catalogCounts, setCatalogCounts] = useState<{
    totalBooks: number;
    termVectors: number;
    graphNodes: number;
  } | null>(null);

  const [carouselBooks, setCarouselBooks] = useState<BookRecord[]>([]);
  const [featuredLoading, setFeaturedLoading] = useState(true);
  const [selectedBiblio, setSelectedBiblio] = useState<number | null>(null);

  const [activeDrawer, setActiveDrawer] = useState<"saved" | "history" | null>(null);
  const [savedBooks, setSavedBooks] = useState<SavedBookItem[]>([]);
  const [recentQueries, setRecentQueries] = useState<string[]>([]);

  useEffect(() => {
    // 1. Load book covers from browser localStorage cache immediately
    let loadedFromCache = false;
    try {
      const raw = localStorage.getItem(CAROUSEL_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { books: BookRecord[]; cachedAt: number };
        if (
          Array.isArray(parsed.books) &&
          parsed.books.length > 0 &&
          Date.now() - parsed.cachedAt < CAROUSEL_CACHE_TTL_MS
        ) {
          setCarouselBooks(parsed.books);
          setFeaturedLoading(false);
          loadedFromCache = true;
        }
      }
    } catch {
      // ignore storage errors
    }

    // 2. Fetch fresh book covers only if cache missed or expired
    if (!loadedFromCache) {
      fetch("/api/catalog/featured")
        .then((r) => r.json())
        .then((d: { books?: BookRecord[] }) => {
          const books = Array.isArray(d.books) ? d.books : [];
          setCarouselBooks(books);
          try {
            localStorage.setItem(
              CAROUSEL_CACHE_KEY,
              JSON.stringify({ books, cachedAt: Date.now() })
            );
            // Preload cover images into browser HTTP cache
            books.forEach((b) => {
              if (b.cover_url) {
                const img = new window.Image();
                img.src = b.cover_url;
              }
            });
          } catch {
            // ignore storage errors
          }
        })
        .catch(() => {})
        .finally(() => setFeaturedLoading(false));
    }

    try {
      setSavedBooks(JSON.parse(localStorage.getItem("saved_books") || "[]"));
      setRecentQueries(JSON.parse(localStorage.getItem("recent_queries") || "[]"));
    } catch {
      // ignore storage errors
    }

    fetch("/api/catalog/public-config")
      .then((r) => r.json())
      .then(
        (cfg: {
          carouselSpeed?: number;
          lowRatingThreshold?: number;
          stats?: { totalBooks: number; termVectors: number; graphNodes: number };
        }) => {
          if (typeof cfg.carouselSpeed === "number") setCarouselSpeed(cfg.carouselSpeed);
          if (typeof cfg.lowRatingThreshold === "number")
            setLowRatingThreshold(cfg.lowRatingThreshold);
          if (cfg.stats) setCatalogCounts(cfg.stats);
        }
      )
      .catch(() => {});

    const sp = new URLSearchParams(window.location.search);
    const initialQ = sp.get("q");
    if (initialQ) {
      setQuery(initialQ);
      executeSearch(initialQ);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pushRecentQuery(q: string) {
    try {
      const next = [q, ...recentQueries.filter((item) => item !== q)].slice(0, 12);
      setRecentQueries(next);
      localStorage.setItem("recent_queries", JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  async function executeSearch(customQuery?: string, nextFilters?: SearchFilters) {
    const q = (customQuery ?? query).trim();
    if (!q) return;
    const appliedFilters = nextFilters ?? filters;
    if (customQuery !== undefined) setQuery(customQuery);
    setActiveQuery(q);
    pushRecentQuery(q);
    setLoading(true);
    setError(null);
    setSummaryText(null);
    setOverallRating(0);
    setOverallRatingId(null);
    setOverallStats(null);
    setLowRatingFeedback("");
    setShowFeedbackPrompt(false);
    setFeedbackSent(false);
    setActiveDrawer(null);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: q,
          filters: appliedFilters,
          strategy: "hybrid",
          includeAnswer: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Search failed");
      setResult(data as ChatResponse);

      fetch(`/api/ratings?query=${encodeURIComponent(q)}`)
        .then((r) => r.json())
        .then((rd) => {
          if (rd.ratingCount > 0) {
            setOverallStats({ avg: rd.avgRating, count: rd.ratingCount });
          }
        })
        .catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setLoading(false);
    }
  }

  async function submitOverallSearchRating(val: number) {
    setOverallRating(val);
    setFeedbackSent(false);
    if (val === 0 || !activeQuery) return;
    setShowFeedbackPrompt(val <= lowRatingThreshold);
    setOverallSaving(true);
    try {
      const res = await fetch("/api/ratings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: activeQuery,
          biblionumber: 0,
          rating: val,
          resultsCount: result?.books.length ?? 0,
          feedbackNote: "",
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setOverallRatingId(Number(data.ratingId ?? 0) || null);
        setOverallStats({ avg: data.avgRating, count: data.ratingCount });
      }
    } finally {
      setOverallSaving(false);
    }
  }

  async function submitLowRatingFeedback(e: React.FormEvent) {
    e.preventDefault();
    const note = lowRatingFeedback.trim();
    if (!note || feedbackSubmitting) return;
    setFeedbackSubmitting(true);
    try {
      if (overallRatingId) {
        await fetch("/api/ratings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ratingId: overallRatingId, feedbackNote: note }),
        });
      } else {
        await fetch("/api/ratings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: activeQuery,
            biblionumber: 0,
            rating: overallRating || 2,
            resultsCount: result?.books.length ?? 0,
            feedbackNote: note,
          }),
        });
      }
      setFeedbackSent(true);
      setShowFeedbackPrompt(false);
    } finally {
      setFeedbackSubmitting(false);
    }
  }

  async function handleEnhanceInSearchBar() {
    const q = query.trim();
    if (!q || enhancing) return;
    setEnhancing(true);
    setError(null);
    try {
      const res = await fetch("/api/enhance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not enhance query");
      const improved = (data.enhancedQuery as string) || q;
      setQuery(improved);
      await executeSearch(improved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Query enhancement failed");
    } finally {
      setEnhancing(false);
    }
  }

  async function generateReadingSummary() {
    if (!result) return;
    setSummaryLoading(true);
    setSummaryExpanded(true);
    try {
      const res = await fetch("/api/summarize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: result.query,
          plan: result.plan,
          books: result.books,
          aggregation: result.aggregation,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Summary generation failed");
      setSummaryText(data.answer as string);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate reading summary");
    } finally {
      setSummaryLoading(false);
    }
  }

  function handleFilterChange(nextFilters: SearchFilters) {
    setFilters(nextFilters);
    if (activeQuery) {
      executeSearch(activeQuery, nextFilters);
    }
  }

  function handleResetFilters() {
    const reset: SearchFilters = { ...DEFAULT_FILTERS, sortBy: filters.sortBy };
    setFilters(reset);
    if (activeQuery) {
      executeSearch(activeQuery, reset);
    }
  }

  function goHome() {
    setResult(null);
    setSummaryText(null);
    setQuery("");
    setActiveQuery("");
    setFilters(DEFAULT_FILTERS);
    setActiveDrawer(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const hasSearched = result !== null || loading;

  const activeFilterChips: { label: string; clear: () => void }[] = [];
  if (filters.availableOnly) {
    activeFilterChips.push({
      label: "Available only",
      clear: () => handleFilterChange({ ...filters, availableOnly: false }),
    });
  }
  if (filters.author && filters.author !== "ALL") {
    activeFilterChips.push({
      label: `Author: ${filters.author}`,
      clear: () => handleFilterChange({ ...filters, author: "ALL" }),
    });
  }
  if (filters.branch && filters.branch !== "ALL") {
    activeFilterChips.push({
      label: `Branch: ${filters.branch}`,
      clear: () => handleFilterChange({ ...filters, branch: "ALL" }),
    });
  }
  if (filters.collection && filters.collection !== "ALL") {
    activeFilterChips.push({
      label: `Collection: ${filters.collection}`,
      clear: () => handleFilterChange({ ...filters, collection: "ALL" }),
    });
  }
  if (filters.subject && filters.subject !== "ALL") {
    activeFilterChips.push({
      label: `Subject: ${filters.subject}`,
      clear: () => handleFilterChange({ ...filters, subject: "ALL" }),
    });
  }
  if (filters.publisher && filters.publisher !== "ALL") {
    activeFilterChips.push({
      label: `Publisher: ${filters.publisher}`,
      clear: () => handleFilterChange({ ...filters, publisher: "ALL" }),
    });
  }
  if (filters.yearFrom || filters.yearTo) {
    activeFilterChips.push({
      label: `Year: ${filters.yearFrom ?? "*"} to ${filters.yearTo ?? "*"}`,
      clear: () =>
        handleFilterChange({ ...filters, yearFrom: undefined, yearTo: undefined }),
    });
  }

  const dockItems: DockItemData[] = [
    {
      icon: <Home className="h-5 w-5" />,
      label: "Catalog Home",
      active: !hasSearched && activeDrawer === null,
      onClick: goHome,
    },
    {
      icon: <Bookmark className="h-5 w-5" />,
      label: "Saved Books",
      active: activeDrawer === "saved",
      badge: savedBooks.length > 0 ? savedBooks.length : undefined,
      onClick: () => {
        try {
          setSavedBooks(JSON.parse(localStorage.getItem("saved_books") || "[]"));
        } catch {}
        setActiveDrawer((d) => (d === "saved" ? null : "saved"));
      },
    },
    {
      icon: <Clock className="h-5 w-5" />,
      label: "Search History",
      active: activeDrawer === "history",
      badge: recentQueries.length > 0 ? recentQueries.length : undefined,
      onClick: () => setActiveDrawer((d) => (d === "history" ? null : "history")),
    },
    {
      icon: <ArrowUp className="h-5 w-5" />,
      label: "Back to Top",
      onClick: () => window.scrollTo({ top: 0, behavior: "smooth" }),
    },
  ];

  return (
    <div className="relative min-h-screen pb-24 text-slate-950">
      {/* Lightweight Zero-Lag Ambient Light Background */}
      <div
        className="pointer-events-none fixed inset-0 -z-10"
        style={{
          backgroundColor: "#f8fafc",
          backgroundImage:
            "radial-gradient(circle at 15% 12%, rgba(186, 230, 253, 0.45), transparent 42%), radial-gradient(circle at 85% 18%, rgba(204, 251, 241, 0.45), transparent 44%), radial-gradient(circle at 50% 88%, rgba(226, 232, 240, 0.55), transparent 48%)",
        }}
      />

      {/* High-Contrast Frosted Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={goHome}
            className="flex items-center gap-2.5 text-left transition hover:opacity-85"
          >
            <LibraryLogo size={36} />
            <div>
              <span className="font-serif text-lg font-bold tracking-tight text-slate-950">
                ScholarSearch
              </span>
              <span className="hidden text-xs font-medium text-slate-600 sm:block">
                University Library Catalog
              </span>
            </div>
          </button>

          {/* Main Search Bar in Header once searched (includes Enhance button) */}
          {hasSearched && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                executeSearch();
              }}
              className="order-3 flex w-full gap-1.5 lg:order-2 lg:max-w-2xl lg:flex-1"
            >
              <select
                value={filters.field ?? "all"}
                onChange={(e) =>
                  handleFilterChange({
                    ...filters,
                    field: e.target.value as AccessPointField,
                  })
                }
                className="hidden rounded-xl border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-800 focus:border-[#0f2942] focus:outline-none sm:block"
              >
                {ACCESS_FIELDS.map((af) => (
                  <option key={af.value} value={af.value}>
                    {af.label}
                  </option>
                ))}
              </select>
              <div className="relative flex flex-1 items-center">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by title, author, subject, ISBN, call number, or topic..."
                  className="w-full rounded-xl border border-slate-300 bg-white py-2 pr-24 pl-3.5 text-sm text-slate-950 placeholder:text-slate-500 focus:border-[#0f2942] focus:ring-2 focus:ring-[#0f2942]/15 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleEnhanceInSearchBar}
                  disabled={enhancing || loading || !query.trim()}
                  title="Refine vague or abbreviated query"
                  className="absolute right-1.5 inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-800 transition hover:bg-slate-200 disabled:opacity-40"
                >
                  <Wand2 className={`h-3 w-3 text-[#0f2942] ${enhancing ? "animate-spin" : ""}`} />
                  Enhance
                </button>
              </div>
              <button
                type="submit"
                disabled={loading || !query.trim()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#0f2942] px-4 py-2 text-sm font-semibold text-white shadow-xs transition hover:bg-[#173b5e] active:scale-[0.98] disabled:opacity-50"
              >
                <Search className="h-4 w-4" />
                Search
              </button>
            </form>
          )}

          <div className="order-2 flex items-center gap-2 text-xs lg:order-3">
            <Link
              href="/admin"
              tabIndex={-1}
              aria-hidden="true"
              className="rounded-lg p-1.5 text-slate-500 opacity-25 transition hover:bg-slate-100 hover:opacity-70 focus:outline-none"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* Home Screen */}
      {!hasSearched && (
        <main className="mx-auto max-w-6xl px-4 pt-10 pb-10 sm:px-6 sm:pt-14">
          <div className="mx-auto max-w-3xl text-center">
            <div className="mb-3 flex justify-center">
              <LibraryLogo size={48} />
            </div>
            <h1 className="font-serif text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
              University Library Catalog
            </h1>
            <p className="mx-auto mt-2.5 max-w-2xl text-sm font-normal leading-relaxed text-slate-700 sm:text-[15px]">
              Search cataloged volumes by title, author, subject, ISBN, call number, or summary.
            </p>
          </div>

          {/* Crisp High-Contrast Glass Search Bar */}
          <div className="mx-auto mt-7 max-w-4xl">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                executeSearch();
              }}
              className="glass-panel flex w-full flex-col gap-2 rounded-2xl p-2 sm:flex-row sm:items-center"
            >
              <select
                value={filters.field ?? "all"}
                onChange={(e) =>
                  setFilters((f) => ({ ...f, field: e.target.value as AccessPointField }))
                }
                className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-800 focus:border-[#0f2942] focus:outline-none sm:w-40"
              >
                {ACCESS_FIELDS.map((af) => (
                  <option key={af.value} value={af.value}>
                    {af.label}
                  </option>
                ))}
              </select>
              <div className="relative flex flex-1 items-center rounded-xl border border-slate-200 bg-white px-2">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder='Enter title, author, subject, ISBN, or topic (e.g., "books on python", "cs btech")'
                  className="w-full bg-transparent py-2.5 pr-32 pl-2 text-sm text-slate-950 placeholder:text-slate-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleEnhanceInSearchBar}
                  disabled={enhancing || !query.trim()}
                  title="Expand abbreviations and clarify vague queries"
                  className="absolute right-1.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-800 transition hover:bg-slate-200 active:scale-[0.98] disabled:opacity-40"
                >
                  <Wand2 className={`h-3.5 w-3.5 text-[#0f2942] ${enhancing ? "animate-spin" : ""}`} />
                  Enhance Query
                </button>
              </div>
              <button
                type="submit"
                disabled={!query.trim()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0f2942] px-6 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#173b5e] active:scale-[0.98] disabled:opacity-50"
              >
                <Search className="h-4 w-4" />
                Search
              </button>
            </form>
          </div>

          {/* Sample Queries */}
          <div className="mx-auto mt-5 max-w-4xl">
            <p className="mb-2 text-center text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Sample Queries
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {EXAMPLE_QUERIES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => executeSearch(ex)}
                  className="glass-card rounded-lg px-3 py-1.5 text-xs font-medium text-slate-800 transition hover:border-slate-400 hover:bg-white hover:text-[#0f2942]"
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>

          {/* Infinite Looped React Bits Circular Carousel (Cached in Browser localStorage) */}
          {featuredLoading ? (
            <FeaturedShowcaseSkeleton />
          ) : (
            carouselBooks.length > 0 && (
              <BookFlipShowcase books={carouselBooks} speed={carouselSpeed} />
            )
          )}

          {/* Animated React Bits CountUp Catalog Scope Indicator */}
          {catalogCounts && catalogCounts.totalBooks > 0 && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs font-medium text-slate-600">
              <span>
                <strong className="font-serif text-sm font-bold text-slate-950">
                  <CountUp to={catalogCounts.totalBooks} duration={1.1} />
                </strong>{" "}
                Cataloged Volumes
              </span>
              <span className="text-slate-300">|</span>
              <span>
                <strong className="font-serif text-sm font-bold text-slate-950">
                  <CountUp to={catalogCounts.graphNodes} duration={1.3} />
                </strong>{" "}
                Knowledge Graph Nodes
              </span>
              <span className="text-slate-300">|</span>
              <span>
                <strong className="font-serif text-sm font-bold text-slate-950">
                  <CountUp to={catalogCounts.termVectors} duration={1.4} />
                </strong>{" "}
                Semantic Term Vectors
              </span>
            </div>
          )}
        </main>
      )}

      {/* Scopus-Style 2-Column Glass Results View */}
      {hasSearched && (
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
          {error && (
            <div className="mb-4 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm font-medium text-rose-900">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[285px_1fr]">
            {/* Left Refine Sidebar */}
            <div className="lg:sticky lg:top-20 lg:self-start">
              {loading && !result ? (
                <SidebarSkeleton />
              ) : result ? (
                <ScopusSidebar
                  facets={result.facets}
                  filters={filters}
                  onChangeFilters={handleFilterChange}
                  onReset={handleResetFilters}
                />
              ) : (
                <SidebarSkeleton />
              )}
            </div>

            {/* Right Main Consolidated Results */}
            <div className="min-w-0 space-y-4">
              {result?.didYouMean && !loading && (
                <FadeContent trigger="mount" effect="fade" duration={0.22}>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
                    <div>
                      <span className="font-medium text-amber-900">Did you mean: </span>
                      <button
                        type="button"
                        onClick={() => executeSearch(result.didYouMean!)}
                        className="font-bold text-[#0f2942] underline decoration-sky-500 underline-offset-2 hover:text-sky-900"
                      >
                        {result.didYouMean}
                      </button>
                      <span className="ml-2 text-xs text-amber-900">
                        (Showing matches for corrected spelling)
                      </span>
                    </div>
                  </div>
                </FadeContent>
              )}

              {result?.aggregation && !loading && (
                <FadeContent trigger="mount" effect="fade" duration={0.25}>
                  <div className="glass-panel rounded-2xl border-sky-300 bg-sky-50/90 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold text-slate-950">
                        <BarChart3 className="h-4 w-4 text-[#0f2942]" />
                        <span>Catalog Count Summary</span>
                      </div>
                      <span className="rounded-lg border border-sky-300 bg-white px-3 py-1 text-xs font-bold text-[#0f2942]">
                        {result.aggregation.totalBooks} books |{" "}
                        {result.aggregation.availableCopies}/{result.aggregation.totalCopies} copies
                        available
                      </span>
                    </div>

                    {result.aggregation.publisherBreakdown.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {result.aggregation.publisherBreakdown.map((pb) => (
                          <span
                            key={pb.publisher}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                          >
                            {pb.publisher}: <strong>{pb.count}</strong>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </FadeContent>
              )}

              {/* On-Demand Reading Summary Bar */}
              {result && !loading && !summaryText && (
                <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
                  <div className="flex items-center gap-2.5 text-xs font-medium text-slate-800">
                    <FileText className="h-4 w-4 text-[#0f2942]" />
                    <span>
                      Need an overview or reading recommendations from these{" "}
                      <strong>{result.books.length}</strong> results?
                    </span>
                  </div>
                  {summaryLoading ? (
                    <LatticeLoader
                      label="Preparing summary"
                      grid={3}
                      pattern="ripple"
                      color="#0f2942"
                      showTimer={true}
                      fontSize={12}
                    />
                  ) : (
                    <button
                      type="button"
                      disabled={result.books.length === 0}
                      onClick={generateReadingSummary}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#173b5e] active:scale-[0.98] disabled:opacity-50"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Get Reading Summary
                    </button>
                  )}
                </div>
              )}

              <AnimatePresence>
                {summaryText && !loading && (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.25 }}
                    className="glass-panel rounded-2xl"
                  >
                    <button
                      type="button"
                      onClick={() => setSummaryExpanded((s) => !s)}
                      className="flex w-full items-center justify-between px-4 py-3 text-left"
                    >
                      <div className="flex items-center gap-2 text-xs font-bold tracking-wider text-[#0f2942] uppercase">
                        <FileText className="h-4 w-4" />
                        <span>Reading Summary & Recommendations</span>
                      </div>
                      {summaryExpanded ? (
                        <ChevronUp className="h-4 w-4 text-slate-600" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-600" />
                      )}
                    </button>
                    {summaryExpanded && (
                      <div className="border-t border-slate-200 px-4 py-3">
                        <MarkdownRenderer content={summaryText} />
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Results Toolbar with JellyRadio Sort */}
              {result && !loading && (
                <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                    <span className="font-bold text-slate-950">
                      {result.books.length} results
                    </span>
                    {result.facets.totalResults > result.books.length && (
                      <span className="text-slate-600">
                        (top {result.books.length} of {result.facets.totalResults} matched)
                      </span>
                    )}
                    {activeFilterChips.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        onClick={chip.clear}
                        className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs font-semibold text-[#0f2942] transition hover:bg-sky-100"
                      >
                        {chip.label}
                        <X className="h-3 w-3" />
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-700">Sort:</span>
                    <JellyRadio
                      items={SORT_OPTIONS}
                      value={filters.sortBy ?? "relevance"}
                      onChange={(val) =>
                        handleFilterChange({
                          ...filters,
                          sortBy: val as SortOption,
                        })
                      }
                      size="sm"
                      radius={8}
                      gap={4}
                      swell={0.1}
                      barge={3}
                      chipColor="#e2e8f0"
                      activeColor="#0f2942"
                      textColor="#1e293b"
                      activeTextColor="#ffffff"
                      ariaLabel="Sort search results"
                    />
                  </div>
                </div>
              )}

              {/* Overall Search Relevancy Rating Bar (Measures how relevant the entire search result set is) */}
              {result && !loading && result.books.length > 0 && (
                <div className="glass-card rounded-2xl px-4 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs font-semibold text-slate-800">
                      How relevant were these search results for{" "}
                      <span className="text-[#0f2942]">&ldquo;{activeQuery}&rdquo;</span>?
                    </div>
                    <div className="flex items-center gap-3">
                      <PeekRating
                        value={overallRating}
                        onChange={submitOverallSearchRating}
                        size={18}
                        lift={5}
                        magnify={1.18}
                        activeColor="#d97706"
                        idleColor="#94a3b8"
                        tipColor="#0f2942"
                        tipTextColor="#ffffff"
                        labels={["Not Relevant", "Slightly Relevant", "Relevant", "Very Relevant", "Exact Match"]}
                        ariaLabel="Rate overall search relevancy"
                      />
                      {overallSaving && (
                        <span className="text-xs font-medium text-slate-600">Saving...</span>
                      )}
                      {!overallSaving && overallStats && overallStats.count > 0 && (
                        <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-950">
                          {overallStats.avg}/5 avg ({overallStats.count}{" "}
                          {overallStats.count === 1 ? "rating" : "ratings"})
                        </span>
                      )}
                    </div>
                  </div>

                  {showFeedbackPrompt && (
                    <form
                      onSubmit={submitLowRatingFeedback}
                      className="mt-2.5 flex flex-col gap-2 border-t border-slate-200/80 pt-2.5 sm:flex-row sm:items-center"
                    >
                      <input
                        type="text"
                        value={lowRatingFeedback}
                        onChange={(e) => setLowRatingFeedback(e.target.value)}
                        placeholder="Sorry the match wasn't ideal. What book, topic, or author were you hoping to find?"
                        className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-500 focus:border-[#0f2942] focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="submit"
                          disabled={feedbackSubmitting || !lowRatingFeedback.trim()}
                          className="rounded-lg bg-[#0f2942] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#173b5e] disabled:opacity-50"
                        >
                          {feedbackSubmitting ? "Sending..." : "Send Feedback"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowFeedbackPrompt(false)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Dismiss
                        </button>
                      </div>
                    </form>
                  )}

                  {feedbackSent && (
                    <p className="mt-2 border-t border-slate-200/80 pt-2 text-xs font-medium text-emerald-700">
                      Thank you for your feedback. It has been logged to help improve ranking relevance.
                    </p>
                  )}
                </div>
              )}

              {/* Proper Skeleton Loadings + LatticeLoader */}
              {loading && (
                <div className="space-y-4">
                  <div className="glass-panel flex items-center justify-between rounded-2xl px-5 py-3.5">
                    <LatticeLoader
                      label="Searching catalog"
                      grid={4}
                      pattern="sweep"
                      color="#0f2942"
                      doneColor="#059669"
                      cellSize={6}
                      gap={3}
                      showTimer={true}
                    />
                    <span className="text-xs font-medium text-slate-700">
                      Matching titles, authors, subjects, and availability
                    </span>
                  </div>
                  <BookCardSkeleton count={4} />
                </div>
              )}

              {/* Consolidated High-Contrast Book Cards */}
              {!loading && result && result.books.length > 0 && (
                <div className="space-y-3">
                  {result.books.map((book, idx) => (
                    <BookCard
                      key={book.biblionumber}
                      book={book}
                      rank={idx + 1}
                      onSelect={(id) => setSelectedBiblio(id)}
                    />
                  ))}
                </div>
              )}

              {!loading && result && result.books.length === 0 && (
                <div className="glass-panel rounded-2xl p-10 text-center text-sm font-medium text-slate-700">
                  No matching books found for the current filters. Try clearing some sidebar
                  filters or refining your query.
                </div>
              )}
            </div>
          </div>
        </main>
      )}

      {/* Dock Drawers (Saved Books & Recent Search History) */}
      <AnimatePresence>
        {activeDrawer && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            transition={{ duration: 0.2 }}
            className="glass-panel fixed right-4 bottom-22 left-4 z-40 mx-auto max-w-lg rounded-2xl bg-white p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="font-serif text-sm font-bold text-slate-950">
                {activeDrawer === "saved" ? "Saved Reading List" : "Recent Search History"}
              </h3>
              <button
                type="button"
                onClick={() => setActiveDrawer(null)}
                className="rounded-lg p-1 text-slate-600 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {activeDrawer === "saved" ? (
              savedBooks.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-600">
                  No saved books yet. Open any book page to save it to your reading list.
                </p>
              ) : (
                <div className="academic-scroll max-h-56 space-y-2 overflow-y-auto pr-1">
                  {savedBooks.map((sb) => (
                    <div
                      key={sb.biblionumber}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveDrawer(null);
                          setSelectedBiblio(sb.biblionumber);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate font-serif font-bold text-slate-950">
                          {sb.title}
                        </p>
                        <p className="truncate text-[11px] font-medium text-slate-700">
                          {sb.author} | {sb.call_numbers}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = savedBooks.filter(
                            (b) => b.biblionumber !== sb.biblionumber
                          );
                          setSavedBooks(next);
                          localStorage.setItem("saved_books", JSON.stringify(next));
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )
            ) : recentQueries.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-600">
                No recent searches yet.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {recentQueries.map((rq) => (
                  <button
                    key={rq}
                    type="button"
                    onClick={() => executeSearch(rq)}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800 hover:border-[#0f2942] hover:text-[#0f2942]"
                  >
                    {rq}
                  </button>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* React Bits Floating Glass Dock */}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-40 flex justify-center">
        <div className="pointer-events-auto">
          <Dock
            items={dockItems}
            theme="light"
            position="bottom"
            baseItemSize={42}
            magnification={56}
            distance={120}
            panelHeight={58}
            roundness={16}
            showLabels={true}
            showBadges={true}
            accentColor="#0f2942"
            badgeColor="#0d9488"
          />
        </div>
      </div>

      <BookDetailModal
        biblionumber={selectedBiblio}
        onClose={() => setSelectedBiblio(null)}
        onSelectBook={(id) => setSelectedBiblio(id)}
      />
    </div>
  );
}
