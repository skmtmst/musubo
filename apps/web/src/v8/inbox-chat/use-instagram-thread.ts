'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { describeApiFailure, isApiErrorInstance } from '@/components/shared/api-error-message'
import { PERMISSION_LOCK_REASON, permissionLockReason } from '@/components/shared/permission-lock'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { useOpsStatusVisible } from '@/lib/ops-status-access'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { api } from '@/lib/api'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import type { InstagramConversationDetail, InstagramInboxConversation } from '@line-crm/shared'
import { UNANSWERED_REFRESH_EVENT, INBOX_READ_REFRESH_EVENT } from '@/lib/events'
import { canEditFeature } from '@/lib/staff-capability'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { canAdministerRole, canManageRole } from '@/lib/staff-role'

export type InstagramMessage = InstagramConversationDetail['messages'][number]
export type InstagramReplyState = InstagramConversationDetail['replyState']
export type InstagramPendingReply = NonNullable<InstagramConversationDetail['pendingReply']>
type Detail = InstagramConversationDetail

/** Instagram の決まり：お客さまの最後のメッセージから24時間だけ返信できる。Worker も同じ物差しで断る。 */
export const INSTAGRAM_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000
/** 期限の残りを数え直す間隔。開いたまま期限を過ぎても送れる形のまま残さない。 */
const CLOCK_TICK_MS = 30 * 1000

/** 返信の宛先にする、お客さまの最後のメッセージ。お客さまから届いていなければ null。 */
export function latestIncoming(messages: readonly InstagramMessage[]): InstagramMessage | null {
  let latest: InstagramMessage | null = null
  let latestAt = -Infinity
  for (const message of messages) {
    if (message.direction !== 'incoming') continue
    const at = Date.parse(message.createdAt)
    if (Number.isFinite(at) && at >= latestAt) { latest = message; latestAt = at }
  }
  return latest
}

/** 返信できる最後の時刻（ミリ秒）。お客さまから届いていなければ null。 */
export function instagramReplyDeadline(messages: readonly InstagramMessage[]): number | null {
  const last = latestIncoming(messages)
  return last ? Date.parse(last.createdAt) + INSTAGRAM_REPLY_WINDOW_MS : null
}

/** 返信できない理由（送れる時は空）。結果の分からない返信は別の知らせで扱うので、ここには入れない。 */
export function instagramBlockedReason(detail: Detail, deadline: number | null, now: number): string {
  if (detail.replyState === 'disconnected') return '接続が切れているため返信できません。Instagram の接続を確認してください。'
  if (detail.replyState === 'permission_required') return 'DM の権限がありません。Instagram をつなぎ直してください。'
  if (deadline === null) return 'お客さまからのメッセージが無いため、まだ返信できません。'
  if (now >= deadline) return '最後のお客さまのメッセージから24時間を過ぎたため返信できません。'
  return ''
}

/**
 * 受信箱で開いた Instagram の会話1つの読み書き。中央の会話と右の欄が同じ値を見る。
 * - 開いたら読み込み、書ける人だけ既読にする（閲覧のみは読むだけ）。
 * - 送るのは1回ずつ。結果が分かるまで同じ送信キーを使い、失敗の後も同じ文なら同じキーで送る（二重送信を作らない）。
 * - 結果の分からない返信がある間は送らない。届いていることを確かめた管理者が「送信済み」を記録して解く。
 */
export function useInstagramThread(chat: InstagramInboxConversation | null, role: string | null, onChanged: () => void, onRead?: () => void) {
  const account = chat?.lineAccountId ?? ''
  const senderId = chat?.friendId ?? ''
  const instagramId = chat?.instagramId ?? ''
  const threadKey = account && instagramId && senderId ? `${account}\u001f${instagramId ?? ''}\u001f${senderId}` : ''
  const { value: detail, setValue: setDetail } = useListSnapshot<Detail | null>(threadKey, null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [text, setTextState] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [sendOutcomeUnconfirmed, setSendOutcomeUnconfirmed] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const lock = useRef(false)
  const resolveLock = useRef(false)
  const keyTarget = useRef('')
  const [readError, setReadError] = useState('')
  const [readAttempt, setReadAttempt] = useState(0)
  const markedReadKeyRef = useRef<string | null>(null)
  const key = useRef<string | null>(null)
  const generation = useRef(0)
  const loadSeqRef = useRef(0)
  const unconfirmedAfterSeqRef = useRef(0)
  const uncertain = useRef<{ text: string; knownIds: Set<string>; definiteFailure: boolean } | null>(null)
  const onReadRef = useRef(onRead); onReadRef.current = onRead
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  const impersonating = useOpsStatusVisible()
  const canManage = canManageRole(role)
  const canEdit = !impersonating && role !== null && canEditFeature('/chats', role) && !readStaffIdentity()?.readOnly
  const canConfirmSent = canEdit && canAdministerRole(role)

  const load = useCallback(async () => {
    if (!threadKey) return
    const current = generation.current
    const seq = ++loadSeqRef.current
    try {
      invalidateApiReads('/api/instagram/conversations', account)
      const result = await withRequestTimeout(api.instagram.conversation(account, senderId, instagramId))
      if (current !== generation.current || seq !== loadSeqRef.current) return
      if (!result.success || !result.data || !Array.isArray(result.data.messages) || !['ready', 'disconnected', 'permission_required'].includes(result.data.replyState)) throw new Error('invalid')
      setDetail(result.data)
      setLoadFailed(false)
      const attempt = uncertain.current
      const delivered = Boolean(attempt && result.data.messages.some(message => message.direction === 'outgoing' && message.content === attempt.text && !attempt.knownIds.has(message.id)))
      const confirmed = !attempt || attempt.definiteFailure || Boolean(result.data.pendingReply) || delivered
      if (delivered) { setTextState(''); key.current = null; setSendError('') }
      if (seq > unconfirmedAfterSeqRef.current && confirmed) {
        unconfirmedAfterSeqRef.current = 0
        setSendOutcomeUnconfirmed(false)
        uncertain.current = null
      }
      setNow(Date.now())
    } catch {
      if (current === generation.current && seq === loadSeqRef.current) setLoadFailed(true)
    }
  }, [threadKey, setDetail]) // eslint-disable-line react-hooks/exhaustive-deps -- 相手の3つの値は threadKey に入っている

  const announce = () => {
    onChangedRef.current()
    window.dispatchEvent(new Event(UNANSWERED_REFRESH_EVENT))
  }

  // 相手が替わったら前の相手の文・送信キー・結果を持ち越さない。遅れて届いた前の応答も捨てる。
  useEffect(() => {
    generation.current += 1
    loadSeqRef.current = 0
    unconfirmedAfterSeqRef.current = 0
    lock.current = false
    resolveLock.current = false
    markedReadKeyRef.current = null
    setReadError('')
    keyTarget.current = ''
    key.current = null
    uncertain.current = null
    setDetail(null)
    setLoadFailed(false)
    setTextState('')
    setSending(false)
    setSendError('')
    setSendOutcomeUnconfirmed(false)
    setResolving(false)
    setResolveError('')
    void load()
    return () => { generation.current += 1 }
  }, [load, setDetail])

  /*
   * 開いたままの会話に新着が届いたら（一覧の最終受信の時刻が進んだら）本文を読み直す。
   * 期限を過ぎた会話でも、お客さまの新しいメッセージで期限が延びて返信できるようになる。
   * 入力中の文・送信キーはそのまま残す（相手は替わっていない）。
   */
  const lastMessageAt = chat?.lastMessageAt ?? null
  const seenMessageAt = useRef<{ key: string; at: string | null }>({ key: '', at: null })
  useEffect(() => {
    const seen = seenMessageAt.current
    seenMessageAt.current = { key: threadKey, at: lastMessageAt }
    // 相手が替わった時の読み込みは上の効果が持つ。ここは同じ相手で時刻が進んだ時だけ。
    if (!threadKey || seen.key !== threadKey || seen.at === lastMessageAt) return
    void load()
  }, [threadKey, lastMessageAt, load])

  const target = detail ? latestIncoming(detail.messages) : null
  const latestIncomingId = target?.id ?? detail?.messages.filter(message => message.direction === 'incoming').at(-1)?.id ?? null
  const readTargetKey = threadKey && latestIncomingId ? `${threadKey}\u001f${latestIncomingId}` : null

  useEffect(() => {
    if (!readTargetKey || !canEdit || loadFailed || markedReadKeyRef.current === readTargetKey) return
    const current = generation.current
    markedReadKeyRef.current = readTargetKey
    setReadError('')
    void withRequestTimeout(api.instagram.markConversationRead(account, senderId, instagramId))
      .then(result => {
        if ((result as { success?: boolean })?.success === false) throw new Error('Read failed')
        if (current === generation.current) {
          onReadRef.current?.()
          window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
        }
      })
      .catch(() => {
        if (current === generation.current) {
          if (markedReadKeyRef.current === readTargetKey) markedReadKeyRef.current = null
          setReadError('既読を保存できませんでした。もう一度お試しください。')
        }
      })
  }, [readTargetKey, canEdit, loadFailed, readAttempt]) // eslint-disable-line react-hooks/exhaustive-deps -- 表示した最後の受信メッセージ・相手・権限が替わった時だけ既読にする

  useEffect(() => {
    if (!threadKey) return
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    return () => window.clearInterval(timer)
  }, [threadKey])

  const deadline = detail ? instagramReplyDeadline(detail.messages) : null
  const pending = detail?.pendingReply ?? null
  const blockedReason = detail ? instagramBlockedReason(detail, deadline, now) : ''
  const canSend = canEdit && !loadFailed && detail !== null && !pending && !sendOutcomeUnconfirmed && !blockedReason && target !== null
  const lockedReason = impersonating ? PERMISSION_LOCK_REASON.impersonationSend : role === null ? undefined : permissionLockReason(role, canEdit)

  const setText = (value: string) => {
    setTextState(value)
    // 文を変えたら別の返信。送信キーも新しくする。
    key.current = null
  }

  const send = async () => {
    if (lock.current || !canSend || !target || !text.trim() || text.length > 1000 || readPermissionSessionSnapshot()?.impersonation) return
    if (Date.now() >= (deadline ?? 0)) { setNow(Date.now()); return }
    lock.current = true
    const current = generation.current
    setSending(true)
    setSendError('')
    if (keyTarget.current !== target.id) { key.current = null; keyTarget.current = target.id }
    key.current ??= crypto.randomUUID()
    try {
      const result = await withRequestTimeout(api.instagram.sendReply(account, target.id, text, key.current))
      if (!result.success) throw new Error(result.error || '返信できませんでした。')
      if (current !== generation.current) return
      setTextState('')
      key.current = null
    } catch (error) {
      if (current !== generation.current) return
      setSendError(isApiErrorInstance(error) && [400, 401, 403, 404, 409, 422].includes(error.status) ? describeApiFailure(error, '返信') : '送信結果を確認できませんでした。Instagram で届いたか確かめてください。')
      uncertain.current = { text, knownIds: new Set(detail?.messages.filter(message => message.direction === 'outgoing').map(message => message.id)), definiteFailure: isApiErrorInstance(error) && [400, 401, 403, 404, 409, 422].includes(error.status) }
      unconfirmedAfterSeqRef.current = loadSeqRef.current
      setSendOutcomeUnconfirmed(true)
    }
    // 結果の分からない返信はサーバーが控える。読み直してから次を押せるようにし、同じ相手へ重ねて送らない。
    await load()
    if (current !== generation.current) return
    lock.current = false
    setSending(false)
    announce()
  }

  const resolveSent = async (): Promise<boolean> => {
    if (!pending || !pending.canResolve || !canEdit || !canConfirmSent || resolveLock.current || readPermissionSessionSnapshot()?.impersonation) return false
    resolveLock.current = true
    const current = generation.current
    setResolving(true)
    setResolveError('')
    try {
      const result = await withRequestTimeout(api.instagram.resolveReply(account, senderId, instagramId, pending.key, 'sent'))
      if (result?.success === false) throw new Error(result.error)
      if (current !== generation.current) return false
      if (key.current === pending.key || text.trim() === pending.content.trim()) {
        key.current = null
        setTextState('')
      }
      setSendError('')
      uncertain.current = null
      setSendOutcomeUnconfirmed(false)
      await load()
      announce()
      return true
    } catch (error) {
      if (current === generation.current) setResolveError(describeApiFailure(error, '送信結果の記録'))
      return false
    } finally {
      if (current === generation.current) { setResolving(false); resolveLock.current = false }
    }
  }

  return {
    detail, loadFailed, reload: load, text, setText, sending, sendError, sendOutcomeUnconfirmed, send,
    canEdit, canManage, readError, retryRead: () => setReadAttempt(value => value + 1), canConfirmSent, canSend, lockedReason, blockedReason, deadline, now, pending,
    resolveSent, resolving, resolveError, clearResolveError: () => setResolveError(''),
  }
}

export type InstagramThread = ReturnType<typeof useInstagramThread>
