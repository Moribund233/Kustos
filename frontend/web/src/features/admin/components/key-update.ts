/**
 * 「写入新密钥」与「清除已存密钥」两个动作的合并规则。
 *
 * 界面上这是两个独立控件：填写新密钥与勾选清除可以同时成立，不需要用户先
 * 取消勾选（历史实现里在密钥输入框 onChange 里强制 `setClearKey(false)`，
 * 于是勾选态会凭空消失，用户看到的是一个自己没动过的复选框被重置）。
 *
 * 语义上两者不冲突：写入新密钥本身就是覆盖旧密文，不存在"旧值残留"，因此
 * 新密钥存在时清除动作是多余的——提交只带新密钥，后端也就不会撞上
 * 「api_key 与 clear_api_key 不能同时提交」的校验。
 */

export interface KeyUpdate {
  /** 要写入的新密钥（trim 后非空才提交，空串表示不修改） */
  apiKey?: string;
  /** 是否请求删除库内已存密钥 */
  clearApiKey: boolean;
}

/**
 * 把两个控件状态合并成一次提交意图。
 *
 * - 填了新密钥：写新密钥（`clearApiKey` 恒 false，写入即覆盖）
 * - 没填但勾了清除：删库内密钥
 * - 都没动：什么也不提交
 */
export function resolveKeyUpdate(typed: string, clearRequested: boolean): KeyUpdate {
  const trimmed = typed.trim();
  if (trimmed) return { apiKey: trimmed, clearApiKey: false };
  if (clearRequested) return { apiKey: undefined, clearApiKey: true };
  return { apiKey: undefined, clearApiKey: false };
}

/**
 * 密钥区待提交项数（0 或 1）。
 *
 * 两个控件合起来只算一次变更：同时填新密钥又勾清除，最终仍是"密钥变了一次"。
 */
export function keyUpdatePendingCount(typed: string, clearRequested: boolean): number {
  const update = resolveKeyUpdate(typed, clearRequested);
  return update.apiKey !== undefined || update.clearApiKey ? 1 : 0;
}
