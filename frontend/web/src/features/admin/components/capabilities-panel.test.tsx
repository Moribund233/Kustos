import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

/**
 * 日志清理的参数位置。
 *
 * ``POST /api/app/logs/cleanup`` 的保留天数是 FastAPI 的 **Query** 参数
 * （``keep_days``），不是请求体字段。放进 body 时后端会静默忽略它、按默认
 * 30 天执行——界面看起来成功，实际删错东西。这里断言真实请求 URL。
 */
describe("日志清理的 keep_days 参数", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("走 query 而不是 body", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      calls.push({ url: String(input.url), body: input.body });
      return new Response(
        JSON.stringify({ success: true, deleted_count: 1, keep_days: 7 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await api.POST("/api/app/logs/cleanup", {
      params: { query: { keep_days: 7 } },
    });

    expect(calls).toHaveLength(1);
    // 相对基址（VITE_API_URL 为空）时 url 就是 path + query
    const query = new URL(calls[0]!.url, "http://localhost").searchParams;
    expect(query.get("keep_days")).toBe("7");
    expect(calls[0]!.body).toBeNull();
  });
});