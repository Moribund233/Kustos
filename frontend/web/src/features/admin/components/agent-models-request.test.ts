import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchAgentModels } from "@/features/admin/api";

/**
 * 模型发现的请求形状。
 *
 * 修复前 `/models` 只走 GET、只认库内密文：用户刚填入并验证通过的密钥在保存前
 * 拿不到任何模型，下拉锁死且无提示。这条链路必须有两个形态——
 * 有一次性密钥走 POST 体（不进 URL），没有则退回 GET（向后兼容）。
 */

function stubFetch(payload: unknown) {
  const calls: { url: string; method: string; body: string | null }[] = [];
  vi.stubGlobal("fetch", async (input: Request) => {
    // openapi-fetch 以 Request 对象调用，body 是流而非字符串，必须读出来
    const body = input.body ? await input.clone().text() : null;
    calls.push({
      url: String(input.url),
      method: input.method,
      body: body || null,
    });
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return calls;
}

describe("fetchAgentModels 的请求形态", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("带一次性密钥时走 POST，密钥在请求体、不在 URL", async () => {
    const calls = stubFetch({
      models: [{ id: "mimo-v2.6-pro" }, { id: "mimo-v2.6-flash" }],
      source: "remote",
      key_source: "request",
    });

    const result = await fetchAgentModels({
      provider: "xiaomi",
      baseUrl: "https://api.xiaomimimo.com/v1",
      apiKey: "sk-typed-now",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    const url = new URL(calls[0]!.url, "http://localhost");
    expect(url.pathname).toBe("/api/app/agent/models");
    // 密钥绝不能出现在 URL 里（会落访问日志与浏览器历史）
    expect(url.search).not.toContain("sk-typed-now");
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({
      provider: "xiaomi",
      base_url: "https://api.xiaomimimo.com/v1",
      api_key: "sk-typed-now",
    });
    expect(result.models).toEqual(["mimo-v2.6-pro", "mimo-v2.6-flash"]);
    expect(result.source).toBe("remote");
  });

  it("没有一次性密钥时仍是 GET + query", async () => {
    const calls = stubFetch({
      models: [{ id: "gpt-4o-mini" }],
      source: "static",
    });

    await fetchAgentModels({ provider: "openai" });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.body).toBeNull();
    const query = new URL(calls[0]!.url, "http://localhost").searchParams;
    expect(query.get("provider")).toBe("openai");
  });

  it("空模型列表返回空数组而不是 undefined", async () => {
    stubFetch({ models: [], source: "remote" });
    const result = await fetchAgentModels({ provider: "xiaomi", apiKey: "sk-x" });
    expect(result.models).toEqual([]);
  });
});
