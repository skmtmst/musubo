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

describe('まだ使わない項目（デリバリー受注）', () => {
  it.each([true, false])('飲食店の並び=%s：保存する並びには残し（サーバーは過不足を断る）、数には入れない', async (restaurantStyle) => {
    const { groupEnabledCount, groupFeatureCount, itemOrderFromGroups, restaurantItemKey, visibleFeatureGroups, withRestaurantMenuFeatures } = await import('./feature-settings')
    const { expectedMenuItemOrder, expectedRestaurantMenuItemOrder } = await import('@line-crm/shared')
    const groups = visibleFeatureGroups({ specializedFeatureKeys: [], includeRestaurantTest: true, restaurantStyle })
    const expected = (restaurantStyle ? expectedRestaurantMenuItemOrder : expectedMenuItemOrder)(new Set())
    const sorted = (order: Record<string, readonly string[]>) => Object.fromEntries(Object.entries(order).filter(([, ids]) => ids.length > 0).map(([id, ids]) => [id, [...ids].sort()]))
    expect(sorted(itemOrderFromGroups(groups))).toEqual(sorted(expected))
    expect(groups.flatMap(group => group.items).filter(item => item.preparing).map(item => item.id)).toEqual(['restaurant-delivery'])
    if (!restaurantStyle) return
    const features = withRestaurantMenuFeatures({}, [])
    expect(features[restaurantItemKey('restaurant-delivery')]).toBe(true)
    const operations = groups.find(group => group.id === 'restaurant-operations')!
    expect(groupFeatureCount(operations)).toBe(2)
    expect(groupEnabledCount(operations, features)).toBe(2)
  })
})
