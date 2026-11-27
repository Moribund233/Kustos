/**
 * Issue / PR 编号的展示口径。
 *
 * 服务端编号是 32 位十六进制，界面只显示前 8 位短哈希；跳转与引用仍用完整值，
 * 短前缀由服务端按唯一前缀解析。
 */

/** 界面展示用的短哈希。 */
export function shortHash(number: string): string {
  return number.slice(0, 8);
}

/** 校验用户输入的哈希：8-32 位十六进制。 */
export function isHashNumber(value: string): boolean {
  return /^[0-9a-f]{8,32}$/i.test(value);
}
