import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { PlugZap } from "lucide-react";

import { Lamp } from "@/components/kit/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonRows } from "@/components/kit/skeletons";

import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  ConfigField,
} from "@/features/admin/components/config-field";
import {
  coerceConfigInput,
  toConfigDraft,
} from "@/features/admin/components/config-values";
import {
  findProvider,
  providerDefaults,
  toProviderOptions,
} from "@/features/admin/components/provider-defaults";
import {
  fetchAgentConfig,
  fetchAgentModels,
  fetchAgentProviders,
  probeAgentConnection,
  saveAgentConfig,
  type AgentConfigValues,
  type AgentConfigView,
  type AgentProbeResult,
} from "@/features/admin/api";

/**
 * Agent 配置面板（`/api/app/agent/*` 的完整接线）。
 *
 * 26 个可写字段按用途分三组：连接与模型、工具与上下文上限、配额与运维。
 * 保存走乐观锁（meta.version），后端按白名单逐键校验；密钥字段独立于配置，
 * 只在本次请求内明文提交、密文落库、响应零回显。
 *
 * 「来源」徽标沿用配置页口径：env（部署硬约束，改不动）> db（后台可写）>
 * default（未设置）。env 钉死的键只读展示，不给出会失败的输入框。
 */

/** 字段分组：只影响渲染顺序与分节标题，不决定可写性（那是后端白名单）。 */
const GROUPS: { key: string; fields: string[] }[] = [
  {
    key: "connection",
    fields: ["enabled", "provider", "base_url", "model", "api_key_env", "allowed_base_urls"],
  },
  {
    key: "limits",
    fields: [
      "max_steps",
      "max_tokens",
      "temperature",
      "request_timeout",
      "max_tool_result_chars",
      "max_prompt_chars",
      "read_file_max_chars",
      "list_tree_max_entries",
      "list_items_max",
      "max_summary_chars",
      "job_token_budget",
    ],
  },
  {
    key: "ops",
    fields: [
      "triggers_enabled",
      "trigger_sweep_minute",
      "worker_max_jobs",
      "worker_job_timeout_seconds",
      "max_active_jobs_per_user",
      "max_active_jobs_global",
      "daily_job_limit_per_user",
      "daily_token_budget_per_user",
      "stale_job_timeout_minutes",
    ],
  },
];

type Draft = Record<string, string>;

const toDraft = (config: AgentConfigValues) => toConfigDraft(config);
const coerce = coerceConfigInput;

export function AgentConfigPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const configQuery = useApiQuery<AgentConfigView>({
    queryKey: ["admin", "agent", "config"],
    queryFn: fetchAgentConfig,
  });
  const providersQuery = useApiQuery({
    queryKey: ["admin", "agent", "providers"],
    queryFn: fetchAgentProviders,
  });

  const [draft, setDraft] = useState<Draft>({});
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [probe, setProbe] = useState<AgentProbeResult | null>(null);

  const config = useMemo(
    () => configQuery.data?.config ?? {},
    [configQuery.data],
  );
  const meta = configQuery.data?.meta;

  // 拿回配置后重置草稿：保存成功会重新 fetch，避免草稿停留在旧值
  useEffect(() => {
    if (configQuery.data) setDraft(toDraft(configQuery.data.config));
  }, [configQuery.data]);

  const patch = useMemo(() => {
    if (!configQuery.data) return {} as AgentConfigValues;
    const out: AgentConfigValues = {};
    for (const [key, input] of Object.entries(draft)) {
      const original = config[key];
      if (String(original ?? "") === input) continue;
      out[key] = coerce(original, input);
    }
    return out;
  }, [draft, config, configQuery.data]);

  const pendingCount = Object.keys(patch).length + (apiKey ? 1 : 0) + (clearKey ? 1 : 0);

  /**
   * 模型发现按**草稿**取值，不按已保存配置。
   *
   * 早期版本用 `config.provider` / `config.base_url` 作 query key：切换 provider
   * 只改了草稿，查询键不变，于是既不会重新拉取、也不会带上新端点——用户看到
   * 的永远是该保存值下的模型列表（表现为"选了 MiMo 但模型没加载"）。
   * 草稿值经 400ms 去抖，避免逐字符打字就把上游 /models 打满。
   */
  const draftProvider = draft.provider ?? String(config.provider ?? "");
  const draftBaseUrl = draft.base_url ?? String(config.base_url ?? "");
  const debouncedBaseUrl = useDebouncedValue(draftBaseUrl, 400);

  const modelsQuery = useApiQuery({
    queryKey: ["admin", "agent", "models", draftProvider, debouncedBaseUrl],
    queryFn: () =>
      fetchAgentModels({
        provider: draftProvider,
        // 空串会被后端当作"显式传入"，传 undefined 让它回落到目录/当前配置
        baseUrl: debouncedBaseUrl.trim() || undefined,
      }),
    enabled: Boolean(configQuery.data) && Boolean(draftProvider),
  });

  /**
   * provider 切换：连带把 base_url / model 拉齐。
   *
   * 只改 provider 字段会留下上一家的端点，提交后请求打到错误地址。规则见
   * `provider-defaults.ts`（自托管端点保留手填地址，已填的有效模型不覆盖）。
   */
  const onProviderChange = (next: string) => {
    setDraft((prev) => {
      const merged: Draft = { ...prev, provider: next };
      const entry = findProvider(providersQuery.data ?? [], next);
      if (!entry) return merged;
      const defaults = providerDefaults(
        entry,
        { base_url: merged.base_url, model: merged.model },
        providersQuery.data ?? [],
      );
      if (defaults.base_url !== undefined) merged.base_url = defaults.base_url;
      if (defaults.model !== undefined) merged.model = defaults.model;
      return merged;
    });
    // 换了供应商，上一次的探测结论不再适用
    setProbe(null);
  };

  const saveMutation = useApiMutation(
    async () => {
      if (!meta) throw new Error(t("admin.agentNotLoaded"));
      return saveAgentConfig({
        values: patch,
        version: meta.version,
        apiKey: apiKey || undefined,
        clearApiKey: clearKey,
      });
    },
    {
      onSuccess: (result) => {
        const overridden = result.env_overridden ?? [];
        toast.success(
          overridden.length
            ? t("admin.agentSavedOverridden", { keys: overridden.join(", ") })
            : t("admin.agentSaved"),
        );
        setApiKey("");
        setClearKey(false);
        setProbe(null);
        /**
         * 用响应里的 version 与已提交的 values 就地更新缓存。
         *
         * 只依赖 refetch 会有两个问题：一是重新拉取可能赶在写事务可见之前，
         * 界面上刚改的值又跳回旧值；二是版本不立即推进，用户连续保存第二次
         * 必然撞 409。响应本身就是写入结果的权威回执，直接用。
         */
        queryClient.setQueryData<AgentConfigView>(["admin", "agent", "config"], (previous) => {
          if (!previous) return previous;
          return {
            config: { ...previous.config, ...patch },
            meta: {
              ...previous.meta,
              version: result.version,
              source: {
                ...previous.meta.source,
                ...Object.fromEntries(Object.keys(patch).map((key) => [key, "db"])),
              },
              key_state: result.key_state ?? previous.meta.key_state,
            },
          };
        });
      },
      onError: (error) => toast.error(error.message),
    },
  );

  const probeMutation = useApiMutation<AgentProbeResult, void>(
    async () =>
      probeAgentConnection({
        // 用草稿值探测：切换供应商后先验证再保存，否则测的是上一次的端点
        provider: draftProvider.trim() || undefined,
        baseUrl: debouncedBaseUrl.trim() || undefined,
        model: (draft.model ?? "").trim() || undefined,
      }),
    {
      onSuccess: (result) => {
        setProbe(result);
        if (result.ok) toast.success(t("admin.agentProbeOk", { ms: result.latency_ms ?? "—" }));
        else toast.error(result.error || t("admin.agentProbeFailed"));
      },
      onError: (error) => toast.error(error.message),
    },
  );

  if (configQuery.error) {
    return (
      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <p className="text-muted-2 text-xs">{configQuery.error.message}</p>
      </section>
    );
  }

  if (configQuery.isPending || !meta) {
    return (
      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border p-4">
        <SkeletonRows rows={6} leading="none" meta={false} rowClassName="px-0 py-2.5" />
      </section>
    );
  }

  const keyState = meta.key_state;
  const editable = new Set(meta.editable_keys);
  const restartKeys = new Set(meta.restart_keys);

  return (
    <div className="flex flex-col gap-3.5">
      {/* 连接与模型：最常改的一组，独占一张卡 */}
      <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border">
        <div className="border-edge-1 flex flex-wrap items-center gap-3 border-b px-4 py-3">
          <h3 className="text-bone text-sm font-semibold">{t("admin.agentConnection")}</h3>
          <span className="text-faint text-2xs">
            {t("admin.agentKeyState")}
            <span className={keyState.configured ? "text-sage" : "text-amber-2"}>
              {keyState.configured ? t("admin.configured") : t("admin.notConfigured")}
            </span>
            {keyState.source !== "unset" ? (
              <span className="text-faint font-mono"> · {keyState.source}</span>
            ) : null}
            {keyState.decrypt_failed ? (
              <span className="text-rose"> · {t("admin.agentKeyDecryptFailed")}</span>
            ) : null}
          </span>
          <Button
            variant="outline"
            size="sm"
            type="button"
            className="ml-auto"
            disabled={probeMutation.isPending}
            onClick={() => probeMutation.mutate()}
          >
            <PlugZap className="size-4" aria-hidden="true" />
            {t("admin.agentProbe")}
          </Button>
        </div>

        <div className="grid gap-3 px-4 py-3 sm:grid-cols-2">
          {GROUPS[0]!.fields.map((key) => (
            <ConfigField
              key={key}
              name={key}
              value={draft[key] ?? ""}
              source={meta.source[key]}
              editable={editable.has(key)}
              restart={restartKeys.has(key)}
              providers={toProviderOptions(providersQuery.data ?? [])}
              modelOptions={modelsQuery.data?.models ?? []}
              onChange={(next) =>
                key === "provider" ? onProviderChange(next) : setDraft((prev) => ({ ...prev, [key]: next }))
              }
            />
          ))}
        </div>

        {/* 密钥：独立于配置草稿，提交后不回显 */}
        <div className="border-edge-1 border-t px-4 py-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-[240px] flex-1 flex-col gap-1">
              <span className="text-muted-2 text-2xs font-semibold tracking-[0.12em] uppercase">
                {t("admin.agentApiKey")}
              </span>
              <Input
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  if (event.target.value) setClearKey(false);
                }}
                placeholder={t("admin.agentApiKeyPlaceholder")}
                className="h-8 font-mono text-xs"
                autoComplete="off"
              />
            </label>
            <label className="text-muted-2 flex items-center gap-1.5 pb-2 text-xs">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(event) => {
                  setClearKey(event.target.checked);
                  if (event.target.checked) setApiKey("");
                }}
                className="accent-amber size-3"
              />
              {t("admin.agentClearKey")}
            </label>
          </div>
          <p className="text-faint mt-1.5 text-2xs leading-relaxed">{t("admin.agentApiKeyHint")}</p>
        </div>

        {probe ? <ProbeResult result={probe} /> : null}

        <div className="border-edge-2 bg-ink-850/80 flex flex-wrap items-center gap-2.5 border-t px-4 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-2">
            <Lamp tone={pendingCount ? "warn" : "good"} />
            {pendingCount
              ? t("admin.agentPending", { count: pendingCount })
              : t("admin.agentNoPending")}
          </span>
          <span className="text-muted-2 ml-auto text-2xs">
            {t("admin.agentVersion", { version: meta.version })}
          </span>
          <Button
            size="sm"
            type="button"
            disabled={!pendingCount || saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            {t("admin.agentSave")}
          </Button>
        </div>
      </section>

      {/* 工具与上下文上限、配额与运维：字段多但少改，各一张卡 */}
      {GROUPS.slice(1).map((group) => (
        <section
          key={group.key}
          className="border-edge-1 bg-ink-850/40 rounded-[10px] border"
        >
          <div className="border-edge-1 border-b px-4 py-3">
            <h3 className="text-bone text-sm font-semibold">
              {group.key === "limits" ? t("admin.agentLimits") : t("admin.agentOps")}
            </h3>
          </div>
          <div className="grid gap-3 px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
            {group.fields.map((key) => (
              <ConfigField
                key={key}
                name={key}
                value={draft[key] ?? ""}
                source={meta.source[key]}
                editable={editable.has(key)}
                restart={restartKeys.has(key)}
                providers={[]}
                modelOptions={[]}
                onChange={(next) => setDraft((prev) => ({ ...prev, [key]: next }))}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}


/** 探测结果行：连通性失败是软失败（200 + ok=false），就地展示错误码。 */
function ProbeResult({ result }: { result: AgentProbeResult }) {
  const { t } = useTranslation();
  return (
    <div className="border-edge-1 flex flex-wrap items-center gap-2 border-t px-4 py-2.5 text-xs">
      <Lamp tone={result.ok ? "good" : "bad"} />
      <span className={result.ok ? "text-sage" : "text-rose"}>
        {result.ok ? t("admin.agentProbeOk", { ms: result.latency_ms ?? "—" }) : result.error_code || t("admin.agentProbeFailed")}
      </span>
      {result.base_url ? (
        <span className="text-faint font-mono text-2xs">{result.base_url}</span>
      ) : null}
      {result.model ? <span className="text-faint font-mono text-2xs">{result.model}</span> : null}
      {result.error ? <span className="text-muted-2 min-w-0 flex-1 truncate">{result.error}</span> : null}
    </div>
  );
}