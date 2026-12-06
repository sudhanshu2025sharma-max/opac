"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { motion } from "motion/react";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  ExternalLink,
  MapPin,
  Network,
  XCircle,
} from "lucide-react";
import { AuroraBackdrop } from "@/components/AuroraBackdrop";
import { startBookNavigation } from "@/components/BookRouteLoader";
import { LibraryLogo } from "@/components/LibraryLogo";
import { BookDetailPageSkeleton } from "@/components/Skeletons";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import type { BookNeighborhood } from "@/lib/types";

export default function BookDetailPage() {
  const params = useParams<{ biblionumber: string }>();
  const biblionumber = params?.biblionumber;

  const [data, setData] = useState<BookNeighborhood | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);

  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!biblionumber) return;
    let active = true;
    setLoading(true);
    setError(null);
    setImgError(false);

    fetch(`/api/books/${biblionumber}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json()).error || "Book not found");
        return res.json() as Promise<BookNeighborhood>;
      })
      .then((bookData) => {
        if (!active) return;
        setData(bookData);

        try {
          const existing = JSON.parse(localStorage.getItem("saved_books") || "[]") as {
            biblionumber: number;
          }[];
          setSaved(existing.some((b) => b.biblionumber === bookData.book.biblionumber));
        } catch {
          // ignore
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to load book");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [biblionumber]);

  function toggleSave() {
    if (!data) return;
    try {
      const existing = JSON.parse(localStorage.getItem("saved_books") || "[]") as {
        biblionumber: number;
        title: string;
        author: string;
        call_numbers: string;
      }[];
      const exists = existing.some((b) => b.biblionumber === data.book.biblionumber);
      const next = exists
        ? existing.filter((b) => b.biblionumber !== data.book.biblionumber)
        : [
            {
              biblionumber: data.book.biblionumber,
              title: data.book.title,
              author: data.book.all_authors,
              call_numbers: data.book.call_numbers,
            },
            ...existing,
          ];
      localStorage.setItem("saved_books", JSON.stringify(next.slice(0, 50)));
      setSaved(!exists);
    } catch {
      // ignore
    }
  }

  return (
    <div className="relative min-h-screen overflow-x-hidden text-slate-900">
      <AuroraBackdrop />
      <header className="sticky top-0 z-30 border-b border-white/75 bg-white/76 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <LibraryLogo size={34} />
            <span className="font-serif text-lg font-bold tracking-tight text-slate-900">
              ScholarSearch
            </span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/80 px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Catalog
          </Link>
        </div>
      </header>

      {loading && <BookDetailPageSkeleton />}

      {!loading && error && (
        <main className="mx-auto max-w-3xl px-4 py-16 text-center">
          <div className="glass-panel rounded-2xl p-8">
            <h1 className="font-serif text-2xl font-bold text-slate-900">Record Unavailable</h1>
            <p className="mt-2 text-sm text-slate-600">{error}</p>
            <Link
              href="/"
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white"
            >
              Return to Search
            </Link>
          </div>
        </main>
      )}

      {!loading && data && (
        <motion.main
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="relative z-10 mx-auto max-w-5xl space-y-5 px-3 py-5 sm:space-y-6 sm:px-6 sm:py-8"
        >
          <div className="glass-panel rounded-2xl p-4 sm:rounded-3xl sm:p-8">
            <div className="flex flex-col gap-5 sm:flex-row sm:gap-6">
              {/* Larger Cover */}
              <div className="mx-auto shrink-0 sm:mx-0">
                {data.book.cover_url && !imgError ? (
                  <img
                    src={data.book.cover_url}
                    alt={data.book.title}
                    onError={() => setImgError(true)}
                    className="h-56 w-38 rounded-2xl border border-white/80 object-cover shadow-md sm:h-72 sm:w-48"
                  />
                ) : (
                  <div className="flex h-56 w-38 flex-col justify-between rounded-2xl border border-slate-200/80 bg-white/75 p-4 sm:h-72 sm:w-48">
                    <div className="h-1.5 w-12 bg-[#0f2942]" />
                    <p className="line-clamp-5 font-serif text-base font-bold text-slate-950">
                      {data.book.title}
                    </p>
                    <span className="font-mono text-xs text-slate-700">
                      {data.book.cn_class || "BOOK"}
                    </span>
                  </div>
                )}
              </div>

              {/* Header Info */}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-md bg-slate-100 px-2.5 py-1 font-mono font-semibold text-slate-800">
                    Record #{data.book.biblionumber}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-3 py-1 font-bold ${
                      data.book.available_holdings_count > 0
                        ? "bg-emerald-700 text-white"
                        : "bg-rose-700 text-white"
                    }`}
                  >
                    {data.book.available_holdings_count > 0 ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5" />
                    )}
                    {data.book.available_holdings_count > 0
                      ? `Available: ${data.book.available_holdings_count} of ${data.book.holdings_count} copies`
                      : `Checked Out (0 of ${data.book.holdings_count})`}
                  </span>
                  {data.book.home_branches && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 font-semibold text-sky-950">
                      <MapPin className="h-3.5 w-3.5" />
                      {data.book.home_branches}
                    </span>
                  )}
                </div>

                <h1 className="mt-3 font-serif text-2xl font-bold text-slate-950 sm:text-3xl">
                  {data.book.title}
                </h1>
                {data.book.subtitle && (
                  <p className="mt-1 text-base text-slate-700">{data.book.subtitle}</p>
                )}

                <p className="mt-3 text-base font-bold text-[#0f2942]">
                  {data.book.all_authors || "Author not specified"}
                </p>
                <p className="mt-1 text-xs font-medium text-slate-700">
                  {data.book.publishercode || "Publisher N/A"} | {data.book.publicationyear || "Year N/A"}
                  {data.book.editionstatement ? ` | ${data.book.editionstatement}` : ""}
                  {data.book.pages ? ` | ${data.book.pages}` : ""}
                </p>

                {/* Save Action */}
                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={toggleSave}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                      saved
                        ? "bg-[#0f2942] text-white"
                        : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    {saved ? (
                      <BookmarkCheck className="h-4 w-4" />
                    ) : (
                      <Bookmark className="h-4 w-4" />
                    )}
                    {saved ? "Saved to Reading List" : "Save to Reading List"}
                  </button>
                </div>
              </div>
            </div>

            {/* Metadata Grid */}
            <div className="mt-6 grid grid-cols-1 gap-3 rounded-2xl border border-white/70 bg-white/55 p-3.5 text-xs sm:mt-8 sm:grid-cols-2 sm:p-4 md:grid-cols-3">
              <div className="min-w-0">
                <span className="text-slate-500">Call Number</span>
                <p className="mt-0.5 break-words font-mono font-semibold text-slate-900">
                  {data.book.call_numbers || "N/A"}
                </p>
              </div>
              <div className="min-w-0">
                <span className="text-slate-500">ISBN</span>
                <p className="mt-0.5 break-all font-mono text-slate-900">{data.book.isbn || "N/A"}</p>
              </div>
              <div>
                <span className="text-slate-500">Classification</span>
                <p className="mt-0.5 font-mono text-slate-900">
                  {data.book.cn_class || data.book.ddc_classification || "N/A"}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Shelving Location</span>
                <p className="mt-0.5 font-medium text-slate-900">
                  {data.book.shelving_locations || "N/A"}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Series</span>
                <p className="mt-0.5 text-slate-900">{data.series || "N/A"}</p>
              </div>
              <div>
                <span className="text-slate-500">Collection & Checkouts</span>
                <p className="mt-0.5 text-slate-900">
                  {data.book.collection_codes || "Standard"} ({data.book.total_checkouts} loans)
                </p>
              </div>
            </div>

            {/* Summary */}
            {data.book.abstract && (
              <div className="mt-6">
                <h2 className="text-xs font-bold tracking-wider text-slate-500 uppercase">
                  Summary
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-700">
                  {data.book.abstract}
                </p>
              </div>
            )}

            {data.book.electronic_url && (
              <div className="mt-4">
                <a
                  href={data.book.electronic_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0f2942] hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open Electronic Resource
                </a>
              </div>
            )}

            {/* Connected Entities */}
            <div className="mt-6 rounded-2xl border border-slate-200/80 bg-slate-50/75 p-4">
              <div className="flex items-center gap-2 text-xs font-bold tracking-wider text-slate-600 uppercase">
                <Network className="h-4 w-4 text-[#0f2942]" />
                <span>Related Authors, Publisher & Subjects</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {data.authors.map((a) => (
                  <Link
                    key={`${a.name}-${a.role}`}
                    href={`/?q=${encodeURIComponent(a.name)}`}
                    className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-900 transition hover:bg-sky-100"
                  >
                    Author: {a.name}
                  </Link>
                ))}
                {data.publisher && (
                  <Link
                    href={`/?q=${encodeURIComponent(data.publisher)}`}
                    className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 transition hover:bg-amber-100"
                  >
                    Publisher: {data.publisher}
                  </Link>
                )}
                {data.subjects.map((s) => (
                  <Link
                    key={s}
                    href={`/?q=${encodeURIComponent(s)}`}
                    className="rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-900 transition hover:bg-teal-100"
                  >
                    {s}
                  </Link>
                ))}
              </div>
            </div>
          </div>

          {/* Related Titles */}
          {data.relatedBooks.length > 0 && (
            <section>
              <h2 className="mb-3 font-serif text-xl font-semibold text-slate-900">
                Related Titles in Collection
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.relatedBooks.map((rel) => (
                  <Link
                    key={rel.biblionumber}
                    href={`/books/${rel.biblionumber}`}
                    onClick={() => startBookNavigation(rel.title)}
                  >
                    <SpotlightCard
                      theme="light"
                      spotlightColor="rgba(14, 165, 233, 0.14)"
                      className="h-full rounded-2xl border border-slate-200/80 bg-white/85 p-4 backdrop-blur-md transition hover:-translate-y-0.5"
                    >
                      <p className="line-clamp-2 font-serif text-sm font-semibold text-slate-900">
                        {rel.title}
                      </p>
                      <p className="mt-1 line-clamp-1 text-xs text-slate-600">
                        {rel.author || "Unknown"} | {rel.publicationyear || "N/A"}
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-1">
                        {rel.sharedReasons.map((r) => (
                          <span
                            key={r}
                            className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-900"
                          >
                            {r}
                          </span>
                        ))}
                      </div>
                    </SpotlightCard>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </motion.main>
      )}
    </div>
  );
}
