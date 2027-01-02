import { expect, it } from 'vitest'
import { MENU_SECTIONS } from './menu'
import { FEATURE_GROUPS } from './feature-settings'
import { storeMenuItemVisible } from './store-menu-visibility'
it.each([false, true])('店舗のメニューと機能設定で運営専用の入口を一致させる：%s', operator => {
  const menu = MENU_SECTIONS.flatMap(section => section.items).filter(item => storeMenuItemVisible(item, operator))
  const features = FEATURE_GROUPS.flatMap(group => group.items).filter(item => storeMenuItemVisible(item, operator))
  expect(features.map(item => item.id)).toEqual(menu.map(item => item.id))
  expect(features.some(item => item.id === 'emergency')).toBe(operator)
  expect(MENU_SECTIONS.flatMap(section => section.items).find(item => item.id === 'emergency')?.href).toBe('/emergency')
})
