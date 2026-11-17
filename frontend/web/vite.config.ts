import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

/**
 * 前端构建配置。
 *
 * 产物必须落在 `dist`：网关镜像的 Dockerfile 用 `COPY --from=web-builder /app/dist`
 * 把它塞进 OpenResty 的站点根目录，改目录名会直接让镜像构建失败。
 */
export default defineConfig(({ mode }) => {
  // 代理目标读 `loadEnv`：Vite 的 .env 只注入给 `import.meta.env`（应用代码），
  // 配置文件里的 `process.env` 读不到它。走 loadEnv 后 `frontend/web/.env.local`
  // 才能真正决定 dev 期后端连到哪里。
  const env = loadEnv(mode, process.cwd(), "");
  const apiOrigin = env.VITE_DEV_API_ORIGIN || "http://127.0.0.1:18002";
  const collabOrigin = env.VITE_DEV_COLLAB_ORIGIN || "http://127.0.0.1:18088";

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: {
      port: 5173,
      watch: {
        // 编辑器/工具写盘时会先在目标目录建 `.<name>.<pid>.<uuid>.tmpdir` 临时目录，
        // Windows 上对这些临时文件的 watch 会撞 EBUSY 直接把 dev server 打挂。
        // 它们不是源码，忽略掉即可。
        ignored: ["**/.*.tmpdir/**"],
      },
      proxy: {
        // 开发期把 API 打到本地后端；生产走网关同源，不需要代理。
        // 默认指向 docker-compose.dev.yml 的 app 直连端口（18002）：网关按
        // KUSTOS_ADMIN_ALLOWED_SOURCES 在 nginx 层拦掉 /api/app/*，直连端口
        // 没有这一层，管理台接口也能通。要联调网关行为时把它设成网关地址。
        "/api": {
          target: apiOrigin,
          changeOrigin: true,
          ws: true,
        },
        // 协作编辑走独立的 Hocuspocus 网关，不在 app 上；dev 里由 dev nginx
        // （docker-compose.dev.yml 的 gateway，127.0.0.1:18088）转发到 collab 容器。
        // 必须排在下方 /ws 之前，否则会被 app 的通用规则吃掉、握手直接失败。
        "/ws/collab": {
          target: collabOrigin,
          changeOrigin: true,
          ws: true,
        },
        // 实时通道走 /ws 前缀（不经 /api/v1）；生产由网关整段反代到应用，
        // 开发期同样要转发，否则聊天与 presence 一点就连不上。
        "/ws": {
          target: apiOrigin,
          changeOrigin: true,
          ws: true,
        },
      },
    },
    build: {
      outDir: "dist",
      sourcemap: false,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          // 编辑器、Markdown 渲染与图表体积可观且只在对应页面用到。
          // 这些页面本身是路由级懒加载，依赖跟随页面 chunk 一起按需拉取，
          // 这里不再强行聚合——聚合反而会让懒加载失效。
          manualChunks: (id) => {
            if (!id.includes("node_modules")) return undefined;
            if (id.includes("recharts") || id.includes("d3-") || id.includes("victory-vendor")) {
              return "vendor-chart";
            }
            return undefined;
          },
        },
      },
    },
  };
});
