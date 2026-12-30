/*
 * 支払いの確定を送った人の控え。結果が分かるまで、店と人ごとに持つ。
 * 同じ鍵で送れば、対象が変わっていても確定は1回だけになる。鍵は結果が分かるまで変えない。
 * 窓を閉じる・店を替える・画面を読み直す、のどれでも別の鍵で送らせないよう、このタブの間だけ残す。鍵は秘密ではない。
 */
export type HeldPaymentConfirm = {
  key: string
  /** 送るたびに変える番号。遅れて届いた返事が、後から送った操作の控えに触れないよう見分ける。 */
  operation: string
  statementKey: string
  name: string
  /** 最後に送った対象の版。 */
  version: string
  /** 送った版ごとの「明細とLINE」の選択。同じ版では、最初に押した時のものを残す。 */
  choices: Record<string, boolean>
  /** 送った確定が済んだか、まだ分からない。断られただけの時は false。 */
  unsure: boolean
  /** 確定は済んだが、明細とLINEの知らせがまだ済んでいない。 */
  confirmed?: boolean
}

const PREFIX = 'payment-confirm:'
const memory = new Map<string, HeldPaymentConfirm>()
const idOf = (accountId: string, affiliateId: string) => `${accountId}:${affiliateId}`

function isHeld(value: unknown): value is HeldPaymentConfirm {
  if (!value || typeof value !== 'object') return false
  const held = value as Partial<HeldPaymentConfirm>
  return typeof held.key === 'string' && typeof held.operation === 'string' && typeof held.statementKey === 'string' && typeof held.name === 'string'
    && typeof held.version === 'string' && typeof held.unsure === 'boolean' && Boolean(held.choices) && typeof held.choices === 'object'
}

function readSaved(id: string): HeldPaymentConfirm | null {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(PREFIX + id) ?? 'null')
    return isHeld(saved) ? saved : null
  } catch {
    return null
  }
}

export function readHeldPaymentConfirm(accountId: string, affiliateId: string): HeldPaymentConfirm | null {
  const id = idOf(accountId, affiliateId)
  return memory.get(id) ?? readSaved(id)
}

/** この店で、確定できたかまだ分からない人と、明細がまだの人。報酬が0件になって一覧から消えた人も含む。 */
export function listOpenPaymentConfirms(accountId: string): { id: string; name: string; confirmed: boolean }[] {
  const ids = new Set(memory.keys())
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index)
      if (key?.startsWith(PREFIX)) ids.add(key.slice(PREFIX.length))
    }
  } catch { /* 保存を読めない時も、この画面の間は memory で足りる */ }
  const store = idOf(accountId, '')
  return [...ids].filter((id) => id.startsWith(store)).sort().flatMap((id) => {
    const held = memory.get(id) ?? readSaved(id)
    return held?.unsure || held?.confirmed ? [{ id: id.slice(store.length), name: held.name, confirmed: Boolean(held.confirmed) }] : []
  })
}

/**
 * 控えを書く・消す、ただ1つの口。今の控えが expected と同じ鍵・同じ操作の時だけ next に替える（null は控えなし）。
 * 違えば何もせず false を返す。遅れて届いた返事が、後から送った別の確定の控えを消すのを防ぐ。
 */
export function replacePaymentConfirm(accountId: string, affiliateId: string, expected: HeldPaymentConfirm | null, next: HeldPaymentConfirm | null): boolean {
  const current = readHeldPaymentConfirm(accountId, affiliateId)
  if (current?.key !== expected?.key || current?.operation !== expected?.operation) return false
  const id = idOf(accountId, affiliateId)
  if (next) memory.set(id, next)
  else memory.delete(id)
  try {
    if (next) sessionStorage.setItem(PREFIX + id, JSON.stringify(next))
    else sessionStorage.removeItem(PREFIX + id)
  } catch { /* 保存できない時も、この画面の間は memory で足りる */ }
  return true
}

/** 試験用。画面の再読み込みと同じく、memory だけを消す。 */
export function forgetPaymentConfirmMemory() {
  memory.clear()
}
