import { COUPON_TYPE_LABELS, couponPeriodLabels, isCouponType } from '@line-crm/shared'
import type { HqTemplate } from '@/lib/hq-templates-api'

/** 統括のクーポン一覧の列。店のクーポン一覧（v8/coupons/words.ts）と同じ言い方にする。 */
export function hqCouponTypeLabel(row: HqTemplate): string {
  const type = row.coupon_facts?.coupon_type
  return isCouponType(type) ? COUPON_TYPE_LABELS[type] : ''
}

/** `12/1〜12/31`。読めない値は出さない。 */
export function hqCouponPeriod(row: HqTemplate): string {
  const facts = row.coupon_facts
  if (!facts) return ''
  const labels = couponPeriodLabels({ startsAt: facts.starts_at ?? undefined, endsAt: facts.ends_at ?? undefined })
  const end = /^(\d+\/\d+)/.exec(labels.short)?.[1]
  return labels.startShort && end ? `${labels.startShort}〜${end}` : ''
}

export type HqCouponState = 'all' | 'published' | 'draft'
/** 統括では、1つ以上のアカウントへ配ったものを「公開中」、まだ配っていないものを「下書き」とする。 */
export function hqCouponPublished(row: HqTemplate): boolean {
  return (row.distributed_account_count ?? 0) > 0
}

/** 配った数・使われた数。まだ配っていない・数えられない（記録が無い配布がある）ときは「—」（0 と見せない）。 */
export function hqCouponCount(row: HqTemplate, key: 'received_count' | 'used_count', unit: string): string {
  const value = row.coupon_facts?.[key]
  return !hqCouponPublished(row) || value === null || value === undefined ? '—' : `${value.toLocaleString('ja-JP')} ${unit}`
}
