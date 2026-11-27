/** 标题 → 锚点 id；保留中文与字母数字，空白/标点折叠为连字符。 */
export function headingAnchor(text: string): string {
  const slug = text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `md-${slug || "section"}`;
}

/**
 * 从 Markdown 原文提取 h1~h3，供目录导航使用；id 规则与渲染端共用。
 * 代码围栏里的 `#` 是注释而不是章节，需跳过。
 */
export function extractHeadings(content: string | null | undefined) {
  const out: { level: number; text: string; id: string; line: number }[] = [];
  const seen = new Map<string, number>();
  let inFence = false;
  for (const [index, line] of (content ?? "").split("\n").entries()) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
    if (!match) continue;
    const [, hashes = "", raw = ""] = match;
    const text = raw.replace(/[*_`]/g, "").trim();
    const base = headingAnchor(text);
    const used = (seen.get(base) ?? 0) + 1;
    seen.set(base, used);
    out.push({
      level: hashes.length,
      text,
      id: used === 1 ? base : `${base}-${used}`,
      line: index + 1,
    });
  }
  return out;
}
