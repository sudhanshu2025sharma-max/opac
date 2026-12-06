"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { LibraryLogo } from "@/components/LibraryLogo";
import LatticeLoader from "@/components/reactbits/LatticeLoader";

const EVENT_NAME = "scholarsearch:book-nav-start";

export function startBookNavigation(title?: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ title?: string }>(EVENT_NAME, { detail: { title } })
  );
}

export function BookRouteLoader() {
  const pathname = usePathname();
  const [navigatingTitle, setNavigatingTitle] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onStart = (e: Event) => {
      const detail = (e as CustomEvent<{ title?: string }>).detail;
      setNavigatingTitle(detail?.title || null);
      setVisible(true);
    };
    window.addEventListener(EVENT_NAME, onStart);
    return () => window.removeEventListener(EVENT_NAME, onStart);
  }, []);

  // Dismiss overlay once Next.js completes route change or after safety timeout
  useEffect(() => {
    setVisible(false);
    setNavigatingTitle(null);
  }, [pathname]);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      setVisible(false);
      setNavigatingTitle(null);
    }, 15000);
    return () => clearTimeout(timer);
  }, [visible]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/20 p-4 backdrop-blur-md"
          role="status"
          aria-live="polite"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2 }}
            className="glass-panel flex w-full max-w-sm flex-col items-center rounded-3xl p-6 text-center shadow-2xl"
          >
            <div className="mb-3">
              <LibraryLogo size={42} />
            </div>
            <p className="font-serif text-base font-bold text-slate-950">
              Opening Book Record
            </p>
            {navigatingTitle && (
              <p className="mt-1 line-clamp-2 text-xs font-medium text-slate-700">
                {navigatingTitle}
              </p>
            )}
            <div className="mt-4 flex justify-center">
              <LatticeLoader
                label="Fetching holdings & graph links"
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
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
