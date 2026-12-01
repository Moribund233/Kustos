import { ChevronLeft, ChevronRight, List, Search, SlidersHorizontal, Tag } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";

import { MarkdownComposer } from "@/components/editor/markdown-composer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Chip, Lamp, RailBlock, Stage, StatusPill, ToneAvatar, type DockTab } from "@/components/kit/kit";
import { ErrorState } from "@/components/kit/error-state";
import {
  closeIssue,
  createIssue,
  fetchIssueComments,
  fetchIssueDetail,
  fetchIssueLabels,
  fetchFilteredIssues,
  fetchIssues,
  fetchIssueTotal,
  fetchRepoMembers,
  postIssueComment,
  reopenIssue,
  updateIssue,
  type ApiLabel,
  type ApiRepoMember,
  type IssueListResult,
} from "@/features/issue/api";
import { IssueLabel } from "@/features/issue/components/issue-label";
import type { Issue, Person } from "@/features/issue/types";
import { IssueDetail } from "@/features/issue/pages/issue-detail";
import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { useRepoStore } from "@/stores/repo-store";
import { isHashNumber, shortHash } from "@/lib/hash";
import i18n from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Radix Select 的 value 不允许空串：未指派用哨兵顶上，提交判回 null。 */
const ASSIGNEE_NONE = "__none__";

/** 优先级分组：列表按带吸顶组头的优先级带排列，回答「先看哪个」；critical 并入高优先级带。 */
const PRIORITY_GROUPS: {
  key: Issue["priority"];
  labelKey: string;
  match: (priority: Issue["priority"]) => boolean;
}[] = [
  { key: "high", labelKey: "issue.priorityHigh", match: (p) => p === "high" || p === "critical" },
  { key: "medium", labelKey: "issue.priorityMedium", match: (p) => p === "medium" },
  { key: "low", labelKey: "issue.priorityLow", match: (p) => p === "low" },
];

// Kustos 分诊 pane 暂时隐藏：后端暂无对应数据，待 Agent 分诊接口落地后恢复
function panelDock(): DockTab[] {
  return [
    {
      id: "details",
      icon: Tag,
      label: i18n.t("issue.fieldsDock"),
      kicker: "Issue",
      ariaLabel: i18n.t("issue.fieldsDockAria"),
    },
  ];
}

/** 分页小按钮：列表超过一页时翻页。 */
const PAGE_BTN =
  "border-edge-2 text-muted-2 hover:border-edge-3 hover:text-bone-2 grid size-[21px] shrink-0 place-items-center rounded border transition-colors disabled:pointer-events-none disabled:opacity-40";

/** 头像；未指派时显示占位。 */
function PersonAvatar({ person, size = "sm" }: { person: Person | null; size?: "sm" | "md" }) {
  if (!person) {
    return (
      <span
        aria-hidden="true"
        className="bg-ink-800 text-muted-2 border-edge-1 inline-grid size-[23px] shrink-0 place-items-center rounded-full border text-2xs"
      >
        —
      </span>
    );
  }
  return <ToneAvatar initials={person.initials} tone={person.bot ? "amber" : person.tone} size={size} bot={person.bot} />;
}

/**
 * Issue 页（原型 issues.html）：列表 + 详情一体。
 *
 * 左列是筛选与按优先级分带的 Issue 列表，右列是选中 Issue 的详情区；
 * 字段面板浮在画布右缘。数据来自仓库 Issue 接口，选中项由 ?issue=<编号>
 * 驱动，刷新后保留。
 */
/** Radix Select 的空值哨兵；批量标签操作前判回空。 */
const BATCH_NONE = "__none__";

export function IssuesPage() {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const [statusFilter, setStatusFilter] = useState<"open" | "closed">("open");
  const [labelFilter, setLabelFilter] = useState("");
  const [page, setPage] = useState(1);
  /** 左栏默认隐藏，点击页头的编号按钮才滑出；详情占满画布宽度。 */
  const [listOpen, setListOpen] = useState(false);
  /** 正在编辑的 Issue；null 表示弹窗关闭。 */
  const [editTarget, setEditTarget] = useState<Issue | null>(null);
  /** 输入框原文；防抖后再进查询，避免每敲一个字打一次接口。 */
  const [keyword, setKeyword] = useState("");
  const [search, setSearch] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchLabelId, setBatchLabelId] = useState(BATCH_NONE);

  const repoId = repo?.id ?? "";
  // 选中项由 ?issue=<编号> 驱动；无效或缺失时列表自愈回落到首条
  const fromUrl = searchParams.get("issue") ?? "";
  const selectedNumber = isHashNumber(fromUrl) ? fromUrl : null;

  // 新建弹窗跟着 URL 走：顶栏「新建 → 新建 Issue」用 ?new=1 直接打开
  const createOpen = searchParams.get("new") === "1";
  const setCreateOpen = (open: boolean) => {
    const next = new URLSearchParams(searchParams);
    if (open) next.set("new", "1");
    else next.delete("new");
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(keyword.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  // 筛选条件变化后回到第一页
  useEffect(() => {
    setPage(1);
  }, [statusFilter, labelFilter, repoId, search]);

  const labelsQuery = useApiQuery<ApiLabel[]>({
    queryKey: ["issue-labels", repoId],
    enabled: !!repoId,
    queryFn: () => fetchIssueLabels(repoId),
  });

  const listQuery = useApiQuery<IssueListResult>({
    queryKey: ["issues", repoId, "list", { status: statusFilter, label: labelFilter, page, search }],
    enabled: !!repoId,
    queryFn: () => {
      // 有检索词时走 filter 端点（唯一支持 search 的入口），其余条件原样带上
      if (search) {
        const labelId = labelsQuery.data?.find((item) => item.name === labelFilter)?.id;
        return fetchFilteredIssues(repoId, {
          search,
          statuses: [statusFilter],
          labelIds: labelId ? [labelId] : undefined,
          page,
        });
      }
      return fetchIssues(repoId, { status: statusFilter, label: labelFilter || undefined, page });
    },
  });

  const openCountQuery = useApiQuery<number>({
    queryKey: ["issues", repoId, "count", "open"],
    enabled: !!repoId,
    queryFn: () => fetchIssueTotal(repoId, { status: "open" }),
  });

  const closedCountQuery = useApiQuery<number>({
    queryKey: ["issues", repoId, "count", "closed"],
    enabled: !!repoId,
    queryFn: () => fetchIssueTotal(repoId, { status: "closed" }),
  });

  const batchMutation = useApiMutation<void, "close" | "reopen" | "add" | "remove">(
    async (action) => {
      const issue_numbers = [...batchSelected];
      const base = { path: { repo_id: repoId } };
      let res;
      if (action === "close" || action === "reopen") {
        res = await api.POST(
          action === "close"
            ? "/api/v1/repositories/{repo_id}/issues/batch/close"
            : "/api/v1/repositories/{repo_id}/issues/batch/reopen",
          { params: base, body: { issue_numbers } as never },
        );
      } else if (action === "add") {
        res = await api.POST("/api/v1/repositories/{repo_id}/issues/batch/labels", {
          params: base,
          body: { issue_numbers, label_ids: [batchLabelId] } as never,
        });
      } else {
        res = await api.DELETE("/api/v1/repositories/{repo_id}/issues/batch/labels", {
          params: base,
          body: { issue_numbers, label_ids: [batchLabelId] } as never,
        });
      }
      if (res.error) throw new Error(t("issue.batchFailed"));
    },
    {
      onSuccess: async () => {
        toast.success(t("issue.batchDone"));
        setBatchSelected(new Set());
        await queryClient.invalidateQueries({ queryKey: ["issues", repoId] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const items = useMemo(() => listQuery.data?.items ?? [], [listQuery.data]);
  const total = listQuery.data?.total ?? 0;
  const hasNext = listQuery.data?.hasNext ?? false;
  const hasPrev = listQuery.data?.hasPrev ?? false;

  // 选中项被筛掉时回落到首条，与原型的列表自愈行为一致
  const active = useMemo(
    () => items.find((issue) => issue.id === selectedNumber) ?? items[0] ?? null,
    [items, selectedNumber],
  );
  const activeNumber = active?.id ?? null;

  const detailQuery = useApiQuery<Issue>({
    queryKey: ["issues", repoId, "detail", activeNumber],
    enabled: !!repoId && activeNumber !== null,
    queryFn: async () => {
      if (activeNumber === null) throw new Error(i18n.t("issue.noSelectionError"));
      return fetchIssueDetail(repoId, activeNumber);
    },
  });

  const commentsQuery = useApiQuery<Issue["comments"]>({
    queryKey: ["issue-comments", repoId, activeNumber],
    enabled: !!repoId && activeNumber !== null,
    queryFn: async () => {
      if (activeNumber === null) throw new Error(t("issue.noSelectionError"));
      return fetchIssueComments(repoId, activeNumber);
    },
  });

  const toggleStatusMutation = useApiMutation<Issue, Issue>(
    (issue) => (issue.status === "open" ? closeIssue(repoId, issue.id) : reopenIssue(repoId, issue.id)),
    {
      onSuccess: (updated) => {
        toast.success(
          updated.status === "closed"
            ? t("issue.closedToast", { id: updated.id })
            : t("issue.reopenedToast", { id: updated.id }),
        );
        void queryClient.invalidateQueries({ queryKey: ["issues", repoId] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const commentMutation = useApiMutation<Issue["comments"][number], { issueNumber: string; content: string }>(
    ({ issueNumber, content }) => postIssueComment(repoId, issueNumber, content),
    {
      onSuccess: (_data, variables) => {
        toast.success(t("issue.commentSubmitted"));
        void queryClient.invalidateQueries({ queryKey: ["issues", repoId, "detail", variables.issueNumber] });
        void queryClient.invalidateQueries({ queryKey: ["issue-comments", repoId, variables.issueNumber] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const createMutation = useApiMutation<Issue, { title: string; description: string; labelIds: string[] }>(
    (input) => createIssue(repoId, input),
    {
      onSuccess: (issue) => {
        toast.success(t("issue.createdToast", { id: shortHash(issue.id) }));
        void queryClient.invalidateQueries({ queryKey: ["issues", repoId] });
        setCreateOpen(false);
        setSearchParams({ issue: issue.id }, { replace: true });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  // 编辑弹窗：指派候选按需拉取，避免每次进页面都为下拉框付一次请求
  const membersQuery = useApiQuery<ApiRepoMember[]>({
    queryKey: ["repo-members", repoId],
    enabled: !!repoId && editTarget !== null,
    queryFn: () => fetchRepoMembers(repoId),
  });

  const editMutation = useApiMutation<
    Issue,
    {
      issueNumber: string;
      title: string;
      description: string;
      priority: string;
      assigneeId: string | null;
      labelIds: string[];
    }
  >((input) => updateIssue(repoId, input.issueNumber, input), {
    onSuccess: (issue) => {
      toast.success(t("issue.updatedToast", { id: shortHash(issue.id) }));
      void queryClient.invalidateQueries({ queryKey: ["issues", repoId] });
      void queryClient.invalidateQueries({ queryKey: ["issue-comments", repoId, issue.id] });
      setEditTarget(null);
    },
    onError: (error) => toast.error(error.message),
  });

  /** 未选择仓库时渲染空态，不回落到演示数据。 */
  if (!repo) {
    return (
      <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px]">
        <h1 className="font-display text-bone text-[clamp(1.7rem,2.6vw,2.3rem)] font-medium tracking-[-0.028em] leading-none">
          {t("issue.title")}
        </h1>
        <p className="text-muted-2 mt-4 text-sm">{t("issue.noRepoForIssues")}</p>
      </div>
    );
  }

  const openCount = openCountQuery.data ?? 0;
  const closedCount = closedCountQuery.data ?? 0;

  return (
    <div className="mx-auto flex h-[calc(100dvh-56px)] w-full max-w-[1680px] flex-col px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-6">
      <Stage
        dock={panelDock()}
        panel={() => <IssuePanel issue={detailQuery.data ?? active} />}
        className="flex min-h-0 flex-1 flex-col"
      >
      {/* 画布：列表是可滑出的浮层，详情始终占满宽度 */}
      <div className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-hidden">
        {listOpen ? (
          <button
            type="button"
            aria-label={t("issue.closeList")}
            onClick={() => setListOpen(false)}
            className="absolute inset-0 z-20 bg-black/45"
          />
        ) : null}
        <aside
          aria-label={t("issue.listAria")}
          className={cn(
            "border-edge-1 bg-ink-950/95 absolute inset-y-0 left-0 z-30 flex w-[392px] max-w-[86%] min-w-0 flex-col overflow-hidden border-r shadow-[0_18px_60px_rgba(0,0,0,0.55)] transition-transform duration-200",
            listOpen ? "translate-x-0" : "pointer-events-none -translate-x-full",
          )}
        >
          {/* 筛选区 */}
          <div className="border-edge-2 flex flex-none flex-col gap-[9px] border-b p-3">
            <div className="border-edge-2 bg-ink-950/60 inline-flex rounded-md border p-0.5">
              {(["open", "closed"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={cn(
                    "flex-1 rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors",
                    statusFilter === status ? "bg-amber/15 text-amber-2" : "text-muted hover:text-bone-2",
                  )}
                >
                  {status === "open" ? t("issue.open") : t("issue.closed")}{" "}
                  <span className="font-mono text-2xs opacity-80">
                    {(status === "open" ? openCountQuery : closedCountQuery).isPending ? (
                      <Skeleton as="span" className="inline-block h-2 w-3 align-middle" />
                    ) : status === "open" ? (
                      openCount
                    ) : (
                      closedCount
                    )}
                  </span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setBatchMode((value) => !value);
                setBatchSelected(new Set());
              }}
              className={cn(
                "border-edge-2 h-[27px] rounded-md border px-2 text-xs transition-colors",
                batchMode ? "border-amber/50 text-amber-2" : "text-muted hover:text-bone-2",
              )}
            >
              {t("issue.batch")}
            </button>

            {/* 关键词检索走 POST /issues/filter（GET 列表没有 q 参数） */}
            <div className="flex items-center gap-1.5">
              <div className="border-edge-2 bg-ink-900/70 focus-within:border-amber/40 flex h-[31px] min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2 transition-colors">
                <Search className="text-faint size-3 shrink-0" aria-hidden="true" />
                <input
                  type="search"
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder={t("issue.searchPlaceholder")}
                  aria-label={t("issue.searchAria")}
                  className="text-bone placeholder:text-muted-2 min-w-0 flex-1 bg-transparent text-xs focus-visible:outline-none"
                />
              </div>
              <button
                type="button"
                aria-label={t("issue.sortAria")}
                onClick={() => toast.info(t("issue.sortFixedInfo"))}
                className="border-edge-2 text-muted-2 hover:border-edge-3 hover:text-bone grid size-[31px] shrink-0 place-items-center rounded-md border transition-colors"
              >
                <SlidersHorizontal className="size-[14px]" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1" aria-label={t("issue.filterByLabelAria")}>
              <Chip active={!labelFilter} onClick={() => setLabelFilter("")}>
                {t("common.all")}
              </Chip>
              {labelsQuery.isPending
                ? [0, 1, 2].map((row) => <Skeleton key={row} className="h-6 w-14 rounded-full" />)
                : null}
              {(labelsQuery.data ?? []).map((label) => (
                <Chip key={label.id} active={labelFilter === label.name} onClick={() => setLabelFilter(label.name)}>
                  {label.name}
                </Chip>
              ))}
            </div>
          </div>

          {batchMode ? (
            <div className="border-edge-2 flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
              <span className="text-muted-2 text-2xs">
                {t("issue.batchSelected", { count: batchSelected.size })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={!batchSelected.size || batchMutation.isPending}
                onClick={() => batchMutation.mutate("close")}
              >
                {t("issue.batchClose")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!batchSelected.size || batchMutation.isPending}
                onClick={() => batchMutation.mutate("reopen")}
              >
                {t("issue.batchReopen")}
              </Button>
              <Select value={batchLabelId} onValueChange={setBatchLabelId}>
                <SelectTrigger size="sm" aria-label={t("issue.batchSelectLabel")} className="h-7 w-[120px] text-xs">
                  <SelectValue placeholder={t("issue.batchSelectLabel")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={BATCH_NONE}>{t("issue.batchSelectLabel")}</SelectItem>
                  {(labelsQuery.data ?? []).map((label) => (
                    <SelectItem key={label.id} value={label.id}>
                      {label.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="ghost"
                disabled={!batchSelected.size || batchLabelId === BATCH_NONE || batchMutation.isPending}
                onClick={() => batchMutation.mutate("add")}
              >
                {t("issue.batchAddLabel")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!batchSelected.size || batchLabelId === BATCH_NONE || batchMutation.isPending}
                onClick={() => batchMutation.mutate("remove")}
              >
                {t("issue.batchRemoveLabel")}
              </Button>
            </div>
          ) : null}

          {/* 列表：按优先级分带 */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {listQuery.isError ? (
              <ErrorState
                title={t("issue.listLoadFailed")}
                message={listQuery.error?.message}
                onRetry={() => void listQuery.refetch()}
                className="py-8"
              />
            ) : listQuery.isLoading ? (
              <IssueListSkeleton />
            ) : items.length ? (
              PRIORITY_GROUPS.map((group) => {
                const groupItems = items.filter((issue) => group.match(issue.priority));
                if (!groupItems.length) return null;
                return (
                  <section key={group.key} aria-label={t(group.labelKey)} className="min-w-0">
                    <div className="border-edge-1 bg-ink-950/94 sticky top-0 z-[3] flex items-center gap-[7px] border-b px-3 pt-2 pb-[7px] shadow-[0_1px_0_rgba(0,0,0,0.35)] backdrop-blur-[6px]">
                      <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">{t(group.labelKey)}</span>
                      <span className="rounded-full bg-bone/[0.06] px-1.5 font-mono text-2xs leading-[14px] text-muted-2">{groupItems.length}</span>
                      <span className="from-edge-1 h-px flex-1 bg-gradient-to-r to-transparent" aria-hidden="true" />
                    </div>
                    {groupItems.map((issue) => (
                      <IssueRow
                        key={issue.id}
                        issue={issue}
                        active={issue.id === active?.id}
                        selected={batchSelected.has(issue.id)}
                        onClick={() => {
                          if (batchMode) {
                            setBatchSelected((prev) => {
                              const next = new Set(prev);
                              if (next.has(issue.id)) next.delete(issue.id);
                              else next.add(issue.id);
                              return next;
                            });
                            return;
                          }
                          setSearchParams({ issue: issue.id }, { replace: true });
                          setListOpen(false);
                        }}
                      />
                    ))}
                  </section>
                );
              })
            ) : (
              <p className="text-muted-2 px-4 py-7 text-center text-xs">{t("issue.noResults")}</p>
            )}
          </div>

          {/* 列表脚注：总数 + 翻页 */}
          <div className="border-edge-2 text-faint flex flex-none items-center gap-1.5 border-t px-3 py-[9px] text-2xs">
            <Lamp tone={items.length ? "good" : "warn"} />
            <span>
              {t("issue.showingCount", { shown: items.length, total })}
            </span>
            <span className="ml-auto flex items-center gap-1.5">
              <span>{t("issue.recentlyCreated")}</span>
              <button
                type="button"
                aria-label={t("issue.prevPageAria")}
                disabled={!hasPrev || listQuery.isFetching}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                className={PAGE_BTN}
              >
                <ChevronLeft className="size-[12px]" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t("issue.nextPageAria")}
                disabled={!hasNext || listQuery.isFetching}
                onClick={() => setPage((current) => current + 1)}
                className={PAGE_BTN}
              >
                <ChevronRight className="size-[12px]" aria-hidden="true" />
              </button>
            </span>
          </div>
        </aside>

        <IssueDetail
          issue={detailQuery.data ?? active}
          comments={commentsQuery.data}
          commentsLoading={commentsQuery.isPending}
          error={detailQuery.error?.message ?? commentsQuery.error?.message ?? null}
          onRetry={() => {
            void detailQuery.refetch();
            void commentsQuery.refetch();
          }}
          onToggleStatus={(issue) => toggleStatusMutation.mutate(issue)}
          onComment={(_issue, text) => {
            if (activeNumber !== null) commentMutation.mutate({ issueNumber: activeNumber, content: text });
          }}
          onEdit={setEditTarget}
          repoId={repo?.id}
          repoPath={repo?.path}
          listToggle={
            <button
              type="button"
              aria-label={t("issue.toggleList")}
              title={t("issue.toggleList")}
              aria-expanded={listOpen}
              onClick={() => setListOpen((open) => !open)}
              className="border-edge-2 bg-ink-850/60 text-muted-2 hover:border-edge-3 hover:text-bone inline-flex h-8 items-center gap-1.5 rounded-md border px-2 transition-colors"
            >
              <List className="size-[14px]" aria-hidden="true" />
              <span className="text-bone-2 font-mono text-xs">#{active ? shortHash(active.id) : "—"}</span>
            </button>
          }
        />
      </div>
      </Stage>

      <CreateIssueDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        labels={labelsQuery.data ?? []}
        pending={createMutation.isPending}
        repoId={repoId}
        repoPath={repo?.path}
        onSubmit={(input) => createMutation.mutate(input)}
      />

      <EditIssueDialog
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
        issue={editTarget}
        labels={labelsQuery.data ?? []}
        members={membersQuery.data ?? []}
        pending={editMutation.isPending}
        repoId={repoId}
        repoPath={repo?.path}
        onSubmit={(input) => {
          if (!editTarget) return;
          editMutation.mutate({ issueNumber: editTarget.id, ...input });
        }}
      />
    </div>
  );
}

/**
 * 列表骨架：两组吸顶组头 + 三行占位。
 *
 * 行版式与 `IssueRow` 一致（15px 状态圈 / 标题 / 元信息 / 标签 / 右侧头像），
 * 数据到达时不会出现宽度与高度上的跳动。
 */
function IssueListSkeleton() {
  return (
    <div aria-hidden="true">
      {[0, 1].map((group) => (
        <section key={group}>
          <div className="border-edge-1 bg-ink-950/94 flex items-center gap-[7px] border-b px-3 pt-2 pb-[7px]">
            <Skeleton className="h-2 w-16" />
            <Skeleton className="h-[14px] w-5 rounded-full" />
          </div>
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              className="border-edge-1 grid grid-cols-[17px_minmax(0,1fr)_auto] gap-2.5 border-b px-3 py-3"
            >
              <Skeleton className="mt-0.5 size-[15px] rounded-full" />
              <div className="min-w-0">
                <Skeleton className="h-2.5" style={{ width: `${54 + ((row * 19 + group * 7) % 32)}%` }} />
                <div className="mt-2 flex items-center gap-[5px]">
                  <Skeleton className="h-2 w-8" />
                  <Skeleton className="h-2 w-14" />
                </div>
                <div className="mt-2 flex gap-1">
                  <Skeleton className="h-[15px] w-12 rounded-sm" />
                </div>
              </div>
              <Skeleton className="size-[23px] rounded-full" />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** 列表行：状态灯 + 标题 + 元信息 + 标签 + 指派人头像。 */
function IssueRow({
  issue,
  active,
  selected,
  onClick,
}: {
  issue: Issue;
  active: boolean;
  selected: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const closed = issue.status === "closed";
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "border-edge-1 grid w-full grid-cols-[17px_minmax(0,1fr)_auto] gap-2.5 border-b px-3 py-3 text-left transition-colors",
        selected
          ? "bg-amber/10 shadow-[inset_2px_0_0_rgba(242,174,91,0.8)]"
          : active
            ? "bg-[linear-gradient(90deg,rgba(242,174,91,0.1),rgba(242,174,91,0.02))] shadow-[inset_2px_0_0_rgba(242,174,91,1)]"
            : "hover:bg-ink-750/45",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 grid size-[15px] place-items-center rounded-full border",
          closed ? "border-muted-2 text-muted-2" : "border-sage text-sage",
        )}
      >
        <span className="size-1 rounded-full bg-current" />
      </span>
      <span className="min-w-0">
        <span className={cn("block truncate text-sm font-medium leading-snug", active ? "text-bone" : "text-bone-2")}>
          {issue.title}
        </span>
        <span className="text-muted-2 mt-1 flex flex-wrap items-center gap-[5px] font-mono text-2xs">
          <span title={issue.id}>#{shortHash(issue.id)}</span>
          <span className="text-faint">·</span>
          <span>{issue.opened}</span>
          {/* 列表接口不返回评论数，仅有值时展示 */}
          {issue.commentCount != null ? (
            <>
              <span className="text-faint">·</span>
              <span>{t("issue.commentCount", { count: issue.commentCount })}</span>
            </>
          ) : null}
        </span>
        <span className="mt-1.5 flex flex-wrap gap-1">
          {issue.labels.map((label) => (
            <IssueLabel key={label} label={label} />
          ))}
        </span>
      </span>
      <span className="flex flex-col items-end">
        <PersonAvatar person={issue.assignee} />
      </span>
    </button>
  );
}

/** 右缘面板：详情字段（分诊 pane 待 Agent 分诊接口落地后恢复）。 */
function IssuePanel({ issue }: { issue: Issue | null }) {
  const { t } = useTranslation();

  if (!issue) {
    return <p className="text-muted-2 px-[15px] py-3.5 text-xs">{t("issue.noSelection")}</p>;
  }

  return (
    <RailBlock title={t("issue.fieldsTitle")}>
      <MetaGroup label={t("issue.assignee")}>
        {issue.assignee ? (
          <span className="text-bone-2 flex items-center gap-[7px] text-xs">
            <PersonAvatar person={issue.assignee} />
            {issue.assignee.name}
          </span>
        ) : (
          <span className="text-muted-2 text-xs">{t("issue.unassigned")}</span>
        )}
      </MetaGroup>
      <MetaGroup label={t("issue.labels")}>
        <span className="flex flex-wrap gap-1">
          {issue.labels.map((label) => (
            <IssueLabel key={label} label={label} />
          ))}
        </span>
      </MetaGroup>
      <MetaGroup label={t("issue.priority")}>
        <StatusPill tone={issue.priority === "high" || issue.priority === "critical" ? "bad" : issue.priority === "medium" ? "warn" : "default"}>
          {issue.priority}
        </StatusPill>
      </MetaGroup>
      <MetaGroup label={t("issue.linkedPrs")}>
        {issue.linkedPrs?.length ? (
          <span className="flex flex-col gap-1">
            {issue.linkedPrs.map((pr) => (
              <Link
                key={pr.number}
                to={`/pull-requests?pr=${pr.number}`}
                className="text-bone-2 hover:text-amber-2 text-left text-xs leading-snug transition-colors hover:underline underline-offset-[3px]"
              >
                <span title={pr.number}>#{shortHash(pr.number)}</span> · {pr.title}
                <span className="text-muted-2 mt-px block text-2xs">
                  {pr.status}
                  {pr.closesOnMerge ? t("issue.closesOnMerge") : ""}
                </span>
              </Link>
            ))}
          </span>
        ) : (
          <span className="text-muted-2 text-xs">{t("common.none")}</span>
        )}
      </MetaGroup>
      <MetaGroup label={t("issue.creator")}>
        <span className="text-bone-2 flex items-center gap-[7px] text-xs">
          <PersonAvatar person={issue.author} />
          {issue.author.name}
        </span>
      </MetaGroup>
      {issue.closedBy ? (
        <MetaGroup label={t("issue.closer")}>
          <span className="text-muted-2 text-xs">{issue.closedBy}</span>
        </MetaGroup>
      ) : null}
    </RailBlock>
  );
}

/** 面板字段组：小标签 + 值，上下细分隔线。 */
function MetaGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-edge-1 border-b py-[11px] first:pt-0.5 last:border-b-0">
      <span className="text-faint mb-1.5 block text-2xs font-semibold tracking-[0.13em] uppercase">{label}</span>
      {children}
    </div>
  );
}

/** 新建 Issue 弹窗：标题 + 描述（Markdown）+ 标签多选，创建后跳到新 Issue。 */
function CreateIssueDialog({
  open,
  onOpenChange,
  labels,
  pending,
  repoId,
  repoPath,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  labels: ApiLabel[];
  pending: boolean;
  repoId: string;
  repoPath?: string;
  onSubmit: (input: { title: string; description: string; labelIds: string[] }) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);

  // 关闭后清空表单，避免下次打开残留上次输入
  useEffect(() => {
    if (!open) {
      setTitle("");
      setDescription("");
      setSelectedLabels([]);
    }
  }, [open]);

  const toggleLabel = (labelId: string) =>
    setSelectedLabels((prev) => (prev.includes(labelId) ? prev.filter((id) => id !== labelId) : [...prev, labelId]));

  const submit = () => {
    const trimmed = title.trim();
    if (!trimmed || pending) return;
    onSubmit({ title: trimmed, description, labelIds: selectedLabels });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t("issue.newIssue")}</DialogTitle>
          <DialogDescription>{t("issue.newHintI")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t("issue.titleLabel")} aria-label={t("issue.titleLabel")} />
          <MarkdownComposer
            value={description}
            onChange={setDescription}
            onSubmit={submit}
            placeholder={t("issue.descPlaceholder")}
            sendLabel={t("common.create")}
            hint={t("issue.descriptionHint")}
            defaultExpanded
            hideSubmit
            repoId={repoId}
            repoPath={repoPath}
          />
          {labels.length ? (
            <div className="flex flex-wrap gap-1" aria-label={t("issue.chooseLabelsAria")}>
              {labels.map((label) => (
                <Chip key={label.id} active={selectedLabels.includes(label.id)} onClick={() => toggleLabel(label.id)}>
                  {label.name}
                </Chip>
              ))}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={submit} disabled={!title.trim() || pending}>
            {pending ? t("common.creating") : t("common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 优先级档位：与后端 `Issue.priority` 取值一致。 */
const EDIT_PRIORITIES = ["low", "medium", "high", "critical"] as const;

/**
 * 编辑 Issue 弹窗。
 *
 * 打开时用当前值预填；只提交被修改的语义（整表单提交，字段少且都有值）。
 * 指派候选来自仓库成员，未指派时提交 null 以清空。
 */
function EditIssueDialog({
  open,
  onOpenChange,
  issue,
  labels,
  members,
  pending,
  repoId,
  repoPath,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  issue: Issue | null;
  labels: ApiLabel[];
  members: ApiRepoMember[];
  pending: boolean;
  repoId: string;
  repoPath?: string;
  onSubmit: (input: {
    title: string;
    description: string;
    priority: string;
    assigneeId: string | null;
    labelIds: string[];
  }) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<string>("medium");
  const [assigneeId, setAssigneeId] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);

  // 每次打开都按最新数据预填，避免沿用上一次编辑残留
  useEffect(() => {
    if (!open || !issue) return;
    setTitle(issue.title);
    setDescription(issue.body);
    setPriority(issue.priority);
    setAssigneeId(issue.assigneeId ?? "");
    setSelectedLabels(labels.filter((label) => issue.labels.includes(label.name)).map((label) => label.id));
  }, [open, issue, labels]);

  const toggleLabel = (labelId: string) =>
    setSelectedLabels((prev) =>
      prev.includes(labelId) ? prev.filter((id) => id !== labelId) : [...prev, labelId],
    );

  const submit = () => {
    const trimmed = title.trim();
    if (!trimmed || pending) return;
    onSubmit({
      title: trimmed,
      description,
      priority,
      assigneeId: assigneeId || null,
      labelIds: selectedLabels,
    });
  };

  const candidates = members.filter((member) => member.user && member.is_active !== false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("issue.editTitle", { id: issue?.id ?? "" })}</DialogTitle>
          <DialogDescription>{t("issue.editHint")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t("issue.titleLabel")} aria-label={t("issue.titleLabel")} />
          <MarkdownComposer
            value={description}
            onChange={setDescription}
            onSubmit={submit}
            placeholder={t("issue.descPlaceholder")}
            sendLabel={t("common.save")}
            hint={t("issue.descriptionHint")}
            defaultExpanded
            hideSubmit
            repoId={repoId}
            repoPath={repoPath}
          />

          <div className="flex flex-wrap items-center gap-1" aria-label={t("issue.priorityAria")}>
            <span className="text-faint mr-1 text-2xs font-semibold tracking-[0.12em] uppercase">{t("issue.priority")}</span>
            {EDIT_PRIORITIES.map((level) => (
              <Chip key={level} active={priority === level} onClick={() => setPriority(level)}>
                {level}
              </Chip>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">{t("issue.assignee")}</span>
            <Select
              // Radix Select 不接受空串 value：未指派用哨兵顶上，提交前再判回
              value={assigneeId || ASSIGNEE_NONE}
              onValueChange={(value) => setAssigneeId(value === ASSIGNEE_NONE ? "" : value)}
            >
              <SelectTrigger
                size="sm"
                aria-label={t("issue.assigneeAria")}
                className="border-edge-2 bg-ink-900 text-bone-2 h-[30px] min-w-0 flex-1 w-auto gap-1.5 border px-2 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ASSIGNEE_NONE}>{t("issue.unassigned")}</SelectItem>
                {candidates.map((member) => (
                  <SelectItem key={member.user?.id} value={member.user?.id ?? ASSIGNEE_NONE}>
                    {member.user?.full_name || member.user?.username}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {labels.length ? (
            <div className="flex flex-wrap gap-1" aria-label={t("issue.chooseLabelsAria")}>
              {labels.map((label) => (
                <Chip key={label.id} active={selectedLabels.includes(label.id)} onClick={() => toggleLabel(label.id)}>
                  {label.name}
                </Chip>
              ))}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={submit} disabled={!title.trim() || pending}>
            {pending ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
