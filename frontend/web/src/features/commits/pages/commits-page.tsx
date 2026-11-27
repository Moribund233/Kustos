import { useLayoutEffect, useRef, useState } from "react";
import { GitCommitHorizontal, GitCompare, GitMerge } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type DiffPayload } from "@/components/editor/diff-viewer";
import { RailBlock, Stage, type DockTab } from "@/components/kit/kit";
import { SkeletonRows } from "@/components/kit/skeletons";
import { RepoTabs } from "@/components/layout/repo-tabs";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CommitGraph } from "@/features/commits/components/commit-graph";
import { DiffDetailDialog } from "@/features/commits/components/diff-detail-dialog";
import {
  findBranchPoints,
  graphCanvasWidth,
  graphNodeX,
  graphNodeY,
  laneColor,
  layoutCommitGraph,
  type GraphNode,
} from "@/features/commits/lib/graph-layout";
import { api } from "@/lib/api/client";
import { useApiQuery } from "@/lib/api/hooks";
import { formatRelative } from "@/lib/datetime/format";
import { useRepoStore } from "@/stores/repo-store";

interface CommitRow {
  sha: string;
  message: string;
  author: { name: string; email: string; date: string };
  date: string;
  parents: string[];
}

interface BranchRow {
  name: string;
  is_default?: boolean;
}

interface CompareResult extends DiffPayload {
  base?: string;
  head?: string;
  ahead_by?: number;
  behind_by?: number;
  commits?: CommitRow[];
}

const PER_PAGE = 30;
const clampZoom = (value: number) => Math.min(2, Math.max(0.25, value));

interface CommitGroup {
  key: string;
  label: string;
  commits: CommitRow[];
}

/** 按自然日分组，让扁平列表读起来是一条时间线；日期标题吸顶。 */
function groupCommits(
  list: CommitRow[],
  t: (key: string) => string,
  language?: string,
): CommitGroup[] {
  const groups: CommitGroup[] = [];
  let currentKey = "";
  for (const commit of list) {
    const parsed = new Date(commit.date || "");
    const valid = !Number.isNaN(parsed.getTime());
    const day = valid
      ? new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())
      : null;
    const key = day ? day.toDateString() : "unknown";
    if (key !== currentKey) {
      const today = new Date();
      const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const diff = day ? Math.round((midnight.getTime() - day.getTime()) / 86400000) : -1;
      const label = !day
        ? t("commits.unknownDate")
        : diff === 0
          ? t("commits.today")
          : diff === 1
            ? t("commits.yesterday")
            : day.toLocaleDateString(language || undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              });
      groups.push({ key, label, commits: [] });
      currentKey = key;
    }
    groups[groups.length - 1]?.commits.push(commit);
  }
  return groups;
}

/**
 * 提交页：按分支翻页查看提交，点击行看该提交相对父提交的 diff。
 * 对比（base...head）收在右缘浮窗里，结果开宽弹窗，避免占一个 tab。
 */
export function CommitsPage() {
  const { t, i18n } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const [branch, setBranch] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<CommitRow | null>(null);
  const [view, setView] = useState<"list" | "graph">("graph");
  const [zoom, setZoom] = useState(1);
  const [focusedSha, setFocusedSha] = useState<string | null>(null);
  const [pointIndex, setPointIndex] = useState(0);
  const graphScrollerRef = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef<{ left: number; top: number } | null>(null);

  const repoId = repo?.id ?? "";
  const ref = branch ?? repo?.default_branch ?? "";

  const branchesQuery = useApiQuery<BranchRow[]>({
    queryKey: ["branches", repoId],
    enabled: !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/branches", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) throw new Error(t("commits.branchLoadFailed"));
      return (Array.isArray(res.data) ? res.data : []) as BranchRow[];
    },
  });

  const commitsQuery = useApiQuery<CommitRow[]>({
    queryKey: ["repo-commits", repoId, ref, page],
    enabled: !!repoId && !!ref,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/commits", {
        params: { path: { repo_id: repoId }, query: { ref, page, per_page: PER_PAGE } },
      });
      if (res.error) throw new Error(t("commits.loadFailed"));
      return (res.data as { commits?: CommitRow[] } | undefined)?.commits ?? [];
    },
  });

  const commits = commitsQuery.data ?? [];

  const graphQuery = useApiQuery<{ commits?: GraphNode[] }>({
    queryKey: ["repo-commit-graph", repoId, ref],
    enabled: view === "graph" && !!repoId && !!ref,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/graph", {
        params: { path: { repo_id: repoId }, query: { ref, limit: 100 } },
      });
      if (res.error) throw new Error(t("commits.graphLoadFailed"));
      return (res.data ?? {}) as { commits?: GraphNode[] };
    },
  });

  const layout = layoutCommitGraph(graphQuery.data?.commits ?? []);
  const branchPoints = findBranchPoints(layout);
  const legend = new Map<number, Set<string>>();
  for (const node of layout.nodes) {
    for (const label of node.labels) {
      if (label === "HEAD" || label.startsWith("tag:")) continue;
      const labels = legend.get(node.lane) ?? new Set<string>();
      labels.add(label);
      legend.set(node.lane, labels);
    }
  }
  const graphMode = view === "graph";
  // 以视口中心为锚点缩放：四个方向一起收敛/扩大，而不是只从左上角生长
  const applyZoom = (value: number) => {
    const next = clampZoom(value);
    const el = graphScrollerRef.current;
    if (next === zoom) return;
    if (el) {
      const ratio = next / zoom;
      pendingScroll.current = {
        left: (el.scrollLeft + el.clientWidth / 2) * ratio - el.clientWidth / 2,
        top: (el.scrollTop + el.clientHeight / 2) * ratio - el.clientHeight / 2,
      };
    }
    setZoom(next);
  };
  useLayoutEffect(() => {
    const target = pendingScroll.current;
    const el = graphScrollerRef.current;
    if (!target || !el) return;
    el.scrollLeft = target.left;
    el.scrollTop = target.top;
    pendingScroll.current = null;
  }, [zoom]);

  const fitZoom = () => {
    const available = graphScrollerRef.current?.clientWidth ?? 0;
    const base = graphCanvasWidth(layout);
    if (available > 0 && base > 0) applyZoom(available / base);
  };

  const jumpToBranchPoint = (delta: number) => {
    if (!branchPoints.length) return;
    const next = (pointIndex + delta + branchPoints.length) % branchPoints.length;
    const node = branchPoints[next];
    if (!node) return;
    setPointIndex(next);
    setFocusedSha(node.sha);
    const el = graphScrollerRef.current;
    if (!el) return;
    el.scrollTo({
      left: graphNodeX(node.row) * zoom - el.clientWidth / 2,
      top: graphNodeY(node.lane) * zoom - el.clientHeight / 2,
      behavior: "smooth",
    });
  };
  const rows: CommitRow[] = graphMode
    ? layout.nodes.map((node) => ({
        sha: node.sha,
        message: node.message,
        author: node.author,
        date: node.date,
        parents: node.parents,
      }))
    : commits;
  const commitGroups = graphMode ? [] : groupCommits(commits, t, i18n.language);

  return (
    <>
    <div className="mx-auto w-full max-w-[1680px] px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-20">
      <header className="border-edge-1 flex items-end justify-between gap-7 border-b pb-5">
        <div className="min-w-0">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">
            {repo?.path ?? "—"}
          </p>
          <h1 className="font-display text-bone mt-[7px] text-[clamp(1.75rem,2.5vw,2.3rem)] leading-none font-medium tracking-tight">
            {repo?.name ?? t("commits.title")}
          </h1>
          <p className="text-muted-2 mt-2 text-xs">
            {repo?.description || t("commits.hint")}
          </p>
        </div>
      </header>

      <RepoTabs />

      <div className="mt-4 flex items-center gap-2.5">
        <span className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
          {t("commits.branch")}
        </span>
        <Select
          value={ref}
          onValueChange={(value) => {
            setBranch(value);
            setPage(1);
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("commits.branch")}
            className="border-edge-2 bg-ink-950/60 text-bone h-8 w-auto min-w-[120px] gap-1.5 border px-2 font-mono text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(branchesQuery.data ?? []).map((item) => (
              <SelectItem key={item.name} value={item.name} className="font-mono text-xs">
                {item.name}
              </SelectItem>
            ))}
            {!branchesQuery.data?.length ? (
              <SelectItem value={ref} className="font-mono text-xs">
                {ref}
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
        <div className="border-edge-2 bg-ink-950/60 ml-auto flex rounded-md border p-0.5">
          {(["graph", "list"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setView(mode)}
              className={
                view === mode
                  ? "bg-amber/10 text-amber rounded px-2 py-1 text-2xs font-medium"
                  : "text-muted-2 hover:text-bone rounded px-2 py-1 text-2xs"
              }
            >
              {t(mode === "graph" ? "commits.graphView" : "commits.listView")}
            </button>
          ))}
        </div>
      </div>

      <Stage
        dock={DOCK(t)}
        panel={(tab) =>
          tab.id === "compare" ? (
            <ComparePanel repoId={repoId} defaultBranch={repo?.default_branch ?? "main"} />
          ) : null
        }
        className="mt-3"
      >
      <div className="border-edge-2 bg-ink-900/55 overflow-hidden rounded-[10px] border">
        {graphMode ? (
          graphQuery.isLoading ? (
            <SkeletonRows rows={8} leading="none" meta={false} rowClassName="px-3 py-2.5" />
          ) : graphQuery.error ? (
            <button
              type="button"
              onClick={() => void graphQuery.refetch()}
              className="text-muted-2 hover:text-amber-2 w-full p-4 text-left text-xs hover:underline"
            >
              {t("commits.graphLoadFailed")}
            </button>
          ) : layout.nodes.length === 0 ? (
            <p className="text-muted-2 p-4 text-xs">{t("commits.empty")}</p>
          ) : (
            <>
              <div
                ref={graphScrollerRef}
                className="h-[calc(100dvh-360px)] min-h-[280px] overflow-auto"
              >
                <div className="flex h-max min-h-full w-max min-w-full items-center justify-center">
                  <CommitGraph
                    layout={layout}
                    zoom={zoom}
                    focusedSha={focusedSha}
                    openHint={t("commits.graphOpenHint")}
                    onOpen={(_node, index) => {
                      if (rows[index]) setSelected(rows[index]);
                    }}
                  />
                </div>
              </div>
              <div className="border-edge-2 flex flex-wrap items-center gap-3 border-t px-3 py-2">
                <span className="text-muted-2 text-2xs font-semibold tracking-[0.1em] uppercase">
                  {t("commits.graphLegend")}
                </span>
                {[...legend.entries()].map(([lane, labels]) => (
                  <span key={lane} className="text-muted flex items-center gap-1.5 text-2xs">
                    <span
                      className="size-2 rounded-full"
                      style={{ background: laneColor(lane) }}
                    />
                    {[...labels].join(" · ")}
                  </span>
                ))}
                {branchPoints.length > 0 ? (
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("commits.prevBranchPoint")}
                      onClick={() => jumpToBranchPoint(-1)}
                    >
                      ‹
                    </Button>
                    <span className="text-faint w-10 text-center font-mono text-2xs">
                      {pointIndex + 1}/{branchPoints.length}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("commits.nextBranchPoint")}
                      onClick={() => jumpToBranchPoint(1)}
                    >
                      ›
                    </Button>
                  </div>
                ) : null}
                <div className="ml-auto flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("commits.zoomOut")}
                    onClick={() => applyZoom(zoom - 0.25)}
                  >
                    −
                  </Button>
                  <span className="text-faint w-10 text-center font-mono text-2xs">
                    {Math.round(zoom * 100)}%
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("commits.zoomIn")}
                    onClick={() => applyZoom(zoom + 0.25)}
                  >
                    +
                  </Button>
                  <Button size="sm" variant="ghost" onClick={fitZoom}>
                    {t("commits.zoomFit")}
                  </Button>
                </div>
              </div>
            </>
          )
        ) : commitsQuery.isLoading ? (
          <SkeletonRows rows={8} leading="none" meta={false} rowClassName="px-3 py-2.5" />
        ) : commitsQuery.error ? (
          <button
            type="button"
            onClick={() => void commitsQuery.refetch()}
            className="text-muted-2 hover:text-amber-2 w-full p-4 text-left text-xs hover:underline"
          >
            {t("commits.loadFailed")}
          </button>
        ) : commits.length === 0 ? (
          <p className="text-muted-2 p-4 text-xs">{t("commits.empty")}</p>
        ) : (
          <ul className="max-h-[calc(100dvh-330px)] min-h-[240px] overflow-auto">
            {commitGroups.map((group) => (
              <li key={group.key}>
                <div className="border-edge-1 bg-ink-950/60 sticky top-0 z-10 flex items-center gap-2 border-b px-3 py-1.5 text-2xs text-muted-2">
                  <span className="bg-amber/70 size-1.5 shrink-0 rounded-full" aria-hidden="true" />
                  <span>{group.label}</span>
                  <span className="text-faint ml-auto font-mono">{group.commits.length}</span>
                </div>
                <ul>
                  {group.commits.map((commit, index) => {
                    const isMerge = commit.parents.length > 1;
                    const initial = commit.author.name.trim().slice(0, 1).toUpperCase() || "?";
                    const avatarColor = laneColor(initial.charCodeAt(0) % 5);
                    const last = index === group.commits.length - 1;
                    return (
                      <li key={commit.sha}>
                        <button
                          type="button"
                          onClick={() => setSelected(commit)}
                          className="border-edge-1 hover:bg-ink-800/45 flex w-full items-stretch gap-3 border-b px-3 py-2.5 text-left transition-colors last:border-b-0"
                        >
                          <span className="relative flex w-4 shrink-0 justify-center">
                            {!last ? (
                              <span
                                className="border-edge-2 absolute bottom-[-10px] top-3 w-px border-l"
                                aria-hidden="true"
                              />
                            ) : null}
                            <span
                              className={
                                isMerge
                                  ? "z-10 mt-0.5 grid size-4 place-items-center rounded-full border border-amber/50 bg-amber/10 text-amber"
                                  : "z-10 mt-0.5 grid size-4 place-items-center rounded-full border border-edge-2 bg-ink-900 text-muted-2"
                              }
                            >
                              {isMerge ? (
                                <GitMerge className="size-2.5" aria-hidden="true" />
                              ) : (
                                <GitCommitHorizontal className="size-2.5" aria-hidden="true" />
                              )}
                            </span>
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="text-bone block truncate text-xs font-medium">
                              {commit.message.split("\n")[0]}
                            </span>
                            <span className="mt-1 flex items-center gap-2">
                              <span className="border-edge-2 bg-ink-950/60 text-faint rounded border px-1 font-mono text-2xs">
                                {commit.sha.slice(0, 7)}
                              </span>
                              <span className="text-muted-2 flex min-w-0 items-center gap-1.5 text-2xs">
                                <span
                                  className="grid size-4 shrink-0 place-items-center rounded-full text-[9px] font-semibold text-ink-950"
                                  style={{ background: avatarColor }}
                                >
                                  {initial}
                                </span>
                                <span className="truncate">{commit.author.name}</span>
                              </span>
                              {isMerge ? (
                                <span className="border-amber/40 text-amber rounded border px-1 text-2xs">
                                  {t("commits.merge")}
                                </span>
                              ) : null}
                            </span>
                          </span>
                          <span className="text-faint shrink-0 self-center font-mono text-2xs">
                            {formatRelative(commit.date)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>

      {!graphMode ? (
        <div className="mt-3 flex items-center justify-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setPage((value) => Math.max(1, value - 1))}
            disabled={page <= 1}
          >
            {t("commits.prev")}
          </Button>
          <span className="text-muted-2 font-mono text-xs">
            {t("commits.page", { page })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setPage((value) => value + 1)}
            disabled={commits.length < PER_PAGE}
          >
            {t("commits.next")}
          </Button>
        </div>
      ) : null}
      </Stage>
    </div>

      {selected ? (
        <CommitDialog
          repoId={repoId}
          commit={selected}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

function DOCK(t: (key: string) => string): DockTab[] {
  return [{ id: "compare", icon: GitCompare, label: t("commits.compare"), kicker: t("commits.compareKicker") }];
}

/** 对比浮窗：选 base/head，展示 ahead 与变更规模，差异在宽弹窗里看。 */
function ComparePanel({ repoId, defaultBranch }: { repoId: string; defaultBranch: string }) {
  const { t } = useTranslation();
  const [base, setBase] = useState(defaultBranch);
  const [head, setHead] = useState(defaultBranch);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const branchesQuery = useApiQuery<BranchRow[]>({
    queryKey: ["branches", repoId],
    enabled: !!repoId,
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/branches", {
        params: { path: { repo_id: repoId } },
      });
      if (res.error) throw new Error(t("commits.branchLoadFailed"));
      return (Array.isArray(res.data) ? res.data : []) as BranchRow[];
    },
  });

  const runCompare = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await api.GET("/api/v1/repositories/{repo_id}/compare", {
        params: { path: { repo_id: repoId }, query: { base, head } },
      });
      if (res.error) throw new Error(t("commits.compareFailed"));
      setResult(res.data as unknown as CompareResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("commits.compareFailed"));
    } finally {
      setPending(false);
    }
  };

  const branches = branchesQuery.data ?? [];

  return (
    <RailBlock>
      <div className="mb-2.5 flex items-center gap-[9px]">
        <h3 className="text-muted-2 text-2xs font-semibold tracking-[0.15em] uppercase">
          {t("commits.compare")}
        </h3>
      </div>
      <div className="flex flex-col gap-2">
        {[
          { label: t("commits.base"), value: base, onChange: setBase },
          { label: t("commits.head"), value: head, onChange: setHead },
        ].map((field) => (
          <div key={field.label} className="flex flex-col gap-1">
            <span className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">
              {field.label}
            </span>
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger
                size="sm"
                aria-label={field.label}
                className="border-edge-2 bg-ink-950/60 text-bone h-8 w-full gap-1.5 border px-2 font-mono text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {branches.map((item) => (
                  <SelectItem key={item.name} value={item.name} className="font-mono text-xs">
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
        <Button size="sm" onClick={() => void runCompare()} disabled={!base || !head || base === head || pending}>
          {pending ? t("common.loading") : t("commits.runCompare")}
        </Button>
        {error ? <p className="text-rose text-xs">{error}</p> : null}
        {result ? (
          <div className="border-edge-1 mt-1 flex flex-col gap-1 rounded-md border p-2 text-xs">
            <p className="text-muted-2">
              {t("commits.ahead", { count: result.ahead_by ?? 0 })}
            </p>
            <p className="text-muted-2">
              {t("commits.files", { count: result.stats?.files_changed ?? 0 })} ·{" "}
              <span className="text-sage">+{result.stats?.additions ?? 0}</span>{" "}
              <span className="text-rose">−{result.stats?.deletions ?? 0}</span>
            </p>
            <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
              {t("commits.viewDiff")}
            </Button>
          </div>
        ) : null}
      </div>

      {open && result ? (
        <DiffDetailDialog
          title={t("commits.compareTitle", { base, head })}
          description={t("commits.compareHint")}
          payload={result}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </RailBlock>
  );
}

/** 单条提交：相对父提交的 diff，初始提交与空树对比。 */
function CommitDialog({ repoId, commit, onClose }: { repoId: string; commit: CommitRow; onClose: () => void }) {
  const { t } = useTranslation();
  const diffQuery = useApiQuery<DiffPayload>({
    queryKey: ["commit-diff", repoId, commit.sha],
    queryFn: async () => {
      const res = await api.GET("/api/v1/repositories/{repo_id}/diff", {
        params: {
          path: { repo_id: repoId },
          query: { head: commit.sha, base: commit.parents[0] } as never,
        },
      });
      if (res.error) throw new Error(t("code.diffLoadFailed"));
      return res.data as unknown as DiffPayload;
    },
  });

  return (
    <DiffDetailDialog
      title={commit.message.split("\n")[0]}
      message={commit.message}
      description={
        <>
          <span className="font-mono">{commit.sha.slice(0, 10)}</span> · {commit.author.name} ·{" "}
          {formatRelative(commit.date)}
        </>
      }
      payload={diffQuery.data ?? null}
      loading={diffQuery.isLoading}
      error={diffQuery.error ? t("code.diffLoadFailed") : undefined}
      onClose={onClose}
    />
  );
}
