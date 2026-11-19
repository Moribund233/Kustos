import { useTranslation } from "react-i18next";

import { Lamp } from "@/components/kit/kit";
import { Skeleton } from "@/components/ui/skeleton";

import { useApiQuery } from "@/lib/api/hooks";
import { fetchRedisConfig, fetchRedisStatus, type RedisStatusView } from "@/features/admin/api";

/**
 * Redis 运维视图。
 *
 * `/api/app/redis/status` 返回的信息量远大于「连得上吗」：worker 心跳注册表、
 * 广播总线订阅是否齐、命名空间键数与降级计数都是排查多进程问题的一手信号。
 * 之前只用了 reachable/latency/version 三个字段，等于把诊断能力丢掉了。
 *
 * `/api/app/redis/config` 是纯只读（后端 `editable: false`，来源恒为 env）：
 * 连接串脱敏后展示，改配置只能改环境变量。这里不给编辑入口。
 */

function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatPercent(ratio: number | null | undefined): string {
  if (ratio === undefined || ratio === null) return "—";
  return `${(ratio * 100).toFixed(1)}%`;
}

export function RedisPanel() {
  const { t } = useTranslation();

  const statusQuery = useApiQuery<RedisStatusView>({
    queryKey: ["admin", "redis-status"],
    queryFn: fetchRedisStatus,
  });
  const configQuery = useApiQuery({
    queryKey: ["admin", "redis-config"],
    queryFn: fetchRedisConfig,
  });

  const status = statusQuery.data;
  const config = configQuery.data;

  return (
    <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border">
      <div className="border-edge-1 flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <h3 className="text-bone text-sm font-semibold">{t("admin.redisTitle")}</h3>
        {statusQuery.isPending ? null : (
          <>
            <Lamp tone={status?.reachable ? "good" : "bad"} />
            <span className={`text-xs ${status?.reachable ? "text-sage" : "text-rose"}`}>
              {status?.reachable ? t("admin.reachable") : t("admin.unreachable")}
            </span>
            <span className="border-edge-1 text-muted rounded-full border px-2 py-0.5 font-mono text-2xs">
              {status?.latency_ms ?? "—"} ms
            </span>
            {status?.server?.version ? (
              <span className="text-faint font-mono text-2xs">v{status.server.version}</span>
            ) : null}
          </>
        )}
        {status?.degradation?.degraded ? (
          <span className="border-rose/30 bg-rose/10 text-rose-2 rounded-full border px-2 py-0.5 text-2xs">
            {t("admin.redisDegraded")}
          </span>
        ) : null}
        <span className="text-faint ml-auto font-mono text-2xs">GET /api/app/redis/status</span>
      </div>

      {statusQuery.isPending ? (
        <div className="grid gap-2 px-4 py-3 sm:grid-cols-3">
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-2.5 w-32" />
          ))}
        </div>
      ) : (
        <>
          {/* 关键计数：worker 心跳与总线订阅是多进程部署最常坏的两位 */}
          <div className="grid gap-3 px-4 py-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              label={t("admin.redisWorkers")}
              value={`${status?.workers?.alive ?? 0}/${status?.workers?.expected ?? 0}`}
              tone={
                (status?.workers?.alive ?? 0) >= (status?.workers?.expected ?? 0) ? "good" : "bad"
              }
              hint={t("admin.redisWorkersHint")}
            />
            <Metric
              label={t("admin.redisBus")}
              value={`${status?.pubsub?.bus_running_workers ?? 0}/${status?.workers?.alive ?? 0}`}
              tone={status?.pubsub?.mismatch ? "bad" : "good"}
              hint={t("admin.redisBusHint")}
            />
            <Metric
              label={t("admin.redisHitRate")}
              value={formatPercent(status?.stats?.hit_rate)}
              tone="neutral"
              hint={t("admin.redisHitRateHint")}
            />
            <Metric
              label={t("admin.redisMemory")}
              value={formatBytes(status?.memory?.used)}
              tone="neutral"
              hint={t("admin.redisMemoryHint", {
                max: formatBytes(status?.memory?.maxmemory),
                policy: status?.memory?.maxmemory_policy ?? "—",
              })}
            />
          </div>

          {/* 命名空间键数：定位「哪个域在涨」 */}
          {status?.keyspace?.length ? (
            <div className="border-edge-1 border-t px-4 py-3">
              <p className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">
                {t("admin.redisKeyspace")}
              </p>
              <div className="mt-1.5 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                {status.keyspace.map((item) => (
                  // 每项内部右对齐计数，但整项限宽：两列并排时不能把数值推到
                  // 容器最右，否则相邻两项的数字会挤在同行两端、看起来错位
                  <div key={item.namespace} className="flex items-baseline gap-2 text-2xs">
                    <span className="text-muted-2 shrink-0 font-mono">{item.namespace}</span>
                    <span className="text-faint min-w-0 flex-1 truncate">{item.use}</span>
                    <span className="text-bone-2 shrink-0 font-mono tabular-nums">{item.keys}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* 连接配置：只读，改它只能动环境变量 */}
      <div className="border-edge-1 border-t px-4 py-3">
        <p className="text-faint text-2xs font-semibold tracking-[0.12em] uppercase">
          {t("admin.redisConnection")}
        </p>
        {configQuery.isPending ? (
          <Skeleton className="mt-1.5 h-2.5 w-48" />
        ) : (
          <div className="mt-1.5 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <Readonly label="url" value={config?.settings?.url} />
            <Readonly label="namespace" value={config?.settings?.namespace} />
            <Readonly label="pubsub_prefix" value={config?.settings?.pubsub_prefix} />
            <Readonly label="reconnect_cooldown" value={config?.settings?.reconnect_cooldown} />
            <Readonly label="maxmemory" value={formatBytes(config?.runtime?.maxmemory)} />
            <Readonly label="maxmemory_policy" value={config?.runtime?.maxmemory_policy} />
          </div>
        )}
        <p className="text-faint mt-1.5 text-2xs leading-relaxed">{t("admin.redisEnvOnly")}</p>
      </div>
    </section>
  );
}

function Metric(props: {
  label: string;
  value: string;
  tone: "good" | "bad" | "neutral";
  hint: string;
}) {
  const color = props.tone === "good" ? "text-sage" : props.tone === "bad" ? "text-rose" : "text-bone-2";
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-muted-2 text-2xs font-semibold tracking-[0.12em] uppercase">
        {props.label}
      </span>
      <span className={`font-display text-xl font-medium tabular-nums ${color}`}>{props.value}</span>
      <span className="text-faint truncate text-2xs">{props.hint}</span>
    </div>
  );
}

function Readonly({ label, value }: { label: string; value?: string | number }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-2xs">
      <span className="text-faint shrink-0 font-mono">{label}</span>
      <span className="text-muted-2 min-w-0 flex-1 truncate font-mono">
        {value === undefined || value === null || value === "" ? "—" : String(value)}
      </span>
    </div>
  );
}
