/**
 * 「確かに届いていない」と言えるメールの失敗に付ける印。
 *
 * 印の無い失敗は、本文を渡した後に返事が途切れた物で、届いたかもしれない。
 * 元の例外はそのまま投げるので、印を見ない呼び出し側の動きは変わらない。
 */
const notSent = new WeakSet<object>();

export function markMailNotSent(error: unknown): void {
  if (typeof error === 'object' && error !== null) notSent.add(error);
}

export function isMailNotSent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && notSent.has(error);
}
