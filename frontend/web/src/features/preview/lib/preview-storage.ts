/**
 * 「应用预览」的看过标记。
 *
 * 预览是一次性引导：跳过或走完就没必要再拦一次。标记只落本机
 * localStorage——它描述的是"这台浏览器见过这套骨架"，不属于账号资料，
 * 也没有跨设备同步的必要，更不该为它给后端加一张表。
 *
 * 键名带 `v1`：以后重做预览内容时换个版本号，老用户就能再看一遍新的。
 */
export const PREVIEW_SEEN_KEY = "kustos.preview.seen.v1";

/** 是否已经看过（跳过也算看过）。存储不可用时按「没看过」处理。 */
export function hasSeenPreview(): boolean {
  try {
    return window.localStorage.getItem(PREVIEW_SEEN_KEY) === "1";
  } catch {
    // 隐私模式/禁用存储：读不到就当没看过，最多多出现一次，不影响使用
    return false;
  }
}

/** 记下「看过了」。写入失败也不抛：标记丢失只会让预览再出现一次。 */
export function markPreviewSeen(): void {
  try {
    window.localStorage.setItem(PREVIEW_SEEN_KEY, "1");
  } catch {
    /* 忽略：标记是锦上添花，写不进去不该挡住预览页 */
  }
}

/** 清掉标记，下次进入应用重新引导（设置页/调试用）。 */
export function resetPreviewSeen(): void {
  try {
    window.localStorage.removeItem(PREVIEW_SEEN_KEY);
  } catch {
    /* 同上 */
  }
}
