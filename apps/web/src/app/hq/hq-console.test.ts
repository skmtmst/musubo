import { describe, expect, it } from 'vitest'
import { HQ_MENU_SECTIONS, MENU_SECTIONS } from '@/lib/menu'

describe('統括コンソールのメニュー構成', () => {
  it('統括とアカウントのサイドバーを分け、採用フローを作らない', () => {
    expect(HQ_MENU_SECTIONS.flatMap((section) => section.items).map((item) => item.label)).toEqual([
      '対応が要るもの', '共有メール', 'アカウント', '比較・分析', 'タグ', 'テンプレート', 'クーポン', '来店スタンプ', 'リッチメニュー', '回答フォーム', 'バナー生成', '一括配信', '登録メディア一覧',
    ])
    expect(HQ_MENU_SECTIONS.flatMap((section) => section.items).some((item) => item.label === '採用フロー管理')).toBe(false)
    expect(HQ_MENU_SECTIONS.flatMap((section) => section.items).map((item) => item.href)).toEqual([
      '/hq/attention',
      '/hq/inbox',
      '/hq',
      '/hq/store-comparison',
      '/hq/friend-attributes',
      '/hq/templates',
      '/hq/coupons',
      '/hq/visit-stamps',
      '/hq/rich-menus',
      '/hq/form-submissions',
      '/hq/banners',
      '/hq/broadcasts',
      '/hq/media',
    ])
    expect(HQ_MENU_SECTIONS.flatMap((section) => section.items).some((item) => item.href === '/hq/settings')).toBe(false)
  })

  it('旧アカウント一覧はアカウントのサイドバーから外す', () => {
    expect(MENU_SECTIONS.flatMap((section) => section.items).some((item) => item.href === '/restaurant-test/stores')).toBe(false)
    expect(MENU_SECTIONS.flatMap((section) => section.items).some((item) => ['アカウント', 'データ移行'].includes(item.label))).toBe(false)
  })
})
