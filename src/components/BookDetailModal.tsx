"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, BookMarked, ExternalLink, Network, X } from "lucide-react";
import { startBookNavigation } from "@/components/BookRouteLoader";
import LatticeLoader from "@/components/reactbits/LatticeLoader";
import type { BookNeighborhood } from "@/lib/types";

interface BookDetailModalProps {
  biblionumber: number | null;
  onClose: () => void;
  onSelectBook: (biblionumber: number) => void;
}

export function BookDetailModal({ biblionumber, onClose, onSelectBook }: BookDetailModalProps) {
  const [data, setData] = useState<BookNeighborhood | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    if (!biblionumber) return;
    let active = true;
    setLoading(true);
    setError(null);
    setImgError(false);
    fetch(`/api/books/${biblionumber}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json()).error || "Failed to load");
        return res.json() as Promise<BookNeighborhood>;
      })
      .then((json) => {
        if (active) setData(json);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Error");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [biblionumber]);

  return (
    <AnimatePresence>
      {biblionumber && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-2.5 backdrop-blur-sm sm:p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 10 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white/88 shadow-2xl"
          >
            <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-slate-200/80 bg-white/85 px-4 py-3 backdrop-blur-xl sm:px-6 sm:py-4">
              <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-slate-900 sm:text-sm">
                <BookMarked className="h-4 w-4 shrink-0 text-[#0f2942]" />
                <span className="truncate">Book Details & Related Titles</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                <Link
                  href={`/books/${biblionumber}`}
                  onClick={() => startBookNavigation(data?.book.title)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-[#0f2942] transition hover:bg-slate-100"
                >
                  <span className="hidden sm:inline">Open Full Page</span>
                  <span className="sm:hidden">Full Page</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                <button
                  onClick={onClose}
                  className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-6">
              {loading && (
                <div className="flex items-center justify-center py-12">
                  <LatticeLoader
                    label="Loading book record and connections"
                    grid={3}
                    pattern="orbit"
                    color="#0f2942"
                    showTimer={true}
                  />
                </div>
              )}

              {error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                  {error}
                </div>
              )}

              {!loading && data && (
                <div className="space-y-6">
                  <div className="flex items-start gap-4 sm:gap-5">
                    {data.book.cover_url && !imgError ? (
                      <img
                        src={data.book.cover_url}
                        alt={data.book.title}
                        onError={() => setImgError(true)}
                        className="h-32 w-22 shrink-0 rounded-xl border border-slate-200 object-cover shadow-sm sm:h-38 sm:w-26"
                      />
                    ) : (
                      <div className="flex h-32 w-22 shrink-0 flex-col justify-between rounded-xl border border-slate-200 bg-slate-100 p-2.5 sm:h-38 sm:w-26 sm:p-3">
                        <div className="h-1 w-8 rounded-xs bg-[#0f2942]" />
                        <p className="line-clamp-4 font-serif text-[11px] font-semibold text-slate-900">
                          {data.book.title}
                        </p>
                        <span className="truncate font-mono text-[9px] text-slate-500">
                          {data.book.cn_class || "BOOK"}
                        </span>
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <h2 className="break-words font-serif text-lg font-bold text-slate-900 sm:text-xl">
                        {data.book.title}
                      </h2>
                      {data.book.subtitle && (
                        <p className="mt-0.5 break-words text-xs text-slate-600 sm:text-sm">
                          {data.book.subtitle}
                        </p>
                      )}
                      <p className="mt-2 break-words text-sm font-medium text-[#0f2942]">
                        {data.book.all_authors || "Unknown Author"}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {data.book.publishercode || "N/A"} | {data.book.publicationyear || "N/A"}
                        {data.book.editionstatement ? ` | ${data.book.editionstatement}` : ""}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5 text-xs sm:grid-cols-2 sm:p-4 md:grid-cols-3">
                    <div>
                      <span className="text-slate-500">Call Number</span>
                      <p className="mt-0.5 font-mono font-semibold text-slate-900">
                        {data.book.call_numbers || "N/A"}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Availability</span>
                      <p className="mt-0.5 font-semibold text-slate-900">
                        {data.book.available_holdings_count} / {data.book.holdings_count} copies
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Branch / Shelf</span>
                      <p className="mt-0.5 font-semibold text-slate-900">
                        {data.book.home_branches || "N/A"} ({data.book.shelving_locations || "N/A"})
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Publisher / Year</span>
                      <p className="mt-0.5 font-medium text-slate-900">
                        {data.book.publishercode || "N/A"} ({data.book.publicationyear || "N/A"})
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">ISBN</span>
                      <p className="mt-0.5 font-mono text-slate-900">{data.book.isbn || "N/A"}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">Classification</span>
                      <p className="mt-0.5 font-mono text-slate-900">
                        {data.book.cn_class || data.book.ddc_classification || "N/A"}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Series</span>
                      <p className="mt-0.5 text-slate-900">{data.series || "N/A"}</p>
                    </div>
                    <div>
                      <span className="text-slate-500">Collection / Type</span>
                      <p className="mt-0.5 text-slate-900">
                        {data.book.collection_codes || "Standard"} ({data.book.itemtype || "Book"})
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Barcodes / Loans</span>
                      <p className="mt-0.5 font-mono text-slate-900">
                        {data.book.barcodes || "N/A"} ({data.book.total_checkouts} checkouts)
                      </p>
                    </div>
                  </div>

                  {data.book.abstract && (
                    <div>
                      <h3 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                        Book Summary
                      </h3>
                      <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
                        {data.book.abstract}
                      </p>
                    </div>
                  )}

                  {data.book.electronic_url && (
                    <a
                      href={data.book.electronic_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0f2942] hover:underline"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Electronic Resource Link
                    </a>
                  )}

                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-700 uppercase">
                      <Network className="h-4 w-4 text-[#0f2942]" />
                      <span>Connected Authors, Publisher & Subjects</span>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {data.authors.map((a) => (
                        <span
                          key={`${a.name}-${a.role}`}
                          className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-900"
                        >
                          Author: {a.name}
                        </span>
                      ))}
                      {data.publisher && (
                        <span className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                          Publisher: {data.publisher}
                        </span>
                      )}
                      {data.subjects.map((s) => (
                        <span
                          key={s}
                          className="rounded-md border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-xs font-medium text-teal-900"
                        >
                          Subject: {s}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Similar & Related Books ({data.relatedBooks.length})
                    </h3>
                    {data.relatedBooks.length === 0 ? (
                      <p className="mt-2 text-xs text-slate-500">
                        No directly related titles found in this catalog subset.
                      </p>
                    ) : (
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {data.relatedBooks.map((rel) => (
                          <button
                            key={rel.biblionumber}
                            onClick={() => onSelectBook(rel.biblionumber)}
                            className="rounded-xl border border-slate-200/80 bg-white/80 p-3 text-left transition hover:border-sky-300 hover:bg-sky-50/40"
                          >
                            <p className="line-clamp-1 font-serif text-xs font-semibold text-slate-900">
                              {rel.title}
                            </p>
                            <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-600">
                              {rel.author || "Unknown"} | {rel.publicationyear || "N/A"}
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {rel.sharedReasons.map((r) => (
                                <span
                                  key={r}
                                  className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-900"
                                >
                                  {r}
                                </span>
                              ))}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
