import type { ComposerEdit } from "@/lib/markdown/composer-edit";

/** 光标处的一次 @ 提及：@token 在正文中的范围与已输入的查询词。 */
export interface MentionContext {
  /** @ 在正文中的起始位置。 */
  start: number;
  /** @token 的结束位置（词尾，空格或换行之前）。 */
  end: number;
  /** @ 之后、光标之前的查询词。 */
  query: string;
}

/**
 * 触发边界判定。
 *
 * 行首与空白之后可以起一个 @token；中文等非 ASCII 文字后也算——
 * 中文输入法不会自动补空格，用户习惯直接写「帮我看下@kustos-agent」。
 */
function isTriggerBoundary(char: string): boolean {
  if (char === "") return true;
  if (/\s/.test(char)) return true;
  // 非 ASCII（中文等）也算边界：中文输入法不会自动补空格
  return (char.charCodeAt(0) ?? 0) > 127;
}

/**
 * 找出光标处的 @ 提及上下文，找不到返回 null。
 *
 * 条件：光标前最近的 @ 落在触发边界上，且 @ 与光标之间没有空白。
 * 这样 `a@b.com` 这类邮箱、以及已经打完的 `@bob ok` 都不会误触发面板。
 *
 * token 的结束位置取词尾而不是光标：把光标移到词中间再选成员时，
 * 也能把整个 `@kus` 换成 `@kustos-agent`，不会留下尾巴。
 */
export function findMentionContext(text: string, caret: number): MentionContext | null {
  const upto = text.slice(0, caret);
  const at = upto.lastIndexOf("@");
  if (at === -1) return null;
  if (!isTriggerBoundary(upto[at - 1] ?? "")) return null;
  const query = upto.slice(at + 1);
  if (/\s/.test(query)) return null;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end] ?? "")) end += 1;
  return { start: at, end, query };
}

/**
 * 用 @username 替换掉 @token。
 *
 * 替换而不是追加：输入触发时正文里已经有一段 `@kus`，选成员后要把它整体换掉，
 * 否则会留下 `@kus@kustos-agent ` 这样的重复前缀。
 */
export function replaceMention(
  text: string,
  context: MentionContext,
  username: string,
): ComposerEdit {
  const token = `@${username} `;
  const next = `${text.slice(0, context.start)}${token}${text.slice(context.end)}`;
  const caret = context.start + token.length;
  return { text: next, selectionStart: caret, selectionEnd: caret };
}
