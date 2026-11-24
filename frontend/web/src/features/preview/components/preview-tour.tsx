import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useState } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

import { AppWireframe, type PreviewStep } from "./app-wireframe";

/** 四步的顺序：工作台 → 代码 → 评审 → Agent/协同。 */
const STEPS: { id: PreviewStep; titleKey: string; bodyKey: string }[] = [
  { id: "workbench", titleKey: "preview.step1Title", bodyKey: "preview.step1Body" },
  { id: "code", titleKey: "preview.step2Title", bodyKey: "preview.step2Body" },
  { id: "review", titleKey: "preview.step3Title", bodyKey: "preview.step3Body" },
  { id: "agent", titleKey: "preview.step4Title", bodyKey: "preview.step4Body" },
];

export interface PreviewTourProps {
  /** 最后一步的主按钮，以及"跳过"共同调用的收尾动作。 */
  onFinish: () => void;
  /** 最后一步主按钮的文案（登录后是「进入应用」，匿名是「去登录」）。 */
  finishLabel: string;
  className?: string;
}

/**
 * 四步预览。
 *
 * 左侧是文字（这一步讲哪一层），右侧是应用骨架图；两步之间只换画布，
 * 外壳（侧栏/顶栏/dock）始终在场，四步看完正好拼成一个完整工作台。
 * 状态只在本组件内，进入/退出由调用方决定——这样同一个组件既能当
 * 全屏页（/preview），也能当登录后的首次引导浮层。
 */
export function PreviewTour({ onFinish, finishLabel, className }: PreviewTourProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const step = STEPS[index]!;
  const last = index === STEPS.length - 1;

  const go = (next: number) => setIndex(Math.min(Math.max(next, 0), STEPS.length - 1));

  return (
    <div className={cn("grid items-center gap-8 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] lg:gap-12", className)}>
      {/* 文字列 */}
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <span className="text-amber font-mono text-2xs tracking-[0.18em]">
            {String(index + 1).padStart(2, "0")} / {String(STEPS.length).padStart(2, "0")}
          </span>
          <span aria-hidden="true" className="bg-edge-2 h-px flex-1" />
          <span className="text-faint text-2xs font-semibold tracking-[0.16em] uppercase">
            {t("preview.label")}
          </span>
        </div>

        <motion.div
          key={step.id}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          className="mt-5"
        >
          <h2 className="font-display text-bone text-[clamp(1.7rem,2.4vw,2.35rem)] font-medium tracking-[-0.02em] leading-[1.1]">
            {t(step.titleKey)}
          </h2>
          <p className="text-muted mt-3.5 text-sm leading-[1.75]">{t(step.bodyKey)}</p>
        </motion.div>

        {/* 步骤点：位置与进度一眼可见，点一下可跨步跳 */}
        <div className="mt-7 flex items-center gap-2" role="tablist" aria-label={t("preview.label")}>
          {STEPS.map((item, itemIndex) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={itemIndex === index}
              aria-label={t(item.titleKey)}
              onClick={() => go(itemIndex)}
              className={cn(
                "h-1 rounded-full transition-all duration-200",
                itemIndex === index ? "bg-amber w-7" : "bg-bone/15 hover:bg-bone/30 w-3.5",
              )}
            />
          ))}
        </div>

        <div className="mt-7 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => go(index - 1)}
            disabled={index === 0}
            className="border-edge-2 text-bone-2 hover:border-edge-3 hover:text-bone inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs transition-colors disabled:pointer-events-none disabled:opacity-35"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            {t("preview.back")}
          </button>
          <button
            type="button"
            onClick={() => (last ? onFinish() : go(index + 1))}
            className="bg-amber text-ink-1000 hover:bg-amber-2 inline-flex h-9 items-center gap-1.5 rounded-md px-3.5 text-xs font-semibold transition-colors"
          >
            {last ? finishLabel : t("preview.next")}
            {last ? (
              <Check className="size-3.5" aria-hidden="true" />
            ) : (
              <ArrowRight className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* 骨架画布 */}
      <motion.div
        key={step.id}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.26, ease: "easeOut" }}
        className="min-w-0"
      >
        <AppWireframe step={step.id} />
      </motion.div>
    </div>
  );
}
