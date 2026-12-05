import { COUPON_TYPE_LABELS, couponPeriodLabels, isCouponType } from '@line-crm/shared'
import type { BroadcastMessageAsset, CouponStats } from '@/lib/api'

/** 一覧の札と言葉。お客さまの画面・トークのカードと同じ共有の言い方を使う。 */
export function couponTypeLabel(item: BroadcastMessageAsset): string {
  const type = item.payload?.couponType
  return isCouponType(type) ? COUPON_TYPE_LABELS[type] : ''
}

/** `12/1〜12/31`。読めない値は出さない。 */
export function couponPeriod(item: BroadcastMessageAsset): string {
  const labels = couponPeriodLabels({ startsAt: item.payload?.startsAt, endsAt: item.payload?.endsAt })
  const end = /^(\d+\/\d+)/.exec(labels.short)?.[1]
  return labels.startShort && end ? `${labels.startShort}〜${end}` : ''
}

export type CouponListStatus = 'published' | 'unpublished_changes' | 'draft' | 'stopped' | 'unknown'
export function couponStatus(item: BroadcastMessageAsset, stats?: CouponStats): CouponListStatus {
  if (item.status === 'draft') return 'draft'
  if (item.status !== 'published' && item.status !== 'published_with_draft') return 'unknown'
  if (stats?.stoppedAt ?? item.couponStoppedAt) return 'stopped'
  return item.status === 'published_with_draft' || item.hasDraft ? 'unpublished_changes' : 'published'
}
export const COUPON_STATUS_WORDS: Record<CouponListStatus, { label: string; tone: 'success' | 'neutral' | 'warning' }> = {
  published: { label: '公開中', tone: 'success' },
  unpublished_changes: { label: '未公開の変更', tone: 'success' },
  draft: { label: '下書き', tone: 'neutral' },
  stopped: { label: '停止中', tone: 'warning' },
  unknown: { label: '状態を確認できません', tone: 'neutral' },
}

/** 下書きと、数が取れないときは「—」（0 と見せない）。 */
export function couponCount(item: BroadcastMessageAsset, value: number | null | undefined, unit: string): string {
  return item.status === 'draft' || value === null || value === undefined ? '—' : `${value.toLocaleString('ja-JP')} ${unit}`
}
