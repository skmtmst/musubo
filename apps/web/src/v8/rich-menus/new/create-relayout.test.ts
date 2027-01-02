import { describe, expect, it } from 'vitest'
import { TEMPLATES } from '@/lib/rich-menu-templates'
import { createAreaDrafts } from '@/components/rich-menus/action-drafts'
import { lostButtonNames, relayoutAreas } from './create-relayout'

const layoutOf = (count: number) => TEMPLATES.find((item) => item.size === 'large' && item.areas.length === count)!
const areasOf = (count: number) => createAreaDrafts(layoutOf(count)).map((area, index) => ({
  ...area, id: `a${index}`, label: `ボタン${index + 1}`, intent: 'url' as const, actionType: 'uri' as const, actionData: { uri: `https://example.com/${index}` },
})) as Parameters<typeof relayoutAreas>[0]

describe('面の分け方を、作った後に変える', () => {
  it('面を増やしても、決めた動きと番号を残す', () => {
    const before = areasOf(4)
    const after = relayoutAreas(before, layoutOf(6))
    expect(after).toHaveLength(6)
    after.slice(0, 4).forEach((area, index) => {
      expect(area).toMatchObject({ id: before[index].id, label: before[index].label, actionData: before[index].actionData })
    })
    expect(new Set(after.map((area) => area.id)).size).toBe(6)
    expect(after.map((area) => [area.boundsX, area.boundsY])).toEqual(createAreaDrafts(layoutOf(6)).map((area) => [area.boundsX, area.boundsY]))
  })
  it('面を減らす時は、消えるボタンの名前を返す', () => {
    expect(lostButtonNames(areasOf(6), layoutOf(4))).toEqual(['E「ボタン5」', 'F「ボタン6」'])
    expect(lostButtonNames(areasOf(4), layoutOf(6))).toEqual([])
  })
})
