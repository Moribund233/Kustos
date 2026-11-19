/**
 * 配置表单的值转换助手。
 *
 * 与 `config-field.tsx` 分文件：组件文件只导出组件，Fast Refresh 才能
 * 在编辑时保持状态；纯函数混在里面会让该文件整体失效。
 */

/** 配置对象 → 全字符串草稿（输入框只认字符串）。 */
export function toConfigDraft(config: Record<string, unknown>): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const [key, value] of Object.entries(config)) {
    draft[key] = value === null || value === undefined ? "" : String(value);
  }
  return draft;
}

/** 按原值类型还原：数字转 number、布尔转 bool，其余保持字符串交后端校验。 */
export function coerceConfigInput(original: unknown, input: string): unknown {
  if (typeof original === "number") {
    const parsed = Number(input);
    return Number.isFinite(parsed) ? parsed : input;
  }
  if (typeof original === "boolean") {
    return input === "true";
  }
  return input;
}
