import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared'
import type { OnboardingCondition } from './pricing'

function wholeAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

/** 未取得の条件を通常料金に置き換えず、描画の前に必要な値があるか確かめる。 */
export function isPricingConditionReady(value: unknown): value is OnboardingCondition {
  if (!value || typeof value !== 'object') return false
  const condition = value as Partial<OnboardingCondition>
  return typeof condition.name === 'string'
    && wholeAtLeast(condition.lineBasicDiscountPercent, 0) && condition.lineBasicDiscountPercent <= 100
    && Boolean(condition.trialPeriod && ['days', 'months'].includes(condition.trialPeriod.unit)
      && wholeAtLeast(condition.trialPeriod.value, 1))
    && Boolean(condition.schedule && Object.keys(DEFAULT_MUSUBO_PRICE_SCHEDULE).every(key =>
      wholeAtLeast(condition.schedule![key as keyof typeof DEFAULT_MUSUBO_PRICE_SCHEDULE], key === 'extraFriendBlockSize' ? 1 : 0))
      && ['eleventhAndLaterLineYen', 'friendAllowanceForElevenOrMore'].every(key => {
        const value = condition.schedule![key as keyof typeof DEFAULT_MUSUBO_PRICE_SCHEDULE]
        return value === undefined || wholeAtLeast(value, 0)
      }))
}
