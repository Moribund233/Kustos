import { Activity, Bug, Lock, RefreshCw, Search, XCircle } from "lucide-react";
import { Link, Navigate } from "react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import i18n from "@/lib/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { FactList, Lamp, SectionHead, StatusPill, ToneAvatar, type Tone } from "@/components/kit/kit";
import { SkeletonRows, SkeletonText } from "@/components/kit/skeletons";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CapabilitiesPanel } from "@/features/admin/components/capabilities-panel";
import { AgentConfigPanel } from "@/features/admin/components/agent-config-panel";
import { SearchConfigPanel } from "@/features/admin/components/search-config-panel";
import { CreateUserDialog, UserRowActions } from "@/features/admin/components/user-admin";
import { useLogStream } from "@/features/admin/use-log-stream";
import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import {
  AdminApiError,
  coerceConfigValue,
  fetchAuditPage,
  fetchConfigSections,
  fetchLogContent,
  fetchLogInfo,
  fetchRecentErrors,
  fetchStatus,
  fetchUsers,
  unwrap,
  type AuditPageView,
  type AuditQuery,
  type LogContentView,
  type LogInfoView,
  type RecentErrorView,
  type StatusView,
} from "@/features/admin/api";
import type {
  AdminKpi,
  AdminUser,
  AuditEntry,
  ComponentState,
  ConfigSection,
} from "@/features/admin/types";
import { useAuthStore } from "@/stores/auth-store";
import { useUiStore } from "@/stores/ui-store";
import { cn } from "@/lib/utils";
import type { components } from "@/api/schema";

type ComponentsResponse = components["schemas"]["ComponentsResponse"];
type ComponentInfo = components["schemas"]["ComponentInfo"];
type MonitoringResponse = components["schemas"]["MonitoringResponse"];

const TAG_TONE: Record<Tone, string> = {
  neutral: "border-edge-2 text-muted-2",
  good: "border-sage/25 bg-sage/10 text-sage-2",
  warn: "border-amber/30 bg-amber/10 text-amber-2",
  bad: "border-rose/30 bg-rose/10 text-rose-2",
  info: "border-sky/25 bg-sky/10 text-sky",
};

/** 日志级别选项（values 与后端 logs/content 的 level 参数一致）。 */
/** Radix Select 的 value 不允许空串：日志级别「全部」用哨兵顶上。 */
const LEVEL_ALL = "__all__";

/** 实时流里各级别的着色：ERROR/WARN 需要一眼跳出，INFO 保持安静。 */
const LOG_LEVEL_TONE: Record<string, string> = {
  ERROR: "text-rose",
  CRITICAL: "text-rose",
  WARNING: "text-amber-2",
  WARN: "text-amber-2",
  INFO: "text-sky",
  DEBUG: "text-faint",
};

const LOG_LEVELS = [
  { value: "", label: i18n.t("admin.levelAll") },
  { value: "debug", label: "debug" },
  { value: "info", label: "info" },
  { value: "warning", label: "warning" },
  { value: "error", label: "error" },
] as const;

/** 组件分组顺序（按职责）；后端 components 不带分组，按服务名就近归类。 */
const COMPONENT_GROUPS = [
  i18n.t("admin.groupCore"),
  i18n.t("admin.groupGateway"),
  i18n.t("admin.groupData"),
  i18n.t("admin.groupOptional"),
] as const;

function groupFor(service: string): string {
  if (service === "gateway") return i18n.t("admin.groupGateway");
  if (service === "postgres" || service === "redis") return i18n.t("admin.groupData");
  if (service === "prometheus" || service === "grafana") return i18n.t("admin.groupOptional");
  return i18n.t("admin.groupCore");
}

/** 秒 → 人读时长。 */
function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return i18n.t("admin.uptimeDH", { days, hours });
  if (hours > 0) return i18n.t("admin.uptimeHM", { hours, minutes });
  if (minutes > 0) return i18n.t("admin.uptimeM", { minutes });
  return i18n.t("admin.uptimeS", { seconds });
}

/** 后端 ComponentInfo → 页面视图状态。 */
function toComponentState(info: ComponentInfo): ComponentState {
  return {
    service: info.service,
    label: info.label ?? info.service,
    image: info.image ?? "—",
    running: info.running,
    health: info.health ?? null,
    state: info.status_text ?? info.state,
    uptime: info.uptime_seconds != null ? formatUptime(info.uptime_seconds) : null,
    restarts: info.restart_count ?? 0,
    exitCode: info.exit_code ?? null,
  };
}

/** 数值 → zh-CN 千分位（最多两位小数）；空/非法值显示 0。 */
function fmtNum(value: unknown): string {
  const num = typeof value === "number" ? value : Number(value ?? 0);
  return (Number.isFinite(num) ? num : 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

/** ISO 日期 → 本地日期；解析失败回显原文。 */
function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("zh-CN");
}

/** 微型描边徽标：表格与事实流内的状态标记。 */
function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-[17px] items-center whitespace-nowrap rounded-full border px-[7px] text-2xs", TAG_TONE[tone])}>
      {children}
    </span>
  );
}

/** 查询失败的行内提示：403 走页面级受限块，其余错误就地展示并可重试。 */
function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <p className="text-rose flex items-center gap-2 text-xs">
      {t("admin.loadFailedMsg", { error: error.message })}
      <Button variant="ghost" size="sm" type="button" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </p>
  );
}

/** 组件健康 → 状态灯色：未运行时按退出码区分「正常结束」与「异常」。 */
function lampFor(component: ComponentState): Tone {
  if (!component.running) return component.exitCode === 0 ? "neutral" : "bad";
  if (component.health === "unhealthy") return "bad";
  if (component.health === "starting") return "warn";
  return "good";
}

/** 组件状态文案：运行中按健康度区分，停止时展示退出码。 */
function stateOf(component: ComponentState): { tone: Tone; text: string } {
  if (!component.running) {
    return {
      tone: component.exitCode === 0 ? "neutral" : "bad",
      text:
        component.exitCode === null
          ? i18n.t("admin.stoppedState")
          : i18n.t("admin.exitedState", { code: component.exitCode }),
    };
  }
  if (component.health === "starting") return { tone: "warn", text: i18n.t("admin.healthStarting") };
  if (component.health === "unhealthy") return { tone: "bad", text: i18n.t("admin.healthUnhealthy") };
  return { tone: "good", text: i18n.t("admin.healthOk") };
}

/** 配置值来源徽标文案（与 i18n admin.source* 键同源）。 */
function sourceTagText(source: "env" | "db" | "default", t: (key: string) => string): { tone: Tone; text: string } {
  if (source === "env") return { tone: "info", text: t("admin.sourceEnv") };
  if (source === "db") return { tone: "warn", text: t("admin.sourceDb") };
  return { tone: "neutral", text: t("admin.sourceDefault") };
}

/** 审计状态码 → 徽标色：403/409 记为警告而非错误（被门禁拦下是预期行为）。 */
function statusTone(status: number): Tone {
  if (status < 400) return "good";
  if (status === 403 || status === 409) return "warn";
  return "bad";
}

/**
 * 管理控制台页。
 *
 * 实例运行时、访问控制、动态配置与审计的管理员专属面，数据全部来自
 * /api/app/* 与 /api/v1/users 真实端点；分区用 Tabs 组织，危险操作
 * （重启/关机/配置重置）走确认对话框后调用真实接口。
 */
/**
 * 管理控制台入口。
 *
 * 非全局管理员直接回退到值守页（不渲染任何管理界面）；真正的管理台
 * 组件只在确认 `is_admin` 后挂载，避免先请求一批注定 403 的管理端点。
 */
export function AdminPage() {
  const user = useAuthStore((state) => state.user);
  if (!user) return null;
  if (!user.is_admin) return <Navigate to="/" replace />;
  return <AdminConsole />;
}

function AdminConsole() {
  const { t } = useTranslation();
  const setCrumbs = useUiStore((state) => state.setCrumbs);
  const queryClient = useQueryClient();
  const [danger, setDanger] = useState<"restart" | "shutdown" | "reset" | null>(null);
  const [cfgSection, setCfgSection] = useState("");
  const [cfgDraft, setCfgDraft] = useState<Record<string, string>>({});
  const [logName, setLogName] = useState<string | null>(null);
  const [logLevel, setLogLevel] = useState("");
  const [logDate, setLogDate] = useState("");
  const [errorsDays, setErrorsDays] = useState("7");
  const [errorsLimit, setErrorsLimit] = useState("10");
  const [logTail, setLogTail] = useState(false);
  const logStreamRef = useRef<HTMLDivElement | null>(null);
  /**
   * 审计过滤条件。
   *
   * 与分页分开存：页码夹在过滤器里会让「改条件后仍停在第 3 页」这种状态
   * 变得自然，而改条件理应回到第一页。
   */
  const [auditFilter, setAuditFilter] = useState<AuditQuery>({
    days: 7,
    page: 1,
    limit: 20,
    source: "all",
  });

  useEffect(() => {
    setCrumbs([{ label: t("nav.adminConsole") }, { label: t("admin.title") }]);
  }, [setCrumbs, t]);

  /* ---------------------------------------------- 取数 */
  const statusQuery = useApiQuery<StatusView>({ queryKey: ["admin", "status"], queryFn: fetchStatus });
  const componentsQuery = useApiQuery<ComponentsResponse>({
    queryKey: ["admin", "components"],
    queryFn: async () => unwrap(await api.GET("/api/app/components")),
  });
  const monitoringQuery = useApiQuery<MonitoringResponse>({
    queryKey: ["admin", "monitoring"],
    queryFn: async () => unwrap(await api.GET("/api/app/monitoring")),
  });
  const usersQuery = useApiQuery<AdminUser[]>({ queryKey: ["admin", "users"], queryFn: fetchUsers });
  const configQuery = useApiQuery<ConfigSection[]>({
    queryKey: ["admin", "config"],
    queryFn: fetchConfigSections,
  });
  // 空数组按引用稳定，避免 pendingPatch 的 useMemo 每帧重算
  const sections = useMemo(() => configQuery.data ?? [], [configQuery.data]);
  const auditQuery = useApiQuery<AuditPageView>({
    queryKey: ["admin", "audit", auditFilter],
    queryFn: () => fetchAuditPage(auditFilter),
  });
  const errorsQuery = useApiQuery<RecentErrorView[]>({
    queryKey: ["admin", "errors", errorsDays, errorsLimit],
    queryFn: () =>
      fetchRecentErrors({ days: Number(errorsDays), limit: Number(errorsLimit) }),
  });
  const logInfoQuery = useApiQuery<LogInfoView>({ queryKey: ["admin", "logs"], queryFn: fetchLogInfo });
  const logFiles = logInfoQuery.data?.files ?? [];
  const logDates = logInfoQuery.data?.availableDates ?? [];
  const activeLogName = logName ?? logFiles[0]?.name ?? "app";
  const logContentQuery = useApiQuery<LogContentView>({
    queryKey: ["admin", "logs", "content", activeLogName, logLevel, logDate],
    queryFn: () =>
      fetchLogContent({
        logName: activeLogName,
        level: logLevel || null,
        date: logDate || null,
      }),
  });
  // 实时 tail：与历史视图互斥，开启时才建 WS 连接
  const { lines: logTailLines, status: logTailStatus, clear: clearLogLines } = useLogStream(
    logTail,
    // 「全部级别」传空数组 = 不加过滤（与历史视图的 level="" 同义）。
    // 硬编码 INFO/WARNING/ERROR 会把 DEBUG 挡在外面，两个视图的口径就不一致了。
    { levels: logLevel ? [logLevel.toUpperCase()] : [] },
  );

  /**
   * 实时日志的滚动策略。
   *
   * 首屏必须落在最新一条：历史帧是一次性 200 行灌进来的，此时 scrollTop
   * 还是 0、内容已超出容器，按「贴底才跟随」判定会停在最旧的日志上——
   * 实时视图一打开却看不到刚发生的事，等于没开。
   *
   * 因此「武装」状态下无条件跳底：开启实时、切换级别过滤器（会重拉历史）、
   * 清空后都重新武装。等内容真正撑满、跳底完成一次之后才转回贴底跟随，
   * 这样向上翻查旧日志时不会被拽回来。
   */
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    // 重新武装：这些变化都会把窗口重置到「刚开始看最新」的状态
    stickToBottomRef.current = true;
  }, [logTail, logLevel, activeLogName]);

  // useLayoutEffect 而非 useEffect：要在浏览器绘制前把 scrollTop 定好，
  // 否则会先闪一帧最旧的内容再跳到最新
  useLayoutEffect(() => {
    if (!logTail) return;
    const box = logStreamRef.current;
    if (!box) return;

    if (stickToBottomRef.current) {
      box.scrollTop = box.scrollHeight;
      // 内容尚未撑满时无处可滚，保持武装等下一帧继续跳
      if (box.scrollHeight > box.clientHeight) stickToBottomRef.current = false;
      return;
    }

    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }, [logTailLines, logTail]);

  /** 管理端点 403（非全局管理员，或来源不在网关白名单）→ 整页受限提示。 */
  const forbidden = [statusQuery, componentsQuery, monitoringQuery, usersQuery, configQuery, auditQuery, logInfoQuery].some(
    (query) => query.error instanceof AdminApiError && query.error.status === 403,
  );

  /* ---------------------------------------------- 派生视图 */
  const status = statusQuery.data ?? null;
  const requests = status?.requests;
  const processInfo = status?.process;
  const components = (componentsQuery.data?.components ?? []).map(toComponentState);
  const coreComponents = components.filter((component) => groupFor(component.service) !== i18n.t("admin.groupOptional"));
  const optionalComponents = components.filter((component) => groupFor(component.service) === i18n.t("admin.groupOptional"));
  const monitoring = monitoringQuery.data ?? null;
  const section = sections.find((item) => item.name === cfgSection) ?? sections[0] ?? null;

  const windowTotal = (requests?.success ?? 0) + (requests?.failed ?? 0);
  const errRate = windowTotal ? (((requests?.failed ?? 0) / windowTotal) * 100).toFixed(2) : "0.00";
  const kpis: AdminKpi[] = [
    {
      label: t("admin.rpmLabel"),
      value: fmtNum(requests?.requests_per_minute),
      meta: t("admin.windowMeta", { minutes: requests?.window_minutes ?? "—" }),
      tone: "good",
    },
    {
      label: t("admin.errorRateLabel"),
      value: errRate,
      unit: "%",
      meta: t("admin.failedCount", { count: fmtNum(requests?.failed) }),
      tone: requests?.failed ? "warn" : "good",
    },
    {
      label: t("admin.avgLatencyLabel"),
      value: fmtNum(requests?.avg_response_time_ms),
      unit: "ms",
      meta: t("admin.successCount", { count: fmtNum(requests?.success) }),
      tone: "good",
    },
    {
      label: t("admin.memoryLabel"),
      value: fmtNum(processInfo?.memory_mb),
      unit: "MB",
      meta: t("admin.threadsConn", {
        threads: processInfo?.threads ?? "—",
        conn: processInfo?.connections ?? "—",
      }),
      tone: "info",
    },
  ];

  const schema = status?.schema_state ?? null;
  const schemaText = schema?.applied
    ? schema.applied === schema.head
      ? t("admin.schemaConsistent", { applied: schema.applied })
      : `${schema.applied} / ${schema.head ?? "?"}`
    : "—";
  const facts: { key: string; value: ReactNode }[] = status
    ? [
        { key: t("admin.fieldVersion"), value: <span className="font-mono">kustos {status.version}</span> },
        { key: t("admin.fieldUptime"), value: <span className="font-mono">{status.uptime_formatted}</span> },
        { key: "PID", value: <span className="font-mono">{processInfo?.pid ?? "—"}</span> },
        { key: t("admin.fieldDebug"), value: status.debug_mode ? t("admin.toggledOn") : t("admin.toggledOff") },
        { key: "Schema", value: <span className="font-mono">{schemaText}</span> },
        {
          key: t("admin.fieldGitOps"),
          value: (
            <span className="font-mono">
              {status.git_operations.active_clones ?? 0} clone · {status.git_operations.active_pushes ?? 0} push
            </span>
          ),
        },
        { key: t("admin.fieldRequests"), value: <span className="font-mono">{fmtNum(requests?.total)}</span> },
      ]
    : [];

  /** 配置草稿 → 待提交补丁 `{节: {键: 原类型的值}}`（与当前值相同的草稿丢弃）。 */
  const pendingPatch = useMemo(() => {
    const patch: Record<string, Record<string, unknown>> = {};
    for (const [compound, input] of Object.entries(cfgDraft)) {
      const dot = compound.indexOf(".");
      const secName = compound.slice(0, dot);
      const key = compound.slice(dot + 1);
      const row = sections.find((item) => item.name === secName)?.keys.find((item) => item.key === key);
      if (!row || String(row.raw) === input) continue;
      (patch[secName] ??= {})[key] = coerceConfigValue(row.raw, input);
    }
    return patch;
  }, [cfgDraft, sections]);
  const pendingCount = Object.values(pendingPatch).reduce((total, keys) => total + Object.keys(keys).length, 0);

  /* ---------------------------------------------- 变更操作 */
  const restartApp = useApiMutation(
    async () => {
      const body = unwrap(await api.POST("/api/app/restart", {}));
      if (!body.success) throw new AdminApiError(400, body.message || t("admin.restartFailed"));
      return body;
    },
    {
      onSuccess: (body) => {
        toast.success(body.message || t("admin.restartSoon"));
        setDanger(null);
        void queryClient.invalidateQueries({ queryKey: ["admin", "status"] });
        void queryClient.invalidateQueries({ queryKey: ["admin", "components"] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const shutdownApp = useApiMutation(
    async () => {
      const body = unwrap(await api.POST("/api/app/shutdown", {}));
      if (!body.success) throw new AdminApiError(400, body.message || t("admin.shutdownFailed"));
      return body;
    },
    {
      onSuccess: (body) => {
        toast.success(body.message || t("admin.shutdownSoon"));
        setDanger(null);
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const saveConfig = useApiMutation(
    async () => {
      const body = unwrap(await api.POST("/api/app/config", { body: { config: pendingPatch } }));
      if (!body.success) throw new AdminApiError(400, body.errors?.map(String).join("；") || t("admin.saveFailedMsg"));
      return body;
    },
    {
      onSuccess: (body) => {
        const hints = (body.hints ?? []).map(String);
        toast.success(
          hints.length
            ? t("admin.configSavedHints", { hints: hints.join("; ") })
            : t("admin.configSavedPlain"),
        );
        setCfgDraft({});
        void queryClient.invalidateQueries({ queryKey: ["admin", "config"] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const validateConfig = useApiMutation(
    async () => {
      const payload: Record<string, unknown> = pendingCount
        ? pendingPatch
        : { [section?.name ?? "server"]: Object.fromEntries((section?.keys ?? []).map((row) => [row.key, row.raw])) };
      return unwrap(await api.POST("/api/app/config/validate", { body: payload }));
    },
    {
      onSuccess: (body) => {
        if (body.success) toast.success(t("admin.configValid"));
        else toast.error(
          t("admin.validationFailed", {
            errors: body.errors?.map(String).join("; ") || t("admin.unknownReasonText"),
          }),
        );
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const resetConfig = useApiMutation(
    async () => {
      const body = unwrap(await api.POST("/api/app/config/reset", {}));
      if (!body.success) throw new AdminApiError(400, body.errors?.map(String).join("；") || t("admin.resetFailedMsg"));
      return body;
    },
    {
      onSuccess: () => {
        toast.success(t("admin.configReset"));
        setCfgDraft({});
        setDanger(null);
        void queryClient.invalidateQueries({ queryKey: ["admin", "config"] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const toggleMonitoring = useApiMutation(
    async (enabled: boolean) => unwrap(await api.POST("/api/app/monitoring/enabled", { body: { enabled } })),
    {
      onSuccess: () => {
        toast.success(t("admin.monitoringUpdated"));
        void queryClient.invalidateQueries({ queryKey: ["admin", "monitoring"] });
        void queryClient.invalidateQueries({ queryKey: ["admin", "components"] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const grafanaSso = useApiMutation(async () => unwrap(await api.GET("/api/app/monitoring/grafana/sso")), {
    onSuccess: (body) => {
      // Cookie 已随 SSO 响应下发，直接跳转网关反代的 /grafana 入口
      if (body.ok) window.location.assign(body.entry);
    },
    onError: (error) => toast.error(t("admin.grafanaUnavailable", { error: error.message })),
  });

  /**
   * 调试模式开关（`POST /api/app/debug`，仅管理员）。
   *
   * 状态取自 `GET /api/app/status` 的 `debug_mode`——那是各进程实际生效的值，
   * 比本地乐观状态可靠（多进程下最多 5s 才收敛）。开关本身即时写库并让本
   * 进程 reload，其余进程靠 TTL 轮询追上，所以成功后要 refetch 而非直接改
   * 本地值。
   */
  const debugOn = status?.debug_mode === true;
  const toggleDebug = useApiMutation(
    async (enabled: boolean) => {
      const body = unwrap(await api.POST("/api/app/debug", { body: { enabled } }));
      // 后端用 200 + success=false 表达「写不进去」（如 env 钉死），
      // 只判断 HTTP 状态会把这种失败当成功弹出去
      if (!body.success) throw new AdminApiError(400, body.message || t("admin.debugToggleFailed"));
      return body;
    },
    {
      onSuccess: (body) => {
        toast.success(body.message || t("admin.debugToggled"));
        void queryClient.invalidateQueries({ queryKey: ["admin", "status"] });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  // 管理员但来源被网关拦截：给中性提示，不暴露门禁细节
  if (forbidden) {
    return (
      <div className="mx-auto flex w-full max-w-[1560px] flex-col items-center px-[34px] pt-[120px] pb-20">
        <div className="border-edge-2 bg-ink-900/60 flex max-w-[440px] flex-col items-center rounded-xl border px-8 py-10 text-center">
          <Lock className="text-faint size-7" aria-hidden="true" />
          <h1 className="font-display text-bone mt-3 text-2xl font-medium">
            {t("admin.unavailableTitle")}
          </h1>
          <p className="text-muted-2 mt-2 text-sm leading-relaxed">
            {t("admin.unavailableHint")}
          </p>
          <Link
            to="/"
            className="border-edge-2 text-muted hover:border-edge-3 hover:text-bone-2 mt-5 inline-flex h-8 items-center rounded-md border px-3 text-xs transition-colors"
          >
            {t("admin.backToWatch")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1560px] px-[34px] pt-[30px] pb-20">
      {/* 页头 */}
      <header className="mb-3.5 flex items-end justify-between gap-7">
        <div className="min-w-0">
          <p className="text-faint text-xs font-semibold tracking-[0.16em] uppercase">
            Instance · <span className="font-mono">kustos {status?.version ?? "…"}</span>
          </p>
          <h1 className="font-display text-bone mt-1.5 text-[clamp(1.9rem,2.6vw,2.6rem)] font-medium tracking-[-0.028em] leading-none">
            {t("admin.title")}
          </h1>
          <p className="text-muted mt-2.5 max-w-[78ch] text-base leading-relaxed">
            {t("admin.pageIntro")}
          </p>
        </div>
        <div className="flex flex-none items-center gap-2 pb-0.5">
          <StatusPill tone="info" lamp>
            <Lock className="size-3" aria-hidden="true" />
            global admin
          </StatusPill>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => {
              if (!monitoring?.grafana.running) {
                toast.info(t("admin.monitoringNotRunning"));
                return;
              }
              grafanaSso.mutate();
            }}
          >
            <Activity className="size-4" aria-hidden="true" />
            {t("admin.openGrafana")}
          </Button>
        </div>
      </header>

      <Tabs defaultValue="overview">
          <TabsList>
            <TabsTrigger value="overview" type="button">
              {t("admin.overview")}
            </TabsTrigger>
            <TabsTrigger value="runtime" type="button" className="gap-1.5">
              {t("admin.runtime")}
              {coreComponents.filter((component) => !component.running).length > 0 ? (
                <span className="bg-amber/10 text-amber-2 rounded-full px-1.5 font-mono text-2xs leading-4">
                  {coreComponents.filter((component) => !component.running).length}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="access" type="button" className="gap-1.5">
              {t("admin.access")}
              <span className="rounded-full bg-bone/[0.06] px-1.5 font-mono text-2xs leading-4 text-muted-2">
                {usersQuery.data?.length ?? 0}
              </span>
            </TabsTrigger>
            <TabsTrigger value="configuration" type="button">
              {t("admin.configuration")}
            </TabsTrigger>
            <TabsTrigger value="capabilities" type="button">
              {t("admin.capabilities")}
            </TabsTrigger>
            <TabsTrigger value="agent" type="button">
              {t("admin.agentTab")}
            </TabsTrigger>
            <TabsTrigger value="audit" type="button">
              {t("admin.audit")}
            </TabsTrigger>
          </TabsList>

          {/* ---------------------------------------------- 概览 */}
          <TabsContent value="overview">
            <dl aria-label={t("admin.instanceMetricsAria")} className="border-edge-2 border-y grid grid-cols-4">
              {statusQuery.error ? (
                <div className="col-span-4 py-4">
                  <LoadError error={statusQuery.error} onRetry={() => void statusQuery.refetch()} />
                </div>
              ) : statusQuery.isPending ? (
                [0, 1, 2, 3].map((index) => (
                  <div
                    key={index}
                    className={cn(
                      "min-w-0 py-4 pr-[22px]",
                      index < 3 ? "border-edge-1 border-r" : "pr-0",
                      index > 0 && "pl-[22px]",
                    )}
                  >
                    <Skeleton className="h-2 w-16" />
                    <Skeleton className="mt-3 h-7 w-14" />
                    <Skeleton className="mt-2.5 h-2 w-24" />
                  </div>
                ))
              ) : (
                kpis.map((kpi, index) => (
                  <div
                    key={kpi.label}
                    className={cn(
                      "min-w-0 py-4 pr-[22px]",
                      index < kpis.length - 1 ? "border-edge-1 border-r" : "pr-0",
                      index > 0 && "pl-[22px]",
                    )}
                  >
                    <dt className="text-muted-2 text-2xs font-semibold tracking-[0.14em] uppercase">{kpi.label}</dt>
                    <dd className="font-display text-bone mt-[7px] text-4xl font-medium tabular-nums tracking-[-0.03em] leading-none">
                      {kpi.value}
                      {kpi.unit ? (
                        <span className="text-muted-2 font-sans ml-1 text-xs font-medium tracking-normal">{kpi.unit}</span>
                      ) : null}
                    </dd>
                    <dd className="text-muted-2 mt-2 flex items-center gap-1.5 text-2xs leading-[1.35]">
                      <Lamp tone={kpi.tone} />
                      {kpi.meta}
                    </dd>
                  </div>
                ))
              )}
            </dl>

            <div className="mt-6 grid grid-cols-2 gap-3.5">
              <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4 shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
                <SectionHead title={t("admin.processSchema")} meta="GET /api/app/status" className="mb-3" />
                {statusQuery.error ? (
                  <LoadError error={statusQuery.error} onRetry={() => void statusQuery.refetch()} />
                ) : statusQuery.isPending ? (
                  <SkeletonRows rows={6} leading="none" meta={false} rowClassName="px-0 py-2" />
                ) : (
                  <FactList items={facts} />
                )}
              </section>

              <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4 shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
                <SectionHead
                  title={t("admin.componentsTitle")}
                  count={components.length}
                  meta={
                    componentsQuery.data && !componentsQuery.data.available
                      ? t("admin.orchestratorUnavailable")
                      : t("admin.runningCount", {
                          running: components.filter((c) => c.running).length,
                          total: components.length,
                        })
                  }
                  className="mb-3"
                />
                {componentsQuery.error ? (
                  <LoadError error={componentsQuery.error} onRetry={() => void componentsQuery.refetch()} />
                ) : componentsQuery.data && !componentsQuery.data.available ? (
                  <p className="text-muted-2 text-xs leading-relaxed">
                    {t("admin.dockerUnavailable", {
                      reason: componentsQuery.data.reason ?? t("admin.unknownReasonText"),
                    })}
                  </p>
                ) : componentsQuery.isPending ? (
                  <SkeletonRows rows={3} leading="dot" meta={false} rowClassName="px-0 py-2" />
                ) : (
                  <div>
                    {COMPONENT_GROUPS.map((group) => {
                      const items = components.filter((component) => groupFor(component.service) === group);
                      if (!items.length) return null;
                      const down = items.filter((component) => !component.running && component.exitCode !== 0);
                      const optionalStopped = group === i18n.t("admin.groupOptional") && items.every((component) => !component.running);
                      return (
                        <div key={group} className="border-edge-1 flex items-center gap-2.5 border-b py-[7px] last:border-b-0">
                          <span className="text-muted-2 w-[68px] shrink-0 text-xs">{group}</span>
                          <span className="flex gap-1">
                            {items.map((component) => (
                              <Lamp key={component.service} tone={lampFor(component)} />
                            ))}
                          </span>
                          <span
                            className={cn(
                              "ml-auto font-mono text-2xs",
                              down.length ? "text-amber-2" : optionalStopped ? "text-faint" : "text-sage",
                            )}
                          >
                            {optionalStopped
                              ? t("admin.optionalStoppedText")
                              : down.length
                                ? t("admin.downCount", { count: down.length })
                                : t("admin.itemsRunning", { count: items.length })}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
                {monitoring ? (
                  <p className="text-muted-2 mt-3 flex items-center gap-1.5 text-xs leading-relaxed">
                    <Lamp tone={monitoring.grafana.running ? "good" : "warn"} />
                    {monitoring.grafana.running
                      ? t("admin.monitoringRunningMsg")
                      : t("admin.monitoringStoppedMsg")}
                  </p>
                ) : null}
              </section>
            </div>
          </TabsContent>

          {/* ---------------------------------------------- 运行时 */}
          <TabsContent value="runtime">
            <div className="border-edge-2 bg-ink-900/55 mb-3.5 flex flex-wrap items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs text-muted-2">
              <span className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">{t("admin.coreLabel")}</span>
              <strong className="text-bone font-mono text-xs font-medium">
                {coreComponents.filter((component) => component.running).length}/{coreComponents.length}
              </strong>
              <span aria-hidden="true" className="bg-edge-2 h-3.5 w-px" />
              <span className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">{t("admin.optionalLabel")}</span>
              <strong className="text-bone font-mono text-xs font-medium">
                {optionalComponents.filter((component) => component.running).length}/{optionalComponents.length}
              </strong>
              <span className="text-muted-2 ml-auto font-mono text-2xs">
                docker · project {componentsQuery.data?.project ?? "—"}
              </span>
              <Button variant="ghost" size="sm" type="button" onClick={() => void componentsQuery.refetch()}>
                <RefreshCw className="size-4" aria-hidden="true" />
                {t("admin.refresh")}
              </Button>
            </div>

            <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <div className="border-edge-1 flex items-center gap-3 border-b px-4 py-3">
                <h3 className="text-bone text-sm font-semibold">{t("admin.components")}</h3>
                <span className="text-faint text-2xs">{t("admin.groupedByDuty")}</span>
              </div>
              {componentsQuery.error ? (
                <div className="px-4 py-3">
                  <LoadError error={componentsQuery.error} onRetry={() => void componentsQuery.refetch()} />
                </div>
              ) : componentsQuery.isPending ? (
                <div className="px-4 py-2">
                  <SkeletonRows rows={6} leading="dot" rowClassName="px-0 py-2.5" />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] border-collapse text-sm">
                    <thead>
                      <tr className="border-edge-2 border-b">
                        <th className="w-6" />
                        <Th>{t("admin.colService")}</Th>
                        <Th>{t("admin.colImage")}</Th>
                        <Th>{t("admin.colStatus")}</Th>
                        <Th>{t("admin.colUptimeCol")}</Th>
                        <Th className="text-right">{t("admin.colRestarts")}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {COMPONENT_GROUPS.map((group) => (
                        <ComponentRows
                          key={group}
                          group={group}
                          items={components.filter((component) => groupFor(component.service) === group)}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-muted-2 border-edge-1 border-t px-4 py-2.5 text-xs leading-relaxed">
                {t("admin.initHint")}
              </p>
            </section>

            {/* 监控栈（Prometheus / Grafana） */}
            <section className="border-edge-1 bg-ink-850/40 mt-3.5 rounded-[10px] border p-4 shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <SectionHead
                title={t("admin.monitoringTitle")}
                meta={monitoring?.available === false ? t("admin.orchestratorUnavailable") : "GET /api/app/monitoring"}
                className="mb-3"
              />
              {monitoringQuery.error ? (
                <LoadError error={monitoringQuery.error} onRetry={() => void monitoringQuery.refetch()} />
              ) : monitoring ? (
                <div className="flex flex-wrap items-center gap-4 text-xs text-muted">
                  {(["grafana", "prometheus"] as const).map((name) => {
                    const service = monitoring[name];
                    return (
                      <span key={name} className="inline-flex items-center gap-2">
                        <Lamp tone={service.ready ? "good" : service.running ? "warn" : "neutral"} />
                        <span className="text-bone-2 font-mono text-xs">{name}</span>
                        <span className="text-muted-2">
                          {service.ready
                            ? t("admin.readyState")
                            : service.running
                              ? t("admin.runningNotReady")
                              : service.configured
                                ? t("admin.configuredStopped")
                                : t("admin.notDeployed")}
                        </span>
                      </span>
                    );
                  })}
                  <span className="ml-auto flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={toggleMonitoring.isPending}
                      onClick={() => toggleMonitoring.mutate(!(monitoring.grafana.running || monitoring.prometheus.running))}
                    >
                      {monitoring.grafana.running || monitoring.prometheus.running
                      ? t("admin.stopMonitoring")
                      : t("admin.startMonitoring")}
                    </Button>
                  </span>
                  <p className="text-muted-2 w-full text-xs leading-relaxed">
                    {t("admin.monitoringToggleHint")}
                  </p>
                </div>
              ) : (
                <SkeletonRows rows={3} leading="dot" meta={false} rowClassName="px-0 py-2.5" />
              )}
            </section>

            {/* 调试模式开关：/api/v1/debug/* 的前置条件 */}
            <section className="border-edge-1 bg-ink-850/40 mt-3.5 rounded-[10px] border p-4 shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <SectionHead title={t("admin.debugModeTitle")} meta="POST /api/app/debug" className="mb-1" />
              <DangerRow
                title={debugOn ? t("admin.debugOnTitle") : t("admin.debugOffTitle")}
                desc={t("admin.debugDesc")}
                action={
                  <Button
                    variant={debugOn ? "outline" : "default"}
                    size="sm"
                    type="button"
                    disabled={toggleDebug.isPending}
                    onClick={() => toggleDebug.mutate(!debugOn)}
                  >
                    <Bug className="size-4" aria-hidden="true" />
                    {debugOn ? t("admin.debugDisable") : t("admin.debugEnable")}
                  </Button>
                }
              />
              <p className="text-muted-2 mt-3 text-xs leading-relaxed">
                {t("admin.debugRiskHint")}
              </p>
            </section>

            {/* 危险操作区 */}
            <section className="border-edge-1 bg-ink-850/40 mt-3.5 rounded-[10px] border p-4 shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <SectionHead title={t("admin.instanceControl")} meta={t("admin.dangerMeta")} className="mb-1" />
              <DangerRow
                title={t("admin.restartTitle")}
                desc={t("admin.restartDesc")}
                action={
                  <Button variant="outline" size="sm" type="button" onClick={() => setDanger("restart")}>
                    <RefreshCw className="size-4" aria-hidden="true" />
                    {t("admin.restart")}
                  </Button>
                }
              />
              <DangerRow
                title={t("admin.shutdownTitle")}
                desc={t("admin.shutdownDescText")}
                action={
                  <Button variant="danger" size="sm" type="button" onClick={() => setDanger("shutdown")}>
                    <XCircle className="size-4" aria-hidden="true" />
                    {t("admin.shutdown")}
                  </Button>
                }
              />
              <p className="text-muted-2 mt-3 text-xs leading-relaxed">
                {t("admin.adminOnlyHint")}
              </p>
            </section>
          </TabsContent>

          {/* ---------------------------------------------- 访问控制 */}
          <TabsContent value="access">
            <p className="border-edge-2 bg-ink-900/55 text-muted-2 mb-3.5 rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed">
              {t("admin.accessHint")}
            </p>

            <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <div className="border-edge-1 flex items-center gap-3 border-b px-4 py-3">
                <h3 className="text-bone text-sm font-semibold">{t("admin.users")}</h3>
                <span className="text-faint text-2xs">
                  {t("admin.accountsMeta", { count: usersQuery.data?.length ?? 0 })}
                </span>
                <span className="ml-auto">
                  <CreateUserDialog />
                </span>
              </div>
              {usersQuery.error ? (
                <div className="px-4 py-3">
                  <LoadError error={usersQuery.error} onRetry={() => void usersQuery.refetch()} />
                </div>
              ) : usersQuery.isPending ? (
                <div className="px-4 py-2">
                  <SkeletonRows rows={5} leading="avatar" rowClassName="px-0 py-2.5" />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-sm">
                    <thead>
                      <tr className="border-edge-2 border-b">
                        <Th>{t("admin.colAccount")}</Th>
                        <Th>{t("admin.colGlobalRole")}</Th>
                        <Th>{t("admin.colUserStatus")}</Th>
                        <Th className="text-right">{t("admin.colRegistered")}</Th>
                        <Th className="text-right">{t("admin.colOps")}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {(usersQuery.data ?? []).map((user) => (
                        <tr key={user.id} className={cn("border-edge-1 border-b last:border-b-0", !user.isActive && "opacity-70")}>
                          <td className="py-2.5 pr-3">
                            <span className="flex items-center gap-2.5">
                              <ToneAvatar initials={user.initials} tone={user.avatarTone} size="sm" />
                              <span className="flex min-w-0 flex-col">
                                <span className="text-bone-2 text-sm leading-tight">{user.name}</span>
                                <span className="text-faint truncate font-mono text-2xs">{user.email}</span>
                              </span>
                            </span>
                          </td>
                          <td>
                            {user.isAdmin ? <Tag tone="warn">{t("admin.roleAdmin")}</Tag> : <Tag tone="neutral">{t("admin.roleMember")}</Tag>}
                          </td>
                          <td>
                            <span className={cn("inline-flex items-center gap-1.5 text-xs", user.isActive ? "text-sage" : "text-muted-2")}>
                              <Lamp tone={user.isActive ? "good" : "neutral"} />
                              {user.isActive ? t("admin.activeStatus") : t("admin.disabledStatus")}
                            </span>
                          </td>
                          <td className="text-muted text-right font-mono text-xs">{formatDate(user.createdAt)}</td>
                          <td className="text-right">
                            <UserRowActions
                              user={{
                                id: user.id,
                                name: user.name,
                                email: user.email,
                                isAdmin: user.isAdmin,
                                isActive: user.isActive,
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-muted-2 border-edge-1 border-t px-4 py-2.5 text-xs leading-relaxed">
                {t("admin.roleNote")}
              </p>
            </section>
          </TabsContent>

          {/* ---------------------------------------------- 配置 */}
          <TabsContent value="configuration">
            {configQuery.error ? (
              <LoadError error={configQuery.error} onRetry={() => void configQuery.refetch()} />
            ) : !section ? (
              <div className="grid grid-cols-[192px_minmax(0,1fr)] items-start gap-3.5">
                <div className="border-edge-2 bg-ink-900/60 rounded-[10px] border p-3">
                  <SkeletonText lines={7} />
                </div>
                <div className="border-edge-2 bg-ink-900/60 rounded-[10px] border p-4">
                  <SkeletonText lines={8} />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-[192px_minmax(0,1fr)] items-start gap-3.5">
                <nav
                  aria-label={t("admin.configSectionAria")}
                  className="border-edge-2 bg-ink-900/60 flex max-h-[560px] flex-col gap-px overflow-y-auto rounded-[10px] border p-1.5"
                >
                  {sections.map((item) => (
                    <button
                      key={item.name}
                      type="button"
                      onClick={() => setCfgSection(item.name)}
                      className={cn(
                        "flex h-[30px] items-center gap-1.5 rounded-md px-2 text-left transition-colors",
                        item.name === section.name
                          ? "bg-amber/10 text-bone shadow-[inset_2px_0_0_rgba(242,174,91,0.9)]"
                          : "text-muted hover:bg-ink-750/50 hover:text-bone-2",
                      )}
                    >
                      <span className="truncate font-mono text-xs">{item.name}</span>
                      {item.writable ? null : (
                        <Lock className="ml-auto size-2.5 text-faint" aria-label={t("admin.protectedKey")} />
                      )}
                      {item.hot ? (
                        <span className="bg-sage/10 text-sage ml-auto rounded px-1 text-2xs leading-[14px] tracking-[0.04em]">
                          hot
                        </span>
                      ) : null}
                    </button>
                  ))}
                </nav>

                <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
                  <div className="border-edge-1 flex items-center gap-3 border-b px-4 py-3">
                    <h3 className="text-bone font-mono text-sm font-semibold">{section.name}</h3>
                    <span className="text-faint text-2xs">
                      {t("admin.keysWritable", {
                        count: section.keys.length,
                        mode: section.writable ? t("admin.writableMode") : t("admin.protectedMode"),
                      })}
                      {section.hot ? t("admin.hotReloadSuffix") : ""}
                    </span>
                  </div>

                  {/* 优先级说明：env 钉死的键永远不可在此编辑 */}
                  <div className="border-edge-1 flex flex-wrap items-center gap-[7px] border-b px-4 py-2.5 text-2xs text-muted-2">
                    <Tag tone="info">{t("admin.sourceEnv")}</Tag>
                    <span className="text-faint">›</span>
                    <Tag tone="warn">{t("admin.sourceDb")}</Tag>
                    <span className="text-faint">›</span>
                    <Tag tone="neutral">{t("admin.sourceDefault")}</Tag>
                    <span className="text-faint ml-auto">{t("admin.effectiveHint")}</span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] border-collapse">
                      <thead>
                        <tr className="border-edge-2 border-b">
                          <Th className="w-[36%]">{t("admin.colKey")}</Th>
                          <Th>{t("admin.colValueNow")}</Th>
                          <Th>{t("admin.colSource")}</Th>
                          <Th>{t("admin.colEffect")}</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {section.keys.map((row) => {
                          // env 与受保护键不提供编辑入口——给出输入框就是在谎称值的归属
                          const pinned = row.locked || row.source === "env";
                          const source = sourceTagText(row.source, t);
                          const draftKey = `${section.name}.${row.key}`;
                          return (
                            <tr key={row.key} className="border-edge-1 border-b last:border-b-0">
                              <td className="py-[7px] pr-3 text-bone-2 font-mono text-xs">
                                {row.key}
                                {pinned ? (
                                  <Lock
                                    className="ml-1.5 inline size-2.5 text-faint align-middle"
                                    aria-label={row.source === "env" ? t("admin.pinnedByEnv") : t("admin.protectedKey")}
                                  />
                                ) : null}
                              </td>
                              <td className="py-[7px] pr-3">
                                {pinned ? (
                                  <span className="font-mono text-xs text-muted">{row.value}</span>
                                ) : (
                                  <Input
                                    value={cfgDraft[draftKey] ?? row.value}
                                    onChange={(event) => setCfgDraft((prev) => ({ ...prev, [draftKey]: event.target.value }))}
                                    className="h-6 w-full min-w-[160px] px-1.5 font-mono text-xs"
                                    aria-label={t("admin.valueOfKey", { key: row.key })}
                                  />
                                )}
                              </td>
                              <td className="py-[7px] pr-3">
                                <Tag tone={source.tone}>{source.text}</Tag>
                              </td>
                              <td className="py-[7px] pr-3">
                                {row.effect === "hot" ? (
                                  <Tag tone="good">{t("admin.hotReload")}</Tag>
                                ) : (
                                  <Tag tone="warn">{t("admin.needRestart")}</Tag>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="border-edge-2 bg-ink-850/80 flex flex-wrap items-center gap-2.5 border-t px-4 py-2.5">
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-2">
                      <Lamp tone={pendingCount ? "warn" : "good"} />
                      {pendingCount
                        ? t("admin.pendingChanges", { count: pendingCount })
                        : t("admin.noPendingChanges")}
                    </span>
                    <span className="text-muted-2 ml-auto text-2xs">{t("admin.secretsHidden")}</span>
                    <Button variant="ghost" size="sm" type="button" onClick={() => validateConfig.mutate()}>
                      {t("admin.validate")}
                    </Button>
                    <Button variant="ghost" size="sm" type="button" onClick={() => setDanger("reset")}>
                      {t("admin.resetDefaults")}
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      disabled={!pendingCount || saveConfig.isPending}
                      onClick={() => saveConfig.mutate()}
                    >
                      {t("admin.saveApply")}
                    </Button>
                  </div>
                </section>
              </div>
            )}
          </TabsContent>

          {/* ---------------------------------------------- 审计日志 */}
          <TabsContent value="capabilities">
            <CapabilitiesPanel />
          </TabsContent>

          {/* ---------------------------------------------- Agent 配置 */}
          <TabsContent value="agent">
            <div className="flex flex-col gap-3.5">
              <AgentConfigPanel />
              <SearchConfigPanel />
            </div>
          </TabsContent>

          <TabsContent value="audit">
            {/* 失败请求（/api/v1/errors/recent）：只收 5xx，4xx 不进来 */}
            <section className="border-edge-1 bg-ink-850/40 mb-3.5 rounded-[10px] border shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <div className="border-edge-1 flex flex-wrap items-center gap-3 border-b px-4 py-3">
                <h3 className="text-bone text-sm font-semibold">{t("admin.errorsTitle")}</h3>
                <span className="text-faint text-2xs">
                  {t("admin.errorsMeta", {
                    count: errorsQuery.data?.length ?? 0,
                    days: errorsDays,
                  })}
                </span>
                <Tag tone="bad">5xx</Tag>
                <div className="ml-auto flex items-center gap-2">
                  <Select value={errorsDays} onValueChange={setErrorsDays}>
                    <SelectTrigger
                      size="sm"
                      aria-label={t("admin.errorsWindow")}
                      className="border-edge-2 bg-ink-900/60 text-bone-2 h-6 w-auto gap-1 border px-1.5 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">{t("admin.errorsDays1")}</SelectItem>
                      <SelectItem value="7">{t("admin.errorsDays7")}</SelectItem>
                      <SelectItem value="30">{t("admin.errorsDays30")}</SelectItem>
                      <SelectItem value="90">{t("admin.errorsDays90")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={errorsLimit} onValueChange={setErrorsLimit}>
                    <SelectTrigger
                      size="sm"
                      aria-label={t("admin.errorsLimit")}
                      className="border-edge-2 bg-ink-900/60 text-bone-2 h-6 w-auto gap-1 border px-1.5 font-mono text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {["10", "20", "50", "100"].map((value) => (
                        <SelectItem key={value} value={value} className="font-mono text-xs">
                          {value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    onClick={() => void errorsQuery.refetch()}
                  >
                    <RefreshCw className="size-4" aria-hidden="true" />
                    {t("admin.refresh")}
                  </Button>
                </div>
              </div>
              {errorsQuery.error ? (
                <div className="px-4 py-3">
                  <LoadError error={errorsQuery.error} onRetry={() => void errorsQuery.refetch()} />
                </div>
              ) : errorsQuery.isPending ? (
                <div className="px-4 py-1">
                  <SkeletonRows rows={3} leading="dot" meta={false} rowClassName="px-0 py-2.5" />
                </div>
              ) : (errorsQuery.data?.length ?? 0) === 0 ? (
                <p className="text-muted-2 px-4 py-3 text-xs">{t("admin.noRecentErrors")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[620px] border-collapse text-sm">
                    <thead>
                      <tr className="border-edge-2 border-b">
                        <Th className="w-[86px]">{t("admin.colErrorTime")}</Th>
                        <Th className="w-[60px]">{t("admin.colErrorCode")}</Th>
                        <Th className="w-[38%]">{t("admin.colErrorPath")}</Th>
                        <Th>{t("admin.colErrorMessage")}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {(errorsQuery.data ?? []).map((item) => (
                        <tr key={item.id} className="border-edge-1 border-b last:border-b-0">
                          <td className="text-muted-2 py-2 pr-3 font-mono text-2xs whitespace-nowrap">{item.at}</td>
                          <td className="py-2 pr-3">
                            <Tag tone={statusTone(item.code)}>{item.code}</Tag>
                          </td>
                          {/* 路径是 UUID 形式的 URL，用 break-all 让它在列内折行而不是被裁掉 */}
                          <td className="text-muted-2 py-2 pr-3 font-mono text-2xs break-all">{item.path}</td>
                          <td className="text-bone-2 py-2 pr-3 text-xs leading-relaxed">
                            <span className="line-clamp-2 block break-words" title={item.detail}>
                              {item.message}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-muted-2 border-edge-1 border-t px-4 py-2.5 text-xs leading-relaxed">
                {t("admin.errorsHint")}
              </p>
            </section>
            <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <div className="border-edge-1 flex flex-wrap items-center gap-3 border-b px-4 py-3">
                <h3 className="text-bone text-sm font-semibold">{t("admin.audit")}</h3>
                <span className="text-faint text-2xs">
                  {t("admin.auditMeta", { count: auditQuery.data?.total ?? 0 })}
                </span>
                <Tag tone="warn">{t("admin.adminOnlyTag")}</Tag>
                {auditQuery.data?.truncated ? (
                  <span className="text-amber-2 text-2xs">{t("admin.auditCapped")}</span>
                ) : null}
                {auditQuery.isFetching ? (
                  <span className="text-faint ml-auto text-2xs">{t("admin.auditQuerying")}</span>
                ) : null}
              </div>

              {/* 审计过滤：后端支持 11 个维度，按 src 分区呈现 */}
              <div className="border-edge-1 flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
                <Select
                  value={auditFilter.source}
                  onValueChange={(value) =>
                    // 换源清空另一族的过滤项：activity 不认识 method/status
                    setAuditFilter((prev) => ({
                      ...prev,
                      source: value as AuditQuery["source"],
                      page: 1,
                      method: undefined,
                      statusCode: null,
                      level: undefined,
                      sensitive: undefined,
                      action: undefined,
                      entityType: undefined,
                    }))
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t("admin.auditSourceAria")}
                    className="border-edge-2 bg-ink-900/60 text-bone-2 h-7 w-auto gap-1 border px-2 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("admin.auditSourceAll")}</SelectItem>
                    <SelectItem value="http">{t("admin.auditSourceHttp")}</SelectItem>
                    <SelectItem value="activity">{t("admin.auditSourceActivity")}</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={String(auditFilter.days)}
                  onValueChange={(value) =>
                    setAuditFilter((prev) => ({ ...prev, days: Number(value), page: 1 }))
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t("admin.auditWindowAria")}
                    className="border-edge-2 bg-ink-900/60 text-bone-2 h-7 w-auto gap-1 border px-2 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["1", "7", "30", "90"].map((value) => (
                      <SelectItem key={value} value={value}>
                        {t("admin.auditDays", { count: value })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {auditFilter.source !== "activity" ? (
                  <>
                    <Select
                      value={auditFilter.method || LEVEL_ALL}
                      onValueChange={(value) =>
                        setAuditFilter((prev) => ({
                          ...prev,
                          method: value === LEVEL_ALL ? undefined : value,
                          page: 1,
                        }))
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={t("admin.auditMethodAria")}
                        className="border-edge-2 bg-ink-900/60 text-bone-2 h-7 w-auto gap-1 border px-2 font-mono text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={LEVEL_ALL}>{t("admin.auditAny")}</SelectItem>
                        {["GET", "POST", "PUT", "PATCH", "DELETE"].map((item) => (
                          <SelectItem key={item} value={item} className="font-mono text-xs">
                            {item}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Select
                      value={auditFilter.level || LEVEL_ALL}
                      onValueChange={(value) =>
                        setAuditFilter((prev) => ({
                          ...prev,
                          level: value === LEVEL_ALL ? undefined : value,
                          page: 1,
                        }))
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={t("admin.auditLevelAria")}
                        className="border-edge-2 bg-ink-900/60 text-bone-2 h-7 w-auto gap-1 border px-2 text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={LEVEL_ALL}>{t("admin.auditAny")}</SelectItem>
                        {["INFO", "WARNING", "ERROR"].map((item) => (
                          <SelectItem key={item} value={item}>
                            {item}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <label className="text-muted-2 flex cursor-pointer items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={auditFilter.sensitive === true}
                        onChange={(event) =>
                          setAuditFilter((prev) => ({
                            ...prev,
                            sensitive: event.target.checked ? true : undefined,
                            page: 1,
                          }))
                        }
                        className="accent-amber size-3"
                      />
                      {t("admin.auditSensitiveOnly")}
                    </label>
                  </>
                ) : (
                  <Select
                    value={auditFilter.entityType || LEVEL_ALL}
                    onValueChange={(value) =>
                      setAuditFilter((prev) => ({
                        ...prev,
                        entityType: value === LEVEL_ALL ? undefined : value,
                        page: 1,
                      }))
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={t("admin.auditEntityAria")}
                      className="border-edge-2 bg-ink-900/60 text-bone-2 h-7 w-auto gap-1 border px-2 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={LEVEL_ALL}>{t("admin.auditAny")}</SelectItem>
                      {["pull_request", "issue", "repository", "comment"].map((item) => (
                        <SelectItem key={item} value={item}>
                          {item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                <label className="border-edge-2 bg-ink-900/60 flex h-7 min-w-[180px] flex-1 items-center gap-1.5 rounded-md border px-2">
                  <Search className="text-faint size-3" aria-hidden="true" />
                  <input
                    value={auditFilter.q ?? ""}
                    onChange={(event) =>
                      setAuditFilter((prev) => ({ ...prev, q: event.target.value, page: 1 }))
                    }
                    placeholder={t("admin.auditSearchPlaceholder")}
                    aria-label={t("admin.auditSearchAria")}
                    className="text-bone-2 placeholder:text-faint min-w-0 flex-1 bg-transparent text-xs outline-none"
                  />
                </label>

                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() =>
                    setAuditFilter({ days: 7, page: 1, limit: 20, source: "all" })
                  }
                >
                  {t("admin.auditReset")}
                </Button>
              </div>

              {auditQuery.error ? (
                <div className="px-4 py-3">
                  <LoadError error={auditQuery.error} onRetry={() => void auditQuery.refetch()} />
                </div>
              ) : auditQuery.isPending ? (
                <div className="px-4 py-1">
                  <SkeletonRows rows={5} leading="dot" meta={false} rowClassName="px-0 py-2.5" />
                </div>
              ) : auditQuery.data.items.length === 0 ? (
                <p className="text-muted-2 px-4 py-3 text-xs">{t("admin.noAuditEntries")}</p>
              ) : (
                <ol className="px-4 py-1">
                  {auditQuery.data.items.map((entry) => (
                    <AuditRow key={entry.id} entry={entry} />
                  ))}
                </ol>
              )}
              <div className="border-edge-1 flex items-center gap-2 border-t px-4 py-2.5">
                <span className="text-muted-2 text-xs">
                  {t("admin.pageOf", {
                    page: auditQuery.data?.page ?? 1,
                    pages: Math.max(auditQuery.data?.pages ?? 1, 1),
                  })}
                </span>
                <div className="ml-auto flex gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={!auditQuery.data?.hasPrev || auditQuery.isFetching}
                    onClick={() =>
                      setAuditFilter((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }))
                    }
                  >
                    {t("admin.prevPageLabel")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={!auditQuery.data?.hasNext || auditQuery.isFetching}
                    onClick={() => setAuditFilter((prev) => ({ ...prev, page: prev.page + 1 }))}
                  >
                    {t("admin.nextPageLabel")}
                  </Button>
                </div>
              </div>
              <p className="text-muted-2 border-edge-1 border-t px-4 py-2.5 text-xs leading-relaxed">
                {t("admin.auditTrailNote")}
              </p>
            </section>

            {/* 日志视图：历史走 /api/app/logs/content，实时走 /ws/logs */}
            <section className="border-edge-1 bg-ink-850/40 mt-3.5 rounded-[10px] border shadow-[inset_0_1px_0_rgba(240,231,216,0.04)]">
              <div className="border-edge-1 flex flex-wrap items-center gap-3 border-b px-4 py-3">
                <h3 className="text-bone text-sm font-semibold">{t("admin.logsTitle")}</h3>
                <span className="text-faint font-mono text-2xs">
                  {logTail ? "ws/logs" : `logs/${activeLogName}`}
                </span>
                <div className="ml-auto flex items-center gap-2">
                  {logTail ? null : (
                    <Select value={activeLogName} onValueChange={setLogName}>
                      <SelectTrigger
                        size="sm"
                        aria-label={t("admin.logFileAria")}
                        className="border-edge-2 bg-ink-900/60 text-bone-2 h-6 w-auto max-w-[220px] gap-1 border px-1.5 font-mono text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {logFiles.length === 0 ? <SelectItem value="app">app</SelectItem> : null}
                        {logFiles.map((file) => (
                          <SelectItem key={file.name} value={file.name} className="font-mono text-xs">
                            {file.name}
                            {file.sizeFormatted ? ` · ${file.sizeFormatted}` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {/* 日期只对历史视图有意义：实时流不读磁盘文件。
                      available_dates 由 GET /api/app/logs 提供（新→旧） */}
                  {logTail || logDates.length === 0 ? null : (
                    <Select
                      value={logDate || logDates[0] || ""}
                      onValueChange={(value) => setLogDate(value === logDates[0] ? "" : value)}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={t("admin.logDateAria")}
                        className="border-edge-2 bg-ink-900/60 text-bone-2 h-6 w-auto gap-1 border px-1.5 font-mono text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {logDates.map((item) => (
                          <SelectItem key={item} value={item} className="font-mono text-xs">
                            {item}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {/* 级别对两种视图都生效：历史走 HTTP 的 level 参数，实时走 WS 的
                      levels 过滤器，因此不能跟着日志文件选择器一起藏起来 */}
                  <Select
                    // Radix Select 不接受空串 value：「全部级别」用哨兵顶上，判回空串
                    value={logLevel || LEVEL_ALL}
                    onValueChange={(value) => setLogLevel(value === LEVEL_ALL ? "" : value)}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={t("admin.logLevelAria")}
                      className="border-edge-2 bg-ink-900/60 text-bone-2 h-6 w-auto gap-1 border px-1.5 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LOG_LEVELS.map((level) => (
                        <SelectItem key={level.value || LEVEL_ALL} value={level.value || LEVEL_ALL}>
                          {level.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <label className="text-muted-2 flex cursor-pointer items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={logTail}
                      onChange={(event) => setLogTail(event.target.checked)}
                      className="accent-amber size-3"
                    />
                    {t("admin.logTailToggle")}
                  </label>
                  {logTail ? (
                    <Button variant="ghost" size="sm" type="button" onClick={clearLogLines}>
                      {t("admin.logClear")}
                    </Button>
                  ) : (
                    <Button variant="ghost" size="sm" type="button" onClick={() => void logContentQuery.refetch()}>
                      <RefreshCw className="size-4" aria-hidden="true" />
                      {t("admin.refresh")}
                    </Button>
                  )}
                </div>
              </div>
              {logTail ? (
                <div
                  ref={logStreamRef}
                  role="log"
                  aria-live="polite"
                  aria-label={t("admin.logStreamAria")}
                  className="bg-ink-900/40 max-h-[320px] overflow-auto px-4 py-3 font-mono text-xs leading-relaxed"
                >
                  {logTailLines.length === 0 ? (
                    <p className="text-muted-2">{t("admin.logWaiting")}</p>
                  ) : (
                    logTailLines.map((line, index) => (
                      <div key={`${line.timestamp}-${index}`} className="flex gap-2 border-edge-1 border-b py-1 last:border-b-0">
                        <span className="text-faint flex-none">{line.timestamp}</span>
                        <span className={cn("w-[46px] flex-none font-semibold", LOG_LEVEL_TONE[line.level] ?? "text-muted-2")}>
                          {line.level}
                        </span>
                        <span className="text-muted-2 w-[110px] flex-none truncate" title={line.logger}>
                          {line.logger}
                        </span>
                        {/* 单行折叠：审计日志是整段 JSON，展开会把可视区挤到只剩两条 */}
                        <span className="text-muted min-w-0 flex-1 truncate" title={line.message}>
                          {line.message}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              ) : logContentQuery.error ? (
                <div className="px-4 py-3">
                  <LoadError error={logContentQuery.error} onRetry={() => void logContentQuery.refetch()} />
                </div>
              ) : (
                <pre className="text-muted bg-ink-900/40 max-h-[320px] overflow-auto px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                  {logContentQuery.data?.content || (logContentQuery.data && !logContentQuery.data.exists ? t("admin.noLogForDate") : t("common.loading"))}
                </pre>
              )}
              <div className="border-edge-1 flex items-center gap-2 border-t px-4 py-2.5">
                {logTail ? (
                  <>
                    <Lamp tone={logTailStatus === "live" ? "good" : logTailStatus === "error" ? "bad" : "neutral"} live={logTailStatus === "live"} />
                    <span className="text-muted-2 text-xs">
                      {logTailStatus === "live"
                        ? t("admin.logStreamLive", { count: logTailLines.length })
                        : logTailStatus === "connecting"
                          ? t("admin.logStreamConnecting")
                          : t("admin.logStreamClosed")}
                    </span>
                    <span className="text-faint ml-auto font-mono text-2xs">/ws/logs</span>
                  </>
                ) : (
                  <span className="text-muted-2 text-xs">
                    {logContentQuery.data
                      ? t("admin.logTailInfo", {
                        date: logContentQuery.data.date,
                        lines: logContentQuery.data.lines,
                        total: logContentQuery.data.totalLines,
                      })
                      : "GET /api/app/logs/content"}
                    {logContentQuery.data?.truncated ? t("admin.logTruncated") : ""}
                  </span>
                )}
              </div>
            </section>
          </TabsContent>
        </Tabs>

      {/* 危险操作确认（重启 / 关机 / 配置重置） */}
      <Dialog open={danger !== null} onOpenChange={(open) => !open && setDanger(null)}>
        <DialogContent>
          <DialogHeader>
            <p className="text-faint text-2xs font-semibold tracking-[0.16em] uppercase">{t("admin.privilegedOps")}</p>
            <DialogTitle>
              {danger === "restart"
                ? t("admin.confirmRestart")
                : danger === "reset"
                  ? t("admin.confirmResetAll")
                  : t("admin.confirmShutdownInstance")}
            </DialogTitle>
            <DialogDescription>
              {danger === "restart"
                ? t("admin.restartImpact")
                : danger === "reset"
                  ? t("admin.resetDescText")
                  : t("admin.shutdownDescLong")}
            </DialogDescription>
          </DialogHeader>
          <p className="border-edge-1 bg-ink-850/60 text-muted-2 rounded-md border px-3 py-2 text-xs">
            {t("admin.immediateEffect")}
          </p>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setDanger(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={danger === "shutdown" || danger === "reset" ? "danger" : "default"}
              type="button"
              disabled={restartApp.isPending || shutdownApp.isPending || resetConfig.isPending}
              onClick={() => {
                if (danger === "restart") restartApp.mutate();
                else if (danger === "shutdown") shutdownApp.mutate();
                else resetConfig.mutate();
              }}
            >
              {danger === "restart" ? t("admin.restart") : danger === "reset" ? t("admin.resetAction") : t("admin.shutdown")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** 表头单元格：小标签风格（9px 大写宽字距）。 */
function Th({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <th
      className={cn(
        "text-muted-2 py-2 pr-3 text-left text-2xs font-semibold tracking-[0.12em] whitespace-nowrap uppercase",
        className,
      )}
    >
      {children}
    </th>
  );
}

/** 组件表的「分组标题行 + 组件行」。 */
function ComponentRows({ group, items }: { group: string; items: ComponentState[] }) {
  if (!items.length) return null;
  return (
    <>
      <tr>
        <td colSpan={6} className="border-edge-1 bg-bone/[0.012] pt-3 pb-1 text-2xs font-semibold tracking-[0.13em] text-muted-2 uppercase">
          {group}
          {group === i18n.t("admin.groupOptional") ? (
            <span className="text-faint ml-2 font-normal tracking-normal normal-case">
              {i18n.t("admin.optionalStackTag")}
            </span>
          ) : null}
        </td>
      </tr>
      {items.map((component) => {
        const state = stateOf(component);
        return (
          <tr key={component.service} className={cn("border-edge-1 border-b last:border-b-0", !component.running && "opacity-70")}>
            <td className="py-2.5">
              <Lamp tone={lampFor(component)} />
            </td>
            <td className="py-2.5 pr-3">
              <span className="text-bone-2 font-mono text-xs">{component.service}</span>
              <span className="text-muted-2 ml-2 text-2xs">{component.label}</span>
            </td>
            <td className="text-muted-2 max-w-[210px] truncate py-2.5 pr-3 font-mono text-2xs">{component.image}</td>
            <td className="py-2.5 pr-3">
              <Tag tone={state.tone}>{state.text}</Tag>
            </td>
            <td className="text-muted py-2.5 pr-3 font-mono text-xs">{component.uptime ?? "—"}</td>
            <td className="text-muted py-2.5 text-right font-mono text-xs">{component.restarts}</td>
          </tr>
        );
      })}
    </>
  );
}

/** 危险操作行：说明在左，动作按钮固定在右。 */
function DangerRow({ title, desc, action }: { title: string; desc: string; action: ReactNode }) {
  return (
    <div className="border-edge-1 flex items-center justify-between gap-4 border-t py-3 first:border-t-0">
      <div className="min-w-0">
        <strong className="text-bone-2 block text-sm font-semibold">{title}</strong>
        <span className="text-muted-2 mt-0.5 block max-w-[70ch] text-2xs leading-relaxed">{desc}</span>
      </div>
      <div className="flex flex-none items-center gap-2">{action}</div>
    </div>
  );
}

/** 审计事件流的单条目：时间 / 主体 / 动作 / 状态 / 来源 IP。 */
function AuditRow({ entry }: { entry: AuditEntry }) {
  return (
    <li
      className={cn(
        "border-edge-1 grid grid-cols-[74px_minmax(96px,130px)_minmax(0,1fr)_auto] items-baseline gap-3 border-b py-2.5 last:border-b-0",
        entry.sensitive && "border-amber/45 border-l-2 pl-2",
      )}
    >
      <time className="text-muted-2 font-mono text-2xs">{entry.at}</time>
      <span className="text-bone-2 truncate text-xs font-medium">{entry.actor}</span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        {entry.method ? (
          <span className="text-sky min-w-[34px] font-mono text-2xs tracking-[0.02em]">{entry.method}</span>
        ) : null}
        <span className="text-muted-2 font-mono text-2xs">{entry.path}</span>
        {entry.sensitive ? <Tag tone="warn">{i18n.t("admin.sensitiveTag")}</Tag> : null}
        {entry.note ? <span className="text-faint w-full truncate text-2xs leading-relaxed">{entry.note}</span> : null}
      </span>
      <span className="flex items-center gap-2 justify-self-end">
        <Tag tone={statusTone(entry.status)}>{entry.status}</Tag>
        <span className="text-faint font-mono text-2xs">{entry.ip}</span>
        <Tag tone={entry.source === "http" ? "neutral" : "info"}>{entry.source}</Tag>
      </span>
    </li>
  );
}
