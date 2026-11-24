import { describe, expect, it } from "vitest";

import { abbreviatedTokens, sumUsage, usageShares, type TurnUsage } from "@/features/agent/lib/session-usage";

/**
 * 会话用量聚合。
 *
 * 逐轮展示用量是错的：同一会话每轮都要重塞会话摘要，读者看到的是一串递增的
 * 单轮数字，拿不到「这次对话总共花了多少」。这里钉住累计口径与几个边界。
 */

function turn(overrides: Partial<TurnUsage> = {}): TurnUsage {
  return {
    prompt_tokens: 0,
    completion_tokens: 0,
    cached_tokens: 0,
    duration_seconds: 0,
    status: "succeeded",
    ...overrides,
  };
}

describe("sumUsage", () => {
  it("空会话得到全零而不是 NaN", () => {
    const usage = sumUsage([]);
    expect(usage.turns).toBe(0);
    expect(usage.total).toBe(0);
    expect(usage.cacheHitRate).toBe(0);
    expect(usage.averageSeconds).toBe(0);
  });

  it("按轮累加提示词与回答", () => {
    const usage = sumUsage([
      turn({ prompt_tokens: 1000, completion_tokens: 200 }),
      turn({ prompt_tokens: 5000, completion_tokens: 300 }),
    ]);
    expect(usage.turns).toBe(2);
    expect(usage.prompt).toBe(6000);
    expect(usage.completion).toBe(500);
    expect(usage.total).toBe(6500);
  });

  it("缓存是提示词的子集，不计入总量", () => {
    const usage = sumUsage([turn({ prompt_tokens: 1000, cached_tokens: 400, completion_tokens: 100 })]);
    // 合计只到 1100，缓存不额外加
    expect(usage.total).toBe(1100);
    expect(usage.cached).toBe(400);
    expect(usage.uncachedPrompt).toBe(600);
    expect(usage.cacheHitRate).toBeCloseTo(0.4);
  });

  it("上游给出比提示词更大的缓存值时按提示词封顶", () => {
    const usage = sumUsage([turn({ prompt_tokens: 100, cached_tokens: 900 })]);
    expect(usage.cached).toBe(100);
    expect(usage.uncachedPrompt).toBe(0);
    expect(usage.cacheHitRate).toBe(1);
  });

  it("负数与脏值按 0 计，不污染合计", () => {
    const usage = sumUsage([turn({ prompt_tokens: -50, completion_tokens: 100, duration_seconds: -3 })]);
    expect(usage.prompt).toBe(0);
    expect(usage.completion).toBe(100);
    expect(usage.totalSeconds).toBe(0);
  });

  it("按状态分别统计成功与失败轮次", () => {
    const usage = sumUsage([
      turn({ status: "succeeded" }),
      turn({ status: "failed" }),
      turn({ status: "cancelled" }),
      turn({ status: "running" }),
    ]);
    expect(usage.turns).toBe(4);
    expect(usage.succeeded).toBe(1);
    expect(usage.failed).toBe(1);
  });

  it("累计耗时与平均耗时", () => {
    const usage = sumUsage([
      turn({ duration_seconds: 4 }),
      turn({ duration_seconds: 8 }),
    ]);
    expect(usage.totalSeconds).toBe(12);
    expect(usage.averageSeconds).toBe(6);
  });
});

describe("usageShares", () => {
  it("三段占比之和为 1", () => {
    const shares = usageShares(
      sumUsage([turn({ prompt_tokens: 600, cached_tokens: 200, completion_tokens: 400 })]),
    );
    // 纯提示词 400 / 缓存 200 / 回答 400 → 总量 1000
    expect(shares.promptOnly + shares.cached + shares.completion).toBeCloseTo(1);
    expect(shares.cached).toBeCloseTo(0.2);
  });

  it("全零时不产生 NaN", () => {
    const shares = usageShares(sumUsage([]));
    expect(shares.promptOnly).toBe(0);
    expect(shares.cached).toBe(0);
    expect(shares.completion).toBe(0);
  });
});

describe("abbreviatedTokens", () => {
  it("小于一千原样显示", () => {
    expect(abbreviatedTokens(0)).toBe("0");
    expect(abbreviatedTokens(999)).toBe("999");
  });

  it("过千折算 k", () => {
    expect(abbreviatedTokens(14352)).toBe("14.4k");
    expect(abbreviatedTokens(1000)).toBe("1.0k");
  });
});
