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

describe('まだ使わない項目（デリバリー受注）は機能設定に出さない', () => {
  it.each([true, false])('飲食店の並び=%s でも出さず、ほかの項目と数は変えない', async (restaurantStyle) => {
    const { groupEnabledCount, groupFeatureCount, restaurantItemKey, visibleFeatureGroups, withRestaurantMenuFeatures } = await import('./feature-settings')
    const groups = visibleFeatureGroups({ specializedFeatureKeys: [], includeRestaurantTest: true, restaurantStyle })
    const ids = groups.flatMap(group => group.items.map(item => item.id))
    expect(ids).not.toContain('restaurant-delivery')
    expect(groups.every(group => group.items.length > 0)).toBe(true)
    // 保存の形は変えない。
    const features = withRestaurantMenuFeatures({}, [])
    expect(features[restaurantItemKey('restaurant-delivery')]).toBe(true)
    if (!restaurantStyle) return
    const operations = groups.find(group => group.id === 'restaurant-operations')!
    expect(groupFeatureCount(operations)).toBe(2)
    expect(groupEnabledCount(operations, features)).toBe(2)
  })

  it('目印が付くのはデリバリー受注だけ', async () => {
    const { FEATURE_GROUPS: groups } = await import('./feature-settings')
    expect(groups.flatMap(group => group.items).filter(item => item.preparing).map(item => item.id)).toEqual(['restaurant-delivery'])
  })
})
