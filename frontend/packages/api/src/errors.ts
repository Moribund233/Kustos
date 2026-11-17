/**
 * 后端错误信封的统一解析。
 *
 * 后端所有异常都走 `app/utils/exception_handler.py`，形状固定为
 * `{ detail, error: { code, message, type, error_code } }`；但仍有三种偏差要兼容：
 * - Pydantic 校验失败是 `{ detail: [{ loc, msg, type }] }`（列表）；
 * - 少数手写接口直接返回字符串或 `{ message }`；
 * - `error.code` 是 HTTP 状态码（数字），机器可读的错误码在 `error.error_code`。
 *
 * 契约层只负责把这坨结构提取成 `{ status, code, message }`，**不决定展示文案**：
 * Web 与桌面端的文案来源不同（i18next / 桌面端自己的词条），由宿主决定。
 */

/** 解析后的错误信息；字段缺失时为 null，由宿主给兜底文案。 */
export interface ApiErrorInfo {
  /** HTTP 状态码；网络层失败（fetch 抛错）时为 0。 */
  status: number;
  /** 机器可读错误码，例如 `file_not_found`。 */
  code: string | null;
  /** 后端已按 `Accept-Language` 翻译好的可读文案。 */
  message: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** Pydantic 校验错误列表（`[{ loc, msg, type }]`）拼成一句话。 */
function fromValidationList(list: unknown[]): string | null {
  const parts = list.map((item) => asText(asRecord(item)?.msg)).filter((msg): msg is string => msg !== null);
  return parts.length > 0 ? parts.join("；") : null;
}

/**
 * 从后端的错误体里取出状态码之外的三要素。
 *
 * @param body openapi-fetch 解析好的 `res.error`，或自行 `response.json()` 的结果
 * @param status HTTP 状态码；调用方拿不到时给 0
 */
export function readApiError(body: unknown, status = 0): ApiErrorInfo {
  if (typeof body === "string") {
    return { status, code: null, message: asText(body) };
  }
  const envelope = asRecord(body);
  if (envelope === null) return { status, code: null, message: null };

  const inner = asRecord(envelope.error);
  const detail = envelope.detail;

  const message =
    asText(detail) ??
    (Array.isArray(detail) ? fromValidationList(detail) : null) ??
    asText(inner?.message) ??
    asText(envelope.message) ??
    null;

  // error.error_code 才是机器可读码；error.code 是 HTTP 状态码，别当错误码用。
  const code = asText(inner?.error_code) ?? asText(envelope.error_code) ?? null;

  return { status, code, message };
}

/**
 * 解析失败响应并包装成 `ApiError`。
 *
 * 用类而不是 `new Error(string)` 有两个目的：查询层能按 `status`/`retryable`
 * 决定要不要重试，界面层能区分「文件不存在」与「服务端挂了」这两种错误态。
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(info: ApiErrorInfo, fallback: string) {
    super(info.message ?? fallback);
    this.name = "ApiError";
    this.status = info.status;
    this.code = info.code;
    // 打包器降级 ES5 时构造函数的原型链会断，instanceof 判断需要显式修复。
    Object.setPrototypeOf(this, ApiError.prototype);
  }

  /**
   * 是否值得重试。
   *
   * 4xx 是入参 / 权限 / 资源不存在的问题，原样重试只会再失败一次；
   * 网络层失败（0）、超时（408）、限流（429）与 5xx 才是暂时性的。
   */
  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

/**
 * `!res.data` 时的统一包装。
 *
 * @param error openapi-fetch 的 `res.error`
 * @param status `res.response.status`
 * @param fallback 后端没给文案时的兜底（由宿主提供，可本地化）
 */
export function toApiError(error: unknown, status: number, fallback: string): ApiError {
  return new ApiError(readApiError(error, status), fallback);
}
