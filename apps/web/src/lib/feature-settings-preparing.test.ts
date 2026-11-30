import { describe, expect, it } from 'vitest'
import { FEATURE_GROUPS } from './feature-settings'

describe('機能設定の準備中の印', () => {
  it('デリバリー受注の札は日本語の「準備中」で、英語の札は出さない', () => {
    const items = FEATURE_GROUPS.flatMap(group => group.items)
    const delivery = items.find(item => item.id === 'restaurant-delivery')
    expect(delivery?.badge).toBe('準備中')
    expect(items.filter(item => item.badge && /[A-Za-z]/.test(item.badge))).toEqual([])
  })
})
