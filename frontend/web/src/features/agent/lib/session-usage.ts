/**
 * 会话级用量聚合。
 *
 * 用量是**一次会话**的成本，不是单轮发言的成本：同一 AgentSession 下每轮都要
 * 把整个会话摘要重新塞进提示词，逐轮展示只会让读者看见一串「越来越贵」的数字，
 * 却拿不到「这次对话一共花了多少」这个真正要判断的事。因此把单轮的那个数字
 * 收进会话汇总，由右缘 dock 承载、弹窗展开明细。
 *
 * 只做纯计算，不碰 React：这样「同一会话怎么累计」可以被单测直接钉住。
 */

/** 聚合所需的每轮最小信息（对应后端 AgentJobDto 的用量字段）。 */
export interface TurnUsage {
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  /** 单轮耗时（秒）；未开跑为 0。 */
  duration_seconds: number;
  status: string;
}

export interface SessionUsage {
  /** 轮数（含失败轮）。 */
  turns: number;
  /** 成功作答的轮数。 */
  succeeded: number;
  /** 失败轮数。 */
  failed: number;
  prompt: number;
  completion: number;
  /** 提示词的子集，不是额外开销。 */
  cached: number;
  /** 提示词 + 回答：计费口径的合计。 */
  total: number;
  /** 明确未命中缓存的提示词（prompt − cached，不小于 0）。 */
  uncachedPrompt: number;
  /** 缓存命中率（占提示词的比例，0–1）；无提示词时按 0 处理。 */
  cacheHitRate: number;
  /** 累计耗时（秒）。 */
  totalSeconds: number;
  /** 平均每轮耗时（秒）；无完成轮时为 0。 */
  averageSeconds: number;
}

/** 按轮累计出会话用量。空数组得到全零，便于直接渲染。 */
export function sumUsage(turns: readonly TurnUsage[]): SessionUsage {
  let prompt = 0;
  let completion = 0;
  let cached = 0;
  let totalSeconds = 0;
  let succeeded = 0;
  let failed = 0;

  for (const turn of turns) {
    prompt += Math.max(0, turn.prompt_tokens || 0);
    completion += Math.max(0, turn.completion_tokens || 0);
    // 缓存是提示词的子集，防御上游偶尔给出大于 prompt 的脏值
    cached += Math.max(0, turn.cached_tokens || 0);
    totalSeconds += Math.max(0, turn.duration_seconds || 0);
    if (turn.status === "succeeded") succeeded += 1;
    else if (turn.status === "failed") failed += 1;
  }

  cached = Math.min(cached, prompt);
  const total = prompt + completion;

  return {
    turns: turns.length,
    succeeded,
    failed,
    prompt,
    completion,
    cached,
    total,
    uncachedPrompt: Math.max(0, prompt - cached),
    cacheHitRate: prompt > 0 ? cached / prompt : 0,
    totalSeconds: Math.round(totalSeconds),
    averageSeconds: turns.length > 0 ? Math.round(totalSeconds / turns.length) : 0,
  };
}

/** 用量条的三段占比（纯提示词 / 缓存 / 回答）；全零时返回全 0，避免除零。 */
export function usageShares(usage: SessionUsage): { promptOnly: number; cached: number; completion: number } {
  const denominator = Math.max(usage.total, 1);
  return {
    promptOnly: usage.uncachedPrompt / denominator,
    cached: usage.cached / denominator,
    completion: usage.completion / denominator,
  };
}

/** 千分位缩写：14352 → 14.4k；小于 1000 原样返回。 */
export function abbreviatedTokens(value: number): string {
  if (value < 1000) return String(Math.round(value));
  return `${(value / 1000).toFixed(1)}k`;
}
