import { useState } from "react";
import type { TFunction } from "i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useTranslation } from "react-i18next";

import { api } from "@/lib/api/client";
import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { unwrap } from "@/features/admin/api";
import { RedisPanel } from "@/features/admin/components/redis-panel";

/**
 * 能力面：Agent 密钥/用量、搜索索引、Redis、指标时序与日志清理。
 *
 * 全部是 `/api/app/*` 管理端点，网关 ACL 与 `User.is_admin` 双层门禁；
 * 403 时页面显示受限提示而不是空数据。
 */

interface KeyStatus {
  /** 密钥的唯一来源是 config_secrets；`env_name` 已随环境变量通道一起移除。 */
  source?: string;
  injection?: string;
  configured?: boolean;
  providers?: { id: string; key_env: string; configured: boolean; source_env?: string | null }[];
}

interface UsageSummary {
  totals?: { jobs?: number; succeeded?: number; failed?: number; tokens?: number };
  tools?: { name: string; calls: number }[];
}

interface IndexOverview {
  totals?: { repos?: number; in_sync?: number; behind?: number; chunks?: number; refs?: number };
  semantic_enabled?: boolean;
}

interface EmailStatus {
  configured?: boolean;
  host?: string;
  port?: number;
  from_email?: string;
  credentials_configured?: boolean;
}

interface MetricsPoint {
  t: number;
  rpm: number;
  p95_ms: number;
  mem_mb?: number | null;
}

type MetricsRange = "5m" | "30m" | "1h" | "6h" | "24h";

interface MetricsResponse {
  range?: string;
  source?: string;
  points?: MetricsPoint[];
}

function errorText(error: Error | null, t: TFunction): string | null {
  if (!error) return null;
  const status = (error as { status?: number }).status;
  return status === 403 ? t("admin.noPermission") : error.message;
}

/**
 * 能力面卡片的占位：字段名 + 值条。
 *
 * 这几张卡的值都是 `?? 0` 兜底的数字，pending 时画 0 会被读成真实统计
 * （「没有作业」「索引为空」「Redis 不可达」），所以整卡换成占位。
 */
function CapabilitySkeleton({ rows }: { rows: number }) {
  return (
    <div aria-hidden="true" className="mt-2 flex flex-col gap-2">
      {Array.from({ length: rows }).map((_, row) => (
        <div key={row} className="flex items-center gap-2">
          <Skeleton className="h-2.5 w-14" />
          <Skeleton className="h-2.5" style={{ width: `${40 + ((row * 17) % 34)}%` }} />
        </div>
      ))}
    </div>
  );
}

export function CapabilitiesPanel() {
  // 时序窗口进 queryKey，必须在 metricsQuery 之前声明
  const [metricsRange, setMetricsRange] = useState<MetricsRange>("1h");

  const keyQuery = useApiQuery<KeyStatus>({
    queryKey: ["admin", "agent-key-status"],
    queryFn: async () =>
      unwrap(await api.GET("/api/app/agent/key-status")) as unknown as KeyStatus,
  });

  const usageQuery = useApiQuery<UsageSummary>({
    queryKey: ["admin", "agent-usage"],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/app/agent/usage", { params: { query: { days: 7 } } }),
      ) as unknown as UsageSummary,
  });

  const indexQuery = useApiQuery<IndexOverview>({
    queryKey: ["admin", "search-index-overview"],
    queryFn: async () =>
      unwrap(await api.GET("/api/app/search/index-overview")) as unknown as IndexOverview,
  });

  const emailQuery = useApiQuery<EmailStatus>({
    queryKey: ["admin", "email-status"],
    queryFn: async () =>
      unwrap(await api.GET("/api/app/email/status")) as unknown as EmailStatus,
  });

  const metricsQuery = useApiQuery<MetricsResponse>({
    queryKey: ["admin", "metrics", metricsRange],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/app/metrics/timeseries", { params: { query: { range: metricsRange } } }),
      ) as unknown as MetricsResponse,
  });
  const [retention, setRetention] = useState("30");
  const { t } = useTranslation();
  const cleanupMutation = useApiMutation<unknown, void>(
    async () => {
      // keep_days 是后端 Query 参数（FastAPI 签名），不是请求体字段：
      // 传进 body 会被静默忽略、清理按默认 30 天执行。
      const res = await api.POST("/api/app/logs/cleanup", {
        params: { query: { keep_days: Number(retention) } },
      });
      if (res.error) throw new Error(t("admin.cleanupFailed"));
      return res.data;
    },
    {
      onSuccess: () => toast.success(t("admin.cleanupDone")),
      onError: (error) => toast.error(error.message),
    },
  );

  const points = metricsQuery.data?.points ?? [];
  const usage = usageQuery.data?.totals;

  return (
    <div className="grid gap-3.5 lg:grid-cols-2">
      <section className="lg:col-span-2">
        <RedisPanel />
      </section>

      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <h3 className="text-bone text-sm font-semibold">{t("admin.capAgent")}</h3>
        {errorText(keyQuery.error, t) ? (
          <p className="text-muted-2 mt-2 text-xs">{errorText(keyQuery.error, t)}</p>
        ) : keyQuery.isPending || usageQuery.isPending ? (
          <CapabilitySkeleton rows={2} />
        ) : (
          <div className="mt-2 flex flex-col gap-1.5 text-xs">
            <p className="text-muted-2">
              {t("admin.capKey")}{" "}
              <span className={keyQuery.data?.configured ? "text-sage" : "text-amber-2"}>
                {keyQuery.data ? (keyQuery.data.configured ? t("admin.configured") : t("admin.notConfigured")) : "—"}
              </span>
              {keyQuery.data?.injection && keyQuery.data.injection !== "unset" ? (
                <span className="text-faint font-mono"> · {keyQuery.data.injection}</span>
              ) : null}
            </p>
            <p className="text-muted-2">
              {t("admin.last7d")}<span className="text-bone-2 font-mono">{usage?.jobs ?? 0}</span> {t("admin.jobs")} ·{" "}
              <span className="text-sage font-mono">{usage?.succeeded ?? 0}</span> {t("admin.succeeded")} ·{" "}
              <span className="text-rose font-mono">{usage?.failed ?? 0}</span> {t("admin.failed")} ·{" "}
              <span className="text-bone-2 font-mono">{usage?.tokens ?? 0}</span> tokens
            </p>
            {usageQuery.data?.tools?.length ? (
              <p className="text-faint text-xs">
                {t("admin.toolCalls")}
                {usageQuery.data.tools.slice(0, 6).map((tool) => `${tool.name}×${tool.calls}`).join(" · ")}
              </p>
            ) : null}
          </div>
        )}
      </section>

      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <h3 className="text-bone text-sm font-semibold">{t("admin.capSearch")}</h3>
        {errorText(indexQuery.error, t) ? (
          <p className="text-muted-2 mt-2 text-xs">{errorText(indexQuery.error, t)}</p>
        ) : indexQuery.isPending ? (
          <CapabilitySkeleton rows={3} />
        ) : (
          <div className="mt-2 flex flex-col gap-1.5 text-xs text-muted-2">
            <p>
              {t("admin.repos")}<span className="text-bone-2 font-mono">{indexQuery.data?.totals?.repos ?? 0}</span> · {t("admin.inSync")}{" "}
              <span className="text-sage font-mono">{indexQuery.data?.totals?.in_sync ?? 0}</span> · {t("admin.behind")}{" "}
              <span className="text-amber-2 font-mono">{indexQuery.data?.totals?.behind ?? 0}</span>
            </p>
            <p>
              {t("admin.chunksRefs")}<span className="text-bone-2 font-mono">{indexQuery.data?.totals?.chunks ?? 0}</span> /{" "}
              <span className="text-bone-2 font-mono">{indexQuery.data?.totals?.refs ?? 0}</span>
            </p>
            <p>
              {t("admin.semantic")}<span className="text-bone-2">{indexQuery.data?.semantic_enabled ? t("settings.enabled") : t("settings.disabled")}</span>
            </p>
          </div>
        )}
      </section>

      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <h3 className="text-bone text-sm font-semibold">{t("admin.capEmail")}</h3>
        {errorText(emailQuery.error, t) ? (
          <p className="text-muted-2 mt-2 text-xs">{errorText(emailQuery.error, t)}</p>
        ) : emailQuery.isPending ? (
          <CapabilitySkeleton rows={3} />
        ) : (
          <div className="mt-2 flex flex-col gap-1.5 text-xs text-muted-2">
            <p>
              {t("admin.capStatus")}
              <span className={emailQuery.data?.configured ? "text-sage" : "text-amber-2"}>
                {emailQuery.data?.configured ? t("admin.configured") : t("admin.notConfigured")}
              </span>
            </p>
            <p>
              {t("admin.smtpHost")}
              <span className="text-bone-2 font-mono">
                {emailQuery.data?.host
                  ? `${emailQuery.data.host}:${emailQuery.data.port ?? ""}`
                  : "—"}
              </span>
            </p>
            <p>
              {t("admin.smtpFrom")}
              <span className="text-bone-2 font-mono">{emailQuery.data?.from_email ?? "—"}</span>
            </p>
            <p>
              {t("admin.smtpCredentials")}
              <span className={emailQuery.data?.credentials_configured ? "text-sage" : "text-amber-2"}>
                {emailQuery.data?.credentials_configured ? t("settings.enabled") : t("settings.disabled")}
              </span>
            </p>
          </div>
        )}
      </section>

      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-bone text-sm font-semibold">{t("admin.capMetrics")}</h3>
          {/* 后端支持 5m/30m/1h/6h/24h 五个窗口 */}
          <Select value={metricsRange} onValueChange={(value) => setMetricsRange(value as MetricsRange)}>
            <SelectTrigger
              size="sm"
              aria-label={t("admin.metricsRangeAria")}
              className="border-edge-2 bg-ink-900/60 text-bone-2 ml-auto h-6 w-auto gap-1 border px-1.5 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["5m", "30m", "1h", "6h", "24h"].map((item) => (
                <SelectItem key={item} value={item} className="font-mono text-xs">
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {errorText(metricsQuery.error, t) ? (
          <p className="text-muted-2 mt-2 text-xs">{errorText(metricsQuery.error, t)}</p>
        ) : metricsQuery.isPending ? (
          <div aria-hidden="true">
            <Skeleton className="mt-2 h-[72px] w-full rounded-md" />
            <Skeleton className="mt-2 h-2 w-44" />
          </div>
        ) : (
          <>
            <Sparkline points={points} />
            <p className="text-faint mt-1 font-mono text-2xs">
              {points.length} {t("admin.points")} · {t("admin.source")} {metricsQuery.data?.source ?? "—"} · {t("admin.peakRpm")}{" "}
              {points.length ? Math.max(...points.map((point) => point.rpm)).toFixed(1) : "—"}
            </p>
          </>
        )}
      </section>

      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <h3 className="text-bone text-sm font-semibold">{t("admin.logCleanup")}</h3>
        <p className="text-muted-2 mt-1 text-xs">{t("admin.logCleanupHint")}</p>
        <div className="mt-2 flex items-center gap-2">
          <Input
            value={retention}
            onChange={(event) => setRetention(event.target.value)}
            aria-label={t("admin.retentionDays")}
            className="h-8 w-24 text-xs"
          />
          <Button
            size="sm"
            onClick={() => cleanupMutation.mutate()}
            disabled={cleanupMutation.isPending || !Number(retention)}
          >
            {t("admin.runCleanup")}
          </Button>
        </div>
      </section>
    </div>
  );
}

/** 轻量折线：RPM（琥珀）与 P95（灰），避免为一张图引入图表库。 */
function Sparkline({ points }: { points: MetricsPoint[] }) {
  const { t } = useTranslation();
  if (points.length < 2) {
    return <p className="text-muted-2 mt-2 text-xs">{t("admin.noSamples")}</p>;
  }
  const width = 320;
  const height = 72;
  const max = Math.max(...points.map((point) => point.rpm), 1);
  const path = points
    .map((point, index) => {
      const x = (index / (points.length - 1)) * width;
      const y = height - (point.rpm / max) * (height - 6) - 3;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="mt-2 h-[72px] w-full" role="img" aria-label={t("admin.requestRate")}>
      <path d={path} fill="none" stroke="rgba(242,174,91,0.85)" strokeWidth="1.5" />
      <line x1="0" y1={height - 3} x2={width} y2={height - 3} stroke="rgba(240,231,216,0.12)" />
    </svg>
  );
}

