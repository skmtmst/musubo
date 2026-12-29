import { formatNumber } from '@/lib/format'
import type { RewardRate } from './api'

export const yen = (value: number) => `¥${formatNumber(value)}`
export const monthWord = (month: string) => `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`
export const dayWord = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`
export const baseWord = (rate: RewardRate) => rate.base === 'basic' ? '基本料金だけ' : '利用料ぜんぶ'
export const percentWord = (percent: number | null) => percent == null ? '未設定' : `${percent}%`
export const tierWord = (rate: RewardRate) => rate.tiers.map((tier) => `${tier.from}社から ${tier.percent}%`).join('、')
/** 次の段。もう上が無い時は null。 */
export const nextTier = (rate: RewardRate, active: number) => rate.tiers.find((tier) => tier.from > active) ?? null
/** 割合・対象・期間を1行で。 */
export const rateWord = (rate: RewardRate) => rate.percent == null ? '未設定' : `${rate.percent}%${rate.tiers.length ? `〜${rate.tiers.at(-1)!.percent}%` : ''}・${baseWord(rate)}・${periodWord(rate)}`
/** 続く期間が変わる時に、紹介先に起きること。変わらない時は null。 */
export const periodChangeWord = (before: RewardRate, after: RewardRate) => {
  if (before.percent == null || before.months === after.months) return null
  const shorter = after.months !== null && (before.months === null || after.months < before.months)
  return `続く期間が「${periodWord(before)}」から「${periodWord(after)}」に変わります。${shorter ? `初めの入金から ${after.months} か月を過ぎた紹介先の報酬は、次の月から止まります。` : '期間が終わっていた紹介先の報酬も、次の月からまた付きます。'}`
}
export const monthOnly = (month: string) => `${Number(month.slice(5, 7))}月`
export const periodWord = (rate: RewardRate) => rate.months == null ? '契約が続く間ずっと' : `はじめの ${rate.months} か月`
