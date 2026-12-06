import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AuroraBackdrop } from "@/components/AuroraBackdrop";
import { LibraryLogo } from "@/components/LibraryLogo";
import { BookDetailPageSkeleton } from "@/components/Skeletons";

export default function BookDetailLoading() {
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
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white/80 px-3.5 py-1.5 text-xs font-semibold text-slate-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Catalog
          </Link>
        </div>
      </header>
      <BookDetailPageSkeleton />
    </div>
  );
}
