import { useMemo, useRef, useState } from "react";
import { Menu } from "lucide-react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";

import { Lamp } from "@/components/kit/kit";
import { SkeletonText } from "@/components/kit/skeletons";
import { RepoTabs } from "@/components/layout/repo-tabs";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/hooks";
import { formatRelative } from "@/lib/datetime/format";
import { extractHeadings } from "@/lib/markdown/headings";
import { Markdown } from "@/lib/markdown/markdown";
import { cn } from "@/lib/utils";
import { useRepoStore } from "@/stores/repo-store";

/** `/readme` 的返回体（controller 未标注响应模型，此处按后端字段声明）。 */
interface ReadmePayload {
  found: boolean;
  filename: string | null;
  content: string | null;
  language: string;
  encoding: string;
}

/** `/activities` 分页体中的单条业务事件。 */
interface ActivityItem {
  id: string;
  actor_username: string | null;
  entity_type: string;
  action: string;
  details: string | null;
  created_at: string | null;
}

interface ActivitiesPayload {
  items: ActivityItem[];
  total: number;
  page: number;
  limit: number;
}

/** 动作 → overview 已有的文案键；未登记的动作原样显示，避免漏译时空白。 */
const VERB_KEY: Record<string, string> = {
  created: "overview.verbCreated",
  opened: "overview.verbOpened",
  closed: "overview.verbClosed",
  merged: "overview.verbMerged",
  approved: "overview.verbApproved",
  rejected: "overview.verbRejected",
  cancelled: "overview.verbCancelled",
};

/**
 * 仓库概览页：README 预览 + 最近动态。
 *
 * 两个数据源都走仓库级只读端点，README 内容与活动流遵循同一套仓库读权限；
 * Markdown 复用全局渲染器（含 sanitize），不另开一条渲染路径。
 */
export function RepoOverviewPage() {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const repoId = repo?.id ?? "";
  const ref = repo?.default_branch ?? "HEAD";

  const readmeQuery = useApiQuery<ReadmePayload>({
    queryKey: ["repo-readme", repoId, ref],
    enabled: !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/readme", {
        params: { path: { repo_id: repoId }, query: { ref } },
      });
      if (res.error) throw new Error(t("code.overviewReadmeFailed"));
      return res.data as ReadmePayload;
    },
  });

  const activityQuery = useApiQuery<ActivitiesPayload>({
    queryKey: ["repo-activities", repoId],
    enabled: !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/activities", {
        params: { path: { repo_id: repoId }, query: { limit: 12 } },
      });
      if (res.error) throw new Error(t("code.overviewTimelineFailed"));
      return res.data as ActivitiesPayload;
    },
  });

  const [tocOpen, setTocOpen] = useState(true);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const readme = readmeQuery.data;
  const activities = activityQuery.data?.items ?? [];
  const headings = useMemo(
    () => extractHeadings(readme?.found ? readme.content : null),
    [readme?.content, readme?.found],
  );

  return (
    <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      <header className="border-edge-1 flex items-end justify-between gap-7 border-b pb-5">
        <div className="min-w-0">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">
            {repo?.path ?? "—"}
          </p>
          <h1 className="font-display text-bone mt-[7px] text-[clamp(1.75rem,2.5vw,2.3rem)] leading-none font-medium tracking-tight">
            {repo?.name ?? t("code.overviewTab")}
          </h1>
          <p className="text-muted-2 mt-2 text-xs">{repo?.description || t("code.overviewHint")}</p>
        </div>
      </header>

      <RepoTabs />

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="border-edge-1 bg-ink-900/60 flex h-[calc(100dvh-320px)] min-h-[320px] flex-col rounded-[10px] border">
          <div className="border-edge-1 flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
            {headings.length > 1 ? (
              <button
                type="button"
                onClick={() => setTocOpen((open) => !open)}
                aria-label={t(tocOpen ? "code.overviewTocCollapse" : "code.overviewTocExpand")}
                className="text-muted-2 hover:bg-ink-750/50 hover:text-bone grid size-6 shrink-0 place-items-center rounded-md"
              >
                <Menu className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
            <h2 className="text-bone truncate font-mono text-sm font-semibold">
              {readme?.found && readme.filename ? readme.filename : t("code.overviewReadme")}
            </h2>
            {repo ? (
              <Link
                to={`/${repo.path}/code`}
                className="text-sky hover:underline text-2xs shrink-0"
              >
                {t("code.overviewViewCode")}
              </Link>
            ) : null}
          </div>
          <div className="flex min-h-0 flex-1">
            {headings.length > 1 && tocOpen ? (
              <aside className="border-edge-1 bg-ink-950/30 flex w-[210px] shrink-0 flex-col border-r">
                <nav className="min-h-0 flex-1 overflow-auto px-1.5 py-2">
                  {headings.map((heading) => (
                    <button
                      key={heading.id}
                      type="button"
                      title={heading.text}
                      onClick={() => {
                        setActiveHeading(heading.id);
                        const container = contentRef.current;
                        const target = document.getElementById(heading.id);
                        if (!container || !target || !container.contains(target)) return;
                        // 只滚正文容器：scrollIntoView 会连带 window 一起滚，带动整页。
                        // 减 12px 对齐标题上的 scroll-mt-3。
                        const top =
                          target.getBoundingClientRect().top -
                          container.getBoundingClientRect().top +
                          container.scrollTop -
                          12;
                        container.scrollTo({ top, behavior: "smooth" });
                      }}
                      className={cn(
                        "hover:text-bone block w-full truncate rounded px-1.5 py-1 text-left text-xs transition-colors",
                        heading.level <= 2 ? "text-bone-2" : "text-muted-2 pl-4",
                        activeHeading === heading.id && "bg-amber/10 text-amber",
                      )}
                    >
                      {heading.text}
                    </button>
                  ))}
                </nav>
              </aside>
            ) : null}
            <div ref={contentRef} className="min-h-0 flex-1 overflow-auto px-5 py-4">
              {readmeQuery.isPending ? (
              <SkeletonText lines={8} />
            ) : readmeQuery.error ? (
              <div className="text-muted-2 flex flex-wrap items-center gap-2 text-xs">
                <span>{t("code.overviewReadmeFailed")}</span>
                <Button variant="ghost" size="sm" onClick={() => void readmeQuery.refetch()}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : readme?.found && readme.content ? (
              <Markdown content={readme.content} className="text-sm" withAnchors />
            ) : (
              <p className="text-muted-2 text-sm">{t("code.overviewReadmeMissing")}</p>
            )}
            </div>
          </div>
        </section>

        <section className="border-edge-1 bg-ink-900/60 flex h-[calc(100dvh-320px)] min-h-[320px] flex-col rounded-[10px] border">
          <div className="border-edge-1 flex shrink-0 items-center justify-between border-b px-4 py-3">
            <h2 className="text-bone text-sm font-semibold">{t("code.overviewTimeline")}</h2>
            <span className="text-faint text-2xs">{activityQuery.data?.total ?? 0}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
          {activityQuery.isPending ? (
            <div className="px-4 py-3"><SkeletonText lines={6} /></div>
          ) : activityQuery.error ? (
            <div className="text-muted-2 px-4 py-4 text-xs">{t("code.overviewTimelineFailed")}</div>
          ) : activities.length === 0 ? (
            <p className="text-muted-2 px-4 py-6 text-center text-xs">{t("code.overviewNoActivity")}</p>
          ) : (
            <ol className="px-4 py-1">
              {activities.map((activity) => (
                <li
                  key={activity.id}
                  className="border-edge-1 grid grid-cols-[14px_minmax(0,1fr)] gap-2 border-b py-2.5 last:border-b-0"
                >
                  <Lamp tone="neutral" className="mt-1" />
                  <div className="min-w-0">
                    <p className="text-bone-2 text-xs leading-relaxed">
                      <span className="text-muted">{activity.actor_username ?? "—"}</span>{" "}
                      {t(VERB_KEY[activity.action] ?? "", {
                        defaultValue: activity.action,
                      })}{" "}
                      <span className="text-faint font-mono text-2xs">{activity.entity_type}</span>
                    </p>
                    {activity.details ? (
                      <p className="text-muted-2 mt-0.5 truncate text-2xs">{activity.details}</p>
                    ) : null}
                    <time className="text-faint mt-1 block font-mono text-2xs">
                      {formatRelative(activity.created_at)}
                    </time>
                  </div>
                </li>
              ))}
            </ol>
          )}
          </div>
        </section>
      </div>
    </div>
  );
}
