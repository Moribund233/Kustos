import { describe, expect, it } from "vitest";

import {
  findProvider,
  providerDefaults,
  toProviderOptions,
  type ProviderEntry,
} from "@/features/admin/components/provider-defaults";

/**
 * provider 切换的派生规则。
 *
 * 这组用例守的是一次真实的错配：选中小米 MiMo 后 `base_url` 没有跟着换，
 * 于是「新 provider + 旧端点」被一起提交——配置看起来保存成功，实际请求
 * 打到上一个供应商的地址上。
 */

const CATALOG: ProviderEntry[] = [
  {
    id: "openai",
    label: "OpenAI",
    base_url: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4o"],
  },
  {
    id: "xiaomi",
    label: "小米 MiMo",
    base_url: "https://api.xiaomimimo.com/v1",
    models: [],
  },
  {
    id: "ollama",
    label: "Ollama（自托管）",
    base_url: "http://127.0.0.1:11434/v1",
    models: [],
    requires_key: false,
    custom: true,
  },
];

describe("findProvider", () => {
  it("按 id 精确命中", () => {
    expect(findProvider(CATALOG, "xiaomi")?.base_url).toBe("https://api.xiaomimimo.com/v1");
  });

  it("忽略大小写与首尾空白", () => {
    expect(findProvider(CATALOG, "  XIAOMI ")?.id).toBe("xiaomi");
  });

  it("未知/空 id 返回 null", () => {
    expect(findProvider(CATALOG, "nope")).toBeNull();
    expect(findProvider(CATALOG, "")).toBeNull();
    expect(findProvider(CATALOG, null)).toBeNull();
  });
});

describe("providerDefaults", () => {
  it("切换 provider 时 base_url 跟随目录", () => {
    const entry = findProvider(CATALOG, "xiaomi")!;
    expect(providerDefaults(entry, { base_url: "https://api.deepseek.com/v1" })).toEqual({
      base_url: "https://api.xiaomimimo.com/v1",
    });
  });

  it("空模型时预填目录首个候选", () => {
    const entry = findProvider(CATALOG, "openai")!;
    expect(providerDefaults(entry, {}).model).toBe("gpt-4o-mini");
  });

  it("目录无静态模型时不预填（交给上游 /models）", () => {
    const entry = findProvider(CATALOG, "xiaomi")!;
    expect(providerDefaults(entry, { model: "" })).not.toHaveProperty("model");
  });

  it("已填的模型不在新目录里时保留用户输入", () => {
    const entry = findProvider(CATALOG, "openai")!;
    // 手填的自定义模型名（不在任何目录里）不该被冲掉
    expect(providerDefaults(entry, { model: "my-finetune-v3" })).not.toHaveProperty("model");
  });

  it("从别家带过来的模型名换成新目录首个候选", () => {
    const entry = findProvider(CATALOG, "openai")!;
    // 「切到 OpenAI 后 model 仍是上一家的 deepseek-chat」——跨供应商沿用必然 404
    const catalog: ProviderEntry[] = [
      ...CATALOG,
      { id: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1", models: ["deepseek-chat"] },
    ];
    expect(providerDefaults(entry, { model: "deepseek-chat" }, catalog).model).toBe("gpt-4o-mini");
  });

  it("从别家带过来、新目录又没有静态候选时清空", () => {
    const entry = findProvider(CATALOG, "xiaomi")!;
    const catalog: ProviderEntry[] = [
      ...CATALOG,
      { id: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1", models: ["deepseek-chat"] },
    ];
    // 小米目录无静态模型 → 清空让用户从上游 /models 里挑，而不是留着 deepseek-chat
    expect(providerDefaults(entry, { model: "deepseek-chat" }, catalog).model).toBe("");
  });

  it("目标目录本身没有候选时不动手填的模型名", () => {
    const entry = findProvider(CATALOG, "xiaomi")!;
    expect(providerDefaults(entry, { model: "mimo-v2-flash" }, CATALOG)).not.toHaveProperty(
      "model",
    );
  });

  it("已填的模型在候选里时原样保留", () => {
    const entry = findProvider(CATALOG, "openai")!;
    expect(providerDefaults(entry, { model: "gpt-4o" }).model).toBe("gpt-4o");
  });

  it("自托管端点保留用户已填的地址", () => {
    const entry = findProvider(CATALOG, "ollama")!;
    // 本地服务常部署在非默认端口，覆盖等于把能用的配置改坏
    expect(providerDefaults(entry, { base_url: "http://192.168.1.9:8000/v1" })).toEqual({});
  });

  it("自托管端点地址为空时仍回落到目录值", () => {
    const entry = findProvider(CATALOG, "ollama")!;
    expect(providerDefaults(entry, { base_url: "   " }).base_url).toBe(
      "http://127.0.0.1:11434/v1",
    );
  });
});

describe("toProviderOptions", () => {
  it("只保留 id 与 label", () => {
    expect(toProviderOptions(CATALOG)).toEqual([
      { id: "openai", label: "OpenAI" },
      { id: "xiaomi", label: "小米 MiMo" },
      { id: "ollama", label: "Ollama（自托管）" },
    ]);
  });
});
