"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, MousePointer2, RefreshCw, ZoomIn, ZoomOut } from "lucide-react";

export interface GraphVisNode {
  id: string;
  label: string;
  caption: string;
  biblionumber?: number | null;
}

export interface GraphVisEdge {
  id: string;
  source: string;
  target: string;
  type: string;
}

interface PositionedNode extends GraphVisNode {
  x: number;
  y: number;
}

const LABEL_COLORS: Record<string, { fill: string; stroke: string; text: string }> = {
  Book: { fill: "#d8b4fe", stroke: "#a855f7", text: "#1e1b4b" },
  Branch: { fill: "#22d3ee", stroke: "#0891b2", text: "#083344" },
  Author: { fill: "#67e8f9", stroke: "#0e7490", text: "#083344" },
  Discipline: { fill: "#38bdf8", stroke: "#0284c7", text: "#082f49" },
  Subject: { fill: "#f9a8d4", stroke: "#db2777", text: "#500724" },
  Publisher: { fill: "#fcd34d", stroke: "#d97706", text: "#451a03" },
  Classification: { fill: "#6ee7b7", stroke: "#059669", text: "#022c22" },
  Collection: { fill: "#a5b4fc", stroke: "#4f46e5", text: "#1e1b4b" },
  Series: { fill: "#fdba74", stroke: "#ea580c", text: "#431407" },
};

function computeForceLayout(
  nodes: GraphVisNode[],
  edges: GraphVisEdge[],
  width: number,
  height: number,
  seed: number
): PositionedNode[] {
  if (nodes.length === 0) return [];
  const cx = width / 2;
  const cy = height / 2;

  // Compute node degree so hub nodes sit nearer center like Neo4j Bloom/Browser
  const degree = new Map<string, number>();
  for (const n of nodes) degree.set(n.id, 0);
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const sorted = [...nodes].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
  const pos = new Map<string, { x: number; y: number; vx: number; vy: number }>();

  sorted.forEach((n, idx) => {
    if (idx === 0 && (degree.get(n.id) ?? 0) >= 3) {
      pos.set(n.id, { x: cx, y: cy, vx: 0, vy: 0 });
    } else {
      const ring = idx < 10 ? 1 : 2;
      const radius = ring === 1 ? 125 : 215;
      const angle = ((idx + seed * 0.37) / Math.max(1, sorted.length)) * Math.PI * 2;
      pos.set(n.id, {
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius * 0.86,
        vx: 0,
        vy: 0,
      });
    }
  });

  // Quick 90-iteration Fruchterman-Reingold style relaxation
  const repulsion = 4200;
  const springLen = 128;
  for (let iter = 0; iter < 90; iter++) {
    for (let i = 0; i < sorted.length; i++) {
      const a = pos.get(sorted[i].id)!;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = pos.get(sorted[j].id)!;
        const dx = a.x - b.x || 0.5;
        const dy = a.y - b.y || 0.5;
        const distSq = Math.max(180, dx * dx + dy * dy);
        const dist = Math.sqrt(distSq);
        const force = repulsion / distSq;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }

    for (const e of edges) {
      const s = pos.get(e.source);
      const t = pos.get(e.target);
      if (!s || !t) continue;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const f = (dist - springLen) * 0.045;
      const fx = (dx / dist) * f;
      const fy = (dy / dist) * f;
      s.vx += fx;
      s.vy += fy;
      t.vx -= fx;
      t.vy -= fy;
    }

    for (const n of sorted) {
      const p = pos.get(n.id)!;
      // Gentle center gravity
      p.vx += (cx - p.x) * 0.012;
      p.vy += (cy - p.y) * 0.012;
      p.x = Math.max(48, Math.min(width - 48, p.x + p.vx * 0.45));
      p.y = Math.max(44, Math.min(height - 44, p.y + p.vy * 0.45));
      p.vx *= 0.4;
      p.vy *= 0.4;
    }
  }

  return nodes.map((n) => {
    const p = pos.get(n.id)!;
    return { ...n, x: p.x, y: p.y };
  });
}

export function Neo4jGraphViewer({
  title,
  cypherQuery,
  nodes,
  edges,
  onSelectNode,
}: {
  title: string;
  cypherQuery: string;
  nodes: GraphVisNode[];
  edges: GraphVisEdge[];
  onSelectNode?: (node: GraphVisNode) => void;
}) {
  const [viewMode, setViewMode] = useState<"graph" | "table" | "raw">("graph");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [layoutSeed, setLayoutSeed] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    kind: "node" | "pan";
    nodeId?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const svgWidth = 860;
  const svgHeight = 480;

  const computed = useMemo(
    () => computeForceLayout(nodes, edges, svgWidth, svgHeight, layoutSeed),
    [nodes, edges, layoutSeed]
  );

  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const next: Record<string, { x: number; y: number }> = {};
    for (const n of computed) {
      next[n.id] = { x: n.x, y: n.y };
    }
    setPositions(next);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [computed]);

  const distinctLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of nodes) counts.set(n.label, (counts.get(n.label) ?? 0) + 1);
    return Array.from(counts.entries());
  }, [nodes]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragState) return;
    const dx = (e.clientX - dragState.startX) / zoom;
    const dy = (e.clientY - dragState.startY) / zoom;
    if (dragState.kind === "node" && dragState.nodeId) {
      setPositions((prev) => ({
        ...prev,
        [dragState.nodeId!]: {
          x: dragState.origX + dx,
          y: dragState.origY + dy,
        },
      }));
    } else if (dragState.kind === "pan") {
      setPan({
        x: dragState.origX + (e.clientX - dragState.startX),
        y: dragState.origY + (e.clientY - dragState.startY),
      });
    }
  };

  const selectedNode = nodes.find((n) => n.id === selectedId) ?? null;

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-700 bg-[#14181c] text-slate-100 shadow-sm">
      {/* Query Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#1b2026] px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {title}
          </div>
          <div className="truncate font-mono text-xs text-sky-300">$ {cypherQuery}</div>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-[#0f1317] p-1 text-xs">
          {(["graph", "table", "raw"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setViewMode(m)}
              className={`rounded-md px-3 py-1 font-semibold capitalize transition ${
                viewMode === m
                  ? "border-b-2 border-cyan-400 bg-[#1f262e] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {/* Legend Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#181c21] px-4 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          {distinctLabels.map(([lbl, cnt]) => {
            const c = LABEL_COLORS[lbl] || { fill: "#cbd5e1", stroke: "#64748b", text: "#0f172a" };
            return (
              <span
                key={lbl}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold"
                style={{ backgroundColor: c.fill, color: c.text }}
              >
                {lbl} ({cnt})
              </span>
            );
          })}
        </div>
        <span className="font-mono text-slate-400">
          {nodes.length} nodes · {edges.length} relationships
        </span>
      </div>

      {viewMode === "graph" && (
        <div className="relative h-[480px] w-full select-none overflow-hidden bg-[#14181c]">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="h-full w-full cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).dataset.nodeid) return;
              setDragState({
                kind: "pan",
                startX: e.clientX,
                startY: e.clientY,
                origX: pan.x,
                origY: pan.y,
              });
            }}
            onPointerMove={handlePointerMove}
            onPointerUp={() => setDragState(null)}
            onPointerLeave={() => setDragState(null)}
          >
            <defs>
              <marker
                id="neo-arrow"
                viewBox="0 0 10 10"
                refX="27"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#94a3b8" />
              </marker>
            </defs>

            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              {/* Relationships */}
              {edges.map((edge) => {
                const s = positions[edge.source];
                const t = positions[edge.target];
                if (!s || !t) return null;
                const isHighlighted =
                  selectedId !== null && (edge.source === selectedId || edge.target === selectedId);
                const mx = (s.x + t.x) / 2;
                const my = (s.y + t.y) / 2;
                const angleRad = Math.atan2(t.y - s.y, t.x - s.x);
                let angleDeg = (angleRad * 180) / Math.PI;
                if (angleDeg > 90 || angleDeg < -90) angleDeg += 180;

                return (
                  <g key={edge.id} opacity={selectedId && !isHighlighted ? 0.25 : 0.92}>
                    <line
                      x1={s.x}
                      y1={s.y}
                      x2={t.x}
                      y2={t.y}
                      stroke={isHighlighted ? "#38bdf8" : "#64748b"}
                      strokeWidth={isHighlighted ? 2 : 1.25}
                      markerEnd="url(#neo-arrow)"
                    />
                    <text
                      x={mx}
                      y={my - 4}
                      textAnchor="middle"
                      fontSize="8.5"
                      fontFamily="monospace"
                      fill={isHighlighted ? "#7dd3fc" : "#cbd5e1"}
                      transform={`rotate(${angleDeg}, ${mx}, ${my})`}
                    >
                      {edge.type}
                    </text>
                  </g>
                );
              })}

              {/* Nodes */}
              {nodes.map((node) => {
                const p = positions[node.id];
                if (!p) return null;
                const colors = LABEL_COLORS[node.label] || {
                  fill: "#e2e8f0",
                  stroke: "#64748b",
                  text: "#0f172a",
                };
                const isSelected = node.id === selectedId;
                const isHub = node.label === "Branch" || node.label === "Discipline";
                const radius = isHub ? 24 : 21;
                const shortText =
                  node.caption.length > 14 ? `${node.caption.slice(0, 12)}...` : node.caption;

                return (
                  <g
                    key={node.id}
                    transform={`translate(${p.x}, ${p.y})`}
                    className="cursor-pointer"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedId(node.id);
                      setDragState({
                        kind: "node",
                        nodeId: node.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: p.x,
                        origY: p.y,
                      });
                    }}
                    onDoubleClick={() => onSelectNode?.(node)}
                  >
                    {isSelected && (
                      <circle r={radius + 5} fill="none" stroke="#ffffff" strokeWidth={2} opacity={0.85} />
                    )}
                    <circle
                      data-nodeid={node.id}
                      r={radius}
                      fill={colors.fill}
                      stroke={colors.stroke}
                      strokeWidth={2}
                    />
                    <text
                      data-nodeid={node.id}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize="8.5"
                      fontWeight="700"
                      fill={colors.text}
                    >
                      {shortText}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Selected Node Floating Card */}
          {selectedNode && (
            <div className="absolute top-3 left-3 max-w-xs rounded-xl border border-slate-700 bg-[#1b2026]/95 p-3 text-xs shadow-lg backdrop-blur-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-bold uppercase text-cyan-300">
                  {selectedNode.label}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="text-slate-400 hover:text-white"
                >
                  Close
                </button>
              </div>
              <div className="mt-1 font-semibold text-white">{selectedNode.caption}</div>
              {selectedNode.biblionumber ? (
                <button
                  type="button"
                  onClick={() => onSelectNode?.(selectedNode)}
                  className="mt-2 rounded-lg bg-cyan-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-cyan-400"
                >
                  Expand Book Neighborhood
                </button>
              ) : (
                <div className="mt-1 text-[11px] text-slate-400">
                  Double-click or search this node to explore related volumes.
                </div>
              )}
            </div>
          )}

          {/* Neo4j Bottom-Right Control Dock */}
          <div className="absolute right-3 bottom-3 flex items-center gap-1 rounded-xl border border-slate-700 bg-[#1b2026]/95 p-1 text-slate-200 shadow-lg">
            <span className="px-2 text-slate-400" title="Drag nodes or canvas">
              <MousePointer2 className="h-3.5 w-3.5" />
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.2).toFixed(2)))}
              className="rounded-lg p-1.5 hover:bg-slate-700"
              title="Zoom In"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.2).toFixed(2)))}
              className="rounded-lg p-1.5 hover:bg-slate-700"
              title="Zoom Out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="rounded-lg p-1.5 hover:bg-slate-700"
              title="Reset Pan & Zoom"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setLayoutSeed((s) => s + 1)}
              className="rounded-lg p-1.5 hover:bg-slate-700"
              title="Re-layout Force Graph"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {viewMode === "table" && (
        <div className="max-h-[480px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-[#1b2026] text-slate-300">
              <tr>
                <th className="px-4 py-2.5">Source</th>
                <th className="px-4 py-2.5">Relationship</th>
                <th className="px-4 py-2.5">Target</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {edges.map((e) => {
                const s = nodes.find((n) => n.id === e.source);
                const t = nodes.find((n) => n.id === e.target);
                return (
                  <tr key={e.id} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2">
                      <span className="mr-1.5 font-mono text-[10px] text-cyan-300">
                        :{s?.label}
                      </span>
                      {s?.caption}
                    </td>
                    <td className="px-4 py-2 font-mono text-amber-300">[:{e.type}]</td>
                    <td className="px-4 py-2">
                      <span className="mr-1.5 font-mono text-[10px] text-purple-300">
                        :{t?.label}
                      </span>
                      {t?.caption}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {viewMode === "raw" && (
        <pre className="max-h-[480px] overflow-auto p-4 font-mono text-[11px] text-slate-200">
          {JSON.stringify({ nodes, edges }, null, 2)}
        </pre>
      )}
    </div>
  );
}
