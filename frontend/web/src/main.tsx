import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "@/App";
import "@/styles/globals.css";
// 必须在任何组件渲染前初始化 i18n，否则首屏文案会闪回键名
import "@/lib/i18n";
// 焦点环按输入模态收窄（见 styles/globals.css）：越早挂上越不容易漏掉首帧交互
import { installInputModalityTracking } from "@/lib/input-modality";

installInputModalityTracking();

const container = document.getElementById("root");
if (!container) {
  throw new Error("缺少 #root 挂载点");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
