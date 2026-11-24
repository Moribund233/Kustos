import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslation } from "react-i18next";

import { BrandMark } from "@/components/brand/brand-mark";
import { PreviewTour } from "@/features/preview/components/preview-tour";
import { hasSeenPreview, markPreviewSeen } from "@/features/preview/lib/preview-storage";

/**
 * 首次进入应用时的预览浮层。
 *
 * 只出现一次：跳过、走完、按 Esc 都算「看过了」，写进
 * `kustos.preview.seen.v1` 之后不再出现（见 lib/preview-storage）。
 * 想再看一遍可以从登录页底部的「应用预览」重新打开。
 *
 * 为什么是浮层而不是重定向到 /preview：从深链接（比如别人发来的 PR 地址）
 * 进来时，重定向会把目标地址丢掉；浮层盖在上面，关掉就还在原地。
 */
export function FirstRunPreview() {
  const { t } = useTranslation();
  // 惰性初始化：只在挂载时读一次 localStorage，之后由 state 主导
  const [open, setOpen] = useState(() => !hasSeenPreview());

  const close = useCallback(() => {
    markPreviewSeen();
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={t("preview.label")}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className="bg-ink-1000 fixed inset-0 z-[70] overflow-y-auto"
        >
          {/* 与外壳同源的氛围层：预览不该像弹窗，更像应用本人的第一屏 */}
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 bg-[radial-gradient(1100px_720px_at_12%_-14%,rgba(242,174,91,0.075),transparent_62%),radial-gradient(900px_620px_at_94%_-4%,rgba(131,169,196,0.045),transparent_58%)]"
          />

          <div className="relative mx-auto flex min-h-full max-w-[1240px] flex-col px-[clamp(20px,4vw,56px)] py-8">
            <header className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-2.5">
                <BrandMark size={28} />
                <span className="font-display text-bone text-lg font-semibold tracking-[0.16em] leading-none">
                  KUSTOS
                </span>
              </span>
              <button
                type="button"
                onClick={close}
                className="text-muted-2 hover:text-bone -mr-1 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors"
              >
                {t("preview.skip")}
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </header>

            <div className="flex flex-1 items-center py-10">
              <PreviewTour onFinish={close} finishLabel={t("preview.start")} className="w-full" />
            </div>

            <footer className="text-faint text-2xs">{t("preview.replayHint")}</footer>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
