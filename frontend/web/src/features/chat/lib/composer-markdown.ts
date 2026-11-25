/** 一次编辑的结果：正文与插入后的光标位置，供 textarea 回写选区。 */
export interface ComposerEdit {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/** 用 Markdown 标记包裹选区；没有选区时插入占位文字并选中它。 */
export function wrapSelection(
  text: string,
  start: number,
  end: number,
  marker: string,
  placeholder: string,
): ComposerEdit {
  const inner = text.slice(start, end) || placeholder;
  return {
    text: `${text.slice(0, start)}${marker}${inner}${marker}${text.slice(end)}`,
    selectionStart: start + marker.length,
    selectionEnd: start + marker.length + inner.length,
  };
}

/** 把选区覆盖的整行转成有序列表；选区止于行首时不带上那一行。 */
export function numberLines(text: string, start: number, end: number): ComposerEdit {
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const lineEnd =
    end > lineStart && text.charAt(end - 1) === "\n"
      ? end - 1
      : (text.indexOf("\n", end) === -1 ? text.length : text.indexOf("\n", end));
  const numbered = text
    .slice(lineStart, lineEnd)
    .split("\n")
    .map((line, index) => `${index + 1}. ${line}`)
    .join("\n");
  return {
    text: `${text.slice(0, lineStart)}${numbered}${text.slice(lineEnd)}`,
    selectionStart: lineStart,
    selectionEnd: lineStart + numbered.length,
  };
}

/** 代码行选区：1 起、两端都包含。 */
export interface LineRange {
  start: number;
  end: number;
}

function repoCodeUrl(repoPath: string, filePath: string, line?: number): string {
  const base = repoPath.replace(/^\/+|\/+$/g, "");
  const suffix = line && line > 0 ? `&line=${line}` : "";
  return `/${base}/code?path=${encodeURIComponent(filePath)}${suffix}`;
}

/** 文件链接：标签就是路径，地址是站内相对路径，原文保持可读。 */
export function repoFileMarkdown(repoPath: string, filePath: string): string {
  return `[${filePath}](${repoCodeUrl(repoPath, filePath)})`;
}

/** 单个连续行区间的链接；地址只跳到起始行，标签写明起止行。 */
export function repoLineMarkdown(
  repoPath: string,
  filePath: string,
  range: LineRange,
): string {
  const label =
    range.start === range.end
      ? `${filePath}:${range.start}`
      : `${filePath}:${range.start}–${range.end}`;
  return `[${label}](${repoCodeUrl(repoPath, filePath, range.start)})`;
}

/** 多个区间各出一条链接，逐行排列，避免把一堆链接挤成一行。 */
export function repoLinesMarkdown(
  repoPath: string,
  filePath: string,
  ranges: LineRange[],
): string {
  return ranges.map((range) => repoLineMarkdown(repoPath, filePath, range)).join("\n");
}

/** 把拖拽产生的区间按行号排序，重叠或相邻的合并成一段。 */
export function mergeLineRanges(ranges: LineRange[]): LineRange[] {
  const sorted = [...ranges]
    .filter((range) => range.start > 0 && range.end >= range.start)
    .sort((a, b) => a.start - b.start);
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}
