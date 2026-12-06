"use client";

import { useRouter } from "next/navigation";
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

  const carouselBooks = books.filter((b) => Boolean(b.cover_url));
  if (carouselBooks.length === 0) return null;

  const carouselItems: CircularCarouselItem[] = carouselBooks.map((b) => ({
    src: b.cover_url,
    alt: b.title,
    title: b.title,
    subtitle: `${b.author || "Catalog Volume"} (${b.available_holdings_count}/${b.holdings_count} available)`,
  }));

  return (
    <section className="mt-8">
      <div className="h-[370px] w-full sm:h-[400px]">
        <CircularCarousel
          items={carouselItems}
          preset="cylinder"
          intro="none"
          cardWidth={165}
          aspectRatio={0.68}
          gap={20}
          autoplay="drift"
          speed={speed}
          direction="left"
          pauseOnHover={true}
          focusOnClick={false}
          draggable={true}
          captions={true}
          fadeColor="#f8fafc"
          depthFade={0.14}
          innerShade={0.85}
          cornerRadius={12}
          onItemClick={(_item, idx) => {
            const target = carouselBooks[idx];
            if (target) {
              router.push(`/books/${target.biblionumber}`);
            }
          }}
        />
      </div>
      <p className="mt-1 text-center text-[11px] font-medium text-slate-500">
        Hover to pause and click any volume cover to view full holdings, subjects, and graph connections
      </p>
    </section>
  );
}
