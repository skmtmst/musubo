'use client'

/*
 * 通知のまとめて既読（通知の一覧・ベルの両方）。
 * 窓を開いたら、店ごとにサーバーが出す範囲（今の未読の数と印）を読み、読めた範囲だけを添えて送る。
 * 読んでいる間・読めなかった時は確定できない。押した時に数が変わっていたら送らず、新しい数を読み直して
 * 見せる（自動で押し直さない）。
 */
import type { BulkSnapshotScope } from '@line-crm/shared'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { api } from '@/lib/api'
import { ApiError } from '@/lib/api/transport/errors'
import { formatNumber } from '@/lib/format'

export type MarkAllCategory = 'all' | 'error'
export type MarkAllReadRange = { accountId: string; scope: BulkSnapshotScope }
export type MarkAllReadRangeState = { state: 'loading' } | { state: 'error' } | { state: 'ready'; ranges: MarkAllReadRange[] }

/** 店ごとに、まとめて既読の範囲を読む。1店でも読めなければ失敗にする（その店の数が分からないまま送らない）。 */
export async function readMarkAllRanges(accountIds: readonly string[], category: MarkAllCategory): Promise<MarkAllReadRange[]> {
  return Promise.all(accountIds.map(async (accountId) => {
    const response = await api.notifications.center.list(accountId, { limit: 1 })
    const scope = response.success ? response.data.readScopes?.[category] : undefined
    if (!scope) throw new Error('read range unavailable')
    return { accountId, scope }
  }))
}

/** 押した時に範囲が変わっていた（数・中身が変わった、または範囲が古い）。 */
export const isReadRangeChanged = (caught: unknown) =>
  caught instanceof ApiError && (caught.code === 'BULK_SCOPE_CHANGED' || caught.code === 'INVALID_BULK_SCOPE')

/** 範囲ごとに送る。数が変わった店があれば changed、ほかの理由で送れなかった店があれば failed。 */
export async function sendMarkAllRead(ranges: readonly MarkAllReadRange[], category: MarkAllCategory): Promise<{ changed: boolean; failed: boolean }> {
  const results = await Promise.allSettled(ranges.map(async ({ accountId, scope }) => {
    const response = await api.notifications.center.markAllRead(accountId, category, scope)
    if (!response.success) throw new Error(response.error)
  }))
  const reasons = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
  return { changed: reasons.some(isReadRangeChanged), failed: reasons.some((reason) => !isReadRangeChanged(reason)) }
}

export const markAllUnreadCount = (range: MarkAllReadRangeState) =>
  range.state === 'ready' ? range.ranges.reduce((sum, { scope }) => sum + scope.expectedCount, 0) : null

export function MarkAllReadDialog({ open, category, range, changed, failure, busy, accounts, onConfirm, onCancel }: {
  open: boolean
  category: MarkAllCategory
  range: MarkAllReadRangeState
  /** 押した時に数が変わっていて、新しい範囲を読んだ後。 */
  changed: boolean
  /** 数の変化以外で送れなかった時の文。 */
  failure?: string
  busy: boolean
  /** 操作する店（名前が分かれば名前を出す）。 */
  accounts: Array<{ id: string; name?: string }>
  onConfirm: () => Promise<unknown>
  onCancel: () => void
}) {
  const subject = category === 'error' ? '未読のシステムの通知' : '未読の通知'
  const count = markAllUnreadCount(range)
  const description = range.state === 'loading' ? `${subject}の数を確かめています。`
    : range.state === 'error' ? `${subject}の数を確かめられませんでした。`
    : count === 0 ? `${subject}はありません。`
    : `${subject} ${formatNumber(count ?? 0)}件を既読にします。この後に届いた通知は未読のまま残ります。`
  return (
    <ConfirmDialog
      open={open}
      title={category === 'error' ? 'システムの通知をすべて既読にしますか？' : '通知をすべて既読にしますか？'}
      description={description}
      confirmLabel="すべて既読にする"
      confirmDisabled={range.state !== 'ready' || count === 0}
      confirmDisabledReason={range.state === 'error' ? '未読の数を確かめられませんでした。閉じて、もう一度開いてください。'
        : range.state === 'loading' ? '未読の数を確かめています。' : '既読にする通知はありません。'}
      error={failure ?? (changed && range.state === 'ready' ? '未読の数が変わりました。新しい数を確かめてから、もう一度押してください。' : undefined)}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {accounts.length > 0 ? <OperationTargetSummary accounts={accounts} /> : null}
    </ConfirmDialog>
  )
}
