import { useCallback, useEffect, useRef, useState } from "react";

import { getAccessToken } from "@kustos/api";
import { WsClient, wsPath, type WsStatus } from "@/lib/realtime/ws-client";

/**
 * 实时日志流（`/ws/logs`，仅管理员）。
 *
 * 后端协议：连接后先发 `connected`，订阅后回 `logs_subscribed` 并补一帧
 * `log_history`（最近 N 条），此后逐条推 `log`。因此页面首屏不会空白——
 * 历史帧到齐即可渲染，无需额外走一次 HTTP。
 *
 * 订阅过滤器由后端裁决（levels / loggers / keywords），前端只负责把它们
 * 传上去；改过滤器要重新发 `subscribe_logs`，不必重连。
 */

export interface LogLine {
  timestamp: string;
  level: string;
  logger: string;
  message: string;
}

export type LogStreamStatus = "idle" | "connecting" | "live" | "closed" | "error";

export interface LogFilter {
  levels: string[];
  keywords?: string[];
}

/** 后端推来的原始帧；字段全部可选，逐帧收窄。 */
interface LogFrame {
  type?: string;
  level?: string;
  logger?: string;
  message?: string;
  timestamp?: string;
  logs?: LogLine[];
  error?: string;
}

/** 帧 → 视图行；缺字段时给占位，避免整行因一个 undefined 消失。 */
function toLine(frame: LogFrame): LogLine {
  return {
    timestamp: String(frame.timestamp ?? ""),
    level: String(frame.level ?? "INFO").toUpperCase(),
    logger: String(frame.logger ?? ""),
    message: String(frame.message ?? ""),
  };
}

/**
 * 日志流订阅。
 *
 * @param enabled 是否启用（非管理员或未开启 tail 时为 false，连接会被清掉）
 * @param filter 级别与关键字过滤；变化时重发订阅
 * @param maxLines 前端保留的最大行数，超出丢弃最旧的（后端缓冲区有 1w 条上限，
 *   但页面只需要一个可视窗口，无界增长会把 DOM 拖垮）
 */
export function useLogStream(
  enabled: boolean,
  filter: LogFilter,
  maxLines = 500,
): { lines: LogLine[]; status: LogStreamStatus; clear: () => void } {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [status, setStatus] = useState<LogStreamStatus>("idle");

  const clientRef = useRef<WsClient | null>(null);
  // 过滤器放在 ref 里：对象字面量每次渲染都是新引用，进依赖会让连接反复重建
  const filterRef = useRef(filter);
  filterRef.current = filter;
  // 上一次真正发出的过滤串：防止 open 后的过滤器 effect 与首发订阅撞车
  const lastSentRef = useRef<string>("");

  const append = useCallback(
    (incoming: LogLine[]) => {
      if (!incoming.length) return;
      setLines((prev) => {
        const next = [...prev, ...incoming];
        // 只保留尾部窗口；日志是无限流，不裁剪会让内存与 DOM 无界增长
        return next.length > maxLines ? next.slice(next.length - maxLines) : next;
      });
    },
    [maxLines],
  );

  const subscribe = useCallback((send: (payload: unknown) => void) => {
    const { levels, keywords } = filterRef.current;
    send({
      type: "subscribe_logs",
      filters: {
        // 空数组不发送：后端把缺失/None 视为「不过滤」，传 [] 语义会含糊
        levels: levels.length ? levels : undefined,
        keywords: keywords?.length ? keywords : undefined,
      },
      history_count: 200,
    });
  }, []);

  useEffect(() => {
    if (!enabled) {
      clientRef.current?.close();
      clientRef.current = null;
      setStatus("idle");
      return;
    }
    if (!getAccessToken()) {
      setStatus("idle");
      return;
    }

    const client = new WsClient({
      path: wsPath("/ws/logs"),
      token: () => getAccessToken(),
      onStatus: (next: WsStatus) => {
        if (next === "open") setStatus("live");
        else if (next === "connecting") setStatus("connecting");
        else if (next === "closed") setStatus("closed");
        else setStatus("error");
      },
      onOpen: (send) => {
        // 记下首发过滤串，避免过滤器 effect 在 open 后立刻重发同一份
        const { levels, keywords } = filterRef.current;
        lastSentRef.current = `${levels.join(",")}|${keywords?.join(",") ?? ""}`;
        subscribe(send);
      },
      onMessage: (data) => {
        const frame = data as LogFrame;
        switch (frame.type) {
          case "log":
            append([toLine(frame)]);
            break;
          case "log_history":
            // 历史帧整体替换：重连后旧内容可能已过期，拼接会出现重复行
            if (Array.isArray(frame.logs)) {
              setLines(frame.logs.slice(-maxLines).map(toLine));
            }
            break;
          case "error":
            // 后端在非管理员订阅时回这一帧；保持连接但标记异常
            setStatus("error");
            break;
          default:
            break;
        }
      },
    });

    clientRef.current = client;
    client.connect();

    return () => {
      client.close();
      clientRef.current = null;
    };
    // filter 不进依赖：改过滤器走下面的 effect 重发订阅，不重建连接
  }, [enabled, maxLines, append, subscribe]);

  // 过滤器变化：连接已在时重发订阅，让后端换过滤条件。
  // 同上，用 lastSentRef 去重，避免与首发订阅重复发送。
  const filterKey = `${filter.levels.join(",")}|${filter.keywords?.join(",") ?? ""}`;

  useEffect(() => {
    if (status !== "live") return;
    const client = clientRef.current;
    if (!client) return;
    if (lastSentRef.current === filterKey) return;
    lastSentRef.current = filterKey;
    subscribe((payload) => client.send(payload));
  }, [filterKey, status, subscribe]);

  const clear = useCallback(() => setLines([]), []);

  return { lines, status, clear };
}
