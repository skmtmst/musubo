/*
 * 結果が分かっていない書き込みの控え（店ごと・操作の種類ごとに1つ）。
 * 来店スタンプの画面は店ごとに新しく作るので、送った画面が外れても、同じ店の画面はここを読む。結果が分かるまで、同じ種類の新しい送信を止める。
 * 結果が分からない時（通信切れ・時間切れ・サーバーの誤り）は、同じ組（payload）と同じ鍵（requestId）で確かめる。新しい鍵は作らない。
 * 置くのはメモリの中だけ（ページを読み込み直すと消える）。お客さまの名前は持たない。
 * 対象は、二重に送るとサーバーで二重に効く操作だけ（店で手入力・旧特典の使用・カードを新しく作る）。
 */

export type UnsettledKind = 'grant' | 'legacy-use' | 'card-create'

export type UnsettledWrite<P = unknown> = {
  readonly accountId: string
  readonly kind: UnsettledKind
  readonly payload: P
  readonly requestId: string
  /** sending＝返事待ち、unknown＝返事が来ず結果が分からない。 */
  readonly state: 'sending' | 'unknown'
}

const writes = new Map<string, UnsettledWrite>()
const listeners = new Set<() => void>()
const slot = (accountId: string, kind: UnsettledKind) => `${accountId}\u0000${kind}`
const notify = () => { for (const listener of [...listeners]) listener() }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** この店・この種類の、結果が分かっていない書き込み。 */
export function readUnsettledWrite<P>(accountId: string, kind: UnsettledKind): UnsettledWrite<P> | null {
  return (writes.get(slot(accountId, kind)) as UnsettledWrite<P> | undefined) ?? null
}

/**
 * 送る前に控える。返事待ちが残っている時は null（送らない）。
 * 結果が分からない控えがある時は、同じ組の時だけ同じ鍵で送り直す（組が違えば null。結果が分かるまで新しい内容は送らない）。
 */
export function startUnsettledWrite<P>(accountId: string, kind: UnsettledKind, payload: P, makeRequestId: () => string): UnsettledWrite<P> | null {
  const prior = writes.get(slot(accountId, kind))
  if (prior && (prior.state === 'sending' || !same(prior.payload, payload))) return null
  const next: UnsettledWrite<P> = { accountId, kind, payload, requestId: prior?.requestId ?? makeRequestId(), state: 'sending' }
  writes.set(slot(accountId, kind), next)
  notify()
  return next
}

/** 結果が分かった（成功・受け付け中・サーバーが断った）。同じ鍵の控えだけを外す。 */
export function settleUnsettledWrite(write: UnsettledWrite): void {
  const now = writes.get(slot(write.accountId, write.kind))
  if (!now || now.requestId !== write.requestId) return
  writes.delete(slot(write.accountId, write.kind))
  notify()
}

/** 返事が来ず、結果が分からない。控えは残し、同じ組と鍵で確かめられるようにする。 */
export function markUnsettledWriteUnknown(write: UnsettledWrite): void {
  const now = writes.get(slot(write.accountId, write.kind))
  if (!now || now.requestId !== write.requestId) return
  writes.set(slot(write.accountId, write.kind), { ...now, state: 'unknown' })
  notify()
}

/** 返事から結果が分かるか。サーバーが 4xx で断った時だけ「分かった」。通信切れ・時間切れ・5xx は分からない。 */
export function resultUnknown(caught: unknown): boolean {
  const status = (caught as { status?: unknown } | null)?.status
  return !(typeof status === 'number' && status >= 400 && status < 500)
}

export function subscribeUnsettledWrites(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 試験用。ページを読み込み直した時と同じく、控えを全部消す。 */
export function forgetUnsettledWrites(): void {
  writes.clear()
  notify()
}
