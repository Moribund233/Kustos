/**
 * 把 PR 正文/评论里的 Issue 引用渲染成站内链接。
 *
 * 两类引用：`Fixes #N` 这类关闭引用（与后端 extract_closing_references 同口径），
 * 以及裸 `#N`。已有链接与代码块内的文字不区分，用户手写的内容多链一个词
 * 不会造成数据损失。
 */
const ISSUE_REF_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]*((?:#[0-9a-f]{8,32}[\s,]*)+)|#([0-9a-f]{8,32})/gi;

/** 把引用改写成 Markdown 链接；仓库路径按段编码，避免拼出错误地址。 */
export function linkIssueReferences(text: string | null | undefined, repoPath: string): string {
  if (!text || !repoPath) return text ?? "";
  const base = `/${repoPath.split("/").map(encodeURIComponent).join("/")}/issues?issue=`;
  const linkRef = (ref: string, number: string) => `[${ref}](${base}${number})`;
  return text.replace(ISSUE_REF_RE, (match, closing: string | undefined, bare: string | undefined) =>
    closing
      ? match.replace(/#([0-9a-f]{8,32})/gi, linkRef)
      : linkRef(match, bare as string),
  );
}
