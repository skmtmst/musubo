import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared'
import type { OnboardingCondition } from './pricing'

/** 未取得の条件を通常料金に置き換えず、描画の前に必要な値があるか確かめる。 */
export function isPricingConditionReady(value: unknown): value is OnboardingCondition {
  if (!value || typeof value !== 'object') return false
  const condition = value as Partial<OnboardingCondition>
  return typeof condition.name === 'string'
    && Number.isFinite(condition.lineBasicDiscountPercent)
    && Boolean(condition.trialPeriod && ['days', 'months'].includes(condition.trialPeriod.unit)
      && Number.isFinite(condition.trialPeriod.value))
    && Boolean(condition.schedule && Object.keys(DEFAULT_MUSUBO_PRICE_SCHEDULE).every(key =>
      Number.isFinite(condition.schedule![key as keyof typeof DEFAULT_MUSUBO_PRICE_SCHEDULE])))
}
