import { describe, expect, it } from 'vitest'
import { MENU_SECTIONS, generalMenuSections, orderedMenuSections } from './menu'

describe('飲食店以外の業種の左メニュー', () => {
  it('Googleビジネスを「メイン」のタグの下へ移し、ほかの区分からは外す', () => {
    const sections = generalMenuSections(orderedMenuSections(null))
    const basic = sections.find((section) => section.id === 'basic')!
    expect(basic.items.map((item) => item.label)).toEqual(['ダッシュボード', '受信箱', '友だち', 'タグ', 'Googleビジネス'])
    const google = sections.flatMap((section) => section.items).filter((item) => item.id === 'restaurant-google')
    expect(google).toHaveLength(1)
    expect(sections.find((section) => section.id === 'restaurant-test')!.items.some((item) => item.id === 'restaurant-google')).toBe(false)
  })

  it('項目のURL・機能キーと、共通の一覧（機能設定が読む方）は変えない', () => {
    const google = generalMenuSections(orderedMenuSections(null)).flatMap((section) => section.items).find((item) => item.id === 'restaurant-google')!
    expect(google.href).toBe('/restaurant-test/google')
    expect(google.featureKey).toBe('restaurant_test')
    expect(MENU_SECTIONS.find((section) => section.id === 'restaurant-test')!.items.some((item) => item.id === 'restaurant-google')).toBe(true)
  })
})
