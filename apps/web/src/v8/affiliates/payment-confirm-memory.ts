/*
 * 支払いの確定を送ったのに、済んだかどうかがまだ分からない人の控え。店と人ごとに持つ。
 * 同じ鍵で送り直せば確定は1回だけになり、済んでいたかも分かる。
 * 窓を閉じる・店を替える・画面を読み直す、のどれでも別の鍵で送らせないよう、このタブの間だけ残す。鍵は秘密ではない。
 */
export type SettledTotal = { amount: number; conversionCount: number }
export type HeldPaymentConfirm = SettledTotal & {
  key: string
  statementKey: string
  /** 送る前に読めていた、この人の確定済みの合計。 */
  before: SettledTotal | null
}

const PREFIX = 'payment-confirm:'
const memory = new Map<string, HeldPaymentConfirm>()
const idOf = (accountId: string, affiliateId: string) => `${accountId}:${affiliateId}`

const isTotal = (value: unknown): value is SettledTotal =>
  Boolean(value) && typeof (value as SettledTotal).amount === 'number' && typeof (value as SettledTotal).conversionCount === 'number'

export function readHeldPaymentConfirm(accountId: string, affiliateId: string): HeldPaymentConfirm | null {
  const id = idOf(accountId, affiliateId)
  const found = memory.get(id)
  if (found) return found
  try {
    const saved = JSON.parse(sessionStorage.getItem(PREFIX + id) ?? 'null') as HeldPaymentConfirm | null
    if (!isTotal(saved) || typeof saved.key !== 'string' || typeof saved.statementKey !== 'string') return null
    return { ...saved, before: isTotal(saved.before) ? saved.before : null }
  } catch {
    return null
  }
}

export function holdPaymentConfirm(accountId: string, affiliateId: string, held: HeldPaymentConfirm) {
  const id = idOf(accountId, affiliateId)
  memory.set(id, held)
  try { sessionStorage.setItem(PREFIX + id, JSON.stringify(held)) } catch { /* 保存できない時も、この画面の間は memory で足りる */ }
}

export function releasePaymentConfirm(accountId: string, affiliateId: string) {
  const id = idOf(accountId, affiliateId)
  memory.delete(id)
  try { sessionStorage.removeItem(PREFIX + id) } catch { /* 上と同じ */ }
}

/** 試験用。画面の再読み込みと同じく、memory だけを消す。 */
export function forgetPaymentConfirmMemory() {
  memory.clear()
}
