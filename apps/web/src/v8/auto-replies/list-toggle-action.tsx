'use client'

import { isConflictResponse } from '@/components/shared/save-conflict'

import { permissionDeniedMessage } from '@/components/shared/api-error-message'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { api,ApiError } from '@/lib/api'
import type { Dispatch,RefObject,SetStateAction } from 'react'
import { AutoReply,PendingToggle } from './list-model'
import { formatNumber } from '@/lib/format'
import { canEditAutoReplyListNow } from './list-access'
import type { BulkRunner } from '@/components/shared/bulk-runner'
import { BULK_MISSING_REASON, BulkRunStopped } from '@/components/shared/bulk-scope'

type ToggleAutoReplyContext = {
  listContextKey: string
  isCurrent?: () => boolean
  load: () => Promise<void>
  pendingToggle: PendingToggle | null
  rules: AutoReply[]
  /** 書き込みは共通の実行の仕組みを通す。候補はこの店の一覧の行（押した瞬間の描き換えは含まない）。 */
  runner: BulkRunner<AutoReply>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  selectedAccountId: string | null
  selectedAccountIdRef: RefObject<string | null>
  setOptimisticRows: Dispatch<SetStateAction<{ key: string; rows: AutoReply[]; } | null>>
  setPendingToggle: Dispatch<SetStateAction<PendingToggle | null>>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  setToggleError: Dispatch<SetStateAction<string>>
  setToggleReason: Dispatch<SetStateAction<string>>
  toggleReason: string
}

export function toggleAutoReply({ listContextKey, isCurrent = () => true, load, pendingToggle, rules, runner, saveErrors, selectedAccountId, selectedAccountIdRef, setOptimisticRows, setPendingToggle, setSelectedIds, setToggleError, setToggleReason, toggleReason }: ToggleAutoReplyContext, target = pendingToggle) {
    if (!isCurrent() || !canEditAutoReplyListNow() || !target) return
    if (target.accountId !== selectedAccountId) {
      setToggleError('アカウントが切り替わりました。操作する自動応答を選び直してください。')
      return
    }
    if (target.kind === 'stop' && target.ids.some(id => !Number.isSafeInteger(target.versions?.[id]) || (target.versions?.[id] ?? 0) < 1)) {
      setToggleError('確認する内容を読み直してください。'); void load(); return
    }
    const requestAccountId = target.accountId
    const ids = target.ids
    const kind = target.kind
    const reason = toggleReason.trim() === '' ? null : toggleReason.trim()
    const key = listContextKey
    const applyOptimistic = (active: boolean, stopReasonOf: (id: string) => string | null) => {
      setOptimisticRows({
        key,
        rows: rules.map((r) =>
          ids.includes(r.id)
            ? { ...r, isActive: active, stopReason: active ? r.stopReason : stopReasonOf(r.id) }
            : r,
        ),
      })
    }
    const doneMessage = (targetKind: 'stop' | 'resume', count: number) =>
      count === 1
        ? targetKind === 'resume'
          ? '自動応答を再開しました'
          : '自動応答を停止しました'
        : targetKind === 'resume'
          ? `${formatNumber(count)} 件の自動応答を再開しました`
          : `${formatNumber(count)} 件の自動応答を停止しました`
    const failedMessage = (targetKind: 'stop' | 'resume', forbidden: boolean) =>
      forbidden
        ? permissionDeniedMessage('store')
        : targetKind === 'stop'
          ? '自動応答を停止できませんでした。状態を読み直してからお試しください。'
          : '自動応答を再開できませんでした。状態を読み直してからお試しください。'
    const reloadIfSameAccount = () => {
      if (isCurrent() && selectedAccountIdRef.current === requestAccountId) void load()
    }
    /* 止めるのは今も動いている行、再開は今も止まっている（下書きでない）行だけ。効かなくなった行は送らない。 */
    const appliesTo = (targetKind: 'stop' | 'resume') => (row: AutoReply) => targetKind === 'stop' ? row.isActive : !row.isActive && row.lifecycleStatus !== 'draft'
    const sendToggle = (targetKind: 'stop' | 'resume', targetReasonOf: (id: string) => string | null, requestKeys = new Map<string, string>(), sendIds: readonly string[] = ids) => {
      if (!isCurrent() || !canEditAutoReplyListNow() || selectedAccountIdRef.current !== requestAccountId || runner.blocked) return
      applyOptimistic(targetKind === 'resume', targetReasonOf)
      void (async () => {
        let forbidden = false
        let changed = false
        const out = await runner.each(sendIds, async (row) => {
          if (!canEditAutoReplyListNow() || selectedAccountIdRef.current !== requestAccountId) throw new BulkRunStopped()
          if (!requestKeys.has(row.id)) requestKeys.set(row.id, crypto.randomUUID())
          const result = targetKind === 'stop'
            ? await api.autoReplies.stop(row.id, { reason: targetReasonOf(row.id), expectedVersion: target.versions![row.id] }, requestKeys.get(row.id)!)
            : await api.autoReplies.update(row.id, { isActive: true })
          if (!result.success) throw new Error(result.error)
        }, { applies: appliesTo(targetKind) })
        if (!isCurrent()) return
        /* 始められなかった・途中で店・権限が変わった：描き換えを戻して読み直すだけ（止めた知らせは仕組みが出す）。 */
        if (!out || out.interrupted) {
          setOptimisticRows(null)
          reloadIfSameAccount()
          return
        }
        for (const { cause } of out.failed) {
          saveErrors.capture(cause)
          if (cause instanceof ApiError && cause.status === 403) forbidden = true
          if (isConflictResponse(cause) && cause.code === 'auto_reply_confirmation_conflict') changed = true
        }
        const missingNote = out.missing.length ? `${formatNumber(out.missing.length)} 件は${BULK_MISSING_REASON}でした。` : ''
        if (out.failed.length > 0) {
          setOptimisticRows(null)
          reloadIfSameAccount()
          if (changed) { notifyToast(target.ids.length === 1 ? '内容が変わった自動応答は停止していません。一覧を読み直して確認してください。' : '内容が変わった自動応答は停止していません。ほかの対象は停止した可能性があります。一覧を読み直して確認してください。', {tone:'error'}); return }
          const failedIds = out.failed.map(({ row }) => row.id)
          notifyToast(`${failedMessage(targetKind, forbidden)}${missingNote}`, {
            tone: 'error',
            actionLabel: 'もう一度',
            onAction: () => sendToggle(targetKind, targetReasonOf, requestKeys, failedIds),
          })
          return
        }
        setOptimisticRows(null)
        setSelectedIds(new Set())
        reloadIfSameAccount()
        notifyToast(out.succeeded.length === 0 ? `選んだ物は${BULK_MISSING_REASON}でした。` : `${doneMessage(targetKind, out.succeeded.length)}${missingNote ? `。${missingNote}` : ''}`)
      })()
    }
    setPendingToggle(null)
    setToggleReason('')
    setToggleError('')
    sendToggle(kind, () => reason)
  }
