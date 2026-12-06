"use client";

import { useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUpRight,
  BookOpen,
  Building2,
  CheckCircle2,
  Gauge,
  Info,
  Layers,
  MapPin,
  Network,
  Type,
  User,
  XCircle,
} from "lucide-react";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import type { ScoredBook } from "@/lib/types";

interface BookCardProps {
  book: ScoredBook;
  rank?: number;
  onSelect: (biblionumber: number) => void;
}

export function BookCard({ book, rank = 1, onSelect }: BookCardProps) {
  const [imgError, setImgError] = useState(false);
  const [showParams, setShowParams] = useState(false);

  const available = book.available_holdings_count > 0;
  const subjects = book.subjects
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);

  const hasCover = Boolean(book.cover_url) && !imgError;

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, delay: Math.min((rank - 1) * 0.025, 0.18), ease: "easeOut" }}
    >
      <SpotlightCard
        theme="light"
        spotlightColor="rgba(15, 41, 66, 0.06)"
        spotlightSize={260}
        borderGlow={0.35}
        onClick={() => onSelect(book.biblionumber)}
        className="group cursor-pointer rounded-2xl border border-slate-200 bg-white/96 p-5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-300"
      >
        <div className="flex flex-col gap-5 sm:flex-row">
          {/* Larger Book Cover Thumbnail */}
          <div className="shrink-0">
            {hasCover ? (
              <img
                src={book.cover_url}
                alt={book.title}
                loading="lazy"
                onError={() => setImgError(true)}
                className="h-44 w-30 rounded-xl border border-slate-200 object-cover shadow-sm transition duration-200 group-hover:scale-[1.02] sm:h-48 sm:w-34"
              />
            ) : (
              <div className="flex h-44 w-30 flex-col justify-between rounded-xl border border-slate-300 bg-slate-100 p-3 text-left shadow-xs sm:h-48 sm:w-34">
                <div className="h-1.5 w-10 rounded-xs bg-[#0f2942]" />
                <p className="line-clamp-4 font-serif text-xs leading-snug font-semibold text-slate-900">
                  {book.title}
                </p>
                <span className="truncate font-mono text-[10px] font-medium text-slate-600">
                  {book.cn_class || book.itemtype || "BOOK"}
                </span>
              </div>
            )}
          </div>

          {/* Main Content: Emphasizing Title, Author Name & Availability */}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                  <span className="font-mono font-bold text-slate-500">#{rank}</span>
                  {book.call_numbers && (
                    <span className="rounded-md border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-900">
                      Call No: {book.call_numbers.split("|")[0].trim()}
                    </span>
                  )}
                  {book.collection_codes && (
                    <span className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-950">
                      {book.collection_codes}
                    </span>
                  )}
                  {book.publicationyear > 0 && (
                    <span className="font-medium text-slate-700">{book.publicationyear}</span>
                  )}
                </div>

                {/* Emphasized Book Title */}
                <h3 className="mt-2 font-serif text-lg leading-snug font-bold text-slate-950 transition-colors group-hover:text-[#0f2942] sm:text-xl">
                  {book.title}
                  {book.subtitle ? (
                    <span className="font-normal text-slate-700">: {book.subtitle}</span>
                  ) : null}
                </h3>

                {/* Emphasized Author Name */}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-slate-800">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#0f2942]">
                    <User className="h-4 w-4 text-slate-600" />
                    {book.all_authors || "Author not specified"}
                  </span>
                  {book.publishercode ? (
                    <span className="text-sm text-slate-700">| {book.publishercode}</span>
                  ) : null}
                  {book.editionstatement ? (
                    <span className="text-sm text-slate-700">| {book.editionstatement}</span>
                  ) : null}
                </div>
              </div>

              {/* Emphasized Availability + Match Scores */}
              <div className="flex shrink-0 flex-col items-end gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold shadow-xs ${
                    available
                      ? "bg-emerald-700 text-white"
                      : "bg-rose-700 text-white"
                  }`}
                >
                  {available ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  {available
                    ? `Available: ${book.available_holdings_count} of ${book.holdings_count}`
                    : `Checked Out (0 of ${book.holdings_count})`}
                </span>

                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <span
                    className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white"
                    title="Overall relevance score across title, keywords, topics, and availability"
                  >
                    <Gauge className="h-3 w-3 text-sky-300" />
                    {book.scores.similarityPercent}% Match
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                      book.scores.titleMatchPercent >= 60
                        ? "border-amber-300 bg-amber-50 text-amber-950"
                        : "border-slate-300 bg-slate-50 text-slate-800"
                    }`}
                    title="How closely the book title matches your query"
                  >
                    <Type className="h-3 w-3" />
                    {book.scores.titleMatchPercent}% Title
                  </span>
                </div>

                {book.home_branches && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-700">
                    <MapPin className="h-3.5 w-3.5 text-slate-600" />
                    Branch: {book.home_branches}
                  </span>
                )}
              </div>
            </div>

            {book.abstract && (
              <p className="mt-3 line-clamp-2 text-[13px] leading-relaxed text-slate-700">
                {book.abstract}
              </p>
            )}

            {subjects.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {subjects.map((subj) => (
                  <span
                    key={subj}
                    className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800"
                  >
                    {subj}
                  </span>
                ))}
              </div>
            )}

            {/* Bottom Row: Signals & Actions */}
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 font-medium text-sky-950">
                  <BookOpen className="h-3 w-3" />
                  Keyword {(book.scores.bm25f * 100).toFixed(0)}%
                </span>
                <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-medium text-slate-900">
                  <Layers className="h-3 w-3 text-[#0f2942]" />
                  Topic {(book.scores.vector * 100).toFixed(0)}%
                </span>
                <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 font-medium text-teal-950">
                  <Network className="h-3 w-3" />
                  Subject Links {(book.scores.graph * 100).toFixed(0)}%
                </span>
                {book.isbn && (
                  <span className="hidden items-center gap-1 text-slate-600 xl:inline-flex">
                    <Building2 className="h-3 w-3" />
                    ISBN {book.isbn}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowParams((s) => !s);
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
                >
                  <Info className="h-3 w-3" />
                  {showParams ? "Hide details" : "Match details"}
                </button>
              </div>

              <Link
                href={`/books/${book.biblionumber}`}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1 font-semibold text-[#0f2942] transition hover:bg-slate-100"
              >
                Open Book Page
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <AnimatePresence initial={false}>
              {showParams && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mt-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
                    <div className="flex flex-wrap gap-3">
                      <span>
                        Title Match: <strong>{book.scores.titleMatchPercent}%</strong>
                      </span>
                      <span>
                        Keyword Relevance: <strong>{(book.scores.bm25f * 100).toFixed(0)}%</strong>
                      </span>
                      <span>
                        Topic Similarity: <strong>{(book.scores.vector * 100).toFixed(0)}%</strong>
                      </span>
                      <span>
                        Subject Connections:{" "}
                        <strong>{(book.scores.graph * 100).toFixed(0)}%</strong>
                      </span>
                      <span>
                        Shelf & Circulation Bonus:{" "}
                        <strong>+{(book.scores.availabilityBoost * 100).toFixed(1)}%</strong>
                      </span>
                    </div>
                    {book.scores.matchedFields.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        <span className="font-semibold text-slate-700">Matched in:</span>
                        {book.scores.matchedFields.map((mf) => (
                          <span
                            key={mf}
                            className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-800"
                          >
                            {mf.replace(/\s*\([^)]*\)/g, "")}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </SpotlightCard>
    </motion.div>
  );
}
