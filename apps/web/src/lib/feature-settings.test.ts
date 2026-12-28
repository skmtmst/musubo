import { FEATURE_IDS } from '@line-crm/shared'
import { describe, expect, it } from 'vitest'
import { MENU_SECTIONS, orderedMenuSections } from './menu'
import {
  DEFAULT_FEATURES,
  FEATURE_GROUPS,
  SIDEBAR_FEATURE_BY_HREF,
  groupEnabledCount,
  groupFeatureCount,
  itemIsEnabled,
  itemOrderFromGroups,
  moveItemWithinGroup,
  visibleFeatureGroups,
} from './feature-settings'

describe('機能設定とサイドメニューが同じ一覧を見る', () => {
  it('区分と項目がサイドメニューと1対1で対応する', () => {
    expect(FEATURE_GROUPS.map((group) => group.id)).toEqual(MENU_SECTIONS.map((section) => section.id))
    for (const [index, group] of FEATURE_GROUPS.entries()) {
      expect(group.items.map((item) => item.id)).toEqual(MENU_SECTIONS[index].items.map((item) => item.id))
    }
  })

  it('切り替えられない項目には鍵を付け、常に有効として扱う', () => {
    const basic = FEATURE_GROUPS.find((group) => group.id === 'basic')!
    expect(basic.items.every((item) => item.required && itemIsEnabled(item, {}))).toBe(true)
    // 消せない項目しか無い区分は「0機能」と数える。スイッチが無いため。
    expect(groupFeatureCount(basic)).toBe(0)
  })

  it('区分ごとの有効数を数える', () => {
    const delivery = FEATURE_GROUPS.find((group) => group.id === 'delivery')!
    expect(groupFeatureCount(delivery)).toBe(6)
    // ウェビナーだけ初期オフ。
    expect(groupEnabledCount(delivery, DEFAULT_FEATURES)).toBe(5)
  })

  it('V2どおりウェビナーと成果アフィリエイトを初期オフにする', () => {
    expect(DEFAULT_FEATURES.webinars).toBe(false)
    expect(DEFAULT_FEATURES.affiliates).toBe(false)
    expect(DEFAULT_FEATURES.nen_campaigns).toBe(true)
    expect(DEFAULT_FEATURES.photo_review).toBe(true)
    expect(DEFAULT_FEATURES.ec_commerce).toBe(true)
    expect(DEFAULT_FEATURES.restaurant_test).toBe(true)
  })

  it('飲食店向けテストは運用状態の下に独立区分として並ぶ', () => {
    const settingsIndex = MENU_SECTIONS.findIndex((section) => section.id === 'settings')
    const restaurant = MENU_SECTIONS[settingsIndex + 1]
    expect(restaurant.id).toBe('restaurant-test')
    expect(restaurant.label).toBe('飲食店向け（テスト）')
    expect(restaurant.items.map((item) => item.label)).toEqual([
      '予約台帳', '座席・卓管理',
      '予約枠・休業日', 'メニュー管理', 'デリバリー受注', 'Googleビジネス', 'LINE来店フォロー',
    ])
  })

  it('飲食店向けテストは機能設定でだけ表示を選べる', () => {
    expect(visibleFeatureGroups({ specializedFeatureKeys: [] })
      .some((group) => group.id === 'restaurant-test')).toBe(false)
    expect(visibleFeatureGroups({ specializedFeatureKeys: [], includeRestaurantTest: true })
      .some((group) => group.id === 'restaurant-test')).toBe(true)
  })

  it('サイドメニューにある切り替え可能な項目には、必ずキーがある', () => {
    // キーが無い項目はオフにできない。「機能設定に並んでいるのに切り替わらない」
    // という形で表に出るので、ここで気づけるようにする。
    for (const section of MENU_SECTIONS) {
      for (const item of section.items) {
        expect(item.required === true || Boolean(item.featureKey)).toBe(true)
      }
    }
  })

  it('専門設計カタログにある項目だけを専用機能に出す', () => {
    const groups = visibleFeatureGroups({ specializedFeatureKeys: ['photo_review'] })
    const specialized = groups.find((group) => group.id === 'specialized')!
    // 2026-09-16 採用: マイペット（★管理画面 37-3）と健康日記（★管理画面 37-4）は「投稿」と同じ photo_review の受け口。
    expect(specialized.items.map((item) => item.id)).toEqual(['nen-pets', 'nen-health', 'photo-review'])

    const withoutDesign = visibleFeatureGroups({ specializedFeatureKeys: [] })
    expect(withoutDesign.some((group) => group.id === 'specialized')).toBe(false)
  })

  it('共通の機能設定からLINE通知を隠す', () => {
    for (const keys of [[], ['line_notifications']]) {
      const groups = visibleFeatureGroups({ specializedFeatureKeys: keys })
      expect(groups.flatMap((group) => group.items).some((item) => item.id === 'line-notifications')).toBe(false)
    }
  })

  it('画面のスイッチとサイドメニュー項目が対応している', () => {
    expect(SIDEBAR_FEATURE_BY_HREF['/scenarios']).toBe('scenarios')
    expect(SIDEBAR_FEATURE_BY_HREF['/webinars']).toBe('webinars')
    expect(SIDEBAR_FEATURE_BY_HREF['/nen-members']).toBe('photo_review')
    expect(SIDEBAR_FEATURE_BY_HREF['/ec-commerce']).toBe('ec_commerce')
    // 前は受け口が無く、オフにしてもメニューから消えなかったもの。
    expect(SIDEBAR_FEATURE_BY_HREF['/friend-add-settings']).toBe('friend_add_routing')
    expect(SIDEBAR_FEATURE_BY_HREF['/contents']).toBe('media')
    expect(SIDEBAR_FEATURE_BY_HREF['/analytics']).toBe('analytics')
    expect(SIDEBAR_FEATURE_BY_HREF['/automations']).toBe('automations')
    expect(SIDEBAR_FEATURE_BY_HREF['/webhooks']).toBe('external_integrations')
    expect(SIDEBAR_FEATURE_BY_HREF['/events']).toBe('events')
    // multi_store_hierarchy の受け口（#860）。off でメニューから消え、直URLは API が 403 で止める。
    expect(SIDEBAR_FEATURE_BY_HREF['/pools']).toBe('multi_store_hierarchy')
    expect(DEFAULT_FEATURES.multi_store_hierarchy).toBe(false)
    // タグ3機能（#861）。/tags はタグ自体が必須なのでメニューは隠さず、
    // タブと子ページでキーごとに閉じる。サーバーの既定（defaultEnabled: true）と合わせる。
    expect(DEFAULT_FEATURES.friend_fields).toBe(true)
    expect(DEFAULT_FEATURES.support_marks).toBe(true)
    expect(DEFAULT_FEATURES.saved_searches).toBe(true)
    for (const key of ['friend_fields', 'support_marks', 'saved_searches']) {
      expect(FEATURE_IDS).toContain(key)
    }
    // 共通情報は共通情報キー、登録メディアはメディアキー（#862）。
    // 以前は共通情報が media キーに抱き合わせで、片方だけ切れなかった。
    expect(SIDEBAR_FEATURE_BY_HREF['/contents/vars']).toBe('common_vars')
    expect(DEFAULT_FEATURES.common_vars).toBe(true)
    expect(FEATURE_IDS).toContain('common_vars')
    const contentsSection = FEATURE_GROUPS.find((group) => group.id === 'contents')!
    const varsItem = contentsSection.items.find((item) => item.id === 'common-vars')!
    const mediaItem = contentsSection.items.find((item) => item.id === 'contents')!
    expect(varsItem.keys).toEqual(['common_vars'])
    expect(mediaItem.keys).toEqual(['media'])
    // キーを個別に切ると、その項目だけが消える。
    expect(itemIsEnabled(varsItem, { common_vars: false })).toBe(false)
    expect(itemIsEnabled(mediaItem, { common_vars: false })).toBe(true)
    expect(itemIsEnabled(varsItem, { media: false })).toBe(true)
    expect(itemIsEnabled(mediaItem, { media: false })).toBe(false)
    expect(SIDEBAR_FEATURE_BY_HREF['/booking/bookings']).toBe('booking')
    expect(SIDEBAR_FEATURE_BY_HREF['/booking/menus']).toBe('booking')
    const used = MENU_SECTIONS.flatMap((section) => section.items.map((item) => item.featureKey))
    expect(used).not.toEqual(expect.arrayContaining([
      'reservation_ledger',
      'multi_store_bulk_updates',
      'external_reservations',
      'google_business_profile',
    ]))
  })
})

describe('並び替え', () => {
  it('区分の中だけで入れ替える', () => {
    const ids = ['a', 'b', 'c']
    expect(moveItemWithinGroup(ids, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveItemWithinGroup(ids, 'b', 1)).toEqual(['a', 'c', 'b'])
  })

  it('端では動かさない', () => {
    const ids = ['a', 'b', 'c']
    expect(moveItemWithinGroup(ids, 'a', -1)).toEqual(ids)
    expect(moveItemWithinGroup(ids, 'c', 1)).toEqual(ids)
    expect(moveItemWithinGroup(ids, 'z', 1)).toEqual(ids)
  })

  it('保存した並びをサイドメニューに当てる', () => {
    const basic = MENU_SECTIONS.find((section) => section.id === 'basic')!
    const reversed = [...basic.items.map((item) => item.id)].reverse()
    const applied = orderedMenuSections({ basic: reversed })
    expect(applied.find((section) => section.id === 'basic')!.items.map((item) => item.id)).toEqual(reversed)
    // ほかの区分は動かない。
    const delivery = MENU_SECTIONS.find((section) => section.id === 'delivery')!
    expect(applied.find((section) => section.id === 'delivery')!.items.map((item) => item.id))
      .toEqual(delivery.items.map((item) => item.id))
  })

  it('保存に無い項目は消さずに、定義の並びの位置へ残す', () => {
    /*
     * 以前は「保存に無い項目は末尾へ」だったが、そうすると**これから足す
     * メニューが全部いちばん下に落ちる**。並び順を保存したことがある人には、
     * 新しい機能が毎回下に現れて気づかれない。定義で前にいた項目のうしろへ
     * 入れる形に変えた（menu-order.test.ts に詳しい試験がある）。
     *
     * ここでは「消えないこと」と「保存された項目の位置が保たれること」を見る。
     */
    const basic = MENU_SECTIONS.find((section) => section.id === 'basic')!
    const saved = basic.items[2].id
    const applied = orderedMenuSections({ basic: [saved] })
    const ids = applied.find((section) => section.id === 'basic')!.items.map((item) => item.id)
    expect(ids).toHaveLength(basic.items.length)
    expect(ids).toContain(saved)
    // 定義で前にいた2つは、保存された項目の前に残る。
    expect(ids.indexOf(basic.items[0].id)).toBeLessThan(ids.indexOf(saved))
    expect(ids.indexOf(basic.items[1].id)).toBeLessThan(ids.indexOf(saved))
  })

  it('いまの並びをそのまま保存の形にできる', () => {
    const order = itemOrderFromGroups(FEATURE_GROUPS)
    expect(order.basic).toEqual(FEATURE_GROUPS.find((group) => group.id === 'basic')!.items.map((item) => item.id))
  })
})

describe('保存の受け口', () => {
  it('画面のキーはすべて共有カタログに存在する', () => {
    const accepted = new Set<string>(FEATURE_IDS)
    const used = MENU_SECTIONS.flatMap((section) =>
      section.items.map((item) => item.featureKey).filter((key): key is NonNullable<typeof key> => Boolean(key)),
    )
    expect([...new Set(used)].filter((key) => !accepted.has(key))).toEqual([])
  })
})
