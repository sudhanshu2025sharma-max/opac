"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { AccessPointField, ResultFacets, SearchFilters } from "@/lib/types";

interface ScopusSidebarProps {
  facets: ResultFacets;
  filters: SearchFilters;
  onChangeFilters: (next: SearchFilters) => void;
  onReset: () => void;
}

const ACCESS_POINTS: { value: AccessPointField; label: string }[] = [
  { value: "all", label: "All Fields" },
  { value: "title", label: "Title" },
  { value: "author", label: "Author" },
  { value: "subject", label: "Subject" },
  { value: "isbn", label: "ISBN / Barcode" },
  { value: "call_number", label: "Call Number" },
  { value: "publisher", label: "Publisher / Series" },
  { value: "branch", label: "Branch / Shelf" },
];

function FacetSection({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-slate-200/70 py-3 last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between text-left text-[11px] font-bold tracking-wider text-slate-700 uppercase transition hover:text-slate-950"
      >
        <span>{title}</span>
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          transition={{ duration: 0.2 }}
          className="text-slate-400"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="mt-2.5 space-y-1.5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function ScopusSidebar({
  facets,
  filters,
  onChangeFilters,
  onReset,
}: ScopusSidebarProps) {
  const [authorSearch, setAuthorSearch] = useState("");

  const hasActiveFilters =
    Boolean(filters.availableOnly) ||
    (filters.field && filters.field !== "all") ||
    (filters.author && filters.author !== "ALL") ||
    (filters.branch && filters.branch !== "ALL") ||
    (filters.collection && filters.collection !== "ALL") ||
    (filters.subject && filters.subject !== "ALL") ||
    (filters.publisher && filters.publisher !== "ALL") ||
    Boolean(filters.yearFrom) ||
    Boolean(filters.yearTo);

  const toggleFacet = (
    key: "author" | "branch" | "collection" | "subject" | "publisher",
    val: string
  ) => {
    const current = filters[key];
    onChangeFilters({
      ...filters,
      [key]: current === val ? "ALL" : val,
    });
  };

  const filteredAuthors = (facets.authors ?? []).filter((a) =>
    authorSearch.trim()
      ? a.value.toLowerCase().includes(authorSearch.trim().toLowerCase())
      : true
  );

  return (
    <aside className="glass-panel academic-scroll rounded-2xl p-4 lg:max-h-[calc(100vh-5.75rem)] lg:overflow-y-auto">
      <div className="flex items-center justify-between border-b border-slate-200/80 pb-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <SlidersHorizontal className="h-4 w-4 text-[#0f2942]" />
          <span>Refine Results</span>
        </div>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#0f2942] transition hover:bg-slate-100"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
        )}
      </div>

      {/* Availability */}
      <FacetSection title="Availability">
        <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs transition hover:bg-slate-100/70">
          <span className="flex items-center gap-2 text-slate-700">
            <input
              type="checkbox"
              checked={Boolean(filters.availableOnly)}
              onChange={(e) =>
                onChangeFilters({ ...filters, availableOnly: e.target.checked })
              }
              className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0f2942]"
            />
            Available on shelf
          </span>
          <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
            {facets.availableCount}
          </span>
        </label>
      </FacetSection>

      {/* Author Name */}
      {(facets.authors?.length ?? 0) > 0 && (
        <FacetSection title="Author Name">
          <input
            type="text"
            value={authorSearch}
            onChange={(e) => setAuthorSearch(e.target.value)}
            placeholder="Filter author..."
            className="mb-1.5 w-full rounded-lg border border-slate-200 bg-white/80 px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#0f2942] focus:outline-none"
          />
          <div className="academic-scroll max-h-44 space-y-1 overflow-y-auto pr-1">
            {filteredAuthors.map((a) => {
              const active = filters.author === a.value;
              return (
                <label
                  key={a.value}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs transition ${
                    active
                      ? "bg-[#0f2942]/8 font-semibold text-[#0f2942]"
                      : "hover:bg-slate-100/70"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleFacet("author", a.value)}
                      className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-[#0f2942]"
                    />
                    <span className="truncate" title={a.value}>
                      {a.value}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-slate-500">{a.count}</span>
                </label>
              );
            })}
            {filteredAuthors.length === 0 && (
              <p className="px-2 py-1 text-[11px] text-slate-400">No matching author</p>
            )}
          </div>
        </FacetSection>
      )}

      {/* Search Field */}
      <FacetSection title="Search Field" defaultOpen={false}>
        <select
          value={filters.field ?? "all"}
          onChange={(e) =>
            onChangeFilters({ ...filters, field: e.target.value as AccessPointField })
          }
          className="w-full rounded-lg border border-slate-200 bg-white/80 px-2.5 py-1.5 text-xs text-slate-800 focus:border-[#0f2942] focus:outline-none"
        >
          {ACCESS_POINTS.map((ap) => (
            <option key={ap.value} value={ap.value}>
              {ap.label}
            </option>
          ))}
        </select>
      </FacetSection>

      {/* Publication Year */}
      {facets.years.length > 0 && (
        <FacetSection title="Publication Year">
          <div className="mb-2 flex items-center gap-1.5 text-xs">
            <input
              type="number"
              placeholder="From"
              value={filters.yearFrom ?? ""}
              onChange={(e) =>
                onChangeFilters({
                  ...filters,
                  yearFrom: e.target.value ? Number(e.target.value) : undefined,
                })
              }
              className="w-1/2 rounded-lg border border-slate-200 bg-white/80 px-2 py-1 text-xs focus:border-[#0f2942] focus:outline-none"
            />
            <span className="text-slate-400">-</span>
            <input
              type="number"
              placeholder="To"
              value={filters.yearTo ?? ""}
              onChange={(e) =>
                onChangeFilters({
                  ...filters,
                  yearTo: e.target.value ? Number(e.target.value) : undefined,
                })
              }
              className="w-1/2 rounded-lg border border-slate-200 bg-white/80 px-2 py-1 text-xs focus:border-[#0f2942] focus:outline-none"
            />
          </div>
          <div className="academic-scroll max-h-36 space-y-1 overflow-y-auto pr-1">
            {facets.years.slice(0, 6).map((y) => {
              const active =
                filters.yearFrom === Number(y.value) && filters.yearTo === Number(y.value);
              return (
                <button
                  key={y.value}
                  type="button"
                  onClick={() =>
                    onChangeFilters({
                      ...filters,
                      yearFrom: active ? undefined : Number(y.value),
                      yearTo: active ? undefined : Number(y.value),
                    })
                  }
                  className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-xs transition ${
                    active
                      ? "bg-[#0f2942]/8 font-semibold text-[#0f2942]"
                      : "text-slate-700 hover:bg-slate-100/70"
                  }`}
                >
                  <span>{y.value}</span>
                  <span className="text-[11px] text-slate-500">{y.count}</span>
                </button>
              );
            })}
          </div>
        </FacetSection>
      )}

      {/* Library Branch */}
      {facets.branches.length > 0 && (
        <FacetSection title="Library Branch">
          <div className="academic-scroll max-h-36 space-y-1 overflow-y-auto pr-1">
            {facets.branches.map((b) => {
              const active = filters.branch === b.value;
              return (
                <label
                  key={b.value}
                  className={`flex cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-xs transition ${
                    active
                      ? "bg-[#0f2942]/8 font-semibold text-[#0f2942]"
                      : "hover:bg-slate-100/70"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleFacet("branch", b.value)}
                      className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0f2942]"
                    />
                    <span className="truncate">{b.value}</span>
                  </span>
                  <span className="text-[11px] text-slate-500">{b.count}</span>
                </label>
              );
            })}
          </div>
        </FacetSection>
      )}

      {/* Collection */}
      {facets.collections.length > 0 && (
        <FacetSection title="Collection">
          <div className="space-y-1">
            {facets.collections.map((c) => {
              const active = filters.collection === c.value;
              return (
                <label
                  key={c.value}
                  className={`flex cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-xs transition ${
                    active
                      ? "bg-[#0f2942]/8 font-semibold text-[#0f2942]"
                      : "hover:bg-slate-100/70"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleFacet("collection", c.value)}
                      className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0f2942]"
                    />
                    <span className="truncate">{c.value}</span>
                  </span>
                  <span className="text-[11px] text-slate-500">{c.count}</span>
                </label>
              );
            })}
          </div>
        </FacetSection>
      )}

      {/* Subject Area */}
      {facets.subjects.length > 0 && (
        <FacetSection title="Subject Area">
          <div className="academic-scroll max-h-44 space-y-1 overflow-y-auto pr-1">
            {facets.subjects.map((s) => {
              const active = filters.subject === s.value;
              return (
                <label
                  key={s.value}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs transition ${
                    active
                      ? "bg-[#0f2942]/8 font-semibold text-[#0f2942]"
                      : "hover:bg-slate-100/70"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleFacet("subject", s.value)}
                      className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-[#0f2942]"
                    />
                    <span className="truncate" title={s.value}>
                      {s.value}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-slate-500">{s.count}</span>
                </label>
              );
            })}
          </div>
        </FacetSection>
      )}

      {/* Publisher */}
      {facets.publishers.length > 0 && (
        <FacetSection title="Publisher" defaultOpen={false}>
          <div className="academic-scroll max-h-40 space-y-1 overflow-y-auto pr-1">
            {facets.publishers.map((p) => {
              const active = filters.publisher === p.value;
              return (
                <label
                  key={p.value}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs transition ${
                    active
                      ? "bg-[#0f2942]/8 font-semibold text-[#0f2942]"
                      : "hover:bg-slate-100/70"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleFacet("publisher", p.value)}
                      className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-[#0f2942]"
                    />
                    <span className="truncate" title={p.value}>
                      {p.value}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-slate-500">{p.count}</span>
                </label>
              );
            })}
          </div>
        </FacetSection>
      )}
    </aside>
  );
}
