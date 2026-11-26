/**
 * Agent 步骤 DTO → 页面轨迹的纯映射。
 *
 * 后端 `agent_controller._step_dict` 的 `data` 是 JSON 原文字符串，
 * 这里负责解析、合并工具调用与结果，并过滤掉合法的空步骤。
 */
import type { RunStep, ToolStep } from "@/features/agent/types";
import i18n from "@/lib/i18n";

/** 步骤列表的 query key，REST 与 WS 共用，避免两处写死漂移。 */
export const agentStepsKey = (repoId: string, jobId: string) =>
  ["agent-job-steps", repoId, jobId] as const;

/** 步骤 DTO（data 是 JSON 原文字符串）。 */
export interface AgentStepDto {
  seq: number;
  type: string;
  name: string | null;
  content: string | null;
  data: string | null;
}

/** JSON 参数对象 → 键值对行；长值截断，避免撑爆 well 块。 */
export function argRows(raw: unknown): [string, string][] {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return Object.entries(raw).map(([key, value]): [string, string] => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return [key, text.length > 160 ? `${text.slice(0, 160)}…` : text];
    });
  }
  return raw == null ? [] : [["args", String(raw)]];
}

function parseData(data: string | null): unknown {
  if (!data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

/** 工具结果摘要：错误直出，其余压成单行预览。 */
function resultSummary(data: unknown): string {
  if (data && typeof data === "object" && !Array.isArray(data) && "error" in data) {
    return String((data as { error: unknown }).error);
  }
  const text = typeof data === "string" ? data : JSON.stringify(data) ?? "";
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/** 后端步骤序列 → 页面轨迹：tool_call 与紧随的同名 tool_result 合并为一步。 */
export function mapSteps(dtos: AgentStepDto[], jobStatus: string): RunStep[] {
  const steps: RunStep[] = [];
  for (const dto of dtos) {
    if (dto.type === "user") continue; // 提问已是气泡本身
    if (dto.type === "tool_call") {
      steps.push({ type: "tool", name: dto.name ?? "tool", args: argRows(parseData(dto.data)), result: "" });
    } else if (dto.type === "tool_result") {
      // 拒绝路径不产生 tool_call，单独落一条备注；批准路径补到对应调用步上
      const call = [...steps]
        .reverse()
        .find((step): step is ToolStep => step.type === "tool" && step.name === dto.name && !step.result);
      const summary = i18n.t("agent.toolResultSummary", {
        name: dto.name ?? i18n.t("agent.toolFallback"),
        summary: resultSummary(parseData(dto.data)),
      });
      if (call) call.result = resultSummary(parseData(dto.data));
      else steps.push({ type: "note", content: summary });
    } else if (dto.type === "approval_required") {
      // 仅作业仍挂起时渲染成待审批步；已决策后由后续 tool_result 讲述
      if (jobStatus === "awaiting_approval") {
        const data = parseData(dto.data);
        const args = data && typeof data === "object" && "arguments" in data ? (data as { arguments: unknown }).arguments : data;
        steps.push({
          type: "tool",
          name: dto.name ?? i18n.t("agent.writeTool"),
          args: argRows(args),
          result: i18n.t("agent.statusAwaitingApproval"),
          pending: true,
        });
      }
    } else if (dto.type === "reasoning") {
      // 模型先思考再调用工具：思考单独成步，默认展示
      if (dto.content?.trim()) steps.push({ type: "reasoning", content: dto.content });
    } else if (dto.type === "assistant") {
      // 只发工具调用的轮次 content 为空，工具调用行已能讲述该步，跳过空框
      if (dto.content?.trim()) steps.push({ type: "assistant", content: dto.content });
    } else if (dto.type === "error") {
      steps.push({ type: "error", content: dto.content ?? i18n.t("agent.runFailed") });
    }
  }
  return steps;
}
