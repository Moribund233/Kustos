import { CalendarClock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { RepoTabs } from "@/components/layout/repo-tabs";
import { Stage, type DockTab } from "@/components/kit/kit";
import { BuildsSection } from "@/features/settings/components/builds-section";
import { TriggersPanel } from "@/features/actions/triggers-panel";
import { useRepoStore } from "@/stores/repo-store";

/**
 * Actions 页：仓库构建（CI 回调）列表与日志。
 *
 * 右缘 dock 挂「值守规则」——Agent 在 push / 构建失败 / 定时巡航时自动执行
 * 的触发器。规则与构建同源（都围绕 CI 与 push 事件），因此收进本页浮层。
 */
export function ActionsPage() {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);

  const dock: DockTab[] = [
    {
      id: "triggers",
      icon: CalendarClock,
      label: t("actions.dockTriggers"),
      kicker: t("actions.dockTriggersKicker"),
      ariaLabel: t("actions.dockTriggersAria"),
    },
  ];

  return (
    <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      <header className="border-edge-1 border-b pb-5">
        <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">
          {repo?.path ?? "—"}
        </p>
        <h1 className="font-display text-bone mt-[7px] text-[clamp(1.75rem,2.5vw,2.3rem)] leading-none font-medium tracking-tight">
          {t("actions.title")}
        </h1>
        <p className="text-muted-2 mt-2 text-xs">{t("actions.hint")}</p>
      </header>

      <RepoTabs />

      <Stage
        className="mt-4"
        dock={dock}
        panel={() => <TriggersPanel />}
      >
        {repo ? (
          <BuildsSection repoId={repo.id} />
        ) : (
          <p className="text-muted-2 text-xs">{t("settings.noRepo")}</p>
        )}
      </Stage>
    </div>
  );
}
