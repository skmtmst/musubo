/*
 * 結果が分かっていない書き込みの控え（店ごと・操作の種類ごとに1つ）。
 * 来店スタンプの画面は店ごとに新しく作るので、送った画面が外れても、同じ店の画面はここを読む。結果が分かるまで、同じ種類の新しい送信を止める。
 * 置くのはメモリの中だけ。ページを再読み込みすると消え、一覧と記録は送った後に読んだ物になる（これが［画面を読み直す］）。
 * お客さまの名前と暗証番号は持たない。対象は、二重に送るとサーバーで二重に効く操作だけ（店で手入力・旧特典の使用）。
 *
 * 決まりは nextUnsettled の1か所にだけ書く（口ごとに書かない）。
 * - 最初の送信：成功・はっきり断られた（408・429・処理中を除く 4xx）なら外す。それ以外は「不明」にする。
 * - 不明の控えを外すのは、同じ鍵の再送が成功した時だけ（処理済みの返事も成功で返る）。一覧や記録の読み取りでは外さない。
 *   再送のそのほかの返事では外さず、鍵もそのまま。はっきり断られたら refused を付ける（読み直して記録を見る案内に替える）。
 *
 * カードを新しく作る時の送信の鍵（cardCreateKey）は、この下にまとめて置く（ページを読み直しても残す）。
 */

export type UnsettledKind = 'grant' | 'legacy-use'

/** first＝最初の送信の返事待ち、unknown＝結果が分からない、retry＝同じ鍵の再送の返事待ち。 */
export type UnsettledPhase = 'first' | 'unknown' | 'retry'

export type UnsettledWrite<P = unknown> = {
  readonly accountId: string
  readonly kind: UnsettledKind
  readonly payload: P
  readonly requestId: string
  readonly phase: UnsettledPhase
  /** 不明になった後の再送が、はっきり断られた。 */
  readonly refused: boolean
}

/** 返事の分け方。success＝成功（処理済みも含む）、refused＝はっきり断られた、unknown＝結果が分からない。 */
export type UnsettledReply = 'success' | 'refused' | 'unknown'

export type UnsettledEvent<P> =
  | { readonly type: 'send'; readonly accountId: string; readonly kind: UnsettledKind; readonly payload: P; readonly requestId: string }
  | { readonly type: 'reply'; readonly requestId: string; readonly reply: UnsettledReply }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * 控えの決まり（状態×出来事→次の状態）。accepted は「送ってよい」「返事を入れた」など、出来事を受け付けたか。
 * 返事は鍵が一致する時だけ受け付ける。
 */
export function nextUnsettled<P>(now: UnsettledWrite<P> | null, event: UnsettledEvent<P>): { next: UnsettledWrite<P> | null; accepted: boolean } {
  if (event.type === 'send') {
    if (!now) return { next: { accountId: event.accountId, kind: event.kind, payload: event.payload, requestId: event.requestId, phase: 'first', refused: false }, accepted: true }
    if (now.phase !== 'unknown' || !same(now.payload, event.payload)) return { next: now, accepted: false }
    return { next: { ...now, phase: 'retry' }, accepted: true }
  }
  if (!now || event.requestId !== now.requestId) return { next: now, accepted: false }
  if (event.reply === 'success') return { next: null, accepted: true }
  if (now.phase === 'first') return event.reply === 'refused' ? { next: null, accepted: true } : { next: { ...now, phase: 'unknown' }, accepted: true }
  return { next: { ...now, phase: 'unknown', refused: now.refused || event.reply === 'refused' }, accepted: true }
}

/**
 * 返事の分け方。返事が来た（例外なし）なら success。サーバーが 4xx ではっきり断った時だけ refused。
 * 408（時間切れ）・429（混雑）・処理中の 409（operation_pending）・5xx・通信断は unknown。
 */
export function classifyReply(caught: unknown): UnsettledReply {
  const e = caught as { status?: unknown; code?: unknown } | null
  const status = e?.status
  if (typeof status !== 'number' || status === 408 || status === 429 || e?.code === 'operation_pending') return 'unknown'
  return status >= 400 && status < 500 ? 'refused' : 'unknown'
}

const writes = new Map<string, UnsettledWrite>()
const listeners = new Set<() => void>()
const slot = (accountId: string, kind: UnsettledKind) => `${accountId}\u0000${kind}`
const notify = () => { for (const listener of [...listeners]) listener() }

/** この店・この種類の、結果が分かっていない書き込み。 */
export function readUnsettledWrite<P>(accountId: string, kind: UnsettledKind): UnsettledWrite<P> | null {
  return (writes.get(slot(accountId, kind)) as UnsettledWrite<P> | undefined) ?? null
}

function apply<P>(accountId: string, kind: UnsettledKind, event: UnsettledEvent<P>): { next: UnsettledWrite<P> | null; accepted: boolean } {
  const result = nextUnsettled(readUnsettledWrite<P>(accountId, kind), event)
  if (result.accepted) {
    if (result.next) writes.set(slot(accountId, kind), result.next)
    else writes.delete(slot(accountId, kind))
    notify()
  }
  return result
}

/** 送る前に控える。送ってよい時だけ控えを返す（返事待ち・内容の違う不明は null）。 */
export function startUnsettledWrite<P>(accountId: string, kind: UnsettledKind, payload: P, makeRequestId: () => string): UnsettledWrite<P> | null {
  const prior = readUnsettledWrite<P>(accountId, kind)
  const result = apply<P>(accountId, kind, { type: 'send', accountId, kind, payload, requestId: prior?.requestId ?? makeRequestId() })
  return result.accepted ? result.next : null
}

/** 返事を控えに入れる（caught が null なら成功）。結果がまだ分からず控えが残る時は true（失敗の知らせは出さず帯に任せる）。 */
export function replyUnsettledWrite(write: UnsettledWrite, caught: unknown | null): boolean {
  const { next } = apply(write.accountId, write.kind, { type: 'reply', requestId: write.requestId, reply: caught === null ? 'success' : classifyReply(caught) })
  return next !== null && next.requestId === write.requestId
}

export function subscribeUnsettledWrites(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 試験用。ページを再読み込みした時と同じく、控えを全部消す。 */
export function forgetUnsettledWrites(): void {
  writes.clear()
  notify()
}

/*
 * 新しいカードの送信の鍵。店ごとの「新しいカードの下書き」と一組で、同じ下書きから送る限り同じ鍵になる（サーバーは同じ鍵なら同じカードを返す）。
 * 成功の返事では捨てない（店を往復した前の画面の返事が、今の画面の鍵を動かさない）。捨てるのは、下書きを捨てた時と、読んだ一覧にその id のカードが載った時だけ。
 * ページを読み直しても残るよう、タブの中の保存（sessionStorage）にも置く。使えない時はメモリだけ。
 */
const createKeys = new Map<string, string>()
const storageKey = (accountId: string) => `visit-stamp-create-key:${accountId}`
const storage = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.sessionStorage } catch { return null } }

/** この店の新しいカードの下書きの鍵。無ければ作って覚える。 */
export function cardCreateKey(accountId: string, makeKey: () => string): string {
  const key = createKeys.get(accountId) ?? storage()?.getItem(storageKey(accountId)) ?? makeKey()
  createKeys.set(accountId, key)
  try { storage()?.setItem(storageKey(accountId), key) } catch { /* 置けなくてもメモリの鍵で送る */ }
  return key
}

/** 下書きを捨てた時に鍵を捨てる（次の下書きは別の鍵）。 */
export function forgetCardCreateKey(accountId: string): void {
  createKeys.delete(accountId)
  try { storage()?.removeItem(storageKey(accountId)) } catch { /* 無ければ何もしない */ }
}

/** 読んだ一覧に、この店の鍵の id のカードが載っていれば鍵を捨てる（作れたと分かった）。 */
export function settleCardCreateKey(accountId: string, listedIds: readonly string[]): void {
  const key = createKeys.get(accountId) ?? storage()?.getItem(storageKey(accountId))
  if (key && listedIds.includes(key)) forgetCardCreateKey(accountId)
}

/** 試験用。どの店の鍵も捨てる。 */
export function forgetAllCardCreateKeys(): void {
  for (const accountId of [...createKeys.keys()]) forgetCardCreateKey(accountId)
  const s = storage()
  if (s) for (const k of Object.keys(s)) if (k.startsWith('visit-stamp-create-key:')) s.removeItem(k)
}
