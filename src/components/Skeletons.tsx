"use client";

import LatticeLoader from "@/components/reactbits/LatticeLoader";

export function BookCardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3" aria-label="Loading search results">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="glass-card animate-pulse rounded-2xl p-5"
        >
          <div className="flex flex-col gap-5 sm:flex-row">
            <div className="h-44 w-30 shrink-0 rounded-xl bg-slate-200 sm:h-48 sm:w-34" />
            <div className="min-w-0 flex-1 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 space-y-2.5">
                  <div className="flex gap-2">
                    <div className="h-5 w-10 rounded bg-slate-200" />
                    <div className="h-5 w-32 rounded bg-slate-200" />
                    <div className="h-5 w-14 rounded bg-slate-200" />
                  </div>
                  <div className="h-6 w-3/4 rounded bg-slate-200" />
                  <div className="h-5 w-1/2 rounded bg-slate-200" />
                </div>
                <div className="flex flex-col items-end gap-2">
                  <div className="h-7 w-36 rounded-lg bg-slate-200" />
                  <div className="flex gap-1.5">
                    <div className="h-6 w-20 rounded bg-slate-200" />
                    <div className="h-6 w-18 rounded bg-slate-200" />
                  </div>
                </div>
              </div>
              <div className="space-y-2 pt-1">
                <div className="h-3.5 w-full rounded bg-slate-200" />
                <div className="h-3.5 w-5/6 rounded bg-slate-200" />
              </div>
              <div className="flex gap-2 pt-2">
                <div className="h-6 w-24 rounded bg-slate-200" />
                <div className="h-6 w-20 rounded bg-slate-200" />
                <div className="h-6 w-28 rounded bg-slate-200" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function SidebarSkeleton() {
  return (
    <aside className="glass-panel animate-pulse rounded-2xl p-4">
      <div className="mb-4 h-5 w-32 rounded bg-slate-200" />
      <div className="space-y-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="space-y-2 border-b border-slate-200 pb-3 last:border-b-0">
            <div className="h-3.5 w-24 rounded bg-slate-200" />
            <div className="space-y-1.5">
              <div className="h-4 w-full rounded bg-slate-200" />
              <div className="h-4 w-5/6 rounded bg-slate-200" />
              <div className="h-4 w-4/6 rounded bg-slate-200" />
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}

export function FeaturedShowcaseSkeleton() {
  return (
    <div className="mt-8 animate-pulse">
      <div className="flex h-[370px] items-center justify-center gap-5 overflow-hidden px-6 py-6 sm:h-[400px]">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="h-60 w-42 shrink-0 rounded-xl bg-slate-200/75"
          />
        ))}
      </div>
    </div>
  );
}

export function AdminOverviewSkeleton() {
  return (
    <div className="animate-pulse space-y-5" aria-label="Loading admin overview">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="h-3.5 w-24 rounded bg-slate-200" />
            <div className="mt-3 h-7 w-28 rounded bg-slate-200" />
            <div className="mt-2 h-3 w-40 rounded bg-slate-200" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-44 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="h-4 w-36 rounded bg-slate-200" />
            <div className="mt-3 space-y-2">
              <div className="h-3 w-full rounded bg-slate-200" />
              <div className="h-3 w-4/5 rounded bg-slate-200" />
              <div className="h-3 w-3/5 rounded bg-slate-200" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AdminTableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="animate-pulse overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
        <div className="h-4 w-48 rounded bg-slate-200" />
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex gap-4 px-4 py-3">
            <div className="h-4 w-16 rounded bg-slate-200" />
            <div className="h-4 flex-1 rounded bg-slate-200" />
            <div className="h-4 w-32 rounded bg-slate-200" />
            <div className="h-4 w-24 rounded bg-slate-200" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function AdminGraphSkeleton() {
  return (
    <div className="animate-pulse space-y-4">
      <div className="h-[440px] rounded-2xl border border-slate-700 bg-slate-900/95 p-6">
        <div className="flex gap-2">
          <div className="h-6 w-16 rounded bg-slate-700" />
          <div className="h-6 w-16 rounded bg-slate-800" />
          <div className="h-6 w-16 rounded bg-slate-800" />
        </div>
        <div className="mt-16 flex items-center justify-center">
          <div className="h-52 w-52 rounded-full border-2 border-dashed border-slate-700" />
        </div>
      </div>
    </div>
  );
}

export function AdminListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="animate-pulse space-y-3">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex justify-between gap-4">
            <div className="space-y-2 flex-1">
              <div className="h-4 w-64 rounded bg-slate-200" />
              <div className="h-3.5 w-full rounded bg-slate-200" />
            </div>
            <div className="h-7 w-24 rounded-lg bg-slate-200" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function BookDetailPageSkeleton() {
  return (
    <div className="relative z-10 mx-auto max-w-5xl space-y-5 px-3 py-6 sm:px-6 sm:py-10">
      <div className="glass-panel flex items-center justify-between rounded-2xl px-4 py-3.5 sm:px-6">
        <LatticeLoader
          label="Loading book details, availability & Knowledge Graph links"
          grid={4}
          pattern="orbit"
          color="#0f2942"
          doneColor="#0d9488"
          cellSize={6}
          gap={3}
          showTimer={true}
          fontSize={12}
        />
      </div>
      <div className="glass-panel animate-pulse rounded-2xl p-4 sm:rounded-3xl sm:p-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:gap-6">
          <div className="mx-auto h-56 w-38 shrink-0 rounded-2xl bg-slate-200/80 sm:mx-0 sm:h-72 sm:w-48" />
          <div className="flex-1 space-y-3">
            <div className="h-7 w-4/5 rounded bg-slate-200/80" />
            <div className="h-4 w-2/3 rounded bg-slate-200/80" />
            <div className="h-4 w-1/3 rounded bg-slate-200/80" />
            <div className="mt-4 grid grid-cols-1 gap-3 pt-4 sm:grid-cols-2 md:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-14 rounded-xl bg-slate-200/75" />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
