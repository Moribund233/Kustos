import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { CommandPalette, type CommandItem } from "@/components/command-palette/command-palette";
import { INSTANCE_SECTION, NAV_SECTIONS } from "@/components/layout/nav-sections";
import { useAuthStore } from "@/stores/auth-store";
import { api } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/hooks";
import { shortHash } from "@/lib/hash";
import { navItemHref, useRepoAddress, useRepoBase } from "@/lib/repo-route";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { useRepoStore } from "@/stores/repo-store";
import { useUiStore } from "@/stores/ui-store";

/** GET /api/v1/search/global 的返回体。 */
interface GlobalSearchResult {
  repositories: { repository_id: string; name: string; path: string }[];
  issues: { repository_id: string; repository_path: string; issue_number: string; title: string }[];
  pull_requests: { repository_id: string; repository_path: string; pr_number: string; title: string }[];
}

/** GET /api/v1/search/code 的返回体（按仓库聚合的代码命中）。 */
interface CodeSearchResult {
  repositories: {
    repository_id: string;
    repository_name: string;
    repository_path: string;
    results: { file: string; line: number; content: string }[];
    total_count: number;
    truncated: boolean;
  }[];
  total_count: number;
  truncated: boolean;
}

/** 代码搜索的最小触发长度：单字符在块级索引上几乎没有意义，只会拖慢响应。 */
const CODE_SEARCH_MIN_LENGTH = 2;

/**
 * 命令面板容器。
 *
 * 汇总固定页面、仓库、实例管理面，以及输入关键词后的全局检索结果
 * （仓库 / Issue / PR，来自 `/api/v1/search/global`）。
 */
export function CommandPaletteProvider() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const open = useUiStore((state) => state.paletteOpen);
  const setOpen = useUiStore((state) => state.setPaletteOpen);
  const togglePalette = useUiStore((state) => state.togglePalette);
  const repos = useRepoStore((state) => state.repos);
  const repoBase = useRepoBase();
  const address = useRepoAddress();
  // 切换仓库时停在同一个子页，而不是一律跳代码页
  const openSegment = address?.segment ?? "code";
  const isAdmin = useAuthStore((state) => state.user?.is_admin ?? false);
  const [query, setQuery] = useState("");
  const trimmed = query.trim();
  // 远程检索按静止后的关键词走：逐字请求会让列表在打字过程中反复跳动
  const debounced = useDebouncedValue(trimmed, 300);
  const codeSearchable = open && debounced.length >= CODE_SEARCH_MIN_LENGTH;

  // 只在面板打开且有输入时请求；输入变化后由 React Query 去重缓存
  const searchQuery = useApiQuery<GlobalSearchResult>({
    queryKey: ["global-search", debounced],
    enabled: open && debounced.length > 0,
    queryFn: async () => {
      const res = await api.GET("/api/v1/search/global", {
        params: { query: { q: debounced, per_type: 5 } },
      });
      if (res.error) throw new Error("搜索失败。");
      return res.data as unknown as GlobalSearchResult;
    },
  });

  // 代码搜索走跨仓接口；命中按仓库聚合，展示时摊平成「文件:行」条目
  const codeQuery = useApiQuery<CodeSearchResult>({
    queryKey: ["global-code-search", debounced],
    enabled: codeSearchable,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await api.GET("/api/v1/search/code", {
        params: { query: { q: debounced, max_results: 12, per_repo_max: 3 } },
      });
      if (res.error) throw new Error("代码搜索失败。");
      return res.data as unknown as CodeSearchResult;
    },
  });

  // Ctrl/⌘ + K 唤起；`/` 在非输入态也唤起，与原型一致
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        togglePalette();
        return;
      }
      if (event.key === "/" && !isEditableTarget(event.target)) {
        event.preventDefault();
        setOpen(true);
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [setOpen, togglePalette]);

  const items = useMemo<CommandItem[]>(() => {
    const pages: CommandItem[] = NAV_SECTIONS.flatMap((section) =>
      section.items.map((item) => ({
        id: item.id,
        label: t(item.labelKey),
        group: t("command.groupPages"),
        onSelect: () => navigate(navItemHref(item, repoBase)),
      })),
    );
    const repoItems: CommandItem[] = (trimmed ? [] : repos).map((repo) => ({
      id: `repo-${repo.id}`,
      label: repo.path,
      group: t("command.groupRepositories"),
      hint: repo.default_branch,
      // 切仓库保持当前子页；仓库身份在地址里，无需先写 store
      onSelect: () => navigate(`/${repo.path}/${openSegment}`),
    }));
    const instance: CommandItem[] = isAdmin
      ? INSTANCE_SECTION.items.map((item) => ({
          id: item.id,
          label: t(item.labelKey),
          group: t("command.groupPages"),
          onSelect: () => navigate(item.to),
        }))
      : [];
    const result = searchQuery.data;
    const codeResult = codeQuery.data;
    // 代码命中摊平成单条：仓库分组在面板里没有必要，路径本身已经带了仓库信息
    const codeItems: CommandItem[] = trimmed
      ? (codeResult?.repositories ?? []).flatMap((repo) =>
          repo.results.map((hit) => ({
            id: `search-code-${repo.repository_id}-${hit.file}-${hit.line}`,
            label: hit.content.trim() || hit.file,
            group: t("command.groupCode"),
            hint: `${hit.file}:${hit.line}`,
            keywords: [repo.repository_path, hit.file],
            onSelect: () =>
              navigate(
                `/${repo.repository_path}/code?path=${encodeURIComponent(hit.file)}&line=${hit.line}`,
              ),
          })),
        )
      : [];
    const searchItems: CommandItem[] = trimmed
      ? [
          ...codeItems,
          ...(result?.repositories ?? []).map((repo) => ({
            id: `search-repo-${repo.repository_id}`,
            label: repo.path,
            group: t("command.groupRepositories"),
            hint: repo.name,
            onSelect: () => navigate(`/${repo.path}/${openSegment}`),
          })),
          ...(result?.issues ?? []).map((issue) => ({
            id: `search-issue-${issue.repository_id}-${issue.issue_number}`,
            label: issue.title,
            group: t("command.groupIssues"),
            hint: `${issue.repository_path}#${shortHash(issue.issue_number)}`,
            onSelect: () =>
              navigate(`/${issue.repository_path}/issues?issue=${issue.issue_number}`),
          })),
          ...(result?.pull_requests ?? []).map((pr) => ({
            id: `search-pr-${pr.repository_id}-${pr.pr_number}`,
            label: pr.title,
            group: t("command.groupPullRequests"),
            hint: `${pr.repository_path}#${shortHash(pr.pr_number)}`,
            onSelect: () =>
              navigate(`/${pr.repository_path}/pull-requests?pr=${pr.pr_number}`),
          })),
        ]
      : [];

    return [...pages, ...instance, ...repoItems, ...searchItems];
  }, [navigate, t, repos, repoBase, openSegment, isAdmin, trimmed, searchQuery.data, codeQuery.data]);

  // 首次出结果前显示占位；代码检索比实体检索更慢，单独等它会一直空着，故只看实体检索
  const loading = trimmed.length > 0 && searchQuery.isPending;

  return (
    <CommandPalette
      open={open}
      onOpenChange={setOpen}
      items={items}
      query={query}
      onQueryChange={setQuery}
      loading={loading}
    />
  );
}

/**
 * 判断事件目标是否是可输入元素。
 *
 * 在输入框里按 `/` 应该打出斜杠，而不是弹出命令面板。
 *
 * @param target 事件目标
 * @returns 是否为可输入元素
 */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}
