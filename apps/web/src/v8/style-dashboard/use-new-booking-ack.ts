'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { styleApi } from '@/lib/api/helpers/styles'
import { notifyToast } from '@/components/shared/toast'
import { classifyApiFailure, describeApiFailure } from '@/components/shared/api-error-message'
import { formatCount } from '@/lib/format'
import type { IndustryStyle, StyleSideBooking } from './model'

/*
 * 飲食の「今日の確認」の新着予約を確認済みにする・未確認に戻す。確認済みは店の全員で共有する口に残る。
 * 口の全件指定は押した後に入った予約や画面に無い店舗の予約まで含むため使わず、画面が数えた予約を1件ずつ送る。
 * 押した行はすぐ一覧から外し、できなかった行は戻して理由を知らせる。直前に確認済みにした分は、カードの中の操作で
 * 未確認に戻せる（知らせには戻す操作を付けない）。アカウント・スタイル・権限が変わったら状態を捨て、送り途中の結果も使わない。
 */

type Sent = { operationId: string; storeId: string; bookingId: string; name: string }
type AckState = { key: string | null; hidden: ReadonlyMap<string, 'sending' | 'done'>; last: readonly Sent[]; busy: boolean }

export type NewBookingAck = {
  /** 確認の操作を出すか（飲食・予約を編集できる人・アカウントが決まっている）。 */
  active: boolean
  /** 送っている間。確認の操作をすべて押せなくする。 */
  busy: boolean
  /** 一覧から外す予約（送っている途中と、確認済みにした分）。 */
  hidden: ReadonlySet<string>
  /** 直前に確認済みにした分。未確認に戻せる。1件なら名前を持つ。 */
  last: { count: number; name: string | null } | null
  /** 送っている間と、未確認に戻せる分がある間は、新着予約の項目を開いたままにする（全部を確認済みにしても戻す操作を隠さない）。 */
  holdOpen: boolean
  acknowledge: (targets: readonly StyleSideBooking[]) => void
  undo: () => void
}

/** 同時に送る数。すべて確認済みにする時も、口へ一度に押し寄せない。 */
const SENDING_AT_ONCE = 4
const blank = (key: string | null): AckState => ({ key, hidden: new Map(), last: [], busy: false })
const subject = (items: readonly { name: string }[]) => (items.length === 1 ? items[0].name : formatCount(items.length, '件'))

/**
 * できなかった時の知らせの文（知らせは2行までなので短く）。何ができなかったか・次にすること。
 * 権限と回数の制限は共通の文だけにする。予約の取り消し・日付の変わり目・店舗の切り替えで口が断った時は読み直しを促す。
 */
export function newBookingAckFailure(what: string, error: unknown): string {
  const kind = classifyApiFailure(error)
  if (kind === 'forbidden' || kind === 'rateLimited') return describeApiFailure(error, '確認済みにする')
  const status = error && typeof error === 'object' && 'status' in error ? error.status : null
  const changed = kind === 'missing' || kind === 'invalid' || status === 409 || status === 410 || error === null
  return `${what}。${changed ? '予約が変わりました。読み直してください。' : '通信を確かめて、もう一度お試しください。'}`
}

async function settleEach<T, R>(items: readonly T[], send: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = []
  let next = 0
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      try { results[index] = { status: 'fulfilled', value: await send(items[index]) } } catch (reason) { results[index] = { status: 'rejected', reason } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(SENDING_AT_ONCE, items.length) }, worker))
  return results
}

function marked(hidden: ReadonlyMap<string, 'sending' | 'done'>, ids: readonly string[], mark: (id: string) => 'sending' | 'done' | null) {
  const next = new Map(hidden)
  for (const id of ids) {
    const value = mark(id)
    if (value) next.set(id, value)
    else next.delete(id)
  }
  return next
}

export function useNewBookingAck({ accountId, style, enabled, refresh }: {
  accountId: string | null
  style: IndustryStyle
  /** 飲食で、予約を編集できる人だけ true（閲覧のみ・役割の確認中は false）。 */
  enabled: boolean
  /** 送った後に一覧を読み直す（ほかの担当者の確認もここで反映する）。 */
  refresh: () => Promise<unknown>
}): NewBookingAck {
  const key = enabled && accountId ? JSON.stringify([accountId, style]) : null
  const [stored, setStored] = useState<AckState>(() => blank(key))
  const state = stored.key === key ? stored : blank(key)
  const keyRef = useRef<string | null>(null)
  const sendingRef = useRef<string | null>(null)
  useEffect(() => {
    keyRef.current = key
    return () => { keyRef.current = null }
  }, [key])
  const hidden = useMemo(() => new Set(state.hidden.keys()), [state.hidden])

  const update = (startedKey: string, next: (current: AckState) => AckState) => {
    if (keyRef.current !== startedKey) return
    setStored((previous) => next(previous.key === startedKey ? previous : blank(startedKey)))
  }
  const finish = async (startedKey: string) => {
    try { await refresh() } catch { /* 読み直せなくても、確認済みにした分は一覧に出さないまま次の操作を受け付ける */ }
    if (sendingRef.current === startedKey) sendingRef.current = null
    update(startedKey, (current) => ({ ...current, busy: false }))
  }

  const acknowledge = (targets: readonly StyleSideBooking[]) => {
    const startedKey = keyRef.current
    if (!startedKey || !accountId || sendingRef.current === startedKey) return
    const list = targets.filter((booking) => !state.hidden.has(booking.id))
    if (!list.length) return
    if (list.some((booking) => !booking.storeId)) {
      notifyToast('店舗を確かめられない予約があります。読み直してから、もう一度お試しください。', { tone: 'error' })
      return
    }
    const operations: Sent[] = list.map((booking) => ({ operationId: crypto.randomUUID(), storeId: booking.storeId as string, bookingId: booking.id, name: booking.name }))
    sendingRef.current = startedKey
    update(startedKey, (current) => ({ ...current, busy: true, hidden: marked(current.hidden, operations.map((op) => op.bookingId), () => 'sending') }))
    void (async () => {
      const results = await settleEach(operations, (op) => styleApi.acknowledgeNewBookings(accountId, { storeId: op.storeId, operationId: op.operationId, bookingId: op.bookingId }))
      if (keyRef.current !== startedKey) {
        if (sendingRef.current === startedKey) sendingRef.current = null
        return
      }
      const done = operations.filter((_, index) => { const result = results[index]; return result.status === 'fulfilled' && (result.value?.data?.acknowledgedCount ?? 0) > 0 })
      const doneIds = new Set(done.map((op) => op.bookingId))
      update(startedKey, (current) => ({ ...current, hidden: marked(current.hidden, operations.map((op) => op.bookingId), (id) => (doneIds.has(id) ? 'done' : null)), last: done.length ? done : current.last }))
      if (done.length < operations.length) {
        // できた分はカードの中の行（確認済みにしました・未確認に戻す）で分かるので、知らせはできなかった分だけ。
        const rejected = results.find((result) => result.status === 'rejected')
        const failed = operations.filter((op) => !doneIds.has(op.bookingId))
        notifyToast(newBookingAckFailure(`${done.length ? formatCount(failed.length, '件') : subject(failed)}を確認済みにできませんでした`, rejected?.status === 'rejected' ? rejected.reason : null), { tone: 'error' })
      }
      await finish(startedKey)
    })()
  }

  const undo = () => {
    const startedKey = keyRef.current
    const operations = state.last
    if (!startedKey || !accountId || sendingRef.current === startedKey || !operations.length) return
    sendingRef.current = startedKey
    update(startedKey, (current) => ({ ...current, busy: true }))
    void (async () => {
      const results = await settleEach(operations, (op) => styleApi.undoNewBookingsAcknowledgement(accountId, op.operationId, op.storeId))
      if (keyRef.current !== startedKey) {
        if (sendingRef.current === startedKey) sendingRef.current = null
        return
      }
      const restored: Sent[] = [], kept: Sent[] = [], failed: Sent[] = []
      results.forEach((result, index) => {
        if (result.status === 'rejected') failed.push(operations[index])
        else ((result.value?.data?.undoneCount ?? 0) > 0 || result.value?.data?.replayed ? restored : kept).push(operations[index])
      })
      const settled = [...restored, ...kept].map((op) => op.bookingId)
      update(startedKey, (current) => ({ ...current, hidden: marked(current.hidden, settled, () => null), last: failed }))
      if (failed.length) {
        // 戻せた分は一覧に行が出るので、知らせは戻せなかった分だけ。カードの中の戻す操作はその分だけ残す。
        const rejected = results.find((result) => result.status === 'rejected')
        notifyToast(newBookingAckFailure(`${subject(failed)}を未確認に戻せませんでした`, rejected?.status === 'rejected' ? rejected.reason : null), { tone: 'error' })
      } else if (kept.length) {
        notifyToast(`${restored.length ? `${subject(restored)}を未確認に戻しました。` : ''}${formatCount(kept.length, '件')}はほかの担当者が確認済みにしたため、そのままです。`)
      } else notifyToast(`${subject(restored)}を未確認に戻しました`)
      await finish(startedKey)
    })()
  }

  return {
    active: key !== null,
    busy: state.busy,
    hidden,
    last: state.last.length ? { count: state.last.length, name: state.last.length === 1 ? state.last[0].name : null } : null,
    holdOpen: state.busy || state.last.length > 0,
    acknowledge,
    undo,
  }
}
