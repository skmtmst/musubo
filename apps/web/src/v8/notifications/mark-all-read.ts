/*
 * 通知のまとめて既読（通知の一覧・ベルの両方）。
 * 一覧を読む時に、店ごとにサーバーが出す範囲（今の未読の数と印）も受け取り、押したらその範囲をそのまま送る。
 * 範囲より後に届いた通知は既読にならない。押した時に数が変わっていたら送らず、読み直して押し直してもらう
 * （自動で押し直さない）。
 */
import type { BulkSnapshotScope } from '@line-crm/shared'
import { api } from '@/lib/api'
import { ApiError } from '@/lib/api/transport/errors'

export type MarkAllCategory = 'all' | 'error'
export type MarkAllReadRange = { accountId: string; scope: BulkSnapshotScope }
/** 範囲の状態。1件の既読を送っている間・読み直している間は loading。 */
export type MarkAllRangeState = 'ready' | 'loading' | 'error'

export const MARK_ALL_CHANGED_NOTICE = '内容が変わりました。もう一度押してください。'

/** 範囲が読めていない間の、押せない理由。 */
export function markAllRangeReason(state: MarkAllRangeState): string | undefined {
  if (state === 'loading') return '未読の数を確かめています。少し待ってから押してください。'
  if (state === 'error') return '未読の数を確かめられませんでした。読み直してから押してください。'
  return undefined
}

/** 店ごとに、まとめて既読の範囲を読み直す。1店でも読めなければ失敗にする（その店の数が分からないまま送らない）。 */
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

export type MarkAllOutcome = 'done' | 'changed' | 'failed'

/** 範囲ごとに送り、店ごとの結果を返す。 */
export async function sendMarkAllRead(ranges: readonly MarkAllReadRange[], category: MarkAllCategory): Promise<Map<string, MarkAllOutcome>> {
  const results = await Promise.allSettled(ranges.map(async ({ accountId, scope }) => {
    const response = await api.notifications.center.markAllRead(accountId, category, scope)
    if (!response.success) throw new Error(response.error)
  }))
  return new Map(ranges.map(({ accountId }, index) => {
    const result = results[index]
    const outcome: MarkAllOutcome = result?.status === 'fulfilled' ? 'done' : isReadRangeChanged(result?.reason) ? 'changed' : 'failed'
    return [accountId, outcome]
  }))
}
