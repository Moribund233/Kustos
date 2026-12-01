import {
  AlertTriangle,
  BarChart3,
  Bot,
  Brain,
  ChevronDown,
  Check,
  FileDiff,
  FileText,
  Info,
  LayoutGrid,
  PenLine,
  Plus,
  Search,
  ShieldAlert,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearchParams } from "react-router";
import { toast } from "sonner";

import { MarkdownComposer } from "@/components/editor/markdown-composer";
import {
  FactList,
  Lamp,
  RailBlock,
  SectionHead,
  Stage,
  StatusPill,
  ToneAvatar,
  type DockTab,
  type Tone,
} from "@/components/kit/kit";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  abbreviatedTokens,
  sumUsage,
  usageShares,
  type SessionUsage,
} from "@/features/agent/lib/session-usage";
import { agentStepsKey, argRows, mapSteps, type AgentStepDto } from "@/features/agent/lib/trace";
import {
  useAgentStepStream,
  type AgentDeltas,
} from "@/features/agent/lib/use-agent-step-stream";
import type { AgentRun, ApprovalPreview, RunStatus, RunStep } from "@/features/agent/types";
import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import i18n from "@/lib/i18n";
import { Markdown } from "@/lib/markdown/markdown";
import { cn } from "@/lib/utils";
import { useRepoStore } from "@/stores/repo-store";

/**
 * Agent 控制台：自由对话形态。
 *
 * 左栏是会话列表（按最近一次发言排序），右栏是对话流：每轮发言是一张气泡，
 * 工具轨迹只跟当前这一轮，底部常驻输入框。同一会话的后续发言带
 * ``session_id`` 复用 AgentSession，模型侧凭会话摘要续接上下文。
 *
 * 用量按**会话**统计，不按轮：同一会话每轮都要重塞会话摘要，逐轮显示只会给出
 * 一串递增的单轮数字，读者反而拿不到「这次对话总共花了多少」。因此单轮用量
 * 收进右缘 dock（与 Code / PR 同款的 Stage 浮层），点开弹窗看逐轮明细。
 *
 * 审批只出现在真的发生写操作时（写工具 ``requires_approval``）：后端把作业
 * 停在 ``awaiting_approval``，详情里挂出待批调用，前端在此处渲染确认卡。
 * 选中会话由 ?job=<job_id> 驱动（代码页「问 Agent」跳转沿用该参数）。
 * 工作台「问 Kustos」经路由 state 带 prompt 预填草稿。
 */

/* ------------------------------------------------------------------ */
/* 后端契约（schema.d.ts 响应体是 unknown，本地按 agent_controller 取形） */
/* ------------------------------------------------------------------ */

/** 作业 DTO（agent_controller._job_dict）。 */
interface AgentJobDto {
  id: string;
  session_id: string;
  status: string;
  prompt: string;
  result: string | null;
  error: string | null;
  provider: string | null;
  model: string | null;
  step_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  /** 仅 awaiting_approval 时非空；tool_calls 为同批全部待批调用（详见后端 pending_approval）。 */
  pending_approval: {
    tool_call_id: string;
    tool: string;
    arguments: Record<string, unknown>;
    preview?: ApprovalPreview;
    tool_calls?: {
      tool_call_id: string;
      tool: string;
      arguments: Record<string, unknown>;
      preview?: ApprovalPreview;
    }[];
  } | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string | null;
}

/** 会话视图：同一 AgentSession 下的多轮作业，按时间正序。 */
interface Conversation {
  id: string;
  title: string;
  turns: AgentJobDto[];
  latest: AgentJobDto;
  /** 整个会话的用量合计（不是单轮）。 */
  usage: SessionUsage;
  /** 还有作业在推进（含停在审批闸门）。 */
  active: boolean;
  /** 停在审批闸门上的那一轮；无则 null。 */
  awaiting: AgentJobDto | null;
}

function errDetail(error: unknown): string {
  if (error && typeof error === "object" && "detail" in error) {
    const detail = (error as { detail: unknown }).detail;
    if (typeof detail === "string") return detail;
  }
  return i18n.t("agent.requestFailed");
}

async function fetchJobs(repoId: string): Promise<AgentJobDto[]> {
  const res = await api.GET("/api/v1/repositories/{repo_id}/agent/jobs", {
    params: { path: { repo_id: repoId }, query: { limit: 100 } },
  });
  if (res.error) throw new Error(errDetail(res.error));
  return (res.data as { jobs?: AgentJobDto[] } | undefined)?.jobs ?? [];
}

async function fetchSteps(repoId: string, jobId: string): Promise<AgentStepDto[]> {
  const res = await api.GET("/api/v1/repositories/{repo_id}/agent/jobs/{job_id}/steps", {
    params: { path: { repo_id: repoId, job_id: jobId } },
  });
  if (res.error) throw new Error(errDetail(res.error));
  return (res.data as { steps?: AgentStepDto[] } | undefined)?.steps ?? [];
}

/** 发一轮话；带 session_id 即续接同一会话，不带则开新会话。 */
async function createJob(
  repoId: string,
  body: { prompt: string; sessionId: string | null; budgetTier: "standard" | "quick" },
): Promise<AgentJobDto> {
  const res = await api.POST("/api/v1/repositories/{repo_id}/agent/jobs", {
    params: { path: { repo_id: repoId } },
    body: {
      prompt: body.prompt,
      session_id: body.sessionId,
      budget_tier: body.budgetTier,
    },
  });
  if (res.error) throw new Error(errDetail(res.error));
  return res.data as AgentJobDto;
}

/** 停止某一轮作业。 */
async function cancelJob(repoId: string, jobId: string): Promise<void> {
  const res = await api.POST("/api/v1/repositories/{repo_id}/agent/jobs/{job_id}/cancel", {
    params: { path: { repo_id: repoId, job_id: jobId } },
  });
  if (res.error) throw new Error(errDetail(res.error));
}

/** 批准/拒绝挂起的写工具调用；批准后作业重新入队，拒绝时原因回灌给模型。 */
async function resolveApproval(repoId: string, jobId: string, decision: "approve" | "reject"): Promise<void> {
  const res =
    decision === "approve"
      ? await api.POST("/api/v1/repositories/{repo_id}/agent/jobs/{job_id}/approve", {
          params: { path: { repo_id: repoId, job_id: jobId } },
        })
      : await api.POST("/api/v1/repositories/{repo_id}/agent/jobs/{job_id}/reject", {
          params: { path: { repo_id: repoId, job_id: jobId } },
        });
  if (res.error) throw new Error(errDetail(res.error));
}

/* ------------------------------------------------------------------ */
/* DTO → 视图模型                                                      */
/* ------------------------------------------------------------------ */

/** 活跃状态 = 还会推进、可能需要决策的作业。 */
function isActiveStatus(status: string): boolean {
  return status === "queued" || status === "running" || status === "awaiting_approval";
}

/** 运行状态 → 状态灯与文案。 */
function statusMeta(status: RunStatus, runningLabel: string): { tone: Tone; live: boolean; label: string } {
  switch (status) {
    case "awaiting_approval":
      return { tone: "warn", live: true, label: i18n.t("agent.statusAwaitingApproval") };
    case "running":
      return { tone: "info", live: true, label: runningLabel };
    case "queued":
      return { tone: "info", live: false, label: i18n.t("agent.statusQueued") };
    case "succeeded":
      return { tone: "good", live: false, label: i18n.t("agent.statusSucceeded") };
    case "failed":
      return { tone: "bad", live: false, label: i18n.t("agent.statusFailed") };
    default:
      return { tone: "neutral", live: false, label: i18n.t("agent.statusCancelled") };
  }
}

/** 后端状态字符串 → 视图状态；未登记的兜底为失败。 */
function mapStatus(status: string): RunStatus {
  switch (status) {
    case "queued":
    case "running":
    case "awaiting_approval":
    case "succeeded":
    case "cancelled":
      return status;
    default:
      return "failed";
  }
}

/** 相对时间：18 分钟前。 */
function formatRelative(iso: string | null): string {
  if (!iso) return "—";
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return i18n.t("agent.justNow");
  if (minutes < 60) return i18n.t("agent.minutesAgo", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return i18n.t("agent.hoursAgo", { count: hours });
  return i18n.t("agent.daysAgo", { count: Math.floor(hours / 24) });
}

/** 时长：22s / 2m 14s；未开跑显示 —。 */
function formatDuration(started: string | null, finished: string | null): string {
  if (!started) return "—";
  const end = finished ? new Date(finished).getTime() : Date.now();
  const seconds = Math.max(0, Math.floor((end - new Date(started).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** 单轮耗时（秒）：未开跑记 0，跑着按「到现在」算。 */
function elapsedSeconds(started: string | null, finished: string | null): number {
  if (!started) return 0;
  const end = finished ? new Date(finished).getTime() : Date.now();
  return Math.max(0, Math.floor((end - new Date(started).getTime()) / 1000));
}

/** 作业 DTO → 用量聚合的输入。 */
function jobUsage(job: AgentJobDto) {
  return {
    prompt_tokens: job.prompt_tokens,
    completion_tokens: job.completion_tokens,
    cached_tokens: job.cached_tokens,
    duration_seconds: elapsedSeconds(job.started_at, job.finished_at),
    status: job.status,
  };
}

/** 会话标题：首轮提问的首行。 */
function headline(prompt: string): string {
  return (prompt.split("\n")[0] ?? "").slice(0, 48) || i18n.t("agent.untitledRun");
}

/** 作业 DTO → 一轮对话的视图模型；steps 只对当前这一轮查询。 */
function mapJob(dto: AgentJobDto, repoName: string, steps: RunStep[] = []): AgentRun {
  const lastAssistant = [...steps].reverse().find((step) => step.type === "assistant");
  const pending = dto.pending_approval;
  const pendingCalls = pending?.tool_calls?.length ? pending.tool_calls : pending ? [pending] : [];
  return {
    id: dto.id,
    title: headline(dto.prompt),
    repo: repoName,
    status: mapStatus(dto.status),
    model: dto.model ?? i18n.t("agent.instanceDefault"),
    session: dto.session_id.slice(0, 8),
    created: formatRelative(dto.created_at),
    duration: formatDuration(dto.started_at, dto.finished_at),
    tokens: { prompt: dto.prompt_tokens, completion: dto.completion_tokens, cached: dto.cached_tokens },
    prompt: dto.prompt,
    answer: dto.result ?? (lastAssistant?.type === "assistant" ? lastAssistant.content : ""),
    streaming: dto.status === "running",
    steps,
    approval:
      dto.status === "awaiting_approval" && pendingCalls.length
        ? {
            tool: pending!.tool,
            args: argRows(pending!.arguments),
            calls: pendingCalls.map((call) => ({
              tool: call.tool,
              // 有 diff 预览时不再重复贴整段文件内容
              args: argRows(call.arguments).filter(
                ([key]) => !(call.preview && key === "content"),
              ),
              preview: call.preview,
            })),
            reason: i18n.t("agent.writeReason"),
            note: i18n.t("agent.writeNote"),
          }
        : undefined,
  };
}

/** 进行中 = 会继续消耗配额、可能需要决策的运行。 */
function isActive(run: AgentRun): boolean {
  return isActiveStatus(run.status);
}

/** 工具名 → 轨迹图标；未登记的工具退回终端图标。 */
function toolIcon(name: string) {
  if (name.startsWith("search")) return Search;
  if (name.startsWith("read")) return FileText;
  if (name.startsWith("get_diff")) return FileDiff;
  if (name.startsWith("write")) return PenLine;
  return Terminal;
}

/** 作业按 AgentSession 聚成会话：同一会话的多轮就是一次连续对话。 */
function groupConversations(jobs: AgentJobDto[]): Conversation[] {
  const bySession = new Map<string, AgentJobDto[]>();
  for (const job of jobs) {
    const list = bySession.get(job.session_id);
    if (list) list.push(job);
    else bySession.set(job.session_id, [job]);
  }
  const conversations: Conversation[] = [];
  for (const [id, list] of bySession) {
    const turns = [...list].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    const latest = turns[turns.length - 1];
    if (!latest) continue;
    conversations.push({
      id,
      title: headline(turns[0]?.prompt ?? latest.prompt),
      turns,
      latest,
      usage: sumUsage(turns.map((job) => jobUsage(job))),
      active: turns.some((job) => isActiveStatus(job.status)),
      awaiting: turns.find((job) => job.status === "awaiting_approval") ?? null,
    });
  }
  return conversations.sort((a, b) => (b.latest.created_at ?? "").localeCompare(a.latest.created_at ?? ""));
}

/** 活跃作业轮询间隔：状态推进靠轮询刷新，终态停止。 */
const POLL_MS = 5000;

export function AgentPage() {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedJobId = searchParams.get("job");
  const location = useLocation();
  const queryClient = useQueryClient();

  const prefilled = (location.state as { prompt?: string } | null)?.prompt ?? "";
  const [draft, setDraft] = useState(prefilled);
  const [budgetTier, setBudgetTier] = useState<"standard" | "quick">("standard");
  /** 正在起草一条全新对话（不续接任何会话）。 */
  const [fresh, setFresh] = useState(false);
  /** 用量明细弹窗。 */
  const [usageOpen, setUsageOpen] = useState(false);

  const jobsQuery = useApiQuery<AgentJobDto[]>({
    queryKey: ["agent-jobs", repo?.id ?? ""],
    queryFn: () => fetchJobs(repo!.id),
    enabled: !!repo,
    refetchInterval: (query) => (query.state.data?.some((job) => isActiveStatus(job.status)) ? POLL_MS : false),
  });

  const conversations = groupConversations(jobsQuery.data ?? []);
  const requested = selectedJobId
    ? conversations.find((item) => item.turns.some((job) => job.id === selectedJobId)) ?? null
    : null;
  const selected = fresh ? null : requested ?? conversations[0] ?? null;

  /** 这一轮要展示工具轨迹：优先挂在审批闸门上的那轮，否则最新一轮。 */
  const tracedJob = selected ? selected.awaiting ?? selected.latest : null;

  const stepsQuery = useApiQuery<AgentStepDto[]>({
    queryKey: agentStepsKey(repo?.id ?? "", tracedJob?.id ?? ""),
    queryFn: () => fetchSteps(repo!.id, tracedJob!.id),
    enabled: !!repo && !!tracedJob,
    refetchInterval: () => (tracedJob && isActiveStatus(tracedJob.status) ? POLL_MS : false),
  });

  // WS 事件即时写入同一份缓存；轮询仅为 Redis 不可用时的降级兜底
  const deltas = useAgentStepStream(
    repo?.id ?? "",
    tracedJob?.id,
    Boolean(tracedJob && isActiveStatus(tracedJob.status)),
  );

  /** 会话列表与轨迹一起失效：一轮结束会同时改写左栏摘要与右侧轨迹。 */
  function invalidate() {
    if (!repo) return;
    void queryClient.invalidateQueries({ queryKey: ["agent-jobs", repo.id] });
    void queryClient.invalidateQueries({ queryKey: ["agent-job-steps", repo.id] });
  }

  const send = useApiMutation<
    AgentJobDto,
    { prompt: string; sessionId: string | null; budgetTier: "standard" | "quick" }
  >(
    (vars) => createJob(repo!.id, vars),
    {
      onSuccess: (job) => {
        setDraft("");
        setFresh(false);
        invalidate();
        setSearchParams({ job: job.id });
      },
      onError: (error) => toast.error(errDetail(error)),
    },
  );

  const decide = useApiMutation<void, { jobId: string; decision: "approve" | "reject" }>(
    ({ jobId, decision }) => resolveApproval(repo!.id, jobId, decision),
    {
      onSuccess: (_data, vars) => {
        invalidate();
        if (vars.decision === "approve") toast.success(t("agent.approvedToast"));
        else toast(t("agent.rejectedToast"));
      },
      onError: (error) => toast.error(errDetail(error)),
    },
  );

  const stop = useApiMutation<void, string>((jobId) => cancelJob(repo!.id, jobId), {
    onSuccess: () => {
      invalidate();
      toast(t("agent.cancelledToast"));
    },
    onError: (error) => toast.error(errDetail(error)),
  });

  function submit() {
    const prompt = draft.trim();
    if (!prompt || send.isPending) return;
    send.mutate({ prompt, sessionId: selected?.id ?? null, budgetTier });
  }

  if (!repo) {
    return (
      <div className="mx-auto flex h-[calc(100dvh_-_56px)] w-full max-w-[1680px] flex-col px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-6">
        <div className="border-edge-2 bg-ink-900/60 grid min-h-[600px] flex-1 place-items-center rounded-[14px] border">
          <div className="text-muted-2 flex flex-col items-center gap-2.5 text-center">
            <Bot className="text-faint size-7" aria-hidden="true" />
            <strong className="text-bone-2 text-sm font-medium">{t("agent.noRepo")}</strong>
            <span className="max-w-[34ch] text-xs">{t("agent.noRepoHint")}</span>
          </div>
        </div>
      </div>
    );
  }

  const awaitingCount = conversations.filter((item) => item.awaiting).length;
  const activeCount = conversations.filter((item) => item.active).length;

  const dock: DockTab[] = [
    {
      id: "usage",
      icon: BarChart3,
      label: t("agent.dockUsage"),
      kicker: t("agent.dockUsageKicker"),
      ariaLabel: t("agent.dockUsageAria"),
    },
    {
      id: "session",
      icon: Info,
      label: t("agent.dockSession"),
      kicker: t("agent.dockSessionKicker"),
      ariaLabel: t("agent.dockSessionAria"),
    },
  ];

  return (
    <div className="mx-auto flex h-[calc(100dvh_-_56px)] w-full max-w-[1680px] flex-col overflow-hidden px-[clamp(28px,2.2vw,56px)] pt-[30px] pb-6">
      {/* 页头：与 Code / PR 等仓库页同款版式，排在框体外 */}
      <header className="border-edge-1 flex flex-none items-end justify-between gap-7 border-b pb-5">
        <div className="min-w-0">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">KUSTOS</p>
          <h1 className="font-display text-bone mt-[7px] text-[clamp(1.75rem,2.5vw,2.3rem)] leading-none font-medium tracking-tight">
            {t("agent.title")}
          </h1>
        </div>
        <div className="flex flex-none items-center gap-2">
          <ConversationSwitcher
            conversations={conversations}
            current={fresh ? null : selected}
            onSelect={(jobId) => {
              setFresh(false);
              setSearchParams({ job: jobId });
            }}
          />
          <button
            type="button"
            onClick={() => {
              setFresh(true);
              setSearchParams({});
            }}
            className="bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 inline-flex h-[27px] flex-none items-center gap-[5px] rounded-md border px-2.5 text-xs font-semibold text-ink-950 transition-colors"
          >
            <Plus className="size-[13px]" aria-hidden="true" />
            {t("agent.newConversation")}
          </button>
        </div>
      </header>

      {/* 右缘 dock：用量与会话信息浮在画布上，不挤占对话流宽度 */}
      <Stage
        className="mt-5 flex min-h-0 flex-1 flex-col"
        dock={dock}
        panel={(tab) =>
          tab.id === "usage" ? (
            <UsagePanel conversation={selected} onOpenDetail={() => setUsageOpen(true)} />
          ) : (
            <SessionPanel
              conversation={selected}
              repoName={repo.name}
              activeCount={activeCount}
              awaitingCount={awaitingCount}
            />
          )
        }
      >
        <div className="border-edge-2 bg-ink-900/60 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border">
          <section
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            style={{
              // 原型主栏的顶部暖色氛围光
              background:
                "radial-gradient(760px 340px at 50% -10%, rgba(242,174,91,0.045), transparent 68%), var(--color-ink-950)",
            }}
            aria-label={t("agent.threadAria")}
          >
            <ConversationThread
              repoName={repo.name}
              conversation={selected}
              steps={mapSteps(stepsQuery.data ?? [], tracedJob?.status ?? "")}
              deltas={deltas}
              stepsLoading={stepsQuery.isPending && !!tracedJob}
              onApprove={(jobId) => decide.mutate({ jobId, decision: "approve" })}
              onReject={(jobId) => decide.mutate({ jobId, decision: "reject" })}
              onStop={(jobId) => stop.mutate(jobId)}
              deciding={decide.isPending}
              stopping={stop.isPending}
            />

            <div className="border-edge-2 bg-ink-850/40 flex shrink-0 items-center gap-[6px] border-t px-[18px] pt-2 text-2xs">
              <span className="text-faint">{t("agent.budgetTierLabel")}</span>
              {(["standard", "quick"] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setBudgetTier(tier)}
                  disabled={send.isPending}
                  className={
                    budgetTier === tier
                      ? "border-amber bg-amber/10 text-amber rounded-md border px-2 py-[3px] font-medium disabled:opacity-60"
                      : "border-edge-2 text-muted-2 hover:text-bone-2 rounded-md border px-2 py-[3px] disabled:opacity-60"
                  }
                >
                  {t(`agent.budgetTier.${tier}`)}
                </button>
              ))}
            </div>

            <MarkdownComposer
              value={draft}
              onChange={setDraft}
              onSubmit={submit}
              placeholder={t("agent.composerPlaceholder")}
              sendLabel={send.isPending ? t("agent.sending") : t("agent.send")}
              disabled={send.isPending}
              hint={selected ? t("agent.composerHint") : t("agent.repoAccessHint")}
              repoId={repo?.id}
              repoPath={repo?.path}
              enterToSend
              className="border-edge-2 bg-ink-850/40 border-t px-[18px] py-3 shrink-0"
            />

            {/* 会话统计固定在输入框下方，不随对话流滚动 */}
            <div className="border-edge-2 bg-ink-850/40 text-muted-2 flex flex-none items-center gap-[7px] border-t px-[18px] py-2 font-mono text-2xs tabular-nums">
              <span>{selected?.latest.id.slice(0, 8) ?? "—"}</span>
              <span className="text-faint">·</span>
              <span>{repo.name}</span>
              <span className="text-faint">·</span>
              <span>{selected?.latest.model ?? t("agent.instanceDefault")}</span>
              {selected && selected.usage.total > 0 ? (
                <span className="ml-auto inline-flex items-center gap-1.5">
                  <span className="text-faint">{t("agent.usageSessionTotal")}</span>
                  {abbreviatedTokens(selected.usage.total)}
                  <span className="text-faint">
                    ({t("agent.turns", { count: selected.usage.turns })})
                  </span>
                </span>
              ) : null}
            </div>
          </section>
        </div>
      </Stage>

      <UsageDialog
        open={usageOpen}
        onOpenChange={setUsageOpen}
        conversation={selected}
        model={selected?.latest.model ?? null}
      />
    </div>
  );
}

/** 会话切换器：下拉列最近会话，弹窗居中查看/搜索全部会话。 */
function ConversationSwitcher({
  conversations,
  current,
  onSelect,
}: {
  conversations: Conversation[];
  current: Conversation | null;
  onSelect: (jobId: string) => void;
}) {
  const { t } = useTranslation();
  const [allOpen, setAllOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!allOpen) setQuery("");
  }, [allOpen]);

  const sorted = useMemo(
    () =>
      [...conversations].sort(
        (a, b) =>
          (Date.parse(b.latest.created_at ?? "") || 0) -
          (Date.parse(a.latest.created_at ?? "") || 0),
      ),
    [conversations],
  );
  const recent = useMemo(() => {
    const seen = new Set<string>();
    return [current, ...sorted]
      .filter((item): item is Conversation => item !== null)
      .filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .slice(0, 5);
  }, [current, sorted]);
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return sorted;
    return sorted.filter(
      (item) =>
        item.title.toLowerCase().includes(keyword) ||
        item.id.includes(keyword) ||
        item.latest.prompt.toLowerCase().includes(keyword),
    );
  }, [query, sorted]);

  const choose = (conversation: Conversation) => {
    setAllOpen(false);
    onSelect(conversation.latest.id);
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t("agent.switchConversation")}
            title={current?.title ?? t("agent.conversations")}
            className="border-edge-1 bg-ink-800/55 hover:border-edge-2 hover:bg-ink-800 text-muted flex h-8 max-w-[240px] shrink-0 items-center gap-2 rounded-md border px-2.5 text-xs transition-colors"
          >
            <Bot className="text-muted-2 size-[14px] shrink-0" aria-hidden="true" />
            <span className={cn("truncate", current ? "text-bone-2" : "text-muted-2")}>
              {current?.title ?? t("agent.conversations")}
            </span>
            <ChevronDown className="text-muted-2 size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[260px]">
          <DropdownMenuLabel className="text-muted-2 text-2xs font-semibold tracking-[0.13em] uppercase">
            {t("agent.recentConversations")}
          </DropdownMenuLabel>
          {recent.length === 0 ? (
            <DropdownMenuItem disabled className="text-muted-2 text-xs">
              {t("agent.noConversations")}
            </DropdownMenuItem>
          ) : (
            recent.map((item) => {
              const meta = statusMeta(mapStatus(item.latest.status), t("agent.running"));
              return (
                <DropdownMenuItem
                  key={item.id}
                  onSelect={() => choose(item)}
                  className="flex-col items-start gap-0.5 py-1.5"
                >
                  <span className="flex w-full items-center gap-1.5">
                    <Lamp tone={meta.tone} live={meta.live} className="size-[5px]" />
                    <span className={cn("truncate text-xs", item.id === current?.id ? "text-bone" : "text-bone-2")}>
                      {item.title}
                    </span>
                    {item.id === current?.id ? (
                      <Check className="text-amber ml-auto size-[13px] shrink-0" aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className="text-muted-2 ml-[11px] font-mono text-2xs">
                    {item.id.slice(0, 8)} · {formatRelative(item.latest.created_at)}
                  </span>
                </DropdownMenuItem>
              );
            })
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setAllOpen(true)}>
            <LayoutGrid className="text-muted-2 size-[14px]" aria-hidden="true" />
            {t("agent.allConversations")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={allOpen} onOpenChange={setAllOpen}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] max-w-[520px] flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-edge-1 shrink-0 border-b px-5 pt-4 pb-3">
            <DialogTitle>{t("agent.allConversations")}</DialogTitle>
            <DialogDescription>{t("agent.searchConversations")}</DialogDescription>
          </DialogHeader>
          <div className="shrink-0 px-4 pt-3 pb-2">
            <div className="relative">
              <Search
                className="text-muted-2 pointer-events-none absolute top-1/2 left-2.5 size-[14px] -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && filtered[0]) choose(filtered[0]);
                }}
                placeholder={t("agent.searchConversations")}
                aria-label={t("agent.searchConversations")}
                className="pl-8"
              />
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
            {filtered.length === 0 ? (
              <p className="text-muted-2 px-3 py-9 text-center text-xs">{t("agent.noConversations")}</p>
            ) : (
              filtered.map((item) => {
                const meta = statusMeta(mapStatus(item.latest.status), t("agent.running"));
                const active = item.id === current?.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => choose(item)}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left transition-colors hover:bg-ink-750/55",
                      active && "bg-ink-750/40",
                    )}
                  >
                    <Lamp tone={meta.tone} live={meta.live} className="size-[5px]" />
                    <span className="min-w-0 flex-1">
                      <span className="text-bone-2 block truncate text-xs">{item.title}</span>
                      <span className="text-muted-2 mt-0.5 block truncate font-mono text-2xs">
                        {item.id.slice(0, 8)} · {formatRelative(item.latest.created_at)}
                      </span>
                    </span>
                    {active ? <Check className="text-amber size-[14px] shrink-0" aria-hidden="true" /> : null}
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 对话流：逐轮气泡（提问 → 工具轨迹 → 回答），审批卡就地出现在待批那一轮之后。 */
function ConversationThread({
  repoName,
  conversation,
  steps,
  deltas,
  stepsLoading,
  onApprove,
  onReject,
  onStop,
  deciding,
  stopping,
}: {
  repoName: string;
  conversation: Conversation | null;
  /** 当前这一轮（审批中或最新）的工具轨迹。 */
  steps: RunStep[];
  /** 尚未定稿的流式增量（思考/正文）。 */
  deltas: AgentDeltas;
  stepsLoading: boolean;
  onApprove: (jobId: string) => void;
  onReject: (jobId: string) => void;
  onStop: (jobId: string) => void;
  deciding: boolean;
  stopping: boolean;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);

  // 新的一轮落库或轨迹推进时贴底，读者的视线始终在最新内容上
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [conversation?.latest.id, conversation?.turns.length, steps.length]);

  if (!conversation) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] py-[17px]">
        <div className="text-muted-2 flex h-full flex-col items-center justify-center gap-2.5 p-10 text-center">
          <Bot className="text-faint size-7" aria-hidden="true" />
          <strong className="text-bone-2 text-sm font-medium">{t("agent.emptyTitle")}</strong>
          <span className="max-w-[42ch] text-xs leading-relaxed">{t("agent.emptyHint")}</span>
        </div>
      </div>
    );
  }

  const tracedId = conversation.awaiting?.id ?? conversation.latest.id;

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[18px] py-[17px]">
      {conversation.turns.map((dto) => {
        const turn = mapJob(dto, repoName, dto.id === tracedId ? steps : []);
        const meta = statusMeta(turn.status, t("agent.running"));
        const isTraced = dto.id === tracedId;
        return (
          <article key={dto.id} className="mb-4 last:mb-0">
            {/* 提问 */}
            <div className="border-edge-1 bg-ink-850/45 grid grid-cols-[29px_minmax(0,1fr)] gap-2.5 rounded-[10px] border px-3 py-[11px]">
              <ToneAvatar initials={t("agent.me")} tone="amber" size="sm" />
              <div className="min-w-0">
                <div className="flex items-center gap-[7px]">
                  <span className="text-bone-2 text-sm font-semibold">{t("agent.me")}</span>
                  <span className="text-muted-2 font-mono text-2xs">{turn.created}</span>
                </div>
                <p className="text-bone-2 mt-1.5 text-sm leading-[1.62] whitespace-pre-wrap">{turn.prompt}</p>
              </div>
            </div>

            {/* 模型用量不再逐轮展示：会话合计在右缘 dock 与弹窗里 */}

            {/* 工具轨迹：只跟当前这一轮，历史轮次给一行摘要 */}
            {isTraced ? (
              <section aria-label={t("agent.toolTrace")} className="mt-3">
                <SectionHead
                  title={t("agent.toolTrace")}
                  count={turn.steps.filter((step) => step.type === "tool").length}
                  meta={
                    <span className="inline-flex items-center gap-1.5">
                      <StatusPill tone={meta.tone} lamp live={meta.live} className="h-[17px] px-1.5 text-2xs">
                        {meta.label}
                      </StatusPill>
                      <span className="text-muted-2 font-mono text-2xs">{turn.duration}</span>
                    </span>
                  }
                />
                <div className="relative pt-2.5">
                  <span aria-hidden="true" className="bg-edge-1 absolute top-4 bottom-2 left-[13px] w-px" />
                  {stepsLoading && !turn.steps.length ? (
                    <div aria-hidden="true" className="flex flex-col gap-3 pt-1">
                      {[0, 1, 2].map((row) => (
                        <div key={row} className="flex items-start gap-2.5">
                          <Skeleton className="mt-0.5 size-[19px] flex-none rounded-full" />
                          <div className="min-w-0 flex-1">
                            <Skeleton className="h-2.5" style={{ width: `${44 + row * 12}%` }} />
                            <Skeleton className="mt-1.5 h-2 w-20" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    turn.steps.map((step, index) => <StepRow key={index} step={step} />)
                  )}
                </div>
              </section>
            ) : dto.step_count > 0 ? (
              <p className="text-faint mt-2 font-mono text-2xs">
                {t("agent.toolStepsSummary", { count: dto.step_count })}
              </p>
            ) : null}

            {/* 尚未定稿的思考增量：WS 逐段到达，打字机光标持续闪动 */}
            {deltas.reasoning ? (
              <div className="border-edge-1 bg-ink-950/60 mt-2 rounded-md border px-3 py-2">
                <span className="text-faint text-2xs font-semibold tracking-[0.13em] uppercase">
                  {t("agent.reasoningTrace")}
                </span>
                <p className="text-muted mt-1 text-xs leading-[1.6] whitespace-pre-wrap">
                  {deltas.reasoning}
                  <span aria-hidden="true" className="bg-amber animate-caret-blink ml-0.5 inline-block h-[12px] w-[6px] align-middle" />
                </p>
              </div>
            ) : null}

            {/* 回答 / 失败原因 */}
            {turn.answer || deltas.answer ? (
              <div className="border-amber/[0.18] bg-amber/[0.045] mt-2.5 rounded-[10px] border px-3.5 py-3">
                <div className="mb-1.5 flex items-center gap-[7px]">
                  <span className="text-amber text-2xs font-semibold tracking-[0.13em] uppercase">{t("agent.answer")}</span>
                  {turn.streaming || deltas.answer ? (
                    <span className="text-amber inline-flex items-center gap-1.5 text-2xs">
                      <Lamp tone="warn" live />
                      {t("agent.streaming")}
                    </span>
                  ) : null}
                  {isActive(turn) ? (
                    <button
                      type="button"
                      onClick={() => onStop(dto.id)}
                      disabled={stopping}
                      className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-bone-2 ml-auto inline-flex h-[22px] items-center gap-[5px] rounded-md border px-2 text-2xs font-medium transition-colors disabled:opacity-60"
                    >
                      <Square className="size-[10px]" aria-hidden="true" />
                      {t("agent.stopRun")}
                    </button>
                  ) : null}
                </div>
                <Markdown content={turn.answer || deltas.answer} />
                {turn.streaming || deltas.answer ? (
                  <span aria-hidden="true" className="bg-amber animate-caret-blink ml-0.5 inline-block h-[13px] w-[6px] align-middle" />
                ) : null}
              </div>
            ) : isActive(turn) ? (
              <p className="text-muted-2 mt-2 flex items-center gap-1.5 text-2xs">
                <Lamp tone="info" live className="size-[5px]" />
                {t("agent.thinking")}
                <button
                  type="button"
                  onClick={() => onStop(dto.id)}
                  disabled={stopping}
                  className="text-muted-2 hover:text-bone-2 ml-1 underline underline-offset-2 transition-colors disabled:opacity-60"
                >
                  {t("agent.stopRun")}
                </button>
              </p>
            ) : null}

            {turn.status === "failed" && dto.error ? (
              <p className="border-rose/[0.22] bg-rose/[0.06] text-rose-2 mt-2 rounded-md border px-3 py-2 text-sm leading-[1.62]">
                {dto.error}
              </p>
            ) : null}

            {/* 审批：只在这一轮真的挂起写工具时出现 */}
            {turn.approval ? (
              <ApprovalCard
                run={turn}
                onApprove={() => onApprove(dto.id)}
                onReject={() => onReject(dto.id)}
                deciding={deciding}
              />
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

/** 写工具确认卡：工具名 + 参数 + 说明 + 批准/拒绝。 */
function ApprovalCard({
  run,
  onApprove,
  onReject,
  deciding,
}: {
  run: AgentRun;
  onApprove: () => void;
  onReject: () => void;
  deciding: boolean;
}) {
  const { t } = useTranslation();
  const pending = run.approval;
  if (!pending) return null;

  return (
    <div className="border-amber/[0.34] bg-[radial-gradient(500px_200px_at_0%_0%,rgba(242,174,91,0.12),transparent_68%),rgba(21,35,42,0.7)] mt-3 overflow-hidden rounded-[12px] border shadow-[0_0_36px_rgba(242,174,91,0.08)]">
      <div className="border-amber/[0.16] flex items-center gap-[9px] border-b px-3 py-[11px]">
        <span
          aria-hidden="true"
          className="border-amber/[0.35] bg-amber/10 text-amber grid size-[27px] flex-none place-items-center rounded-full border"
        >
          <ShieldAlert className="size-[13px]" />
        </span>
        <div className="min-w-0">
          <strong className="text-bone block text-sm font-semibold">{t("agent.awaitingApproval")}</strong>
          <span className="text-muted-2 block text-2xs">{t("agent.writeToolPaused")}</span>
        </div>
        <StatusPill tone="warn" className="ml-auto h-[19px] px-[7px] text-2xs">
          {t("agent.blocked")}
        </StatusPill>
      </div>
      <div className="flex flex-col gap-[9px] px-3 py-[11px]">
        {pending.calls.map((call, index) => (
          <div key={`${call.tool}-${index}`} className="flex flex-col gap-[6px]">
            <span className="border-amber/[0.3] bg-ink-950/40 text-amber inline-flex h-6 w-fit items-center gap-[5px] rounded-md border px-2 font-mono text-2xs">
              <Terminal className="size-[11px]" aria-hidden="true" />
              {call.tool}
              {pending.calls.length > 1 ? ` · ${index + 1}/${pending.calls.length}` : ""}
            </span>
            {call.preview && (
              <div className="border-edge-1 bg-ink-950/60 rounded-md border px-2.5 py-2 font-mono text-2xs leading-[1.6]">
                <span className="text-faint block">{call.preview.title}</span>
                <pre className="text-bone-2 mt-1 max-h-[180px] overflow-auto whitespace-pre-wrap">
                  {call.preview.text}
                  {call.preview.truncated ? "…" : ""}
                </pre>
              </div>
            )}
            <div className="border-edge-1 bg-ink-950/60 rounded-md border px-2.5 py-2 font-mono text-2xs leading-[1.6] shadow-[inset_0_1px_6px_rgba(0,0,0,0.28)]">
              {call.args.map(([key, value]) => (
                <div key={key} className="grid grid-cols-[64px_minmax(0,1fr)] gap-2 py-px">
                  <span className="text-faint">{key}</span>
                  <span className="text-bone-2 overflow-wrap-anywhere">{value}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
        <div>
          <p className="text-muted text-xs leading-[1.55]">{pending.reason}</p>
          <p className="text-faint mt-[5px] text-2xs leading-[1.5]">{pending.note}</p>
        </div>
      </div>
      <div className="flex items-center gap-[7px] px-3 pb-3">
        <button
          type="button"
          onClick={onApprove}
          disabled={deciding}
          className="bg-amber border-amber hover:bg-amber-2 hover:border-amber-2 inline-flex h-[27px] items-center gap-[5px] rounded-md border px-2.5 text-xs font-semibold text-ink-950 transition-colors disabled:opacity-60"
        >
          <Check className="size-[13px]" aria-hidden="true" />
          {t("agent.approveWrite")}
        </button>
        <button
          type="button"
          onClick={onReject}
          disabled={deciding}
          className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-bone-2 inline-flex h-[27px] items-center gap-[5px] rounded-md border px-2.5 text-xs font-medium transition-colors disabled:opacity-60"
        >
          <X className="size-[13px]" aria-hidden="true" />
          {t("agent.reject")}
        </button>
        <span className="text-faint ml-auto text-2xs">{t("agent.noWriteWithoutDecision")}</span>
      </div>
    </div>
  );
}

/** 轨迹中的一步：图标 + 名称 + 结果摘要 + 参数 well 块。 */
function StepRow({ step }: { step: RunStep }) {
  const { t } = useTranslation();
  if (step.type === "tool") {
    const Icon = toolIcon(step.name);
    return (
      <div className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-2.5 py-[7px]">
        <span
          aria-hidden="true"
          className={cn(
            "border-edge-2 bg-ink-850 text-muted-2 relative z-[1] grid size-[27px] place-items-center rounded-full border",
            step.pending && "border-amber/30 bg-amber/10 text-amber",
          )}
        >
          <Icon className="size-3" />
        </span>
        <div className="min-w-0 pt-0.5">
          <div className="flex flex-wrap items-center gap-[7px]">
            <span className="text-bone-2 font-mono text-xs">{step.name}</span>
            {step.pending ? (
              <StatusPill tone="warn" lamp live className="h-[17px] px-1.5 text-2xs">
                {t("agent.pendingApprovalChip")}
              </StatusPill>
            ) : null}
            <span className="text-faint ml-auto font-mono text-2xs">{step.result}</span>
          </div>
          <div className="border-edge-1 bg-ink-950/60 mt-1.5 rounded-md border px-2.5 py-1.5 font-mono text-2xs leading-[1.6] shadow-[inset_0_1px_6px_rgba(0,0,0,0.28)]">
            {step.args.length ? (
              step.args.map(([key, value]) => (
                <div key={key} className="grid grid-cols-[64px_minmax(0,1fr)] gap-2 py-px">
                  <span className="text-faint">{key}</span>
                  <span className="text-bone-2 overflow-wrap-anywhere">{value || "—"}</span>
                </div>
              ))
            ) : (
              <span className="text-faint">{i18n.t("agent.noArgs")}</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (step.type === "reasoning") {
    return (
      <div className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-2.5 py-[7px]">
        <span
          aria-hidden="true"
          className="border-edge-2 bg-ink-850 text-muted-2 relative z-[1] grid size-[27px] place-items-center rounded-full border"
        >
          <Brain className="size-3" />
        </span>
        <div className="min-w-0 pt-0.5">
          <span className="text-faint text-2xs font-semibold tracking-[0.13em] uppercase">
            {t("agent.reasoningTrace")}
          </span>
          <p className="reasoning-reveal text-muted border-edge-1 bg-ink-850/40 mt-1.5 max-w-[min(74ch,580px)] rounded-md border px-3 py-2 text-xs leading-[1.6] whitespace-pre-wrap">
            {step.content}
          </p>
        </div>
      </div>
    );
  }

  if (step.type === "error") {
    return (
      <div className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-2.5 py-[7px]">
        <span
          aria-hidden="true"
          className="border-rose/30 bg-rose/10 text-rose relative z-[1] grid size-[27px] place-items-center rounded-full border"
        >
          <AlertTriangle className="size-3" />
        </span>
        <div className="min-w-0 pt-0.5">
          <span className="text-rose-2 font-mono text-xs">{t("agent.runFailedLabel")}</span>
          <p className="border-rose/[0.22] bg-rose/[0.06] text-rose-2 mt-1.5 max-w-[min(74ch,580px)] rounded-md border px-3 py-2.5 text-sm leading-[1.62]">
            {step.content}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-2.5 py-[7px]">
      <span
        aria-hidden="true"
        className="border-edge-2 bg-ink-850 text-muted-2 relative z-[1] grid size-[27px] place-items-center rounded-full border"
      >
        <Terminal className="size-3" />
      </span>
      <div className="min-w-0 pt-0.5">
        <p className="text-muted border-edge-1 bg-ink-850/40 mt-1.5 max-w-[min(74ch,580px)] rounded-md border px-3 py-2 text-xs leading-[1.55]">
          {step.content}
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 用量：dock 面板 + 明细弹窗                                           */
/* ------------------------------------------------------------------ */

/** 三段用量条（纯提示词 / 命中缓存 / 回答）；无用量时给一条灰底。 */
function UsageBar({ usage, height = "h-[5px]" }: { usage: SessionUsage; height?: string }) {
  const shares = usageShares(usage);
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  if (!usage.total) {
    return <div aria-hidden="true" className={cn("bg-bone/5 rounded-full", height)} />;
  }
  return (
    <div aria-hidden="true" className={cn("bg-bone/5 flex overflow-hidden rounded-full", height)}>
      <span className="bg-amber/60 h-full" style={{ width: pct(shares.promptOnly) }} />
      <span className="bg-sage/55 h-full" style={{ width: pct(shares.cached) }} />
      <span className="bg-sky/60 h-full" style={{ width: pct(shares.completion) }} />
    </div>
  );
}

/** 数值 + 标签的网格（面板与弹窗共用）。 */
function UsageStats({ usage, columns = 3 }: { usage: SessionUsage; columns?: 2 | 3 }) {
  const { t } = useTranslation();
  const items = [
    { label: t("agent.usagePrompt"), value: abbreviatedTokens(usage.prompt) },
    { label: t("agent.usageCached"), value: abbreviatedTokens(usage.cached) },
    { label: t("agent.usageCompletion"), value: abbreviatedTokens(usage.completion) },
  ];
  return (
    <dl className={cn("grid gap-2", columns === 2 ? "grid-cols-2" : "grid-cols-3")}>
      {items.map((item) => (
        <div key={item.label}>
          <dt className="text-faint text-2xs">{item.label}</dt>
          <dd className="text-bone-2 font-mono text-xs tabular-nums">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * dock 的用量面板：当前会话的合计。
 *
 * 只放结论（合计、命中率、轮数），明细留给弹窗——面板宽 336px，塞下逐轮表格
 * 会挤成没法读的窄条。
 */
function UsagePanel({
  conversation,
  onOpenDetail,
}: {
  conversation: Conversation | null;
  onOpenDetail: () => void;
}) {
  const { t } = useTranslation();
  if (!conversation) {
    return (
      <RailBlock>
        <p className="text-muted-2 text-xs leading-relaxed">{t("agent.usageEmptyHint")}</p>
      </RailBlock>
    );
  }
  const stats = conversation.usage;
  return (
    <>
      <RailBlock title={t("agent.usageSessionTotal")}>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-bone font-display text-2xl leading-none font-medium tabular-nums">
            {abbreviatedTokens(stats.total)}
          </span>
          <span className="text-faint font-mono text-2xs">tokens</span>
        </div>
        <div className="mt-2.5">
          <UsageBar usage={stats} />
        </div>
        <div className="mt-2.5">
          <UsageStats usage={stats} />
        </div>
        <button
          type="button"
          onClick={onOpenDetail}
          className="border-edge-2 bg-ink-750/55 hover:border-edge-3 hover:bg-ink-750 text-bone-2 mt-3 inline-flex h-[26px] w-full items-center justify-center gap-1.5 rounded-md border text-2xs font-medium transition-colors"
        >
          <BarChart3 className="size-[11px]" aria-hidden="true" />
          {t("agent.usageOpenDetail")}
        </button>
      </RailBlock>

      <RailBlock title={t("agent.usageEfficiency")}>
        <FactList
          items={[
            {
              key: t("agent.usageCacheHit"),
              value: `${Math.round(stats.cacheHitRate * 100)}%`,
            },
            { key: t("agent.usageTurns"), value: String(stats.turns) },
            { key: t("agent.usageElapsed"), value: `${stats.totalSeconds}s` },
            { key: t("agent.usageAvgTurn"), value: `${stats.averageSeconds}s` },
          ]}
        />
      </RailBlock>
    </>
  );
}

/** dock 的会话信息面板：这一轮对话的身份与状态。 */
function SessionPanel({
  conversation,
  repoName,
  activeCount,
  awaitingCount,
}: {
  conversation: Conversation | null;
  repoName: string;
  activeCount: number;
  awaitingCount: number;
}) {
  const { t } = useTranslation();
  return (
    <>
      <RailBlock title={t("agent.sessionInfo")}>
        {conversation ? (
          <FactList
            items={[
              { key: t("agent.sessionId"), value: <span className="font-mono">{conversation.id.slice(0, 8)}</span> },
              { key: t("agent.repository"), value: repoName },
              {
                key: t("agent.instanceDefault"),
                value: <span className="font-mono">{conversation.latest.model ?? "—"}</span>,
              },
              { key: t("agent.turnsLabel"), value: String(conversation.turns.length) },
              { key: t("agent.stepsLabel"), value: String(conversation.turns.reduce((sum, job) => sum + (job.step_count || 0), 0)) },
            ]}
          />
        ) : (
          <p className="text-muted-2 text-xs leading-relaxed">{t("agent.sessionEmptyHint")}</p>
        )}
      </RailBlock>

      <RailBlock title={t("agent.instanceQueue")}>
        <FactList
          items={[
            { key: t("agent.activeCount"), value: String(activeCount) },
            { key: t("agent.awaitingCount"), value: String(awaitingCount) },
          ]}
        />
      </RailBlock>
    </>
  );
}

/** 用量明细弹窗：会话合计 + 逐轮拆分表。 */
function UsageDialog({
  open,
  onOpenChange,
  conversation,
  model,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  conversation: Conversation | null;
  model: string | null;
}) {
  const { t } = useTranslation();
  if (!conversation) return null;
  const stats = conversation.usage;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-edge-2 bg-ink-900 max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="text-bone font-display text-xl font-medium">
            {t("agent.usageDialogTitle")}
          </DialogTitle>
          <DialogDescription className="text-muted-2 text-xs">
            {t("agent.usageDialogDesc", {
              session: conversation.id.slice(0, 8),
              model: model ?? t("agent.instanceDefault"),
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-baseline justify-between gap-3 border-edge-1 border-b pb-3">
          <div>
            <p className="text-faint text-2xs font-semibold tracking-[0.14em] uppercase">
              {t("agent.usageSessionTotal")}
            </p>
            <p className="text-bone font-display mt-1 text-3xl leading-none font-medium tabular-nums">
              {abbreviatedTokens(stats.total)}
              <span className="text-faint ml-1.5 font-mono text-2xs">tokens</span>
            </p>
          </div>
          <div className="text-right">
            <p className="text-faint text-2xs">{t("agent.usageCacheHit")}</p>
            <p className="text-bone-2 mt-1 font-mono text-sm tabular-nums">
              {Math.round(stats.cacheHitRate * 100)}%
            </p>
          </div>
        </div>

        <div>
          <UsageBar usage={stats} height="h-[7px]" />
          <div className="mt-3">
            <UsageStats usage={stats} />
          </div>
        </div>

        {/* 逐轮明细：这里才需要单轮数字，用于定位哪一轮特别贵 */}
        <div className="border-edge-1 border-t pt-3">
          <p className="text-muted-2 mb-2 text-2xs font-semibold tracking-[0.14em] uppercase">
            {t("agent.usagePerTurn")}
          </p>
          <div className="max-h-[220px] overflow-y-auto">
            <table className="w-full border-collapse text-2xs">
              <thead>
                <tr className="text-faint">
                  <th className="border-edge-1 border-b py-1.5 text-left font-medium">#</th>
                  <th className="border-edge-1 border-b py-1.5 text-right font-medium">
                    {t("agent.usagePrompt")}
                  </th>
                  <th className="border-edge-1 border-b py-1.5 text-right font-medium">
                    {t("agent.usageCached")}
                  </th>
                  <th className="border-edge-1 border-b py-1.5 text-right font-medium">
                    {t("agent.usageCompletion")}
                  </th>
                  <th className="border-edge-1 border-b py-1.5 text-right font-medium">
                    {t("agent.usageDuration")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {conversation.turns.map((job, index) => {
                  const meta = statusMeta(mapStatus(job.status), t("agent.running"));
                  return (
                    <tr key={job.id} className="text-bone-2">
                      <td className="border-edge-1 border-b py-1.5">
                        <span className="inline-flex items-center gap-1.5">
                          <Lamp tone={meta.tone} live={meta.live} className="size-[5px]" />
                          <span className="font-mono tabular-nums">{index + 1}</span>
                        </span>
                      </td>
                      <td className="border-edge-1 border-b py-1.5 text-right font-mono tabular-nums">
                        {abbreviatedTokens(job.prompt_tokens)}
                      </td>
                      <td className="border-edge-1 border-b py-1.5 text-right font-mono tabular-nums text-sage">
                        {abbreviatedTokens(job.cached_tokens)}
                      </td>
                      <td className="border-edge-1 border-b py-1.5 text-right font-mono tabular-nums">
                        {abbreviatedTokens(job.completion_tokens)}
                      </td>
                      <td className="border-edge-1 border-b py-1.5 text-right font-mono tabular-nums">
                        {formatDuration(job.started_at, job.finished_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
