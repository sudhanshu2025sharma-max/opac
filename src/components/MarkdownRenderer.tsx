"use client";

import React from "react";

function renderInline(text: string): React.ReactNode[] {
  const cleanText = text.replace(/\u2014/g, " - ");
  const parts = cleanText.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 font-mono text-[12px] text-slate-800"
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

export function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let bulletBuffer: string[] = [];

  const flushBullets = (keyPrefix: string) => {
    if (bulletBuffer.length === 0) return;
    elements.push(
      <ul key={keyPrefix} className="my-1.5 ml-5 list-disc space-y-1 text-slate-700">
        {bulletBuffer.map((item, i) => (
          <li key={i} className="leading-relaxed">
            {renderInline(item)}
          </li>
        ))}
      </ul>
    );
    bulletBuffer = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flushBullets(`b-${idx}`);
      return;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      bulletBuffer.push(bulletMatch[1]);
      return;
    }

    flushBullets(`fb-${idx}`);

    const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      elements.push(
        <h4 key={idx} className="mt-3 mb-1 font-serif text-sm font-bold text-slate-900">
          {renderInline(hMatch[2])}
        </h4>
      );
      return;
    }

    const numMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (numMatch) {
      elements.push(
        <div
          key={idx}
          className="mt-3 rounded-lg border border-stone-200 bg-stone-50/80 px-3.5 py-2.5"
        >
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-blue-200 bg-blue-50 text-[11px] font-bold text-blue-900">
              {numMatch[1]}
            </span>
            <div className="text-sm leading-relaxed text-slate-800">
              {renderInline(numMatch[2])}
            </div>
          </div>
        </div>
      );
      return;
    }

    elements.push(
      <p key={idx} className="my-1.5 text-sm leading-relaxed text-slate-700">
        {renderInline(trimmed)}
      </p>
    );
  });

  flushBullets("end");

  return <div className="space-y-0.5 text-sm">{elements}</div>;
}
