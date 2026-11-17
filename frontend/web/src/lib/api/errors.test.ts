import { describe, expect, it } from "vitest";

import { ApiError, readApiError, toApiError } from "@kustos/api";

/**
 * 后端错误信封的解析规则。
 *
 * 这些用例锁住三件事：只取 `detail` 当文案（不要把整个信封 stringify 给用户）、
 * `error.error_code` 才是机器可读码（`error.code` 是 HTTP 状态码）、以及
 * 「文件不存在」这类 4xx 不该被查询层重试。
 */
describe("readApiError", () => {
  it("取 detail 作为文案、error_code 作为错误码", () => {
    const info = readApiError(
      {
        detail: "文件不存在",
        error: { code: 404, message: "文件不存在", type: "Error", error_code: "file_not_found" },
      },
      404,
    );
    expect(info).toEqual({ status: 404, code: "file_not_found", message: "文件不存在" });
  });

  it("Pydantic 校验列表拼成一句话", () => {
    const info = readApiError(
      { detail: [{ loc: ["body", "name"], msg: "字段不能为空", type: "value_error" }, { msg: "路径非法" }] },
      422,
    );
    expect(info.message).toBe("字段不能为空；路径非法");
    expect(info.code).toBeNull();
  });

  it("兼容裸字符串与 {message} 两种偏差", () => {
    expect(readApiError("船票过期", 400).message).toBe("船票过期");
    expect(readApiError({ message: "服务不可用" }, 503).message).toBe("服务不可用");
  });

  it("错误体不可解析时三个字段都为空，交给宿主兜底", () => {
    expect(readApiError(undefined, 500)).toEqual({ status: 500, code: null, message: null });
    expect(readApiError(null, 0)).toEqual({ status: 0, code: null, message: null });
  });

  it("空 detail 不覆盖 error.message", () => {
    const info = readApiError({ detail: "   ", error: { message: "文件不存在" } }, 404);
    expect(info.message).toBe("文件不存在");
    expect(info.code).toBeNull();
  });
});

describe("ApiError", () => {
  it("构造时用后端文案，缺失时用兜底文案", () => {
    const withMessage = new ApiError({ status: 404, code: "file_not_found", message: "文件不存在" }, "加载失败");
    expect(withMessage.message).toBe("文件不存在");
    const fallback = new ApiError({ status: 500, code: null, message: null }, "加载失败");
    expect(fallback.message).toBe("加载失败");
    // 打包/转译后 instanceof 仍成立
    expect(fallback).toBeInstanceOf(ApiError);
  });

  it("只有网络失败、超时、限流与 5xx 值得重试", () => {
    const retryable = [0, 408, 429, 500, 503].map(
      (status) => new ApiError({ status, code: null, message: null }, "x").retryable,
    );
    const fatal = [400, 401, 403, 404, 422].map(
      (status) => new ApiError({ status, code: null, message: null }, "x").retryable,
    );
    expect(retryable.every(Boolean)).toBe(true);
    expect(fatal.some(Boolean)).toBe(false);
  });

  it("toApiError 透传状态码", () => {
    const error = toApiError({ detail: "文件不存在", error: { error_code: "file_not_found" } }, 404, "加载失败");
    expect(error.status).toBe(404);
    expect(error.code).toBe("file_not_found");
    expect(error.message).toBe("文件不存在");
  });
});
