'use client'

import { useEffect, useRef, useState } from 'react'
import { styleApi } from '@/lib/api/helpers/styles'
import { notifyToast } from '@/components/shared/toast'
import { describeApiFailure } from '@/components/shared/api-error-message'
import type { StyleSideBooking } from './model'

type Operation = { storeId: string; operationId: string }
const newScope = (accountId: string | null) => ({ accountId, mounted: true, busy: false, idle: Promise.resolve(), release: () => {}, undoing: new Set<string>(), undoFinished: new Set<string>(), dismiss: new Set<() => void>() })

/** 一括操作も、押した時に見えている予約だけを対象にする。 */
export function useNewBookingAck(accountId: string | null, refresh?: () => Promise<void>) {
  const scopeRef = useRef(newScope(accountId))
  if (scopeRef.current.accountId !== accountId) {
    scopeRef.current.mounted = false
    scopeRef.current = newScope(accountId)
  }
  const scope = scopeRef.current
  const current = () => scope.mounted && scopeRef.current === scope
  const [state, setState] = useState({ scope, pending: [] as string[], busy: false })
  useEffect(() => { scope.mounted = true; return () => { scope.mounted = false; scope.dismiss.forEach(dismiss => dismiss()); scope.dismiss.clear() } }, [scope])
  const pending = state.scope === scope ? state.pending : []
  const busy = state.scope === scope && state.busy
  const setPending = (rows: string[]) => { if (current()) setState({ scope, pending: rows, busy: scope.busy }) }
  const lock = () => {
    scope.busy = true
    scope.idle = new Promise(resolve => { scope.release = resolve })
    if (current()) setState(previous => ({ scope, pending: previous.scope === scope ? previous.pending : [], busy: true }))
  }
  const unlock = () => {
    scope.busy = false
    scope.release()
    if (current()) setState(previous => ({ scope, pending: previous.scope === scope ? previous.pending : [], busy: false }))
  }
  const reload = async () => {
    try { await refresh?.() }
    catch { if (current()) notifyToast('一覧を読み直せませんでした。画面を読み直してください。', { tone: 'error' }) }
  }
  const run = async (rows: StyleSideBooking[]) => {
    if (!current() || !accountId || scope.busy || !rows.length) return
    if (rows.some(row => !row.storeId)) {
      notifyToast('店舗情報を確認できません。読み直してからお試しください。', { tone: 'error' })
      return
    }
    lock()
    setPending(rows.map(row => row.id))
    const operations = rows.map(row => ({ storeId: row.storeId as string, operationId: crypto.randomUUID(), bookingId: row.id }))
    const results = await Promise.allSettled(operations.map(op => styleApi.acknowledgeNewBookings(accountId, op)))
    if (!current()) { unlock(); return }
    const succeeded: typeof operations = []
    results.forEach((result, i) => { if (result.status === 'fulfilled' && result.value.data.acknowledgedCount > 0) succeeded.push(operations[i]) })
    const failures = results.length - succeeded.length
    if (failures) setPending(succeeded.map(op => op.bookingId))
    try { await reload() } finally { setPending([]); unlock() }
    if (!current()) return
    if (succeeded.length) {
      const dismiss = notifyToast(`${succeeded.length}件を確認済みにしました`, {
        actionLabel: '元に戻す', onAction: () => { void undo(succeeded) },
      })
      if (typeof dismiss === 'function') scope.dismiss.add(dismiss)
    }
    if (failures) {
      const rejected = results.find(result => result.status === 'rejected')
      const reason = rejected?.status === 'rejected' ? describeApiFailure(rejected.reason, '確認') : '予約の状態が変わりました。一覧を読み直してください。'
      notifyToast(`${failures}件を確認済みにできませんでした。${reason}`, { tone: 'error' })
    }
  }
  const undo = async (operations: Operation[]) => {
    if (!current() || !accountId) return
    const targets = operations.filter(op => !scope.undoing.has(op.operationId) && !scope.undoFinished.has(op.operationId))
    if (!targets.length) return
    targets.forEach(op => scope.undoing.add(op.operationId))
    while (scope.busy) { await scope.idle; if (!current()) return }
    if (!current()) return
    lock()
    const results = await Promise.allSettled(targets.map(op => styleApi.undoNewBookingsAcknowledgement(accountId, op.operationId, op.storeId)))
    if (!current()) { unlock(); return }
    results.forEach((result, i) => {
      const id = targets[i].operationId
      scope.undoing.delete(id)
      if (result.status === 'fulfilled') scope.undoFinished.add(id)
    })
    try { await reload() } finally { unlock() }
    if (!current()) return
    if (results.some(result => result.status === 'rejected' || (result.value.data.undoneCount === 0 && !result.value.data.replayed))) notifyToast('元に戻せなかった予約があります。予約が変更されていないか確認してください。', { tone: 'error' })
    else notifyToast('確認済みを元に戻しました')
  }
  return { pending, busy, acknowledge: run }
}
