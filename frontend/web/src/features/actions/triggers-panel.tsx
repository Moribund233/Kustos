import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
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
import { Switch } from "@/components/ui/switch";
import { useApiQuery } from "@/lib/api/hooks";
import type { RoomDto } from "@/features/chat/types";
import { api } from "@/lib/api/client";
import { useRepoStore } from "@/stores/repo-store";
import { FactList, RailBlock } from "@/components/kit/kit";

import {
  TRIGGER_EVENTS,
  createTrigger,
  deleteTrigger,
  fetchTriggers,
  updateTrigger,
  type Trigger,
  type TriggerEvent,
} from "./triggers-api";

const QUERY_KEY = "agent-triggers";

/** 事件类型的展示名（i18n 键后缀与 TRIGGER_EVENTS 对齐）。 */
const EVENT_I18N: Record<TriggerEvent, string> = {
  push: "triggerEventPush",
  build_failed: "triggerEventBuildFailed",
  schedule: "triggerEventSchedule",
};

interface Draft {
  event_type: TriggerEvent;
  prompt_template: string;
  target_room_id: string;
  min_interval_seconds: number;
  enabled: boolean;
}

const emptyDraft = (): Draft => ({
  event_type: "push",
  prompt_template: "",
  target_room_id: "",
  min_interval_seconds: 0,
  enabled: true,
});

/**
 * Actions 页右缘 dock 的「值守规则」面板。
 *
 * 规则是 Agent 的自动化触发器（push / 构建失败 / 定时巡航），命中后 Agent
 * 以只读作业运行并终态回帖。这里做 CRUD，总开关由管理员在 Agent 配置里控制；
 * 面板顶部给出提示，避免"建了规则却不生效"的困惑。
 */
export function TriggersPanel() {
  const { t } = useTranslation();
  const repo = useRepoStore((state) => state.current);
  const repoId = repo?.id;

  const [editing, setEditing] = useState<Trigger | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);

  const triggersQuery = useApiQuery<Trigger[]>({
    queryKey: [QUERY_KEY, repoId ?? ""],
    queryFn: () => fetchTriggers(repoId ?? ""),
    enabled: Boolean(repoId),
  });

  // 回帖房间下拉：当前用户已加入的活跃房间，前端按仓库过滤。
  const roomsQuery = useApiQuery<RoomDto[]>({
    queryKey: ["rooms"],
    queryFn: async () => {
      const res = await api.GET("/api/v1/rooms");
      return (res.data ?? []) as RoomDto[];
    },
  });
  const rooms = (roomsQuery.data ?? []).filter(
    (room) => !room.repository_id || room.repository_id === repoId,
  );

  const openNew = () => {
    setEditing(null);
    setDraft(emptyDraft());
    setFormOpen(true);
  };

  const openEdit = (trigger: Trigger) => {
    setEditing(trigger);
    setDraft({
      event_type: (TRIGGER_EVENTS.includes(trigger.event_type as TriggerEvent)
        ? trigger.event_type
        : "push") as TriggerEvent,
      prompt_template: trigger.prompt_template,
      target_room_id: trigger.target_room_id ?? "",
      min_interval_seconds: trigger.min_interval_seconds,
      enabled: trigger.enabled,
    });
    setFormOpen(true);
  };

  const save = async () => {
    if (!repoId || !draft.prompt_template.trim()) return;
    setSaving(true);
    try {
      const body = {
        event_type: draft.event_type,
        prompt_template: draft.prompt_template.trim(),
        target_room_id: draft.target_room_id || null,
        min_interval_seconds: draft.min_interval_seconds,
        enabled: draft.enabled,
      };
      if (editing) {
        await updateTrigger(repoId, editing.id, body);
      } else {
        await createTrigger(repoId, body);
      }
      toast.success(t("actions.triggerSaved"));
      await triggersQuery.refetch();
      setFormOpen(false);
      setEditing(null);
    } catch {
      toast.error(t("actions.triggerFailed"));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (trigger: Trigger) => {
    if (!repoId) return;
    try {
      await deleteTrigger(repoId, trigger.id);
      toast.success(t("actions.triggerDeleted"));
      await triggersQuery.refetch();
    } catch {
      toast.error(t("actions.triggerFailed"));
    }
  };

  const toggle = async (trigger: Trigger, enabled: boolean) => {
    if (!repoId) return;
    try {
      await updateTrigger(repoId, trigger.id, { enabled });
      await triggersQuery.refetch();
    } catch {
      toast.error(t("actions.triggerFailed"));
    }
  };

  if (formOpen) {
    return (
      <>
        <RailBlock title={editing ? t("actions.triggerEdit") : t("actions.triggerNew")}>
          <label className="text-muted-2 mb-1.5 block text-2xs">{t("actions.triggerEvent")}</label>
          <Select
            value={draft.event_type}
            onValueChange={(value) => setDraft((d) => ({ ...d, event_type: value as TriggerEvent }))}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRIGGER_EVENTS.map((event) => (
                <SelectItem key={event} value={event}>
                  {t(`actions.${EVENT_I18N[event]}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <label className="text-muted-2 mt-3 mb-1.5 block text-2xs">{t("actions.triggerPrompt")}</label>
          <textarea
            value={draft.prompt_template}
            onChange={(event) => setDraft((d) => ({ ...d, prompt_template: event.target.value }))}
            rows={4}
            className="border-edge-2 bg-ink-850 text-bone-2 placeholder:text-muted-2 w-full resize-y rounded-md border px-2.5 py-2 text-xs"
            placeholder={t("actions.triggerPromptHint")}
          />

          <label className="text-muted-2 mt-3 mb-1.5 block text-2xs">{t("actions.triggerRoom")}</label>
          <Select
            value={draft.target_room_id || "none"}
            onValueChange={(value) =>
              setDraft((d) => ({ ...d, target_room_id: value === "none" ? "" : value }))
            }
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("actions.triggerRoomNone")}</SelectItem>
              {rooms.map((room) => (
                <SelectItem key={room.id} value={room.id}>
                  {room.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <label className="text-muted-2 mt-3 mb-1.5 block text-2xs">{t("actions.triggerInterval")}</label>
          <Input
            type="number"
            min={0}
            value={draft.min_interval_seconds}
            onChange={(event) =>
              setDraft((d) => ({
                ...d,
                min_interval_seconds: Math.max(0, Number(event.target.value) || 0),
              }))
            }
            className="h-8"
          />

          <div className="mt-3 flex items-center justify-between">
            <span className="text-muted-2 text-2xs">{t("actions.triggerEnabled")}</span>
            <Switch
              checked={draft.enabled}
              onCheckedChange={(checked) => setDraft((d) => ({ ...d, enabled: checked }))}
            />
          </div>

          <div className="mt-4 flex gap-2">
            <Button size="sm" onClick={save} disabled={saving || !draft.prompt_template.trim()}>
              {t("actions.triggerSave")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setFormOpen(false);
                setEditing(null);
              }}
            >
              {t("actions.triggerCancel")}
            </Button>
          </div>
        </RailBlock>
      </>
    );
  }

  const triggers = triggersQuery.data ?? [];
  return (
    <>
      <RailBlock>
        <p className="text-muted-2 text-xs leading-relaxed">{t("actions.triggerHint")}</p>
        <Button size="sm" className="mt-3 w-full" onClick={openNew} disabled={!repoId}>
          <Plus className="size-3.5" aria-hidden="true" />
          {t("actions.triggerNew")}
        </Button>
      </RailBlock>

      {triggersQuery.isLoading ? (
        <RailBlock>
          <p className="text-muted-2 text-xs">{t("common.loading")}</p>
        </RailBlock>
      ) : triggers.length === 0 ? (
        <RailBlock>
          <p className="text-muted-2 text-xs leading-relaxed">{t("actions.triggerEmpty")}</p>
        </RailBlock>
      ) : (
        triggers.map((trigger) => (
          <RailBlock key={trigger.id}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-bone-2 text-xs font-medium">
                  {t(`actions.${EVENT_I18N[trigger.event_type as TriggerEvent] ?? EVENT_I18N.push}`)}
                </p>
                <p className="text-muted-2 mt-1 line-clamp-2 text-2xs break-words">
                  {trigger.prompt_template}
                </p>
              </div>
              <Switch
                checked={trigger.enabled}
                onCheckedChange={(checked) => toggle(trigger, checked)}
              />
            </div>
            <div className="mt-2.5">
              <FactList
                items={[
                  {
                    key: t("actions.triggerInterval"),
                    value: `${trigger.min_interval_seconds}s`,
                  },
                  {
                    key: t("actions.triggerLastFired"),
                    value: trigger.last_fired_at
                      ? new Date(trigger.last_fired_at).toLocaleString()
                      : t("actions.triggerNeverFired"),
                  },
                ]}
              />
            </div>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={() => openEdit(trigger)}
                className="text-muted-2 hover:text-bone inline-flex items-center gap-1 text-2xs transition-colors"
              >
                <Pencil className="size-3" aria-hidden="true" />
                {t("actions.triggerEdit")}
              </button>
              <button
                type="button"
                onClick={() => remove(trigger)}
                className="text-muted-2 hover:text-rose inline-flex items-center gap-1 text-2xs transition-colors"
              >
                <Trash2 className="size-3" aria-hidden="true" />
                {t("actions.triggerDelete")}
              </button>
            </div>
          </RailBlock>
        ))
      )}
    </>
  );
}
