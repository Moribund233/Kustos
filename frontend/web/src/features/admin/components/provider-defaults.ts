/**
 * provider 切换的派生规则。
 *
 * 抽成纯函数：面板里的选择回调只负责"把结果写进草稿"，规则本身可被单测
 * 直接验证——这类"选 A 却把 B 的地址一起用上"的错配不会在类型层面暴露，
 * 只能靠用例守住。
 *
 * 与后端 `services/agent/provider_catalog.py` 的关系：目录是唯一事实来源，
 * 这里只消费 `GET /api/app/agent/providers` 的返回值，不复制常量。
 */

/** 目录条目里本模块用到的字段（其余字段与表单无关）。 */
export interface ProviderEntry {
  id: string;
  label: string;
  base_url: string;
  models: string[];
  requires_key?: boolean;
  custom?: boolean;
}

/** 面板的 provider 下拉选项。 */
export interface ProviderOption {
  id: string;
  label: string;
}

export function toProviderOptions(entries: readonly ProviderEntry[]): ProviderOption[] {
  return entries.map((entry) => ({ id: entry.id, label: entry.label }));
}

/** 按 id 查目录条目（忽略大小写与首尾空白，与后端 `get_entry` 同口径）。 */
export function findProvider(
  entries: readonly ProviderEntry[],
  id: string | null | undefined,
): ProviderEntry | null {
  const wanted = (id ?? "").trim().toLowerCase();
  if (!wanted) return null;
  return entries.find((entry) => entry.id.toLowerCase() === wanted) ?? null;
}

/**
 * 这个模型名是否属于**别的**供应商的目录候选。
 *
 * 用来识别"从上一家带过来的"模型名：它不是用户手填的有效值，而是上次预填
 * 后残留的字符串，跨供应商继续沿用必然 404。
 */
function inheritedModel(
  model: string,
  entry: ProviderEntry,
  catalog: readonly ProviderEntry[],
): boolean {
  if (!model) return false;
  return catalog.some(
    (other) =>
      other.id !== entry.id && other.models.some((id) => id === model),
  );
}

/**
 * 选中 provider 后要落进草稿的字段。
 *
 * 三条规则，任意一条缺失都会让用户提交一组自相矛盾的配置：
 * 1. `base_url` 跟随目录——否则会把上一个 provider 的端点配上新的 key；
 * 2. 自托管端点（`custom`）保留用户已填的地址：本地服务常被部署在非默认
 *    端口，用目录值覆盖等于把能用的配置改坏；
 * 3. `model` 分三种情况——属于新目录候选则原样保留；属于**别的**供应商的
 *    目录（即上次预填的残留）则换成新目录首个候选，新目录没有静态候选时
 *    清空，让用户从上游 `/models` 里选；其余（用户手填的自定义名）不动。
 *
 * `catalog` 用于第 3 条的跨供应商判定；不传时退化为"只认本条目"的旧行为。
 */
export function providerDefaults(
  entry: ProviderEntry,
  current: { base_url?: string; model?: string },
  catalog: readonly ProviderEntry[] = [],
): { base_url?: string; model?: string } {
  const out: { base_url?: string; model?: string } = {};

  const currentBaseUrl = (current.base_url ?? "").trim();
  if (!entry.custom || !currentBaseUrl) {
    out.base_url = entry.base_url;
  }

  const currentModel = (current.model ?? "").trim();
  if (!currentModel) {
    if (entry.models.length) out.model = entry.models[0];
  } else if (entry.models.some((id) => id === currentModel)) {
    out.model = currentModel;
  } else if (inheritedModel(currentModel, entry, catalog)) {
    // 上一个供应商的模型名，换了端点必然不可用：有此候选就换，没有就清空
    out.model = entry.models.length ? entry.models[0] : "";
  }

  return out;
}
