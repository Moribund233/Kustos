import { useMatch } from "react-router";

import { useRepoStore } from "@/stores/repo-store";

/**
 * 仓库级页面的 URL 段。
 *
 * 仓库是应用层上下文，不是页面里的一个选项：地址形如
 * `/:owner/:repo/code`，刷新、分享链接与浏览器前进后退都以 URL 为准，
 * `repo-store.current` 只是这份地址的缓存，供页面读取当前仓库对象。
 */
export const REPO_SEGMENTS = [
  "overview",
  "code",
  "commits",
  "issues",
  "pull-requests",
  "actions",
  "releases",
  "chat",
  "settings",
] as const;

export type RepoSegment = (typeof REPO_SEGMENTS)[number];

/** 判断 URL 段是否是已知的仓库子页。 */
export function isRepoSegment(value: string | undefined): value is RepoSegment {
  return !!value && (REPO_SEGMENTS as readonly string[]).includes(value);
}

/** 当前地址里的仓库与子页。 */
export interface RepoAddress {
  /** 所有者用户名（URL 段）。 */
  owner: string;
  /** 仓库名（URL 段）。 */
  name: string;
  /** `owner/name`，与后端 `Repository.path` 同形。 */
  path: string;
  /** 子页；地址停在仓库前缀（`/:owner/:repo`）时为 null。 */
  segment: RepoSegment | null;
}

/**
 * 读取当前地址的仓库前缀。
 *
 * @returns 仓库地址；不在 `/:owner/:repo/...` 下时返回 null
 */
export function useRepoAddress(): RepoAddress | null {
  const match = useMatch("/:owner/:repo/*");
  const owner = match?.params.owner;
  const name = match?.params.repo;
  if (!owner || !name) return null;
  const rest = (match.params["*"] ?? "").split("/")[0] ?? "";
  return {
    owner,
    name,
    path: `${owner}/${name}`,
    segment: isRepoSegment(rest) ? rest : null,
  };
}

/**
 * 仓库级链接的基址（`/owner/repo`）。
 *
 * 地址里有仓库时以地址为准；实例级页面（概览、Agent、账号）上回落到最近
 * 访问的仓库，让侧栏入口仍能直达上次的工作面。两者都没有时返回 null，
 * 调用方回落到旧的扁平路径，由路由重定向兜底。
 */
export function useRepoBase(): string | null {
  const address = useRepoAddress();
  const current = useRepoStore((state) => state.current);
  const path = address?.path ?? current?.path ?? null;
  return path ? `/${path}` : null;
}

/** 由基址拼出子页路径；没有基址时返回旧扁平路径（会被重定向）。 */
export function repoSegmentHref(base: string | null, segment: RepoSegment): string {
  return base ? `${base}/${segment}` : `/${segment}`;
}

/**
 * 导航条目在仓库上下文里的实际目标。
 *
 * 个人面（概览、Agent）保持实例级路径；仓库面（代码、PR、Issue、聊天）
 * 挂到当前仓库前缀下。
 */
export function navItemHref(
  item: { to: string; repoScoped?: boolean },
  base: string | null,
): string {
  if (!item.repoScoped) return item.to;
  const segment = item.to.replace(/^\//, "");
  return isRepoSegment(segment) ? repoSegmentHref(base, segment) : item.to;
}
