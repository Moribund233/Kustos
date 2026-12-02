import { Suspense, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, Outlet, useLocation, useParams } from "react-router";

import { toApiError } from "@kustos/api";

import { PageFallback } from "@/components/layout/page-fallback";
import { api } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/hooks";
import { repoSegmentHref, type RepoSegment } from "@/lib/repo-route";
import { useRepoStore, type RepoSummary } from "@/stores/repo-store";

/** GET /api/v1/repo/{owner}/{repo} 的返回体即仓库详情，字段与列表项同形。 */
type RepoDetail = RepoSummary;

/**
 * 仓库级页面的外壳：把 URL 里的 `/:owner/:repo` 解析成仓库对象。
 *
 * 先查已加载的仓库列表（常见路径，零请求）；列表里没有时再走后端的
 * slug 导航别名 `GET /api/v1/repo/{owner}/{repo}`，这样深链接、刷新以及
 * 不在列表首页的仓库都能直接打开。解析结果写回 `repo-store.current`，
 * 让代码、Issue、PR 等页面继续从 store 读当前仓库，而不必各自再从 URL
 * 解一遍。
 *
 * 解析完成前渲染骨架而不是页面：页面依赖 `current`，提前渲染会闪一下
 * 空态。仓库确实不存在或无权限时给一个可退回概览的提示页。
 */
export function RepoLayout() {
  const { t } = useTranslation();
  const { owner = "", repo: repoName = "" } = useParams();
  const repos = useRepoStore((state) => state.repos);
  const loaded = useRepoStore((state) => state.loaded);
  const current = useRepoStore((state) => state.current);
  const adopt = useRepoStore((state) => state.adopt);
  const remember = useRepoStore((state) => state.remember);

  const slug = `${owner}/${repoName}`;
  const listed = repos.find((item) => item.path.toLowerCase() === slug.toLowerCase()) ?? null;

  const lookup = useApiQuery<RepoDetail>({
    queryKey: ["repo-by-path", owner, repoName],
    enabled: !listed && loaded && !!owner && !!repoName,
    retry: false,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repo/{owner}/{repo}", {
        params: { path: { owner, repo: repoName } },
      });
      if (res.error) throw toApiError(res.error, res.response.status, t("repository.notFoundBody"));
      return res.data as unknown as RepoDetail;
    },
  });

  const resolved = listed ?? lookup.data ?? null;

  // 解析结果落到 store：页面从这里读当前仓库，副作用放在 effect 里避免渲染期写状态
  useEffect(() => {
    if (resolved && current?.id !== resolved.id) adopt(resolved);
  }, [adopt, current?.id, resolved]);

  // 顶栏切换器按访问顺序排「最近仓库」
  useEffect(() => {
    if (resolved) remember(resolved.path);
  }, [remember, resolved]);

  if (!loaded || (resolved && current?.id !== resolved.id)) return <PageFallback />;
  if (!resolved) {
    if (lookup.isPending) return <PageFallback />;
    return <RepoUnavailable slug={slug} />;
  }

  return (
    <Suspense fallback={<PageFallback />}>
      <Outlet />
    </Suspense>
  );
}

/** 仓库不存在或当前账号无权访问时的提示页。 */
function RepoUnavailable({ slug }: { slug: string }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col items-start gap-3 px-[34px] pt-[110px]">
      <p className="text-faint font-mono text-2xs tracking-[0.16em] uppercase">{slug}</p>
      <h1 className="font-display text-bone text-2xl font-medium tracking-[-0.02em]">
        {t("repository.notFoundTitle")}
      </h1>
      <p className="text-muted text-sm leading-relaxed">{t("repository.notFoundBody")}</p>
      <Link
        to="/"
        className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-bone-2 mt-2 inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium transition-colors"
      >
        {t("repository.backToOverview")}
      </Link>
    </div>
  );
}

/**
 * 旧扁平地址（`/code`、`/issues`…）的重定向。
 *
 * 这些地址曾是「当前仓库由 store 决定」阶段的产物，书签与外部链接可能还
 * 停在上面：等到仓库列表加载完，按当前仓库补全 `/:owner/:repo` 前缀再跳。
 * 一个仓库都没有时不回概览（那样既没有提示也突兀），而是原地渲染目标页的
 * 空态——各仓库页自带 `!repo` 分支，此时它们本就能安全展示「暂无仓库」。
 * 这也覆盖 HMR 状态异常、前端拿不到用户信息的场景：空态一致且可预期。
 */
export function RepoRedirect({
  segment,
  fallback,
}: {
  segment: RepoSegment;
  fallback: ReactNode;
}) {
  const { search } = useLocation();
  const loaded = useRepoStore((state) => state.loaded);
  const current = useRepoStore((state) => state.current);

  if (!loaded) return <PageFallback />;
  if (!current) return <>{fallback}</>;
  return <Navigate to={`${repoSegmentHref(`/${current.path}`, segment)}${search}`} replace />;
}

/** 仓库前缀下的未知子页：收敛到代码页，而不是留白。 */
export function RepoUnknownSegment() {
  const { owner = "", repo = "" } = useParams();
  return <Navigate to={`/${owner}/${repo}/code`} replace />;
}
