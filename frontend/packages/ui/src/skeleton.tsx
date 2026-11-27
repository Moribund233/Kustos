import type * as React from "react";

import { cn } from "./utils";

/** 行内占位用 span，避免在 <p>/<strong> 里嵌 div 触发 DOM 嵌套警告。 */
interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  as?: "div" | "span";
}

/**
 * 骨架块：取数期间的形状占位。
 *
 * 对辅助技术隐藏：骨架没有信息量，读屏用户应当听到的是 `aria-busy`
 * 或 role=status 上的加载说明，而不是一堆空占位。
 */
export function Skeleton({ as: Tag = "div", className, ...props }: SkeletonProps) {
  return (
    <Tag aria-hidden="true" className={cn("skeleton h-3 rounded-md", className)} {...props} />
  );
}
