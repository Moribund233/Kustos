import { fileURLToPath, URL } from "node:url";

import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    // e2e 用 Playwright 跑，别被 vitest 收进来
    exclude: [...configDefaults.exclude, "e2e/**"],
    setupFiles: ["./src/test/setup.ts"],
    // openapi-fetch 用 `new Request(url)` 组织请求，jsdom 不接受相对 URL：
    // 测试期给契约层一个绝对基址（msw 按路径拦截，断言只看 query）。
    env: { VITE_API_URL: "http://localhost" },
    css: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      exclude: ["src/**/*.{types,config}.ts", "e2e/**"],
    },
  },
});
