import { useCallback } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";

import { BrandMark } from "@/components/brand/brand-mark";
import { PreviewTour } from "@/features/preview/components/preview-tour";
import { markPreviewSeen } from "@/features/preview/lib/preview-storage";
import { useAuthStore } from "@/stores/auth-store";

/**
 * 应用预览页（`/preview`）。
 *
 * 首次引导入口：匿名访问受保护路由且没看过引导时，RequireAuth 会把人送到
 * 这里；登录页底部那行「应用预览」也指向这里。四步、纯骨架、不需要账号。
 *
 * 谁都能看：未登录看的是"这个应用长什么样"，末尾的「去登录」正是引导
 * 登录的入口；登录后从显式入口进来则看"进应用之前先把四层过一遍"。
 * 收尾按钮因此按会话状态换文案，并把引导标记为已看过。
 */
export function PreviewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const authed = useAuthStore((state) => state.status === "authed");

  /** 收尾：记下已看过，然后按会话状态去应用或登录。 */
  const finish = useCallback(() => {
    markPreviewSeen();
    navigate(authed ? "/" : "/login", { replace: true });
  }, [authed, navigate]);

  return (
    <div className="bg-ink-1000 relative min-h-screen overflow-hidden">
      {/* 氛围层与登录页同源，切换时不跳色 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(1000px_680px_at_14%_-10%,rgba(242,174,91,0.09),transparent_64%),radial-gradient(820px_560px_at_92%_0%,rgba(131,169,196,0.05),transparent_60%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.03] mix-blend-soft-light bg-[url('data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27180%27%20height=%27180%27%3E%3Cfilter%20id=%27n%27%3E%3CfeTurbulence%20type=%27fractalNoise%27%20baseFrequency=%27.86%27%20numOctaves=%273%27%20stitchTiles=%27stitch%27/%3E%3C/filter%3E%3Crect%20width=%27100%25%27%20height=%27100%25%27%20filter=%27url(%23n)%27/%3E%3C/svg%3E')]"
      />

      <div className="relative mx-auto flex min-h-screen max-w-[1240px] flex-col px-[clamp(20px,4vw,56px)] py-8">
        <header className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-2.5">
            <BrandMark size={30} />
            <span>
              <span className="font-display text-bone block text-lg font-semibold tracking-[0.16em] leading-none">
                KUSTOS
              </span>
              <span className="text-faint mt-1 block text-2xs font-semibold tracking-[0.2em]">
                {t("login.brandTagline")}
              </span>
            </span>
          </span>
          <Link
            to={authed ? "/" : "/login"}
            className="text-muted-2 hover:text-bone text-xs transition-colors"
          >
            {authed ? t("preview.start") : t("preview.backToLogin")}
          </Link>
        </header>

        <main className="flex flex-1 items-center py-12">
          <PreviewTour onFinish={finish} finishLabel={authed ? t("preview.start") : t("preview.signIn")} className="w-full" />
        </main>

        <footer className="text-faint text-2xs">{t("preview.replayHint")}</footer>
      </div>
    </div>
  );
}
