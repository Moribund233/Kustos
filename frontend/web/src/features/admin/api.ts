import { api } from "@/lib/api/client";

import type { AdminUser, AuditEntry, ConfigKey, ConfigSection, ConfigSource } from "@/features/admin/types";

/**
 * 管理控制台数据层：真实端点的取数与视图映射。
 *
 * openapi-fetch 的 schema 对部分响应只有骨架（process/requests/meta 为 unknown），
 * 这里按后端源码（backend/app/api/v1/app_controller.py 等）定义视图类型并断言。
 */

/** 带 HTTP 状态的请求异常：useApiQuery 依赖 error.status 识别 403（不重试、页面出受限提示）。 */
export class AdminApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
  }
}

/** 从 FastAPI 错误体里取可读文案（{detail} 或 {message}）。 */
function extractDetail(body: unknown): string {
  if (typeof body === "string" && body) return body;
  if (body && typeof body === "object") {
    const record = body as { detail?: unknown; message?: unknown };
    if (typeof record.detail === "string" && record.detail) return record.detail;
    if (typeof record.message === "string" && record.message) return record.message;
  }
  return "请求失败";
}

/** openapi-fetch 不抛错：非 2xx 时包装成带 status 的异常；成功但空响应同样报错。 */
export function unwrap<T>(res: { data?: T; error?: unknown; response: Response }): T {
  if (res.error !== undefined && res.error !== null) {
    throw new AdminApiError(res.response.status, extractDetail(res.error));
  }
  if (res.data === undefined || res.data === null) {
    throw new AdminApiError(res.response.status, "空响应");
  }
  return res.data;
}

/* ------------------------------------------------------------------ */
/* 状态（GET /api/app/status）                                         */
/* ------------------------------------------------------------------ */

/** 进程信息（app_service._get_process_info，psutil 采样）。 */
export interface ProcessInfo {
  pid?: number;
  memory_mb?: number;
  cpu_percent?: number;
  threads?: number;
  connections?: number;
}

/** 请求统计（middleware/request_stats.get_stats，最近 window 分钟窗口）。 */
export interface RequestStats {
  total?: number;
  success?: number;
  failed?: number;
  avg_response_time_ms?: number;
  requests_per_minute?: number;
  window_minutes?: number;
}

/** 概览页视图模型：StatusResponse + 按源码断言的子结构。 */
export interface StatusView {
  status: string;
  debug_mode: boolean;
  uptime_formatted: string;
  version: string;
  server_time: string;
  process: ProcessInfo;
  requests: RequestStats;
  git_operations: { active_clones?: number; active_pushes?: number };
  schema_state: { applied?: string | null; head?: string | null };
}

export async function fetchStatus(): Promise<StatusView> {
  const body = unwrap(await api.GET("/api/app/status"));
  return {
    ...body,
    process: (body.process ?? {}) as ProcessInfo,
    requests: (body.requests ?? {}) as RequestStats,
    git_operations: (body.git_operations ?? {}) as StatusView["git_operations"],
    schema_state: (body.schema_state ?? {}) as StatusView["schema_state"],
  };
}

/* ------------------------------------------------------------------ */
/* 用户（GET /api/v1/users）                                           */
/* ------------------------------------------------------------------ */

/** 后端 user_to_dict 的字段子集（schema 对该端点返回 unknown）。 */
interface ApiUser {
  id: string;
  username: string;
  full_name?: string | null;
  email?: string | null;
  is_active?: boolean;
  is_admin?: boolean;
  created_at?: string | null;
}

const AVATAR_TONES: AdminUser["avatarTone"][] = ["amber", "sage", "sky", "rose", "slate"];

/** 用户名/全名 → 头像缩写（最多两段，每段取首字母）。 */
function initialsOf(user: ApiUser): string {
  const source = (user.full_name || user.username || "?").trim();
  const parts = source.split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

export async function fetchUsers(): Promise<AdminUser[]> {
  const body = unwrap(await api.GET("/api/v1/users"));
  const users = body as ApiUser[];
  return users.map((user) => ({
    id: String(user.id),
    name: user.username,
    fullName: user.full_name ?? null,
    initials: initialsOf(user),
    email: user.email ?? "—",
    isAdmin: user.is_admin === true,
    isActive: user.is_active !== false,
    createdAt: user.created_at ?? null,
    // 头像色按 id 稳定散列，刷新不变、不需后端字段
    avatarTone: AVATAR_TONES[[...String(user.id)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % AVATAR_TONES.length]!,
  }));
}

/* ------------------------------------------------------------------ */
/* 配置（GET/POST /api/app/config、validate、reset）                   */
/* ------------------------------------------------------------------ */

/**
 * 镜像后端 `core/config_schema.py` 的 SECTION_META 标志位。
 *
 * shortcut: GET /api/app/config 不返回节元数据（writable/hot/restart_keys），
 * 这里手工镜像可写节的非默认标志；后端新增/调整节时需同步。
 */
const SECTION_FLAGS: Record<string, { writable?: boolean; hot?: boolean; restartKeys?: readonly string[]; protectedKeys?: readonly string[] }> = {
  server: { writable: true, restartKeys: ["host", "port", "log_level"], protectedKeys: ["reload"] },
  gunicorn: {
    writable: true,
    restartKeys: [
      "workers", "worker_class", "threads", "worker_connections", "backlog", "timeout",
      "graceful_timeout", "keepalive", "max_requests", "max_requests_jitter", "preload_app",
      "daemon", "access_log", "access_log_format", "capture_output", "enable_reuse_port",
    ],
  },
  cors: { writable: true, restartKeys: ["allow_origins", "allow_credentials", "allow_methods", "allow_headers", "max_age"] },
  storage: { writable: true, hot: true, restartKeys: ["repo_root", "upload_root"], protectedKeys: ["repo_root", "upload_root"] },
  database: {
    writable: true,
    restartKeys: [
      "pool_size", "max_overflow", "pool_timeout", "pool_recycle", "echo",
      "stress_pool_size", "stress_max_overflow", "stress_pool_timeout", "stress_pool_recycle", "stress_echo",
      "pg_ssl_mode", "pg_connect_timeout", "pg_application_name",
    ],
  },
  search: { writable: true, hot: true },
  agent: { hot: true },
  realtime: { hot: true },
  collab: { hot: true },
};

function asSource(value: unknown): ConfigSource {
  return value === "env" || value === "db" ? value : "default";
}

export async function fetchConfigSections(): Promise<ConfigSection[]> {
  const body = unwrap(await api.GET("/api/app/config"));
  const data = (body.data ?? {}) as Record<string, Record<string, unknown>>;
  const sources = ((body.meta as { sources?: Record<string, Record<string, string>> } | null)?.sources) ?? {};

  return Object.entries(data).map(([name, keys]) => {
    const flags = SECTION_FLAGS[name] ?? {};
    const restartKeys = flags.restartKeys ?? [];
    const protectedKeys = flags.protectedKeys ?? [];
    const rows: ConfigKey[] = Object.entries(keys).map(([key, raw]) => ({
      key,
      raw,
      value: raw === null || raw === undefined ? "—" : typeof raw === "string" ? raw : JSON.stringify(raw),
      source: asSource(sources[name]?.[key]),
      effect: restartKeys.includes(key) ? "restart" : "hot",
      // env 钉死、整节受保护、节内保护键、脱敏值（***）与复合值都不提供编辑入口
      locked:
        flags.writable !== true ||
        protectedKeys.includes(key) ||
        raw === "***" ||
        (raw !== null && typeof raw === "object"),
    }));
    return { name, writable: flags.writable === true, hot: flags.hot === true, keys: rows };
  });
}

/** 把输入框文本按原值类型还原（number/boolean 保持类型，其余保持字符串交后端校验）。 */
export function coerceConfigValue(raw: unknown, input: string): unknown {
  if (typeof raw === "number") {
    const parsed = Number(input);
    return Number.isFinite(parsed) ? parsed : input;
  }
  if (typeof raw === "boolean") {
    if (input === "true") return true;
    if (input === "false") return false;
  }
  return input;
}

/* ------------------------------------------------------------------ */
/* 审计（GET /api/app/audit）                                          */
/* ------------------------------------------------------------------ */

/** 合并审计流的条目（http = audit.log JSON 行，activity = activities 表行）。 */
interface ApiAuditItem {
  source?: string;
  timestamp?: string | null;
  method?: string | null;
  path?: string | null;
  status_code?: number | null;
  client_ip?: string | null;
  username?: string | null;
  is_sensitive?: boolean;
  action?: string | null;
  details?: string | null;
  entity_type?: string | null;
  actor_id?: string | null;
  id?: string | null;
}

export interface AuditPageView {
  items: AuditEntry[];
  total: number;
  page: number;
  pages: number;
  hasNext: boolean;
  hasPrev: boolean;
  truncated: boolean;
}

/** ISO 时间戳 → HH:mm:ss；解析失败回显原文。 */
function formatClock(timestamp: string | null | undefined): string {
  if (!timestamp) return "—";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleTimeString("zh-CN", { hour12: false });
}

function toAuditEntry(item: ApiAuditItem, index: number): AuditEntry {
  if (item.source === "activity") {
    return {
      id: String(item.id ?? index),
      at: formatClock(item.timestamp),
      actor: item.actor_id ? item.actor_id.slice(0, 8) : "—",
      method: "",
      path: item.action ?? "activity",
      status: 200,
      source: "activity",
      ip: "—",
      note: item.details || item.entity_type || undefined,
    };
  }
  return {
    id: `${item.timestamp ?? ""}-${index}`,
    at: formatClock(item.timestamp),
    actor: item.username ?? "匿名",
    method: item.method ?? "",
    path: item.path ?? "—",
    status: item.status_code ?? 0,
    source: "http",
    ip: item.client_ip ?? "—",
    sensitive: item.is_sensitive === true,
  };
}

/**
 * 审计查询条件。
 *
 * 后端支持 11 个维度，此前只用了 days/page/limit 三个——等于把交叉过滤的
 * 能力丢在服务端。字段分成两族：``source`` 决定走 http 还是 activity，
 * 各自的过滤项只对对应的源生效（后端会忽略不适用的项）。
 */
export interface AuditQuery {
  days: number;
  page: number;
  limit: number;
  source: "all" | "http" | "activity";
  /** HTTP 源 */
  method?: string;
  statusCode?: number | null;
  level?: string;
  sensitive?: boolean;
  /** 两源共用（activity 侧对应 actor_id） */
  userId?: string;
  username?: string;
  path?: string;
  /** Activity 源 */
  action?: string;
  entityType?: string;
  /** 关键词：http 匹配 path/用户名/IP，activity 匹配 action/details */
  q?: string;
}

export async function fetchAuditPage(query: AuditQuery): Promise<AuditPageView> {
  const body = unwrap(
    await api.GET("/api/app/audit", {
      params: {
        query: {
          days: query.days,
          page: query.page,
          limit: query.limit,
          source: query.source,
          // 空串会被后端当作「匹配空串」的过滤条件，必须传 null
          method: query.method || null,
          status_code: query.statusCode ?? null,
          level: query.level || null,
          sensitive: query.sensitive ?? null,
          user_id: query.userId || null,
          username: query.username || null,
          path: query.path || null,
          action: query.action || null,
          entity_type: query.entityType || null,
          q: query.q || null,
        },
      },
    }),
  );
  return {
    items: body.items.map((item, index) => toAuditEntry(item as ApiAuditItem, index)),
    total: body.total,
    page: body.page,
    pages: body.pages,
    hasNext: body.has_next,
    hasPrev: body.has_prev,
    truncated: body.truncated,
  };
}

/* ------------------------------------------------------------------ */
/* 最近错误（GET /api/v1/errors/recent）                                */
/* ------------------------------------------------------------------ */

/** 后端 ErrorLogEntry：audit.log 里 status_code >= 500 的 HTTP 条目。 */
interface ApiRecentError {
  id?: string;
  timestamp?: string | null;
  code?: number;
  type?: string;
  message?: string;
  path?: string | null;
  user_id?: string | null;
}

export interface RecentErrorView {
  id: string;
  at: string;
  code: number;
  message: string;
  /** 完整原文（含 SQL 与参数），仅用于 hover 提示，不进表格。 */
  detail: string;
  path: string;
  userId: string | null;
}

/**
 * 错误摘要只留首行，并剥掉 SQLAlchemy 的方言前缀。
 *
 * ``audit.log`` 记的是 ``str(exc)``，典型形态：
 * ``(sqlalchemy.dialects.postgresql.asyncpg.IntegrityError) <class
 * 'asyncpg.exceptions.NotNullViolationError'>: null value in column ...``
 * ——前两段是本层实现细节，真正有用的是冒号后的约束/异常说明。
 */
const DIALECT_PREFIX = /^\([^)]*sqlalchemy[^)]*\)\s*/i;
const EXC_CLASS = /^<class '[^']*'>:\s*/i;

function summarize(text: string): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return line.replace(DIALECT_PREFIX, "").replace(EXC_CLASS, "") || "—";
}

export async function fetchRecentErrors(params: {
  days: number;
  limit: number;
}): Promise<RecentErrorView[]> {
  const body = unwrap(
    await api.GET("/api/v1/errors/recent", {
      params: { query: { days: params.days, limit: params.limit } },
    }),
  );
  const items = (body ?? []) as ApiRecentError[];
  return items.map((item, index) => {
    const full = item.message ?? "";
    return {
      id: String(item.id ?? index),
      at: formatClock(item.timestamp),
      code: item.code ?? 500,
      message: summarize(full),
      detail: full || "—",
      path: item.path ?? "—",
      userId: item.user_id ?? null,
    };
  });
}

/* ------------------------------------------------------------------ */
/* 日志（GET /api/app/logs、/api/app/logs/content）                    */
/* ------------------------------------------------------------------ */

export interface LogFileView {
  name: string;
  sizeFormatted: string;
}

/** 日志目录概览：当天各文件 + 可回看的历史日期（新→旧）。 */
export interface LogInfoView {
  files: LogFileView[];
  availableDates: string[];
}

export async function fetchLogInfo(): Promise<LogInfoView> {
  const body = unwrap(await api.GET("/api/app/logs"));
  const files = (body.today_files as { name?: string; size_formatted?: string }[] | undefined ?? [])
    .filter((file): file is { name: string; size_formatted?: string } => typeof file?.name === "string")
    .map((file) => ({ name: file.name, sizeFormatted: file.size_formatted ?? "" }));
  const dates = (body.available_dates as string[] | undefined ?? []).filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  return { files, availableDates: dates };
}

export interface LogContentView {
  date: string;
  lines: number;
  totalLines: number;
  content: string;
  exists: boolean;
  truncated: boolean;
}

export async function fetchLogContent(params: {
  logName: string;
  level: string | null;
  /** YYYY-MM-DD；缺省为今天。历史日期由 available_dates 提供 */
  date?: string | null;
  lines?: number;
}): Promise<LogContentView> {
  const body = unwrap(
    await api.GET("/api/app/logs/content", {
      params: {
        query: {
          log_name: params.logName,
          lines: params.lines ?? 200,
          level: params.level,
          date: params.date || null,
        },
      },
    }),
  );
  return {
    date: body.date,
    lines: body.lines,
    totalLines: body.total_lines,
    content: body.content,
    exists: body.exists,
    truncated: body.truncated,
  };
}

/* ------------------------------------------------------------------ */
/* Agent 管理面（/api/app/agent/*）                                     */
/* ------------------------------------------------------------------ */

/** 供应商目录条目（常量，无 I/O；不含任何 key 值）。 */
export interface AgentProvider {
  id: string;
  label: string;
  base_url: string;
  models: string[];
  key_env: string;
  key_envs?: string[];
  /** False = 本地/无鉴权端点（Ollama/vLLM），未注入 key 也允许探测 */
  requires_key?: boolean;
  api_mode?: string;
  custom?: boolean;
}

/** 有效 key 状态：只回「有没有 / 来自哪层」，永不回 key 值。 */
export interface AgentKeyState {
  configured: boolean;
  source: "env" | "db" | "unset";
  decrypt_failed?: boolean;
}

export interface AgentConfigMeta {
  editable_keys: string[];
  hot_keys: string[];
  restart_keys: string[];
  /** 每键来源：env（部署硬约束）/ db / default */
  source: Record<string, string>;
  /** agent 节行版本——PUT 的乐观锁凭据 */
  version: number;
  writable: boolean;
  key_state: AgentKeyState;
}

export type AgentConfigValues = Record<string, unknown>;

export interface AgentConfigView {
  config: AgentConfigValues;
  meta: AgentConfigMeta;
}

export async function fetchAgentConfig(): Promise<AgentConfigView> {
  const body = unwrap(await api.GET("/api/app/agent/config"));
  return body as unknown as AgentConfigView;
}

export interface AgentSaveResult {
  version: number;
  /** 已生效的键 → 生效方式（immediate / restart） */
  applied: Record<string, string>;
  /** 提交了但被环境变量压过的键（部署硬约束优先） */
  env_overridden: string[];
  key_state: AgentKeyState;
}

export async function saveAgentConfig(payload: {
  values: AgentConfigValues;
  version: number;
  apiKey?: string;
  clearApiKey?: boolean;
}): Promise<AgentSaveResult> {
  const body = unwrap(
    await api.PUT("/api/app/agent/config", {
      body: {
        values: payload.values,
        version: payload.version,
        api_key: payload.apiKey || null,
        clear_api_key: payload.clearApiKey ?? false,
      } as never,
    }),
  );
  return body as unknown as AgentSaveResult;
}

export async function fetchAgentProviders(): Promise<AgentProvider[]> {
  const body = unwrap(await api.GET("/api/app/agent/providers"));
  return ((body as unknown as { providers?: AgentProvider[] }).providers ?? []);
}

/** 上游模型列表；失败时后端可能回落到目录里的静态兜底（source="static"）。
 *
 * 传 ``apiKey`` 时走 ``POST /api/app/agent/models``，用用户刚填入、尚未保存的
 * 密钥取列表——``GET`` 版本只认库内密文，新填的 key 在保存前拿不到任何选项。
 */
export async function fetchAgentModels(params: {
  provider?: string;
  baseUrl?: string;
  /** 一次性密钥：仅本次请求在内存使用，不落库 */
  apiKey?: string;
}): Promise<{ models: string[]; source: string }> {
  const body = unwrap(
    params.apiKey
      ? // 一次性密钥走 POST 体：不进 URL、不进访问日志
        await api.POST("/api/app/agent/models", {
          body: {
            provider: params.provider || null,
            base_url: params.baseUrl || null,
            api_key: params.apiKey,
          },
        })
      : await api.GET("/api/app/agent/models", {
          params: { query: { provider: params.provider, base_url: params.baseUrl } },
        }),
  );
  const raw = (body as unknown as { models?: { id?: string }[] }).models ?? [];
  return {
    models: raw.map((item) => String(item?.id ?? "")).filter(Boolean),
    source: String((body as unknown as { source?: string }).source ?? ""),
  };
}

export interface AgentProbeResult {
  ok: boolean;
  base_url?: string;
  model?: string;
  latency_ms?: number;
  checked_at?: string;
  source?: string;
  error_code?: string;
  error?: string;
}

export async function probeAgentConnection(payload: {
  baseUrl?: string;
  provider?: string;
  model?: string;
  /** 一次性探测密钥：仅本次请求在内存使用，不落库 */
  apiKey?: string;
}): Promise<AgentProbeResult> {
  const body = unwrap(
    await api.POST("/api/app/agent/test-connection", {
      body: {
        base_url: payload.baseUrl || null,
        provider: payload.provider || null,
        model: payload.model || null,
        api_key: payload.apiKey || null,
      } as never,
    }),
  );
  return body as unknown as AgentProbeResult;
}

/* ------------------------------------------------------------------ */
/* 搜索 / embedding 配置（/api/app/search/*）                            */
/* ------------------------------------------------------------------ */

export interface SearchConfigMeta {
  editable_keys: string[];
  hot_keys: string[];
  restart_keys: string[];
  source: Record<string, string>;
  version: number;
  writable: boolean;
  key_state: AgentKeyState;
}

export interface SearchConfigView {
  config: Record<string, unknown>;
  meta: SearchConfigMeta;
}

export async function fetchSearchConfig(): Promise<SearchConfigView> {
  const body = unwrap(await api.GET("/api/app/search/config"));
  return body as unknown as SearchConfigView;
}

/** 与 Agent 保存同构：``{version, applied, env_overridden, key_state}``。 */
export async function saveSearchConfig(payload: {
  values: Record<string, unknown>;
  version: number;
  apiKey?: string;
  clearApiKey?: boolean;
}): Promise<AgentSaveResult> {
  const body = unwrap(
    await api.PUT("/api/app/search/config", {
      body: {
        values: payload.values,
        version: payload.version,
        embedding_api_key: payload.apiKey || null,
        clear_embedding_api_key: payload.clearApiKey ?? false,
      } as never,
    }),
  );
  return body as unknown as AgentSaveResult;
}

/* ------------------------------------------------------------------ */
/* Redis 运维（/api/app/redis/*）                                       */
/* ------------------------------------------------------------------ */

export interface RedisStatusView {
  configured?: boolean;
  reachable?: boolean;
  latency_ms?: number | null;
  server?: { version?: string; mode?: string; os?: string; uptime_seconds?: number };
  memory?: {
    used?: number;
    used_peak?: number;
    rss?: number;
    maxmemory?: number;
    maxmemory_policy?: string;
    fragmentation_ratio?: number;
  };
  clients?: { connected?: number; blocked?: number };
  stats?: {
    ops_per_sec?: number;
    keyspace_hits?: number;
    keyspace_misses?: number;
    hit_rate?: number | null;
    expired_keys?: number;
    evicted_keys?: number;
  };
  workers?: {
    expected?: number;
    alive?: number;
    items?: { worker_id: string; pid?: number; alive?: boolean; bus_running?: boolean }[];
  };
  pubsub?: {
    pattern_subscriptions?: number | null;
    expected_workers?: number;
    bus_running_workers?: number | null;
    mismatch?: boolean;
    channels?: string[];
  };
  keyspace?: {
    namespace: string;
    domain: string;
    use: string;
    ttl: string;
    policy: string;
    keys: number;
  }[];
  degradation?: { degraded?: boolean; components?: string[] };
}

export async function fetchRedisStatus(): Promise<RedisStatusView> {
  const body = unwrap(await api.GET("/api/app/redis/status"));
  return body as unknown as RedisStatusView;
}

/** 连接配置只读视图：URL 已由后端脱敏，``editable`` 恒为 false。 */
export interface RedisConfigView {
  settings?: {
    url?: string;
    namespace?: string;
    pubsub_prefix?: string;
    reconnect_cooldown?: number;
  };
  runtime?: { maxmemory?: number; maxmemory_policy?: string };
  editable?: boolean;
  source?: string;
}

export async function fetchRedisConfig(): Promise<RedisConfigView> {
  const body = unwrap(await api.GET("/api/app/redis/config"));
  return body as unknown as RedisConfigView;
}
