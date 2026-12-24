/*
 * 期間の締めを送る鍵の控え。締まったと分かるまで、店と期間ごとに同じ鍵を使う。
 * 同じ鍵で送れば、返事が途切れた締めが届いていても二重には締まらず、済んだ締めの中身が返る。
 * 窓を閉じる・画面を読み直すのどれでも鍵が替わらないよう、このタブの間だけ残す。鍵は秘密ではない。
 */
const PREFIX = 'settlement-close:'
const memory = new Map<string, string>()
export type ClosePeriod = { periodFrom: string; periodTo: string }
const idOf = (accountId: string, period: ClosePeriod) => `${accountId}:${period.periodFrom}:${period.periodTo}`

export function heldCloseKey(accountId: string, period: ClosePeriod): string {
  const id = idOf(accountId, period)
  let key = memory.get(id)
  try {
    key ??= sessionStorage.getItem(PREFIX + id) ?? undefined
    key ??= crypto.randomUUID()
    sessionStorage.setItem(PREFIX + id, key)
  } catch {
    // 保存できない時も、この画面の間は memory で足りる。
    key ??= crypto.randomUUID()
  }
  memory.set(id, key)
  return key
}

/** 送った鍵の控えだけを消す。遅れて届いた返事が、後から作った鍵を消さないようにする。 */
export function forgetCloseKey(accountId: string, period: ClosePeriod, key: string) {
  const id = idOf(accountId, period)
  if (memory.get(id) !== key) return
  memory.delete(id)
  try { sessionStorage.removeItem(PREFIX + id) } catch { /* 上と同じ */ }
}

/** 試験用。画面の再読み込みと同じく、memory だけを消す。 */
export function forgetCloseMemory() {
  memory.clear()
}
