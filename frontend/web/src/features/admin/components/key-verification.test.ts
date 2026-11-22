import { describe, expect, it } from "vitest";

import { blocksSave, verificationMessage } from "@/features/admin/components/key-verification";

/**
 * 前置校验的判定边界。
 *
 * 真实事故：用户在密钥框里粘了一句中文需求，保存成功（旧实现不校验形态），
 * 之后每次对话都在构造 `Authorization` 头时抛 `UnicodeEncodeError`。修形态
 * 校验能挡住这一例，但抄错一位的 ASCII 密钥同样通过——所以分成两类结论。
 */
describe("blocksSave", () => {
  it("上游明确拒绝凭证时阻止保存", () => {
    expect(blocksSave("agent_upstream_auth_rejected")).toBe(true);
  });

  it("形态非法时阻止保存", () => {
    expect(blocksSave("agent_key_invalid")).toBe(true);
  });

  it("上游不可达时不阻止：网络抖动不该让配置改不了", () => {
    expect(blocksSave("agent_models_unavailable")).toBe(false);
  });

  it("缺密钥、未知 provider 等配置类错误不阻止", () => {
    expect(blocksSave("agent_key_missing")).toBe(false);
    expect(blocksSave("agent_provider_not_found")).toBe(false);
  });

  it("没有错误码（空值）不阻止", () => {
    expect(blocksSave(null)).toBe(false);
    expect(blocksSave(undefined)).toBe(false);
    expect(blocksSave("")).toBe(false);
  });
});

describe("verificationMessage", () => {
  it("尚未探测时没有结论", () => {
    expect(verificationMessage(null)).toBeNull();
  });

  it("成功归一为 ok 语气", () => {
    const out = verificationMessage({ ok: true });
    expect(out).toEqual({ tone: "ok", errorCode: null, detail: "" });
  });

  it("被拒绝时用 bad 语气并带上上游原文", () => {
    const out = verificationMessage({
      ok: false,
      error_code: "agent_upstream_auth_rejected",
      error: "上游拒绝凭证（HTTP 401）",
    });
    expect(out?.tone).toBe("bad");
    expect(out?.detail).toContain("401");
  });

  it("探不通但结论不确定时降为 muted", () => {
    const out = verificationMessage({
      ok: false,
      error_code: "agent_models_unavailable",
      error: "ConnectError",
    });
    expect(out?.tone).toBe("muted");
    expect(out?.errorCode).toBe("agent_models_unavailable");
  });

  it("缺 error 文本时回落到错误码", () => {
    const out = verificationMessage({ ok: false, error_code: "agent_key_invalid" });
    expect(out?.detail).toBe("agent_key_invalid");
  });
});
