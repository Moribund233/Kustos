import { describe, expect, it } from "vitest";

import { blocksSave, verificationMessage } from "@/features/admin/components/key-verification";

/**
 * 模型下拉的解锁条件。
 *
 * 修复前这里只看「自动探活成功」，手动「测试连接」成功不参与判断：用户点完
 * 看到「连通」，下拉依然是灰的，两处用的其实是同一把钥匙。下面把当时的判断
 * 抽成纯函数逐条钉住，避免再退回去。
 */

interface LockInput {
  /** 自动探活（输入去抖后触发）的结论 */
  keyProbeStatus: "checking" | "ok" | "fail" | null;
  /** 手动「测试连接」的结论 */
  probeOk: boolean | null;
  /** 输入框里是否有未保存的密钥 */
  apiKeyTyped: boolean;
  /** 库里是否已存密钥 */
  storedKeyConfigured: boolean;
  /** 供应商是否要求密钥（ollama/vllm 不要求） */
  providerNeedsKey: boolean;
}

/** 与 agent-config-panel.tsx 的 keyAvailable / modelLocked 同口径 */
function modelLocked(input: LockInput): boolean {
  const keyAvailable =
    input.keyProbeStatus === "ok" ||
    input.probeOk === true ||
    (!input.apiKeyTyped && input.storedKeyConfigured);
  return input.providerNeedsKey && !keyAvailable;
}

const base: LockInput = {
  keyProbeStatus: null,
  probeOk: null,
  apiKeyTyped: false,
  storedKeyConfigured: false,
  providerNeedsKey: true,
};

describe("模型下拉的解锁条件", () => {
  it("自动探活成功即解锁", () => {
    expect(modelLocked({ ...base, keyProbeStatus: "ok" })).toBe(false);
  });

  it("手动测试连接成功也解锁", () => {
    expect(modelLocked({ ...base, probeOk: true })).toBe(false);
  });

  it("库里有密钥且没输新值 → 解锁", () => {
    expect(modelLocked({ ...base, storedKeyConfigured: true })).toBe(false);
  });

  it("正在输入新密钥但还没验完 → 锁住", () => {
    expect(
      modelLocked({
        ...base,
        apiKeyTyped: true,
        storedKeyConfigured: true,
        keyProbeStatus: "checking",
      }),
    ).toBe(true);
  });

  it("探活失败 → 锁住", () => {
    expect(modelLocked({ ...base, keyProbeStatus: "fail" })).toBe(true);
  });

  it("没有任何密钥 → 锁住", () => {
    expect(modelLocked(base)).toBe(true);
  });

  it("不需要密钥的供应商（ollama/vllm）不受这条规则牵连", () => {
    expect(modelLocked({ ...base, providerNeedsKey: false })).toBe(false);
  });
});

describe("密钥结论的展示口径", () => {
  it("上游拒绝凭证是可确定的失败", () => {
    expect(blocksSave("agent_upstream_auth_rejected")).toBe(true);
    expect(blocksSave("agent_key_invalid")).toBe(true);
  });

  it("超时/上游不可用不算密钥错，不拦保存", () => {
    expect(blocksSave("agent_models_unavailable")).toBe(false);
    expect(blocksSave(undefined)).toBe(false);
  });

  it("成功结论的 tone 为 ok", () => {
    expect(verificationMessage({ ok: true })?.tone).toBe("ok");
  });
});
