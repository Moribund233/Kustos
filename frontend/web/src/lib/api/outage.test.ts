import { describe, expect, it } from "vitest";

import { isBackendOutage } from "./outage";

describe("isBackendOutage", () => {
  it("网络错误、超时与 5xx 算服务不可用", () => {
    expect(isBackendOutage(new Error("failed to fetch"))).toBe(true);
    expect(isBackendOutage({ name: "TimeoutError" })).toBe(true);
    expect(isBackendOutage({ status: 503 })).toBe(true);
  });

  it("业务 4xx 与正常错误不打扰用户", () => {
    expect(isBackendOutage({ status: 404 })).toBe(false);
    expect(isBackendOutage({ status: 403 })).toBe(false);
    expect(isBackendOutage(null)).toBe(false);
  });
});
