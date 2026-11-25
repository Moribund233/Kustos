import { describe, expect, it } from "vitest";

import { findMentionContext, replaceMention } from "./composer-mention";

describe("findMentionContext", () => {
  it("行首输入 @ 触发", () => {
    const context = findMentionContext("@", 1);
    expect(context).toEqual({ start: 0, end: 1, query: "" });
  });

  it("空格之后输入 @ 触发，并把查询词带出来", () => {
    const text = "hello @kus";
    const context = findMentionContext(text, text.length);
    expect(context).toEqual({ start: 6, end: 10, query: "kus" });
  });

  it("中文后直接写 @ 也触发（中文输入法不会补空格）", () => {
    const text = "帮我看下@kus";
    const context = findMentionContext(text, text.length);
    expect(context).toEqual({ start: 4, end: 8, query: "kus" });
  });

  it("邮箱里的 @ 不触发", () => {
    const text = "a@b.com";
    expect(findMentionContext(text, text.length)).toBeNull();
  });

  it("@ 后出现空格就结束该 token", () => {
    const text = "@bob ok";
    expect(findMentionContext(text, text.length)).toBeNull();
  });

  it("光标还在 @ 之前就不触发", () => {
    const text = "@kus";
    expect(findMentionContext(text, 0)).toBeNull();
  });

  it("只有最后一个 @ 参与匹配", () => {
    const text = "@a @b";
    const context = findMentionContext(text, text.length);
    expect(context).toEqual({ start: 3, end: 5, query: "b" });
  });

  it("token 结束位置取词尾，光标在词中间也能整体替换", () => {
    const text = "@kustos-agent";
    const context = findMentionContext(text, 4);
    expect(context).toEqual({ start: 0, end: 13, query: "kus" });
  });
});

describe("replaceMention", () => {
  it("整体替换掉已输入的 @token，不留下重复前缀", () => {
    const text = "帮我看下@kus";
    const context = findMentionContext(text, text.length);
    expect(context).not.toBeNull();
    const edit = replaceMention(text, context!, "kustos-agent");
    expect(edit.text).toBe("帮我看下@kustos-agent ");
    expect(edit.selectionStart).toBe(edit.text.length);
    expect(edit.selectionEnd).toBe(edit.text.length);
  });

  it("只替换 token 本身，前后文本保留", () => {
    const text = "前 @ku 后";
    const context = { start: 2, end: 5, query: "ku" };
    const edit = replaceMention(text, context, "kustos-agent");
    expect(edit.text).toBe("前 @kustos-agent  后");
    // 光标落在插入的 @用户名 之后
    expect(edit.text.slice(0, edit.selectionStart)).toBe("前 @kustos-agent ");
    expect(edit.selectionStart).toBe(edit.selectionEnd);
  });
});
