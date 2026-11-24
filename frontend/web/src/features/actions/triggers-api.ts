import { api } from "@/lib/api/client";
import type { components } from "@kustos/api/schema";

/**
 * Agent 触发器（"值守"规则）对接层。
 *
 * 契约类型直接取自生成的 OpenAPI schema——trigger 端点都有 response_model，
 * 因此这里不再像旧 agent jobs 那样写本地 interface，响应体天然类型安全。
 */

export type Trigger = components["schemas"]["TriggerResponse"];
export type CreateTriggerInput = components["schemas"]["CreateTriggerRequest"];
export type UpdateTriggerInput = components["schemas"]["UpdateTriggerRequest"];

/** 支持的触发事件（与后端 VALID_EVENT_TYPES 对齐）。 */
export const TRIGGER_EVENTS = ["push", "build_failed", "schedule"] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

function fail(error: unknown): Error {
  const detail = (error as { detail?: string } | null | undefined)?.detail;
  return new Error(typeof detail === "string" ? detail : "请求失败，请稍后重试。");
}

/** 列出当前仓库的触发规则。 */
export async function fetchTriggers(repoId: string): Promise<Trigger[]> {
  const res = await api.GET("/api/v1/repositories/{repo_id}/agent/triggers", {
    params: { path: { repo_id: repoId } },
  });
  if (res.error) throw fail(res.error);
  return (res.data?.triggers ?? []) as Trigger[];
}

/** 新建一条触发规则。 */
export async function createTrigger(repoId: string, input: CreateTriggerInput): Promise<Trigger> {
  const res = await api.POST("/api/v1/repositories/{repo_id}/agent/triggers", {
    params: { path: { repo_id: repoId } },
    body: input,
  });
  if (res.error) throw fail(res.error);
  return res.data as Trigger;
}

/** 更新规则（全可选字段，只传要改的键；target_room_id=null 清空回帖房间）。 */
export async function updateTrigger(
  repoId: string,
  triggerId: string,
  patch: UpdateTriggerInput,
): Promise<Trigger> {
  const res = await api.PATCH("/api/v1/repositories/{repo_id}/agent/triggers/{trigger_id}", {
    params: { path: { repo_id: repoId, trigger_id: triggerId } },
    body: patch,
  });
  if (res.error) throw fail(res.error);
  return res.data as Trigger;
}

/** 删除一条规则，返回被删对象。 */
export async function deleteTrigger(repoId: string, triggerId: string): Promise<Trigger> {
  const res = await api.DELETE("/api/v1/repositories/{repo_id}/agent/triggers/{trigger_id}", {
    params: { path: { repo_id: repoId, trigger_id: triggerId } },
  });
  if (res.error) throw fail(res.error);
  return res.data as Trigger;
}
