/**
 * 判断一个查询异常是否意味着「后端服务不可用」，用于全局一次性提示。
 *
 * 覆盖三种来源：fetch 网络错误（status 0）、超时（TimeoutError/AbortError）
 * 以及网关/服务端的 5xx。4xx 是业务错误，由各页面自己展示，不打扰用户。
 */
export function isBackendOutage(error: unknown): boolean {
  const info = error as { status?: number; name?: string } | null;
  if (!info) return false;
  if (info.name === "TimeoutError" || info.name === "AbortError") return true;
  const status = info.status ?? 0;
  return status === 0 || status >= 500;
}
