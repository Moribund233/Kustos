import { describe, expect, it } from "vitest";

import { linkIssueReferences } from "./description-links";

const A = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const B = "b2c3d4e5f60718293a4b5c6d7e8f90a1";

describe("linkIssueReferences", () => {
  it("把 Fixes #<哈希> 改成站内链接", () => {
    expect(linkIssueReferences(`修复。\n\nFixes #${A}`, "admin/kustos")).toBe(
      `修复。\n\nFixes [#${A}](/admin/kustos/issues?issue=${A})`,
    );
  });

  it("多个关闭引用与短前缀都保留原文", () => {
    expect(linkIssueReferences(`Closes #${A.slice(0, 8)}, #${B} and Resolved #${B.slice(0, 8)}`, "a/b")).toBe(
      `Closes [#${A.slice(0, 8)}](/a/b/issues?issue=${A.slice(0, 8)}), [#${B}](/a/b/issues?issue=${B}) and Resolved [#${B.slice(0, 8)}](/a/b/issues?issue=${B.slice(0, 8)})`,
    );
  });

  it("裸哈希也链到 Issue", () => {
    expect(linkIssueReferences(`参考 #${A}，补充说明。`, "a/b")).toBe(
      `参考 [#${A}](/a/b/issues?issue=${A})，补充说明。`,
    );
  });

  it("没有仓库路径时不生成链接", () => {
    expect(linkIssueReferences(`Fixes #${A}`, "")).toBe(`Fixes #${A}`);
  });
});
