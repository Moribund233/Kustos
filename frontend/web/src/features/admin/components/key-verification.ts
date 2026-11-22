/**
 * 未保存密钥的前置校验：把「存得进但用不了」挡在保存动作之前。
 *
 * 后台保存密钥时只校验形态（仅可打印 ASCII），这挡不住抄错一位、粘漏一段的
 * 密钥——它们能顺利落库，直到发起对话才在 `Authorization` 头上暴露。所以在
 * 用户输完密钥后先拿这份**未落库**的明文真实探一次上游，用结论决定是否允许
 * 保存。
 *
 * 只有两类结论可以拦：形态非法、上游明确拒绝凭证。它们由上游或本地规则给出，
 * 与网络状况无关。超时、DNS 失败、上游 5xx 都只是「这次没探成」，不能据此
 * 阻止用户保存配置——否则离线环境下连改 base_url 都做不了。
 */

/** 探测结果里代表「密钥确定不可用」的错误码（其余按"没探成"处理） */
const REJECTING_CODES = new Set(["agent_upstream_auth_rejected", "agent_key_invalid"]);

/** 探测结论：是否应阻止保存 */
export function blocksSave(errorCode: string | null | undefined): boolean {
  return REJECTING_CODES.has(String(errorCode ?? ""));
}

/** 探测结论的一句话摘要（渲染用；空值表示还没探出结果） */
export function verificationMessage(
  result: { ok: boolean; error_code?: string | null; error?: string | null } | null | undefined,
): { tone: "ok" | "bad" | "muted"; errorCode: string | null; detail: string } | null {
  if (!result) return null;
  const errorCode = result.error_code ?? null;
  if (result.ok) return { tone: "ok", errorCode, detail: "" };
  return {
    tone: blocksSave(errorCode) ? "bad" : "muted",
    errorCode,
    detail: String(result.error ?? errorCode ?? ""),
  };
}
