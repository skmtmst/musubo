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

describe('準備中の項目（デリバリー受注）はオンにできない', () => {
  it('飲食店の「店舗運営」では、保存がオンでもオフに見せ、数にも入れない', async () => {
    const { groupEnabledCount, groupFeatureCount, itemIsEnabled, restaurantItemKey, visibleFeatureGroups, withRestaurantMenuFeatures, PREPARING_FEATURE_REASON } = await import('./feature-settings')
    const operations = visibleFeatureGroups({ specializedFeatureKeys: [], includeRestaurantTest: true, restaurantStyle: true })
      .find(group => group.id === 'restaurant-operations')!
    const delivery = operations.items.find(item => item.id === 'restaurant-delivery')!
    // 今は全店で「隠していない＝オン」の保存になっている。
    const features = withRestaurantMenuFeatures({}, [])
    expect(features[restaurantItemKey('restaurant-delivery')]).toBe(true)
    expect(delivery.preparing).toBe(true)
    expect(itemIsEnabled(delivery, features)).toBe(false)
    // Googleビジネス・LINE来店フォローの2件だけを数える（「2 件中 2 件オン」）。
    expect(groupFeatureCount(operations)).toBe(2)
    expect(groupEnabledCount(operations, features)).toBe(2)
    expect(PREPARING_FEATURE_REASON).toBe('準備中のため、まだ使えません')
  })

  it('標準の並びでも準備中の印が付き、ほかの項目には付かない', async () => {
    const { FEATURE_GROUPS: groups } = await import('./feature-settings')
    expect(groups.flatMap(group => group.items).filter(item => item.preparing).map(item => item.id)).toEqual(['restaurant-delivery'])
  })
})
