import { describe, expect, it } from "vitest";

import {
  keyUpdatePendingCount,
  resolveKeyUpdate,
} from "@/features/admin/components/key-update";

/**
 * 密钥区两个控件的合并规则。
 *
 * 这组用例守的是一次真实的交互缺陷：勾选「清除已存密钥」后再粘贴新密钥，
 * 勾选态会凭空消失（输入框 onChange 里强制把 clearKey 置回 false），用户
 * 必须先把勾取消掉才能保存，否则连新密钥都写不进去。
 */

describe("resolveKeyUpdate", () => {
  it("只填新密钥时只提交新密钥", () => {
    expect(resolveKeyUpdate("sk-new", false)).toEqual({
      apiKey: "sk-new",
      clearApiKey: false,
    });
  });

  it("同时填新密钥与勾选清除时以新密钥为准", () => {
    // 写入本身就是覆盖，旧密文不会留下，清除动作因此是多余的
    expect(resolveKeyUpdate("sk-new", true)).toEqual({
      apiKey: "sk-new",
      clearApiKey: false,
    });
  });

  it("只勾选清除时提交删除", () => {
    expect(resolveKeyUpdate("", true)).toEqual({
      apiKey: undefined,
      clearApiKey: true,
    });
  });

  it("都不动时什么也不提交", () => {
    expect(resolveKeyUpdate("", false)).toEqual({
      apiKey: undefined,
      clearApiKey: false,
    });
  });

  it("纯空白的输入不算新密钥", () => {
    // 否则一个误敲的空格就会把库里的密钥覆盖成空白串
    expect(resolveKeyUpdate("   ", false)).toEqual({
      apiKey: undefined,
      clearApiKey: false,
    });
  });

  it("去掉首尾空白后再提交", () => {
    // 从终端或文档里复制密钥常带换行，粘进来会把 \n 一起存进密文
    expect(resolveKeyUpdate("  sk-new\n", false)).toEqual({
      apiKey: "sk-new",
      clearApiKey: false,
    });
  });

  it("空白输入加勾选清除时仍然删除", () => {
    expect(resolveKeyUpdate("  ", true)).toEqual({
      apiKey: undefined,
      clearApiKey: true,
    });
  });
});

describe("keyUpdatePendingCount", () => {
  it("两个控件合起来最多算一次变更", () => {
    expect(keyUpdatePendingCount("sk-new", true)).toBe(1);
    expect(keyUpdatePendingCount("sk-new", false)).toBe(1);
    expect(keyUpdatePendingCount("", true)).toBe(1);
  });

  it("都不动时为零", () => {
    expect(keyUpdatePendingCount("", false)).toBe(0);
    expect(keyUpdatePendingCount("   ", false)).toBe(0);
  });
});
