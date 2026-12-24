/*
 * 期間の締めを送った時の控え。締まったと分かるまで、店と期間ごとに同じ鍵を使う。
 * 同じ鍵で送れば、返事が途切れた締めが届いていても二重には締まらず、済んだ締めの中身が返る。
 * 窓を閉じる・画面を読み直すのどれでも鍵が替わらないよう、このタブの間だけ残す。鍵は秘密ではない。
 */
export type HeldClose = {
  key: string
  /** 送るたびに変える番号。遅れて届いた返事が、後から送った締めの控えに触れないよう見分ける。 */
  operation: string
  /** 送った締めが済んだか、まだ分からない。true の間は、締めていないと言い切らない。 */
  unsure: boolean
}
export type ClosePeriod = { periodFrom: string; periodTo: string }

const PREFIX = 'settlement-close:'
const memory = new Map<string, HeldClose>()
const idOf = (accountId: string, period: ClosePeriod) => `${accountId}:${period.periodFrom}:${period.periodTo}`

export function readHeldClose(accountId: string, period: ClosePeriod): HeldClose | null {
  const id = idOf(accountId, period)
  const held = memory.get(id)
  if (held) return held
  try {
    const saved = JSON.parse(sessionStorage.getItem(PREFIX + id) ?? 'null') as Partial<HeldClose> | null
    return typeof saved?.key === 'string' && typeof saved.operation === 'string' && typeof saved.unsure === 'boolean' ? saved as HeldClose : null
  } catch {
    return null
  }
}

/**
 * 控えを書く・消す、ただ1つの口。今の控えが expected と同じ鍵・同じ操作の時だけ next に替える（null は控えなし）。
 * 違えば何もせず false を返す。
 */
export function replaceHeldClose(accountId: string, period: ClosePeriod, expected: HeldClose | null, next: HeldClose | null): boolean {
  const current = readHeldClose(accountId, period)
  if (current?.key !== expected?.key || current?.operation !== expected?.operation) return false
  const id = idOf(accountId, period)
  if (next) memory.set(id, next)
  else memory.delete(id)
  try {
    if (next) sessionStorage.setItem(PREFIX + id, JSON.stringify(next))
    else sessionStorage.removeItem(PREFIX + id)
  } catch { /* 保存できない時も、この画面の間は memory で足りる */ }
  return true
}

/** 送る直前に、同じ鍵のまま新しい操作の番号を付ける。before は、その前に送った締めの控え。 */
export function beginClose(accountId: string, period: ClosePeriod): { sent: HeldClose; before: HeldClose | null } {
  const before = readHeldClose(accountId, period)
  const sent = { key: before?.key ?? crypto.randomUUID(), operation: crypto.randomUUID(), unsure: true }
  replaceHeldClose(accountId, period, before, sent)
  return { sent, before }
}

/** 試験用。画面の再読み込みと同じく、memory だけを消す。 */
export function forgetCloseMemory() {
  memory.clear()
}
