import { describe, expect, it } from 'vitest'
import { applyItemOrder as applyMenuItemOrder, MENU_SECTIONS } from '@/lib/menu'
import { visibleFeatureGroups } from '@/lib/feature-settings'
import { applyItemOrder } from './feature-settings-view'

/*
 * 1204-1205 A35：「友だち追加URL」は「配信」の「友だち追加URLの決まり」のすぐ下。
 * 並びを保存したことがある店（保存に友だち追加URLが無い・「成果と分析」側に残っている）でも、
 * 機能設定と左メニューの両方で同じ場所に出ること。
 */
describe('保存済みの並びに無い項目の差し込み先', () => {
  const OLD_ORDER = {
    // 以前の「配信」（友だち追加URLが入る前）を並べ替えて保存した店。
    delivery: ['broadcasts', 'scenarios', 'friend-add-settings', 'reminders', 'auto-replies', 'webinars'],
    // 以前の「成果と分析」（流入と計測が入っていた）。
    results: ['inflow', 'affiliates', 'mileage', 'conversions', 'analytics'],
  }

  it.each([false, true])('機能設定：友だち追加URLの決まりのすぐ下に入り、成果と分析からは消える（飲食店 %s）', (restaurantStyle) => {
    const groups = applyItemOrder(visibleFeatureGroups({ specializedFeatureKeys: [], includeRestaurantTest: true, restaurantStyle }), OLD_ORDER)
    const delivery = groups.find((group) => group.id === 'delivery')!.items.map((item) => item.id)
    expect(delivery).toEqual(['broadcasts', 'scenarios', 'friend-add-settings', 'inflow', 'reminders', 'auto-replies', 'webinars'])
    const results = groups.find((group) => group.id === 'results')!.items.map((item) => item.id)
    expect(results).not.toContain('inflow')
    const inflow = groups.find((group) => group.id === 'delivery')!.items.find((item) => item.id === 'inflow')!
    expect(inflow.label).toBe('友だち追加URL')
    expect(inflow.required).toBe(true)
  })

  it('左メニューも同じ並びになる（2つの決まりがずれない）', () => {
    const section = MENU_SECTIONS.find((candidate) => candidate.id === 'delivery')!
    expect(applyMenuItemOrder(section, OLD_ORDER.delivery).items.map((item) => item.id))
      .toEqual(['broadcasts', 'scenarios', 'friend-add-settings', 'inflow', 'reminders', 'auto-replies', 'webinars'])
  })

  it('保存が無ければ定義の並びのまま', () => {
    const groups = applyItemOrder(visibleFeatureGroups({ specializedFeatureKeys: [], includeRestaurantTest: true }), {})
    const delivery = groups.find((group) => group.id === 'delivery')!.items.map((item) => item.id)
    expect(delivery.indexOf('inflow')).toBe(delivery.indexOf('friend-add-settings') + 1)
  })
})
