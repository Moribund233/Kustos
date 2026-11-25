import { describe, expect, it } from "vitest";

import {
  mergeLineRanges,
  numberLines,
  repoFileMarkdown,
  repoLineMarkdown,
  repoLinesMarkdown,
  wrapSelection,
  type LineRange,
} from "@/features/chat/lib/composer-markdown";

describe("wrapSelection", () => {
  it("用标记包裹选区并把光标留在选区之后", () => {
    expect(wrapSelection("hello world", 6, 11, "**", "text")).toEqual({
      text: "hello **world**",
      selectionStart: 8,
      selectionEnd: 13,
    });
  });

  it("没有选区时插入占位文字并选中它", () => {
    expect(wrapSelection("hi", 2, 2, "*", "text")).toEqual({
      text: "hi*text*",
      selectionStart: 3,
      selectionEnd: 7,
    });
  });
});

describe("numberLines", () => {
  it("只给选区覆盖的整行编号，标点和周围文本保持原样", () => {
    expect(numberLines("alpha\nbeta\ngamma\n", 6, 10)).toEqual({
      text: "alpha\n1. beta\ngamma\n",
      selectionStart: 6,
      selectionEnd: 13,
    });
  });

  it("选区止于行首时不把下一行也编号", () => {
    expect(numberLines("alpha\nbeta\ngamma", 0, 6)).toEqual({
      text: "1. alpha\nbeta\ngamma",
      selectionStart: 0,
      selectionEnd: 8,
    });
  });
});

describe("仓库链接", () => {
  it("文件链接的原文只保留站内相对路径，路径按 URL 编码", () => {
    expect(repoFileMarkdown("team/kustos", "src/app main.ts")).toBe(
      "[src/app main.ts](/team/kustos/code?path=src%2Fapp%20main.ts)",
    );
  });

  it("单行链接的标签带行号，地址跳到该行", () => {
    expect(repoLineMarkdown("team/kustos", "src/main.ts", { start: 42, end: 42 })).toBe(
      "[src/main.ts:42](/team/kustos/code?path=src%2Fmain.ts&line=42)",
    );
  });

  it("连续区间的标签写起止行，地址只跳到起始行", () => {
    expect(repoLineMarkdown("team/kustos", "src/main.ts", { start: 12, end: 20 })).toBe(
      "[src/main.ts:12–20](/team/kustos/code?path=src%2Fmain.ts&line=12)",
    );
  });

  it("多个区间各出一条链接，逐行排列保持原文可读", () => {
    const ranges: LineRange[] = [
      { start: 3, end: 3 },
      { start: 12, end: 20 },
    ];
    expect(repoLinesMarkdown("team/kustos", "src/main.ts", ranges)).toBe(
      "[src/main.ts:3](/team/kustos/code?path=src%2Fmain.ts&line=3)\n" +
        "[src/main.ts:12–20](/team/kustos/code?path=src%2Fmain.ts&line=12)",
    );
  });
});

describe("mergeLineRanges", () => {
  it("重叠与相邻区间合并，乱序按行号排序", () => {
    expect(
      mergeLineRanges([
        { start: 12, end: 20 },
        { start: 3, end: 5 },
        { start: 6, end: 8 },
        { start: 18, end: 22 },
      ]),
    ).toEqual([
      { start: 3, end: 8 },
      { start: 12, end: 22 },
    ]);
  });
});
