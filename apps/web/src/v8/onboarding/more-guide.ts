import type { RestaurantSetupProgress } from '@line-crm/shared'

/*
 * はじめにやることの後の「もっと使いこなす」（A08・飲食店だけ）。
 * 済みは店の実際の設定から決める。吹き出しのガイドは付けず、［開く］でその画面へ移るだけ。
 * 事前確認でクーポン・来店スタンプを「使わない」と答えた店には、その行を出さない。
 */

export type MoreGuideKey = 'friendAddUrl' | 'coupon' | 'visitStamp' | 'reviewRequest'
export type MoreGuideStep = { key: MoreGuideKey; label: string; href: string; done: boolean }
export type MoreGuideAnswers = { coupons?: boolean; visitStamps?: boolean } | null

export function moreGuideSteps(evidence: RestaurantSetupProgress['moreGuide'], answers: MoreGuideAnswers): MoreGuideStep[] | undefined {
  if (!evidence || typeof evidence !== 'object') return undefined
  const rows: Array<MoreGuideStep & { hidden?: boolean }> = [
    { key: 'friendAddUrl', label: '友だち追加URLを作る', href: '/inflow-links', done: evidence.friendAddUrl === true },
    { key: 'coupon', label: 'クーポンを作ってリッチメニューに出す', href: '/coupons', done: evidence.couponPublished === true, hidden: answers?.coupons === false },
    { key: 'visitStamp', label: '来店スタンプの特典を決める', href: '/visit-stamps', done: evidence.visitStampCard === true, hidden: answers?.visitStamps === false },
    { key: 'reviewRequest', label: '口コミのお願いを送る', href: '/restaurant-test/line-followup', done: evidence.reviewRequest === true },
  ]
  return rows.filter(row => !row.hidden).map(row => ({ key: row.key, label: row.label, href: row.href, done: row.done }))
}

/** 済んでいない行が残っているときだけ数を返す（全部済んだらカードも札も出さない）。 */
export function moreGuideSummary(steps: readonly MoreGuideStep[] | undefined): { done: number; total: number } | null {
  if (!steps?.length) return null
  const done = steps.filter(step => step.done).length
  return done >= steps.length ? null : { done, total: steps.length }
}
