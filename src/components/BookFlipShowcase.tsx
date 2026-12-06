"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { startBookNavigation } from "@/components/BookRouteLoader";
import CircularCarousel, {
  type CircularCarouselItem,
} from "@/components/reactbits/CircularCarousel";
import type { BookRecord } from "@/lib/types";

interface BookFlipShowcaseProps {
  books: BookRecord[];
  speed?: number;
}

export function BookFlipShowcase({ books, speed = 4 }: BookFlipShowcaseProps) {
  const router = useRouter();
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const carouselBooks = books.filter((b) => Boolean(b.cover_url));
  if (carouselBooks.length === 0) return null;

  const carouselItems: CircularCarouselItem[] = carouselBooks.map((b) => ({
    src: b.cover_url,
    alt: b.title,
    title: b.title,
    subtitle: `${b.author || "Catalog Volume"} (${b.available_holdings_count}/${b.holdings_count} available)`,
  }));

  return (
    <section className="mt-4 overflow-hidden sm:mt-6">
      <div className="h-[265px] w-full sm:h-[365px]">
        <CircularCarousel
          items={carouselItems}
          preset="cylinder"
          intro="none"
          cardWidth={isMobile ? 118 : 165}
          aspectRatio={0.68}
          gap={isMobile ? 12 : 20}
          autoplay="drift"
          speed={speed}
          direction="left"
          pauseOnHover={true}
          focusOnClick={false}
          draggable={true}
          captions={true}
          fadeColor="rgba(255, 255, 255, 0.4)"
          depthFade={0.08}
          innerShade={0.65}
          cornerRadius={12}
          onItemClick={(_item, idx) => {
            const target = carouselBooks[idx];
            if (target) {
              startBookNavigation(target.title);
              router.push(`/books/${target.biblionumber}`);
            }
          }}
        />
      </div>
      <p className="mt-1 px-4 text-center text-[11px] font-medium text-slate-600">
        {isMobile
          ? "Swipe or tap any cover to inspect holdings and graph links"
          : "Hover to pause and click any volume cover to view full holdings, subjects, and graph connections"}
      </p>
    </section>
  );
}
