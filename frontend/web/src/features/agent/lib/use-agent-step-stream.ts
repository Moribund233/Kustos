/**
 * Agent 步骤与增量的 WebSocket 订阅。
 *
 * 后端在每步 checkpoint 时经 `/ws/` 推 `agent_step`，
 * 流式阶段另推 `agent_delta`（kind = reasoning | answer）。这里把步骤写进
 * React Query 缓存、把增量留在本地状态供打字机显示；REST 轮询仍是降级兜底。
 */
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { getAccessToken } from "@kustos/api/client";

import { WsClient, wsPath } from "@/lib/realtime/ws-client";

import { agentStepsKey, type AgentStepDto } from "./trace";

export interface AgentDeltas {
  reasoning: string;
  answer: string;
}

/** 两种 WS 事件的联合形态；用可选字段避免交叉类型把 type 收窄成 never。 */
interface AgentEvent {
  type?: string;
  job_id?: string;
  seq?: number;
  step_type?: string;
  name?: string | null;
  content?: string | null;
  data?: string | null;
  kind?: "reasoning" | "answer";
  delta?: string;
}

const EMPTY: AgentDeltas = { reasoning: "", answer: "" };

export function useAgentStepStream(
  repoId: string,
  jobId: string | undefined,
  active: boolean,
): AgentDeltas {
  const queryClient = useQueryClient();
  const [deltas, setDeltas] = useState<AgentDeltas>(EMPTY);

  useEffect(() => {
    setDeltas(EMPTY);
    if (!jobId || !getAccessToken()) return;

    const client = new WsClient({
      path: wsPath("/ws/"),
      token: () => getAccessToken() ?? "",
      onMessage: (raw) => {
        const event = (raw ?? {}) as AgentEvent;
        if (event.job_id !== jobId) return;

        if (event.type === "agent_delta" && event.kind && event.delta) {
          const text = event.delta;
          setDeltas((prev) =>
            event.kind === "reasoning"
              ? { ...prev, reasoning: prev.reasoning + text }
              : { ...prev, answer: prev.answer + text },
          );
          return;
        }
        if (event.type !== "agent_step") return;

        const step: AgentStepDto = {
          seq: event.seq!,
          type: event.step_type!,
          name: event.name ?? null,
          content: event.content ?? null,
          data: event.data ?? null,
        };
        queryClient.setQueryData<AgentStepDto[]>(agentStepsKey(repoId, jobId), (prev = []) => {
          if (prev.some((item) => item.seq === step.seq)) return prev;
          return [...prev, step].sort((a, b) => a.seq - b.seq);
        });
        // 定稿步骤已落缓存，清掉对应增量避免同一段文字显示两遍
        setDeltas((prev) => ({
          reasoning: step.type === "reasoning" ? "" : prev.reasoning,
          answer: step.type === "assistant" ? "" : prev.answer,
        }));
      },
    });

    client.connect();
    return () => client.close();
  }, [queryClient, repoId, jobId]);

  useEffect(() => {
    if (!active) setDeltas(EMPTY);
  }, [active]);

  return deltas;
}
