/**
 * 输入模态追踪。
 *
 * 浏览器判断 `:focus-visible` 时会参考「上一次交互是不是键盘」，但这个启发式
 * 有缺口：Radix 弹层关闭时会把焦点**用 JS 还原**到 trigger 上，Chromium 此时仍
 * 可能把该焦点算作 keyboard-origin，于是纯鼠标点开再关掉的按钮也会画焦点环
 * ——侧栏底部账号行那圈琥珀边框就是这么来的（实测 pointerdown 之后
 * `button:focus-visible` 依然为 true）。
 *
 * 这里补一条显式的模态信号：`<html data-input="pointer">` / `"keyboard"`。
 * globals.css 据此在指针模态下关掉 outline；键盘模态保持默认行为，Tab 导航
 * 的可见焦点（WCAG 2.4.7）不受影响。
 *
 * 必须在首帧前建立：默认不设属性，避免把「加载时的程序化焦点」误判成指针操作。
 */
const INPUT_MODALITY_ATTR = "data-input";

export function installInputModalityTracking(): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  const markPointer = () => {
    if (root.getAttribute(INPUT_MODALITY_ATTR) !== "pointer") {
      root.setAttribute(INPUT_MODALITY_ATTR, "pointer");
    }
  };
  const markKeyboard = () => {
    if (root.getAttribute(INPUT_MODALITY_ATTR) !== "keyboard") {
      root.setAttribute(INPUT_MODALITY_ATTR, "keyboard");
    }
  };

  // 捕获阶段：先于任何业务处理标好模态，避免组件里 preventDefault 拦掉
  document.addEventListener("pointerdown", markPointer, true);
  document.addEventListener("keydown", markKeyboard, true);
}
