"use client";

import React from "react";
import { BookOpen, CheckCircle2, MapPin, Sparkles, Tag, XCircle } from "lucide-react";

function renderInline(text: string): React.ReactNode[] {
  const cleanText = text.replace(/\u2014/g, " - ");
  const parts = cleanText.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-950">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded-md border border-sky-200/80 bg-sky-50/80 px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-[#0f2942]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={idx} className="italic text-slate-800">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderMetadataBadge(key: string, value: string, idx: number) {
  const lowerKey = key.toLowerCase();
  const cleanVal = value.replace(/\*\*/g, "").trim();

  if (lowerKey.includes("avail")) {
    const isZero = /\b0\/\d+/.test(cleanVal) || /unavailable|checked out/i.test(cleanVal);
    return (
      <span
        key={idx}
        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
          isZero
            ? "border border-rose-200 bg-rose-50 text-rose-900"
            : "border border-emerald-200 bg-emerald-50 text-emerald-900"
        }`}
      >
        {isZero ? <XCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
        {cleanVal}
      </span>
    );
  }

  if (lowerKey.includes("call")) {
    return (
      <span
        key={idx}
        className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#0f2942]"
      >
        <Tag className="h-3 w-3 text-sky-700" />
        Call# {cleanVal}
      </span>
    );
  }

  if (lowerKey.includes("branch") || lowerKey.includes("location")) {
    return (
      <span
        key={idx}
        className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50/85 px-2 py-0.5 text-[11px] font-medium text-teal-950"
      >
        <MapPin className="h-3 w-3 text-teal-700" />
        {cleanVal}
      </span>
    );
  }

  return (
    <span
      key={idx}
      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50/90 px-2 py-0.5 text-[11px] font-medium text-slate-800"
    >
      <span className="font-semibold text-slate-600">{key}:</span>
      <span>{cleanVal}</span>
    </span>
  );
}

interface OrderedItem {
  num: string;
  titleLine: string;
  metaPairs: { key: string; val: string }[];
  notes: string[];
}

function isMetadataKey(key: string): boolean {
  return /^(authors?|publisher|edition|year|call\s*#?|call\s*number|branch|location|availability|copies|isbn|subjects?|collection)$/i.test(
    key.trim()
  );
}

export function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.replace(/\u2014/g, " - ").split(/\r?\n/);
  const elements: React.ReactNode[] = [];

  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      elements.push(
        <div key={`hr-${blockKey++}`} className="my-3 border-t border-slate-200/80" />
      );
      i += 1;
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      elements.push(
        <div key={`h-${blockKey++}`} className="mt-4 mb-2 flex items-center gap-2 first:mt-0">
          <span className="h-4 w-1 rounded-full bg-gradient-to-b from-[#0f2942] to-teal-500" />
          <h4 className="font-serif text-[15px] font-bold tracking-tight text-slate-950">
            {renderInline(hMatch[2])}
          </h4>
        </div>
      );
      i += 1;
      continue;
    }

    // Blockquote / Callout
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      elements.push(
        <div
          key={`q-${blockKey++}`}
          className="my-2.5 flex items-start gap-2.5 rounded-xl border border-teal-200/80 bg-gradient-to-r from-teal-50/80 to-sky-50/70 px-3.5 py-2.5 text-[13px] text-slate-800"
        >
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
          <div className="leading-relaxed">{renderInline(quoteLines.join(" "))}</div>
        </div>
      );
      continue;
    }

    // Numbered recommendation / list group (captures nested sub-bullets inside same card!)
    const numMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (numMatch) {
      const groupItems: OrderedItem[] = [];

      while (i < lines.length) {
        const curTrim = lines[i].trim();
        const curNum = curTrim.match(/^(\d+)\.\s+(.*)$/);
        if (!curNum) break;

        const item: OrderedItem = {
          num: curNum[1],
          titleLine: curNum[2],
          metaPairs: [],
          notes: [],
        };
        i += 1;

        // Absorb blank lines + nested/indented bullets or descriptive continuation lines
        while (i < lines.length) {
          const nextRaw = lines[i];
          const nextTrim = nextRaw.trim();
          if (!nextTrim) {
            // Look ahead: if next non-empty line is another indented bullet belonging to this item, skip blank line
            let peek = i + 1;
            while (peek < lines.length && !lines[peek].trim()) peek++;
            if (
              peek < lines.length &&
              (/^\s+[-*•]\s+/.test(lines[peek]) ||
                /^[-*•]\s+(?:Authors?|Publisher|Call\s*#?|Call Number|Branch|Availability|Why it fits|Summary|Relevance|Edition)/i.test(
                  lines[peek].trim()
                ))
            ) {
              i += 1;
              continue;
            }
            break;
          }

          if (
            /^(\d+)\.\s+/.test(nextTrim) ||
            /^#{1,3}\s+/.test(nextTrim) ||
            /^(-{3,}|\*{3,})$/.test(nextTrim) ||
            nextTrim.startsWith(">")
          ) {
            break;
          }

          const subBullet = nextTrim.match(/^[-*•]\s+(.*)$/);
          const lineBody = subBullet ? subBullet[1] : nextTrim;
          const kvMatch = lineBody.match(/^\*{0,2}([A-Za-z0-9#/\s&-]{2,24})\*{0,2}:\s*(.+)$/);

          if (kvMatch && isMetadataKey(kvMatch[1])) {
            item.metaPairs.push({ key: kvMatch[1].trim(), val: kvMatch[2].trim() });
          } else if (kvMatch) {
            item.notes.push(`**${kvMatch[1].trim()}:** ${kvMatch[2].trim()}`);
          } else if (subBullet || /^\s{2,}/.test(nextRaw)) {
            item.notes.push(lineBody);
          } else {
            break;
          }
          i += 1;
        }

        // Also unpack inline " | " segments on single-line pipe responses gracefully
        if (item.metaPairs.length === 0 && item.titleLine.includes(" | ")) {
          const segments = item.titleLine.split(" | ").map((s) => s.trim()).filter(Boolean);
          item.titleLine = segments[0];
          for (const seg of segments.slice(1)) {
            const kv = seg.match(/^([A-Za-z0-9#/\s&-]{2,22}):\s*(.+)$/);
            if (kv) {
              item.metaPairs.push({ key: kv[1].trim(), val: kv[2].trim() });
            } else {
              item.notes.push(seg);
            }
          }
        }

        groupItems.push(item);

        // Skip single blank line between consecutive numbered items
        if (i < lines.length && !lines[i].trim()) {
          let peek = i + 1;
          while (peek < lines.length && !lines[peek].trim()) peek++;
          if (peek < lines.length && /^(\d+)\.\s+/.test(lines[peek].trim())) {
            i = peek;
          }
        }
      }

      elements.push(
        <div key={`ol-${blockKey++}`} className="my-2.5 space-y-2.5">
          {groupItems.map((it, idx) => (
            <div
              key={`${it.num}-${idx}`}
              className="rounded-xl border border-slate-200/80 bg-white/80 p-3.5 shadow-xs backdrop-blur-sm transition hover:border-sky-300/80"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#0f2942] to-[#0d9488] text-[11px] font-bold text-white shadow-xs">
                  {it.num}
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="font-serif text-[14.5px] leading-snug font-semibold text-slate-950">
                    {renderInline(it.titleLine)}
                  </div>

                  {it.metaPairs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {it.metaPairs.map((mp, mIdx) => renderMetadataBadge(mp.key, mp.val, mIdx))}
                    </div>
                  )}

                  {it.notes.length > 0 && (
                    <div className="space-y-1 text-[13px] leading-relaxed text-slate-700">
                      {it.notes.map((n, nIdx) => (
                        <p key={nIdx}>{renderInline(n)}</p>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      );
      continue;
    }

    // Bullet block (detect compact metric/publisher count pills vs prose bullets)
    if (/^[-*•]\s+/.test(trimmed)) {
      const bullets: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        bullets.push(lines[i].trim().replace(/^[-*•]\s+/, ""));
        i += 1;
      }

      const compactPairs = bullets
        .map((b) => b.match(/^([^:]{2,45}):\s*(\d[\d,]*)$/))
        .filter((m): m is RegExpMatchArray => Boolean(m));

      if (bullets.length >= 2 && compactPairs.length === bullets.length) {
        elements.push(
          <div key={`ul-grid-${blockKey++}`} className="my-2.5 flex flex-wrap gap-1.5">
            {compactPairs.map((m, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white/85 px-2.5 py-1 text-xs font-medium text-slate-800 shadow-2xs"
              >
                <span>{renderInline(m[1].trim())}</span>
                <span className="rounded bg-[#0f2942]/10 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#0f2942]">
                  {m[2]}
                </span>
              </span>
            ))}
          </div>
        );
      } else {
        elements.push(
          <ul key={`ul-${blockKey++}`} className="my-2 space-y-1.5 pl-1 text-[13.5px] text-slate-700">
            {bullets.map((item, idx) => (
              <li key={idx} className="flex items-start gap-2 leading-relaxed">
                <BookOpen className="mt-1 h-3.5 w-3.5 shrink-0 text-teal-700" />
                <span className="min-w-0 flex-1">{renderInline(item)}</span>
              </li>
            ))}
          </ul>
        );
      }
      continue;
    }

    // Highlighted top summary KPI line (e.g. "Total distinct matching books: 17 ...")
    if (/^(total\s+distinct|exact\s+count|summary):/i.test(trimmed)) {
      elements.push(
        <div
          key={`kpi-${blockKey++}`}
          className="my-2 rounded-xl border border-sky-200/90 bg-gradient-to-r from-sky-50/90 to-indigo-50/80 px-3.5 py-2.5 text-sm font-semibold text-[#0f2942]"
        >
          {renderInline(trimmed)}
        </div>
      );
      i += 1;
      continue;
    }

    // Standard paragraph
    elements.push(
      <p key={`p-${blockKey++}`} className="my-1.5 text-[13.5px] leading-relaxed text-slate-700">
        {renderInline(trimmed)}
      </p>
    );
    i += 1;
  }

  return <div className="space-y-0.5 text-sm">{elements}</div>;
}
