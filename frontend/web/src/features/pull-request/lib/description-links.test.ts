import { describe, expect, it } from "vitest";

import { linkIssueReferences } from "./description-links";

describe("linkIssueReferences", () => {
  it("把 Fixes #N 渲染成 Issue 链接", () => {
    expect(linkIssueReferences("修复。\n\nFixes #1", "admin/kustos")).toBe(
      "修复。\n\nFixes [#1](/admin/kustos/issues?issue=1)",
    );
  });

  it("一条引用里多个编号各自成链，并兼容 close/resolve 变体", () => {
    expect(linkIssueReferences("Closes #1, #2 and Resolved #3", "a/b")).toBe(
      "Closes [#1](/a/b/issues?issue=1), [#2](/a/b/issues?issue=2) and Resolved [#3](/a/b/issues?issue=3)",
    );
  });

  it("裸 #编号 也渲染成链接", () => {
    expect(linkIssueReferences("参考 #12，补充说明。", "a/b")).toBe(
      "参考 [#12](/a/b/issues?issue=12)，补充说明。",
    );
  });

  it("空值与无仓库路径保持原样", () => {
    expect(linkIssueReferences(null, "a/b")).toBe("");
    expect(linkIssueReferences("Fixes #1", "")).toBe("Fixes #1");
  });
});
