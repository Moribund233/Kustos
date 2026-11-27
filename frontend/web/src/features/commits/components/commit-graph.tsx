import { useEffect, useRef, useState } from "react";

import { formatRelative } from "@/lib/datetime/format";
import {
  graphCanvasHeight,
  graphCanvasWidth,
  graphNodeX,
  graphNodeY,
  laneColor,
  type GraphLayout,
  type LaidOutNode,
} from "@/features/commits/lib/graph-layout";

interface CommitGraphProps {
  layout: GraphLayout;
  onOpen: (node: LaidOutNode, index: number) => void;
  openHint: string;
  zoom: number;
  focusedSha?: string | null;
}

/**
 * 横向提交图：列是提交、行是分支泳道；节点 hover 出卡片，点击卡片由上层打开 diff。
 * 卡片不随节点移出而立即消失（只在整块画布 mouseleave 时清），以便鼠标移过去点击。
 */
export function CommitGraph({ layout, onOpen, openHint, zoom, focusedSha }: CommitGraphProps) {
  const [hovered, setHovered] = useState<{ node: LaidOutNode; index: number } | null>(null);
  const baseWidth = graphCanvasWidth(layout);
  const baseHeight = graphCanvasHeight(layout);
  const width = baseWidth * zoom;
  const height = baseHeight * zoom;

  const nodesRef = useRef(layout.nodes);
  nodesRef.current = layout.nodes;
  useEffect(() => {
    const index = nodesRef.current.findIndex((node) => node.sha === focusedSha);
    const node = index < 0 ? undefined : nodesRef.current[index];
    setHovered(node ? { node, index } : null);
  }, [focusedSha]);

  return (
    <div
      className="relative shrink-0"
      style={{ width, height }}
      onMouseLeave={() => setHovered(null)}
    >
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${baseWidth} ${baseHeight}`}
        className="absolute inset-0"
      >
        {layout.edges.map((edge) => {
          const x1 = graphNodeX(edge.fromRow);
          const y1 = graphNodeY(edge.fromLane);
          const x2 = graphNodeX(edge.toRow);
          const y2 = graphNodeY(edge.toLane);
          const mid = (x1 + x2) / 2;
          const d = y1 === y2 ? `M${x1} ${y1} H${x2}` : `M${x1} ${y1} H${mid} V${y2} H${x2}`;
          return (
            <path
              key={`${edge.from}-${edge.to}`}
              d={d}
              stroke={laneColor(edge.fromLane)}
              strokeWidth={1.4}
              fill="none"
              opacity={0.72}
            />
          );
        })}
        {layout.nodes.map((node, index) => {
          const x = graphNodeX(node.row);
          const y = graphNodeY(node.lane);
          return (
            <g
              key={node.sha}
              role="button"
              tabIndex={0}
              className="cursor-pointer"
              onMouseEnter={() => setHovered({ node, index })}
              onFocus={() => setHovered({ node, index })}
              onBlur={() => setHovered(null)}
              onClick={() => onOpen(node, index)}
              onKeyDown={(event) => {
                if (event.key === "Enter") onOpen(node, index);
              }}
            >
              {focusedSha === node.sha ? (
                <circle cx={x} cy={y} r={11} fill="none" stroke="#f2ae5b" strokeWidth={1.5} />
              ) : null}
              <circle r={13} cx={x} cy={y} fill="transparent" />
              <circle
                cx={x}
                cy={y}
                r={node.is_merge ? 6 : 5}
                fill={laneColor(node.lane)}
                stroke="#0b1116"
                strokeWidth={1.5}
              />
              {node.labels.length ? (
                <circle cx={x} cy={y} r={2.2} fill="#0b1116" />
              ) : null}
            </g>
          );
        })}
      </svg>

      {hovered ? (
        <div
          className="border-edge-2 bg-ink-900/95 absolute z-10 w-[280px] rounded-md border px-3 py-2.5 shadow-xl"
          style={{
            left: graphNodeX(hovered.node.row) * zoom + 16,
            top: Math.max(4, graphNodeY(hovered.node.lane) * zoom - 12),
          }}
          onClick={() => onOpen(hovered.node, hovered.index)}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "Enter") onOpen(hovered.node, hovered.index);
          }}
        >
          <p className="text-bone block truncate text-xs font-semibold">{hovered.node.summary}</p>
          <p className="text-faint mt-1 flex flex-wrap items-center gap-2 font-mono text-2xs">
            <span>{hovered.node.sha.slice(0, 7)}</span>
            <span>{hovered.node.author.name}</span>
            <span>{formatRelative(hovered.node.date)}</span>
            {hovered.node.is_merge ? (
              <span className="border-amber/40 text-amber rounded border px-1">merge</span>
            ) : null}
          </p>
          {hovered.node.labels.length ? (
            <p className="text-muted-2 mt-1.5 flex flex-wrap gap-1">
              {hovered.node.labels.map((label) => (
                <span key={label} className="border-edge-2 text-sage rounded border px-1 text-2xs">
                  {label}
                </span>
              ))}
            </p>
          ) : null}
          <p className="text-faint mt-2 text-2xs">{openHint}</p>
        </div>
      ) : null}
    </div>
  );
}
