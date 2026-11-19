import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";

// 组件里用到 t()，测试环境要先初始化 i18n
import "@/lib/i18n";

import { server } from "./msw/server";

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  // 必须逐个用例卸载：不卸载的话组件里的定时器会在 jsdom teardown 之后
  // 才触发，届时 window 已不存在，报 "window is not defined" 把整轮打红。
  // @testing-library/react 默认不自动清理，只有注册了 afterEach(cleanup) 才会。
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

// jsdom 没实现的浏览器 API，按需补齐
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }),
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
