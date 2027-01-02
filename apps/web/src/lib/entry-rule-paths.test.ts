import { describe, expect, it } from 'vitest'
import { entryRulePathFor } from './entry-rule-paths'
import { MENU_SECTIONS, foldMergedIds, foldMergedItems, generalMenuSections, orderedMenuSections, restaurantMenuSections } from './menu'

/** 左メニューの並びは、飲食店と、それ以外（通常・サロン・ホテル）の2通り。 */
const MENUS = [
  { style: '飲食店', sections: restaurantMenuSections(orderedMenuSections(null)) },
  { style: '通常・サロン・ホテル', sections: generalMenuSections(orderedMenuSections(null)) },
]

describe('前のURLから、同じ中身の今のURLへ', () => {
  it.each([
    ['/friend-add-settings', '', '/inflow-links/common'],
    ['/friend-add-settings/', '', '/inflow-links/common'],
    ['/friend-add-settings', 'kind=returning', '/inflow-links/common/rules?kind=returning'],
    ['/friend-add-settings', 'view=edit&id=rule-1&step=preview', '/inflow-links/common/rules?view=edit&id=rule-1&step=preview'],
    ['/friend-add-settings/publish', 'id=rule-1', '/inflow-links/common/publish?id=rule-1'],
    ['/friend-add-settings/runs', 'rule_id=rule-1&status=failed', '/inflow-links/common/runs?rule_id=rule-1&status=failed'],
    ['/friend-add-settings/runs/detail', '?id=run-1', '/inflow-links/common/runs/detail?id=run-1'],
  ])('%s ? %s', (path, search, next) => expect(entryRulePathFor(path, search)).toBe(next))

  it.each(['/inflow-links', '/inflow-links/common', '/friend-add-settings-old', '/'])('ほかのURL %s は動かさない', (path) => {
    expect(entryRulePathFor(path, '')).toBeNull()
  })
})

const names = (sections: ReturnType<typeof foldMergedItems>) => sections.flatMap((section) => section.items.map((item) => item.label))

describe.each(MENUS)('左メニューは「友だち追加URL」1つ（$style）', ({ sections }) => {
  const only = (hidden: string) => foldMergedItems(sections.map((section) => ({ ...section, items: section.items.filter((item) => item.id !== hidden) })))
  it('両方見える人には1つだけ出す', () => {
    const shown = names(foldMergedItems(sections))
    expect(shown.filter((name) => name.startsWith('友だち追加'))).toEqual(['友だち追加URL'])
  })
  it('決まりだけ見える人にも、同じ名前で入口を残す', () => {
    const items = only('inflow').flatMap((section) => section.items).filter((item) => item.label === '友だち追加URL')
    expect(items.map((item) => item.href)).toEqual(['/inflow-links/common'])
  })
  it('友だち追加URLだけ見える人には、決まりを足さない', () => {
    const items = only('friend-add-settings').flatMap((section) => section.items).filter((item) => item.label.startsWith('友だち追加'))
    expect(items.map((item) => item.href)).toEqual(['/inflow-links'])
  })
})

it('前に付けたお気に入りは、入る先のお気に入りとしても効く', () => {
  expect(foldMergedIds(['friend-add-settings', 'friends'])).toEqual(['friend-add-settings', 'inflow', 'friends'])
  expect(foldMergedIds(['friends'])).toEqual(['friends'])
  expect(MENU_SECTIONS.flatMap((section) => section.items).filter((item) => item.mergedInto).map((item) => [item.id, item.featureKey, item.permissionKey]))
    .toEqual([['friend-add-settings', 'friend_add_routing', '/friend-add-settings']])
})
