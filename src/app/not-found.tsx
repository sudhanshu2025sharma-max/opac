import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center px-4 text-center">
      <div className="glass-panel rounded-2xl p-8">
        <p className="font-mono text-xs font-semibold tracking-wider text-slate-500 uppercase">
          404
        </p>
        <h1 className="mt-2 font-serif text-2xl font-bold text-slate-900">
          Catalog Page Not Found
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          The requested record or page could not be located in the library catalog.
        </p>
        <Link
          href="/"
          className="mt-5 inline-flex items-center rounded-xl bg-[#0f2942] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#173b5e]"
        >
          Return to Search
        </Link>
      </div>
    </main>
  );
}
