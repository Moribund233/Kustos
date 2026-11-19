import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Lamp } from "@/components/kit/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonRows } from "@/components/kit/skeletons";

import { useApiMutation, useApiQuery } from "@/lib/api/hooks";
import { ConfigField } from "@/features/admin/components/config-field";
import {
  coerceConfigInput,
  toConfigDraft,
} from "@/features/admin/components/config-values";
import {
  fetchSearchConfig,
  saveSearchConfig,
  type SearchConfigView,
} from "@/features/admin/api";

/**
 * 搜索 / embedding 配置面板（`/api/app/search/*`）。
 *
 * 只有 6 个键可写（embedding_enabled / model / base_url / dim / api_key_env /
 * timeout），其余 22 个是索引与分块调参，后端不开放通用写入——那些键在
 * 界面上按只读展示，避免给出会 422 的输入框。
 *
 * embedding key 与 LLM key 是**两套独立密钥**（分端点、分白名单、分密钥），
 * 因此这里有自己的密钥输入，不共用 Agent 面板那个。
 */

/** 分组只影响展示：可写组在前，只读的索引/分块参数折叠在后。 */
const WRITABLE_GROUP = [
  "embedding_enabled",
  "embedding_model",
  "embedding_base_url",
  "embedding_dim",
  "embedding_api_key_env",
  "embedding_timeout",
];

type Draft = Record<string, string>;

export function SearchConfigPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const configQuery = useApiQuery<SearchConfigView>({
    queryKey: ["admin", "search", "config"],
    queryFn: fetchSearchConfig,
  });

  const [draft, setDraft] = useState<Draft>({});
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);

  const config = useMemo(() => configQuery.data?.config ?? {}, [configQuery.data]);
  const meta = configQuery.data?.meta;

  useEffect(() => {
    if (configQuery.data) setDraft(toConfigDraft(configQuery.data.config));
  }, [configQuery.data]);

  const patch = useMemo(() => {
    if (!configQuery.data) return {} as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, input] of Object.entries(draft)) {
      if (String(config[key] ?? "") === input) continue;
      out[key] = coerceConfigInput(config[key], input);
    }
    return out;
  }, [draft, config, configQuery.data]);

  const pendingCount = Object.keys(patch).length + (apiKey ? 1 : 0) + (clearKey ? 1 : 0);

  const saveMutation = useApiMutation(
    async () => {
      if (!meta) throw new Error(t("admin.searchNotLoaded"));
      return saveSearchConfig({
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
            ? t("admin.searchSavedOverridden", { keys: overridden.join(", ") })
            : t("admin.searchSaved"),
        );
        setApiKey("");
        setClearKey(false);
        // 与 Agent 面板同理：用响应回执就地更新，连续保存不撞 409
        queryClient.setQueryData<SearchConfigView>(["admin", "search", "config"], (previous) => {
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
        <SkeletonRows rows={4} leading="none" meta={false} rowClassName="px-0 py-2.5" />
      </section>
    );
  }

  const editable = new Set(meta.editable_keys);
  const keyState = meta.key_state;
  const readonlyKeys = Object.keys(config).filter((key) => !editable.has(key));

  return (
    <section className="border-edge-1 bg-ink-850/40 rounded-[10px] border">
      <div className="border-edge-1 flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <h3 className="text-bone text-sm font-semibold">{t("admin.searchEmbedding")}</h3>
        <span className="text-faint text-2xs">
          {t("admin.agentKeyState")}
          <span className={keyState.configured ? "text-sage" : "text-amber-2"}>
            {keyState.configured ? t("admin.configured") : t("admin.notConfigured")}
          </span>
          {keyState.source !== "unset" ? (
            <span className="text-faint font-mono"> · {keyState.source}</span>
          ) : null}
        </span>
        <span className="text-faint ml-auto text-2xs">
          {t("admin.searchWritableCount", { count: editable.size })}
        </span>
      </div>

      <div className="grid gap-3 px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
        {WRITABLE_GROUP.filter((key) => key in config).map((key) => (
          <ConfigField
            key={key}
            name={key}
            value={draft[key] ?? ""}
            source={meta.source[key]}
            editable={editable.has(key)}
            restart={meta.restart_keys.includes(key)}
            onChange={(next) => setDraft((prev) => ({ ...prev, [key]: next }))}
          />
        ))}
      </div>

      <div className="border-edge-1 border-t px-4 py-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-[240px] flex-1 flex-col gap-1">
            <span className="text-muted-2 text-2xs font-semibold tracking-[0.12em] uppercase">
              {t("admin.searchEmbeddingKey")}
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
        <p className="text-faint mt-1.5 text-2xs leading-relaxed">{t("admin.searchKeyHint")}</p>
      </div>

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

      {/* 只读的索引/分块调参：后端不开放写入，列出来供排查用 */}
      <details className="border-edge-1 border-t px-4 py-2.5">
        <summary className="text-muted-2 cursor-pointer text-xs">
          {t("admin.searchReadonlyTitle", { count: readonlyKeys.length })}
        </summary>
        <div className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
          {readonlyKeys.map((key) => (
            <div key={key} className="flex min-w-0 items-baseline gap-2 text-2xs">
              <span className="text-faint truncate font-mono">{key}</span>
              <span className="text-muted-2 ml-auto truncate font-mono">
                {String(config[key] ?? "—")}
              </span>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
