/**
 * 窗口路由：决定当前这个窗口显示什么内容。
 *
 * 为什么不靠全局状态：多窗口下全局状态由"最后写入者"胜出——主窗口打开某个 PR
 * 的评审窗之后，再点另一个 PR 的"在窗口中打开"，全局变量会被后者覆盖，于是两个
 * 窗口都显示同一个 PR。内容标识必须随窗口自己走，也就是放在它自己的 URL 里。
 *
 * 片段形如 `#/review/<repoId>|<哈希>`（评审窗显示某个 PR）或 `#/review`（评审窗
 * 还没指定 PR，例如从托盘直接唤出）。片段不参与服务端路径匹配，因此不会影响
 * bridge 的同源与白名单判定。
 */

import { isHashNumber } from "./hash";

/** 当前窗口要显示的内容。 */
export type WindowRoute =
  | { kind: "main" }
  | { kind: "review"; prNumber: string | null; repoId: string | null };

/**
 * 评审窗片段里仓库与编号的分隔符。
 *
 * 为什么要带仓库：PR 编号只在单个仓库内唯一，光有哈希不足以定位一个 PR——
 * 用户可能同时在三个仓库里看到同一个短哈希。窗口是在某个仓库的列表里被
 * 打开的，那个仓库必须跟着窗口一起走。
 *
 * 用 `|` 而不是 `/`：片段按 `/` 切段，`|` 在 Go 侧会被 `url.PathEscape`
 * 转义成 `%7C`，到这里再 `decodeURIComponent` 还原，不会多切出字段。
 */
const ROUTE_SEPARATOR = "|";

/** 解析 URL 片段。 */
export function parseWindowRoute(hash: string): WindowRoute {
  // 去掉前导的 `#`，再按 `/` 切。空片段表示主窗口。
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const parts = raw.split("/").filter((p) => p !== "");
  if (parts.length < 1) return { kind: "main" };

  const [scope, value] = parts;
  if (scope !== "review") return { kind: "main" };

  // `#/review` 没有编号：这是"评审窗，但还没选中 PR"。
  // 不能退化成主窗口——从托盘唤出的评审窗本来就是这种状态，退化成主窗口
  // 会让用户看到第二个 Inbox，而不是一个说明"去选个 PR"的评审窗。
  if (value === undefined) return { kind: "review", prNumber: null, repoId: null };

  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // 片段里有孤立的 `%`：当作没指定 PR，而不是让整个窗口渲染失败。
    return { kind: "review", prNumber: null, repoId: null };
  }

  // 新格式 `#/review/<repoId>|<n>`；旧格式 `#/review/<n>` 仍然接受，
  // 只是没有仓库，调用方需要自己去解析（见 ReviewWindow 的说明）。
  const sep = decoded.lastIndexOf(ROUTE_SEPARATOR);
  const repoId = sep >= 0 ? decoded.slice(0, sep) : "";
  const numberText = sep >= 0 ? decoded.slice(sep + 1) : decoded;

  // 只认十六进制编号：解析失败时退回"未选中 PR"，而不是显示一个不存在的 PR。
  if (!isHashNumber(numberText)) return { kind: "review", prNumber: null, repoId: null };
  const prNumber = numberText.toLowerCase();

  return { kind: "review", prNumber, repoId: repoId === "" ? null : repoId };
}

/** 把仓库与编号拼成片段里的路由值；与 `parseWindowRoute` 互为逆运算。 */
export function reviewRouteValue(repoId: string, prNumber: string): string {
  return `${repoId}${ROUTE_SEPARATOR}${prNumber}`;
}

/** 当前窗口的片段（在浏览器环境里安全读取）。 */
export function currentWindowRoute(): WindowRoute {
  if (typeof window === "undefined") return { kind: "main" };
  return parseWindowRoute(window.location.hash);
}

/**
 * 订阅片段变化，返回取消订阅函数。
 *
 * 已有的评审窗被换内容时，Go 侧走的是 `SetURL`（整页重新导航），但那一次
 * 导航发生在另一个窗口里；同窗口内改片段（例如将来在同一评审窗里切换 PR）
 * 只会触发 `hashchange`，组件不会重挂载。两条路径都要能被感知到。
 *
 * Args:
 *
 *	onChange: 片段变化后的回调
 *
 * Returns:
 *
 *	取消订阅函数；非浏览器环境下是空操作。
 */
export function onWindowRouteChange(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
