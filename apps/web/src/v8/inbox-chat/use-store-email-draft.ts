import { useCallback, useSyncExternalStore } from 'react'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { ApiError, api } from '@/lib/api'
import { knownValue } from '@/lib/known-value'
import { withRequestTimeout } from '@/lib/request-timeout'

/** 押した返信。requestId は、同じ返信を何度送っても1通だけ届くための印。 */
export interface StoreEmailReply {
  requestId: string; text: string; at: string
  status: 'sending' | 'sent' | 'failed'
  /** 送れたかもしれない失敗。書き直すと2通になるので、同じ物を送る以外はさせない。 */
  uncertain: boolean
  messageId: string | null
}
export interface StoreEmailDraft { text: string; error: string; replies: StoreEmailReply[] }
export interface StoreEmailTarget { scope: string; accountId: string; threadId: string }

const EMPTY: StoreEmailDraft = { text: '', error: '', replies: [] }
const drafts = new Map<string, StoreEmailDraft>()
const listeners = new Set<() => void>()
const read = (scope: string) => drafts.get(scope) ?? EMPTY
function write(scope: string, next: Partial<StoreEmailDraft>) {
  drafts.set(scope, { ...read(scope), ...next })
  listeners.forEach((listener) => listener())
}
const update = (scope: string, requestId: string, next: Partial<StoreEmailReply>) =>
  write(scope, { replies: read(scope).replies.map((reply) => reply.requestId === requestId ? { ...reply, ...next } : reply) })
export const removeStoreEmailReply = (scope: string, requestId: string) =>
  write(scope, { replies: read(scope).replies.filter((reply) => reply.requestId !== requestId) })

/** サーバーは2分で「届いたか不明」に決めるので、それまで待って確かめる。 */
const CHECK_MS = 10_000
const CHECKS = 15
const REASONS: Record<string, string> = { DAILY_LIMIT: '今日はこのお店から200通送りました。明日からまた送れます。' }
const UNCERTAIN = '通信が切れて、送れたか確かめられませんでした。［もう一度送る］を押してください。同じ返信は2通届きません。'

/** 画面を移っても最後まで進める。結果が分からない時は、同じ印で確かめ直す（送れていれば、もう1通は送られない）。 */
async function deliver({ scope, accountId, threadId }: StoreEmailTarget, requestId: string, text: string) {
  for (let left = CHECKS, lost = 0; ; left -= 1) {
    try {
      const result = await withRequestTimeout(api.accountEmail.reply(accountId, threadId, { text, requestId }))
      if (!result.success) throw new Error('reply_failed')
      update(scope, requestId, { status: 'sent', messageId: result.data.messageId })
      return
    } catch (failure) {
      const known = failure instanceof ApiError
      const sending = known && failure.code === 'SENDING'
      const refused = known && !sending && (failure.status < 500 || failure.code === 'NOT_SENT')
      if (!sending) lost += 1
      if (refused || left <= 0 || lost > 1) {
        write(scope, { error: refused ? knownValue(REASONS, failure.code ?? '', describeApiFailure(failure, '返信の送信')) : UNCERTAIN })
        update(scope, requestId, { status: 'failed', uncertain: !refused })
        return
      }
      await new Promise((resolve) => { setTimeout(resolve, CHECK_MS) })
    }
  }
}

/** 押したらすぐ会話に「送信中」で並べ、入力欄を空にする。 */
export function sendStoreEmailReply(target: StoreEmailTarget, text: string) {
  const reply: StoreEmailReply = { requestId: crypto.randomUUID(), text, at: new Date().toISOString(), status: 'sending', uncertain: false, messageId: null }
  write(target.scope, { text: '', error: '', replies: [...read(target.scope).replies, reply] })
  void deliver(target, reply.requestId, text)
}
export function resendStoreEmailReply(target: StoreEmailTarget, reply: StoreEmailReply) {
  if (read(target.scope).replies.find((item) => item.requestId === reply.requestId)?.status !== 'failed') return
  update(target.scope, reply.requestId, { status: 'sending' })
  write(target.scope, { error: '' })
  void deliver(target, reply.requestId, reply.text)
}
/** 送れなかった文を入力欄に戻して直す。 */
export function editStoreEmailReply(scope: string, reply: StoreEmailReply) {
  removeStoreEmailReply(scope, reply.requestId)
  const { text } = read(scope)
  write(scope, { text: text ? `${text}\n${reply.text}` : reply.text, error: '' })
}

/** 書きかけと送信中を会話ごとに持つ。ほかの会話へ移って戻っても続きが見える。画面を読み直すと消える（メールの文を端末に残さない）。 */
export function useStoreEmailDraft(scope: string): [StoreEmailDraft, (change: Partial<Pick<StoreEmailDraft, 'text' | 'error'>>) => void] {
  const draft = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => read(scope),
    () => EMPTY,
  )
  return [draft, useCallback((next) => write(scope, next), [scope])]
}
