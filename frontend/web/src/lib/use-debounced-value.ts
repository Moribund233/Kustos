import { useEffect, useState } from "react";

/**
 * 把频繁变化的值延迟到「输入静止」后再暴露。
 *
 * 命令面板与代码页的检索都是远程聚合查询：每敲一个字符打一次接口既浪费
 * 带宽，也会让结果列表在打字过程中反复闪烁。延迟 300ms 与项目里
 * Issue/聊天筛选用的是同一个节奏。
 *
 * @param value 原始值
 * @param delayMs 静止多久后同步；默认 300ms
 * @returns 稳定后的值
 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
