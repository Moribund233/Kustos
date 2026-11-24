import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 预览步骤。与工作台里真实页面一一对应，骨架因此不是随意糊的方块：
 * 每一屏都能在应用里找到同构的那一页。
 */
export type PreviewStep = "workbench" | "code" | "review" | "agent";

/** 占位条：骨架里的文字行。 */
function Bar({ className }: { className?: string }) {
  return <span className={cn("block h-2 rounded-full bg-bone/[0.13]", className)} />;
}

/** 占位块：骨架里的面板/卡片。 */
function Card({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <div className={cn("border-edge-1 bg-ink-900/70 rounded-xl border p-3", className)}>{children}</div>
  );
}

/** 头像占位。 */
function Dot({ className }: { className?: string }) {
  return <span className={cn("block size-5 shrink-0 rounded-full bg-bone/20", className)} />;
}

/* ------------------------------------------------------------------ */
/* 四屏骨架内容                                                        */
/* ------------------------------------------------------------------ */

/** 工作台：四格统计 + 贡献方格 + 动态流。 */
function WorkbenchBody() {
  return (
    <div className="flex h-full flex-col gap-2.5">
      <div className="grid grid-cols-4 gap-2.5">
        {["w-9", "w-7", "w-8", "w-10"].map((width, index) => (
          <Card key={index} className="flex flex-col gap-2 p-2.5">
            <Bar className={cn("h-2.5 bg-bone/25", width)} />
            <Bar className="w-11 bg-bone/[0.09]" />
          </Card>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 gap-2.5 sm:grid-cols-[1.15fr_1fr]">
        <Card className="flex min-h-0 flex-col gap-2.5">
          <Bar className="w-16" />
          {/* 贡献方格：确定性明暗，避免每次渲染闪 */}
          <div className="grid grid-flow-col grid-cols-14 grid-rows-5 gap-1">
            {Array.from({ length: 70 }).map((_, index) => {
              const tint = (index * 7) % 11;
              return (
                <span
                  key={index}
                  className={cn(
                    "size-2.5 rounded-[2px]",
                    tint === 0 || tint === 4
                      ? "bg-amber/75"
                      : tint === 2 || tint === 7
                        ? "bg-sage/60"
                        : "bg-bone/[0.07]",
                  )}
                />
              );
            })}
          </div>
          {/* 方格下方补两行说明，避免卡片下半截空着 */}
          <div className="mt-auto flex flex-col gap-2 pt-1">
            <Bar className="w-[62%] bg-bone/[0.08]" />
            <Bar className="w-[44%] bg-bone/[0.06]" />
          </div>
        </Card>
        <Card className="flex min-h-0 flex-col gap-3">
          <Bar className="w-14" />
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div key={row} className="flex items-center gap-2">
              <Dot className={cn("size-3", row === 0 ? "bg-amber/60" : "bg-bone/20")} />
              <Bar className={row % 2 === 0 ? "w-[74%]" : "w-[58%]"} />
            </div>
          ))}
        </Card>
      </div>
    </div>
  );
}

/** 代码：文件树 + 代码区。 */
function CodeBody() {
  return (
    <div className="grid h-full grid-cols-[34%_1fr] gap-2.5">
      <Card className="flex min-h-0 flex-col gap-2.5">
        <Bar className="w-16" />
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((row) => (
          <div
            key={row}
            className="flex items-center gap-2"
            style={{ paddingLeft: row > 2 && row < 6 ? 10 : row >= 6 ? 20 : 0 }}
          >
            <span className="bg-amber/45 size-2.5 rounded-[2px]" />
            <Bar className={row % 2 === 0 ? "w-[62%]" : "w-[46%]"} />
          </div>
        ))}
      </Card>
      <Card className="flex min-h-0 flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <span className="border-amber/30 bg-amber/10 h-5 w-14 rounded-[5px] border" />
          <Bar className="w-11 bg-bone/[0.09]" />
          <Bar className="ml-auto w-9 bg-bone/[0.09]" />
        </div>
        <div className="flex flex-col gap-[7px]">
          {Array.from({ length: 15 }).map((_, line) => (
            <div
              key={line}
              className="flex items-center gap-2.5"
              style={{ paddingLeft: line % 4 === 2 ? 12 : line % 4 === 3 ? 24 : 0 }}
            >
              <span className="text-faint/50 w-2.5 font-mono text-[7px] leading-none">{line + 1}</span>
              <Bar
                className={cn(
                  line % 5 === 1 ? "bg-amber/40 w-[38%]" : line % 3 === 0 ? "w-[72%]" : "w-[55%]",
                )}
              />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

/** 评审：PR 列表 + diff + 行内评论。 */
function ReviewBody() {
  return (
    <div className="grid h-full grid-cols-[32%_1fr] gap-2.5">
      <Card className="flex min-h-0 flex-col gap-2.5">
        <Bar className="w-12" />
        {[0, 1, 2, 3, 4].map((row) => (
          <div
            key={row}
            className={cn(
              "flex flex-col gap-2 rounded-lg p-2",
              row === 0 ? "border-amber/25 bg-amber/[0.07] border" : "bg-bone/[0.03]",
            )}
          >
            <Bar className={row === 0 ? "w-[86%]" : "w-[64%]"} />
            <div className="flex items-center gap-1.5">
              <span className="bg-rose/50 size-2.5 rounded-full" />
              <span className="bg-bone/15 size-1.5 rounded-full" />
            </div>
          </div>
        ))}
      </Card>
      <Card className="flex min-h-0 flex-col gap-1.5">
        <div className="flex items-center gap-2 pb-1">
          <Bar className="w-16 bg-bone/25" />
          <span className="border-sage/25 bg-sage/10 h-4 w-12 rounded-full border" />
        </div>
        {Array.from({ length: 11 }).map((_, line) => (
          <div
            key={line}
            className={cn(
              "flex items-center gap-2 rounded-[3px] px-1.5 py-[3px]",
              line === 4 ? "bg-rose/[0.07]" : line === 3 || line === 5 || line === 8 ? "bg-sage/[0.07]" : "",
            )}
          >
            <span
              className={cn(
                "w-1.5 font-mono text-[8px] leading-none",
                line === 4 ? "text-rose" : line === 3 || line === 5 || line === 8 ? "text-sage" : "text-faint/40",
              )}
            >
              {line === 4 ? "−" : line === 3 || line === 5 || line === 8 ? "+" : " "}
            </span>
            <Bar
              className={cn(
                line === 4
                  ? "bg-rose/30 w-[64%]"
                  : line === 3 || line === 5 || line === 8
                    ? "bg-sage/30 w-[48%]"
                    : "w-[76%]",
              )}
            />
          </div>
        ))}
        <div className="border-edge-1 mt-auto flex items-start gap-2 border-t pt-2.5">
          <Dot className="bg-sky/60 size-3.5" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Bar className="w-[78%] bg-bone/[0.1]" />
            <Bar className="w-[42%] bg-bone/[0.07]" />
          </div>
        </div>
      </Card>
    </div>
  );
}

/** Agent 与协同：会话 + 用量面板 + 房间。 */
function AgentBody() {
  return (
    <div className="grid h-full grid-cols-[1fr_38%] gap-2.5">
      <Card className="flex min-h-0 flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Dot className="bg-amber/60 size-3.5" />
          <Bar className="w-14" />
        </div>
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <div
            key={row}
            className={cn(
              "flex flex-col gap-1.5 rounded-lg p-2",
              row === 2
                ? "border-amber/20 bg-amber/[0.06] w-[68%] self-end border"
                : row === 4
                  ? "bg-bone/[0.05] w-[76%] self-start"
                  : "bg-bone/[0.04] w-[84%] self-start",
            )}
          >
            <Bar className={row === 2 ? "bg-amber/25 w-[72%]" : "w-[78%]"} />
            <Bar className="w-[46%] bg-bone/[0.07]" />
          </div>
        ))}
      </Card>
      <Card className="flex min-h-0 flex-col gap-2.5">
        <Bar className="w-16" />
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="flex items-baseline justify-between gap-2">
            <Bar className="w-12 bg-bone/[0.09]" />
            <Bar className={row === 0 ? "bg-amber/40 w-9" : "w-7"} />
          </div>
        ))}
        <div className="border-edge-1 mt-auto flex items-center gap-2 border-t pt-2.5">
          <span className="border-sage/40 bg-sage/15 size-3.5 rounded-[4px] border" />
          <Bar className="w-16 bg-bone/[0.09]" />
        </div>
      </Card>
    </div>
  );
}

const BODY: Record<PreviewStep, () => ReactNode> = {
  workbench: WorkbenchBody,
  code: CodeBody,
  review: ReviewBody,
  agent: AgentBody,
};

/* ------------------------------------------------------------------ */
/* 外壳（顶栏 + 侧栏 + 右缘 dock）                                      */
/* ------------------------------------------------------------------ */

export interface AppWireframeProps {
  step: PreviewStep;
  className?: string;
}

/**
 * 应用骨架图。
 *
 * 画的是外壳本身：顶栏、左侧仓库导航、内容画布、右缘二级面板的 dock。
 * 每一步只强调当前那一层（其余层压暗到 40%），四步下来正好把骨架
 * 拼成一个完整的工作台——预览页因此不像四张互不相干的插图。
 *
 * 全部用占位块，没有真实数据，也没有截图：数据会过期，骨架不会。
 *
 * 高度用 aspect 跟着宽度走（16:10，接近真实窗口比例）。早先写死 268px
 * 时，宽屏下画布会显得又扁又长，像条横幅而不像一个应用。
 */
export function AppWireframe({ step, className }: AppWireframeProps) {
  const Body = BODY[step];

  return (
    <div
      aria-hidden="true"
      className={cn(
        "border-edge-2 bg-ink-950/85 flex aspect-[16/10] flex-col overflow-hidden rounded-[14px] border shadow-[0_40px_90px_rgba(0,0,0,0.55)]",
        className,
      )}
    >
      {/* 顶栏 */}
      <div className="border-edge-1 flex h-10 shrink-0 items-center gap-2.5 border-b px-3">
        <span className="bg-amber/70 size-2 rounded-full" />
        <div className="border-edge-1 bg-ink-900/80 flex h-5 w-[34%] items-center rounded-md border px-2">
          <Bar className="w-16 bg-bone/[0.09]" />
        </div>
        <div className="ml-auto flex items-center gap-2.5">
          <span className="text-faint/70 font-mono text-[9px] leading-none">⌘K</span>
          <Dot className="size-4" />
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* 左侧仓库导航 */}
        <div
          className={cn(
            "border-edge-1 flex w-12 shrink-0 flex-col items-center gap-2.5 border-r py-3 transition-opacity duration-300",
            step === "workbench" ? "opacity-100" : "opacity-40",
          )}
        >
          <span className="bg-amber/80 size-5 rounded-[6px]" />
          <span className="border-amber/40 bg-amber/10 mt-1 size-4 rounded-[5px] border" />
          <Bar className="w-4" />
          <Bar className="w-4" />
          <Bar className="w-4" />
          <Bar className="w-4" />
          <Bar className="w-4" />
        </div>

        {/* 画布 */}
        <div className="min-w-0 flex-1 overflow-hidden p-3">
          <Body />
        </div>

        {/* 右缘 dock + 二级面板 */}
        <div
          className={cn(
            "border-edge-1 flex w-9 shrink-0 flex-col items-center justify-center gap-2 border-l transition-opacity duration-300",
            step === "agent" ? "opacity-100" : "opacity-35",
          )}
        >
          <span className="border-amber/40 bg-amber/10 size-5.5 rounded-md border" />
          <span className="border-edge-2 bg-ink-900 size-5.5 rounded-md border" />
        </div>
      </div>
    </div>
  );
}
