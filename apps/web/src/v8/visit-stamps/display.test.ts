import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VisitStampEntry } from '@line-crm/shared'
import { defaultSettings, friendHonorific, friendLabel, grantPlacementNote, historyRows, legacyRefundOf, manualReasonText, multiplierDetail, multiplierName, previewSlots, rewardNote, settingsProblem, shortDateTime, slotCount, withSlotCount, stackedCap } from './display'

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

const settings = { ...defaultSettings(), rewards: [{ id: 'a', name: 'ドリンク 1杯', stamps: 5 }, { id: 'b', name: 'デザート 1品', stamps: 10 }] }
const entry = (id: string, kind: string, delta: number, actorId: string | null, reason: string, createdAt: string, originalId: string | null = null): VisitStampEntry =>
  ({ id, cardId: 'c', friendId: 'f', accountId: 'acc', kind, delta, actorId, reason, createdAt, originalId })

describe('来店スタンプの見せ方', () => {
  it('マスの数は特典の個数と別（API-10 の slotCount）。無い古いカードはいちばん大きい特典。マスより大きい特典は詰める', () => {
    expect(slotCount(settings)).toBe(10)
    expect(slotCount({ ...settings, slotCount: 12 })).toBe(12)
    const next = withSlotCount(settings, 4)
    expect(next.slotCount).toBe(4)
    expect(next.rewards.map((r) => r.stamps)).toEqual([4, 4])
    const wider = withSlotCount(settings, 12)
    expect(wider.slotCount).toBe(12)
    expect(wider.rewards.map((r) => r.stamps)).toEqual([5, 10])
    expect(settingsProblem('カード', { ...settings, slotCount: 8 })).toBe('特典の個数をマスの数以下にしてください。')
    expect(stackedCap(settings)).toBe(settings.maxPerVisit)
    expect(stackedCap({ ...settings, maxStackedStamps: 8 })).toBe(8)
  })

  it('特典の下の1行：方式に応じて減らない案内と残高消費の案内を出し分ける', () => {
    expect(rewardNote(settings.rewards[0], settings)).toBe('使ってもスタンプは減らない')
    expect(rewardNote(settings.rewards[1], settings)).toBe('使うか次のスタンプで新カード')
    expect(rewardNote(settings.rewards[1], { ...settings, completion: 'next_card', nextCardId: 'card-2' })).toBe('使うか次のスタンプで次のカード')
    expect(rewardNote(settings.rewards[1], { ...settings, slotCount: 12 })).toBe('使ってもスタンプは減らない')
    expect(rewardNote(settings.rewards[0], settings, false)).toBe('使うとスタンプが 5 個へる')
    expect(rewardNote(settings.rewards[1], settings, false)).toBe('使ったら新しいカードへ')
    expect(rewardNote(settings.rewards[1], { ...settings, completion: 'next_card', nextCardId: 'card-2' }, false)).toBe('使ったら次のカードへ')
  })

  it('お客さまの見え方：済み・特典・空きのマス', () => {
    const slots = previewSlots(settings, 3)
    expect(slots).toHaveLength(10)
    expect(slots.slice(0, 5).map((s) => s.state)).toEqual(['done', 'done', 'done', 'empty', 'reward'])
    expect(slots[9].state).toBe('reward')
  })

  it('倍率の名前と中身（期間の終わりはその日を含めて見せる）', () => {
    const m = { multiplier: 2, weekdays: [2], startMinute: 1020, endMinute: 1140, from: '2025-12-31T15:00:00.000Z', to: '2026-03-31T15:00:00.000Z' }
    expect(multiplierName(m)).toBe('2倍デー')
    expect(multiplierDetail(m)).toBe('毎週 火曜 17:00〜19:00・01/01〜03/31')
    expect(multiplierName({ multiplier: 1.5, from: '2026-01-01T00:00:00Z' })).toBe('1.5倍の期間')
    expect(multiplierDetail({ multiplier: 3 })).toBe('いつでも')
  })

  it('記録：取り消しは元の行にまとめ、特典（0個）と旧特典（マイナス）を区別して新しい順に並べる', () => {
    const names = (id: string) => ({ s1: '田村', s2: 'Kenta' } as Record<string, string>)[id]
    const rows = historyRows([
      entry('e1', 'manual', 1, 's1', '押し忘れ', '2026-01-11T10:02:00Z'),
      entry('e2', 'reverse', -1, 's2', 'まちがい', '2026-01-11T10:30:00Z', 'e1'),
      entry('e3', 'redeem', -10, 's1', 'デザート 1品', '2026-01-13T09:10:00Z'),
      entry('e4', 'visit', 1, null, '', '2026-01-12T03:05:00Z'),
      entry('e5', 'paper', 7, 's2', '写真を確認', '2026-01-12T11:30:00Z'),
      entry('e6', 'redeem', 0, 's1', 'ドリンク 1杯', '2026-01-14T02:00:00Z'),
      entry('e7', 'redeem', 0, 's1', 'ソフトクリーム', '2026-01-13T12:00:00Z'),
      entry('e8', 'reverse', 0, 's2', '使用の誤り', '2026-01-13T12:05:00Z', 'e7'),
    ], names)
    expect(rows.map((r) => r.id)).toEqual(['e6', 'e7', 'e3', 'e5', 'e4', 'e1'])
    expect(rows[0]).toMatchObject({ count: '特典', why: 'ドリンク 1杯を使った', actor: '店員：田村（暗証番号）', reversible: true, reversed: false })
    expect(rows[1]).toMatchObject({ count: '特典 → 取り消し', why: '使用の誤り', actor: 'Kenta', reversible: false, reversed: true })
    expect(rows[2]).toMatchObject({ count: '−10 個（特典）', why: 'デザート 1品を使った', actor: '店員：田村（暗証番号）', reversible: true })
    expect(rows[3]).toMatchObject({ count: '+7 個', why: '紙のカードから移行', actor: 'Kenta（承認）' })
    expect(rows[4]).toMatchObject({ count: '+1 個', why: '来店', actor: '自動' })
    expect(rows[5]).toMatchObject({ count: '+1 個 → 取り消し', why: 'まちがい', actor: 'Kenta', reversed: true, reversible: false })
  })

  it('元の行が別ページにある特典の取り消し（0個）も、+0 個にせず「特典 → 取り消し」と出す', () => {
    const rows = historyRows([entry('r0', 'reverse', 0, 's1', '使用の誤り', '2026-01-14T03:00:00Z', 'other-page')], () => '田村')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'r0', count: '特典 → 取り消し', countTitle: undefined, why: '使用の誤り', actor: '田村', reversible: false, reversed: false })
  })

  it('日時は日本時間（D1 の「YYYY-MM-DD HH:MM:SS」も UTC として読む）', () => {
    expect(shortDateTime('2026-01-13T09:40:00.000Z')).toBe('01/13 18:40')
    expect(shortDateTime('2026-01-12 11:14:00')).toBe('01/12 20:14')
  })

  it('手入力の理由とメモ・友だちの名前', () => {
    expect(manualReasonText('paper', ' レシートを確認済み ')).toBe('紙のカードから移す：レシートを確認済み')
    expect(manualReasonText('forgot', '')).toBe('押し忘れ')
    expect(friendLabel({ displayName: 'けんじ', metadata: { name: '見本 115' } })).toBe('見本 115（LINE：けんじ）')
    expect(friendLabel({ displayName: 'けんじ' })).toBe('けんじ')
  })

  it('保存の前の検査（サーバと同じ境目）', () => {
    expect(settingsProblem('', settings)).toMatch('カードの名前')
    expect(settingsProblem('カード', { ...settings, rewards: [] })).toMatch('特典を1つ以上')
    expect(settingsProblem('カード', { ...settings, mode: 'amount', amountUnit: 0 })).toMatch('何円ごと')
    expect(settingsProblem('カード', { ...settings, maxPerVisit: 0 })).toMatch('上限')
    expect(settingsProblem('カード', settings)).toBeNull()
  })

  it('倍率に付けた名前があればそれを出す。止めたランクは「止めています」', () => {
    expect(multiplierName({ name: '火曜の2倍デー', multiplier: 2, weekdays: [2] })).toBe('火曜の2倍デー')
    expect(multiplierName({ multiplier: 2, weekdays: [2] })).toBe('2倍デー')
  })
})

describe('旧ルールの返却分の印（legacyRefundOf）', () => {
  const base = { id: 'r1', cardId: 'c', friendId: 'f', accountId: 'a', kind: 'reverse', delta: 10, actorId: null, reason: '', createdAt: '2026-01-01T00:00:00Z', originalId: 'e1' }
  const ok = { cardId: 'legacy-1', available: 10, transferable: 4, expiresAt: null, rewards: [{ id: 'r', name: '旧特典', stamps: 10 }] }
  it('形がそろえば、返却の行の id と旧カードの版の id・残り・上限を持つ', () => {
    expect(legacyRefundOf({ ...base, legacyRefund: ok } as never)).toEqual({ entryId: 'r1', cardId: 'legacy-1', refunded: 10, available: 10, transferable: 4, expiresAt: null, expired: false, rewards: ok.rewards })
  })
  it('期限切れの印は残り0でも読み、期限切れとして持つ', () => {
    const mark = { ...ok, available: 0, transferable: 0, expiresAt: '2000-01-01T00:00:00Z', expired: true }
    expect(legacyRefundOf({ ...base, legacyRefund: mark } as never)).toMatchObject({ entryId: 'r1', refunded: 10, available: 0, transferable: 0, expired: true })
  })
  it.each([
    ['印なし', undefined],
    ['旧カードの id なし', { ...ok, cardId: '' }],
    ['残り0', { ...ok, available: 0 }],
    ['上限が数でない', { ...ok, transferable: '4' }],
    ['期限が文字でない', { ...ok, expiresAt: 1 }],
  ])('%sは入口を出さない', (_label, legacyRefund) => {
    expect(legacyRefundOf({ ...base, ...(legacyRefund === undefined ? {} : { legacyRefund }) } as never)).toBeNull()
  })
  it('取り消しの行の印は、まとめた元の行に載る', () => {
    const rows = historyRows([
      { ...base, id: 'e1', kind: 'redeem', delta: -10, originalId: null, reason: '旧特典' },
      { ...base, legacyRefund: ok } as never,
    ], () => undefined)
    expect(rows).toHaveLength(1)
    expect(rows[0].legacyRefund?.entryId).toBe('r1')
  })
  it('元の使用の行が別のページにあっても、返却の行を単独で出し、印から入口を出す', () => {
    const rows = historyRows([{ ...base, reason: '旧特典の使用取消', legacyRefund: ok } as never], () => undefined)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'r1', friendId: 'f', count: '+10 個（返却）', countTitle: '+10 個（取り消しで戻った分）', why: '旧特典の使用取消', reversible: false, reversed: false })
    expect(rows[0].legacyRefund?.entryId).toBe('r1')
  })
  it('単独の取り消しで減った行（マイナス）には「戻った分」を付けない', () => {
    const rows = historyRows([{ ...base, delta: -3, reason: '押しまちがい' } as never], () => undefined)
    expect(rows[0]).toMatchObject({ count: '−3 個（取り消し）', countTitle: '−3 個（取り消しで減った分）' })
    expect(`${rows[0].count}${rows[0].countTitle}`).not.toContain('戻った')
  })
  it('元の行が同じページにある取り消しは、単独の行を作らない', () => {
    const rows = historyRows([
      { ...base, id: 'e1', kind: 'redeem', delta: -10, originalId: null, reason: '旧特典' },
      { ...base, legacyRefund: ok } as never,
    ], () => undefined)
    expect(rows.map((row) => row.id)).toEqual(['e1'])
  })
  it('押した数が今のカード以外に付いた時だけ、何枚目に何個付いたかの文を返す', () => {
    expect(grantPlacementNote(undefined)).toBe('')
    expect(grantPlacementNote([{ ordinal: 2, count: 3, current: true }])).toBe('')
    expect(grantPlacementNote([{ ordinal: 1, count: 1, current: false }])).toBe('1枚目に1個。')
    expect(grantPlacementNote([{ ordinal: 1, count: 1, current: false }, { ordinal: 2, count: 3, current: true }])).toBe('1枚目に1個、今の2枚目に3個。')
  })
})

it('昇格をまたぐ知らせはカードの種類名と両方の個数を2行に収まる短い文で出す', () => {
 const note = grantPlacementNote([{ordinal:1,count:1,current:false,cardName:'ノーマル'},{ordinal:1,count:2,current:true,cardName:'シルバー'}])
 expect(note).toBe('ノーマル1枚目に1個、シルバー1枚目に2個。')
 expect(`3 個 押しました。${note}`.length).toBeLessThanOrEqual(40)
})

it('同じ種類の内訳では名前を重ねて出さない',()=>{
 expect(grantPlacementNote([{ordinal:1,count:1,current:false,cardName:'見本カード'},{ordinal:2,count:2,current:true,cardName:'見本カード'}])).toBe('1枚目に1個、今の2枚目に2個。')
})

it('長いカード名でも、両方のカードに何個付いたかを短い文で残す', () => {
  const long = '来店ありがとう特別会員カード'.repeat(4)
  const note = grantPlacementNote([{ ordinal: 1, count: 1, current: false, cardName: long }, { ordinal: 1, count: 2, current: true, cardName: 'シルバー' }])
  expect(note).toBe('来店ありがとう特…1枚目に1個、シルバー1枚目に2個。')
})

it('同じ名前の別カードへ進んだ時は、前のカードと今のカードを区別して両方の個数を残す', () => {
  const sameOrdinal = grantPlacementNote([
    { ordinal: 1, count: 1, current: false, cardName: '見本カード' },
    { ordinal: 1, count: 2, current: true, cardName: '見本カード' },
  ])
  expect(sameOrdinal).toBe('前のカード1枚目に1個、今のカード1枚目に2個。')
  expect(`3 個 押しました。${sameOrdinal}`.length).toBeLessThanOrEqual(40)

  const fromSecondSheet = grantPlacementNote([
    { ordinal: 2, count: 1, current: false, cardName: '見本カード' },
    { ordinal: 1, count: 2, current: true, cardName: '見本カード' },
  ])
  expect(fromSecondSheet).toBe('前のカード2枚目に1個、今のカード1枚目に2個。')

  const threeCardsSameName = grantPlacementNote([
    { ordinal: 1, count: 1, current: false, cardName: '見本カード' },
    { ordinal: 1, count: 10, current: false, cardName: '見本カード' },
    { ordinal: 1, count: 2, current: true, cardName: '見本カード' },
  ])
  expect(threeCardsSameName).toBe('1種目1枚目に1個、2種目1枚目に10個、3種目1枚目に2個。')
})

it('複数カードの知らせは長くても各カードの個数を省略しない', () => {
  const card = (cardId: string, ordinal: number, count: number, current: boolean, cardName = '来店カード') => ({ cardId, ordinal, count, current, cardName })
  expect(grantPlacementNote([card('a', 1, 1, false), card('b', 1, 10, false), card('c', 1, 10, false), card('d', 1, 2, true)]))
    .toBe('1種目1枚目に1個、2種目1枚目に10個、3種目1枚目に10個、4種目1枚目に2個。')
  expect(grantPlacementNote([card('a', 1, 10, false, '来店ありがとう'), card('b', 1, 10, false, 'シルバー会員'), card('c', 1, 10, true, 'ゴールド会員')]))
    .toBe('来店あり…1枚目に10個、シルバー…1枚目に10個、ゴールド…1枚目に10個。')
  expect(grantPlacementNote([card('a', 1, 1, false), card('a', 2, 10, false), card('a', 3, 10, false), card('a', 4, 10, false), card('a', 5, 10, false)]))
    .toBe('1枚目に1個、2枚目に10個、3枚目に10個、4枚目に10個、5枚目に10個。')
})

it('省いた名前が同じになるカードは、前と今で見分ける', () => {
  expect(grantPlacementNote([
    { cardId: 'a', ordinal: 1, count: 1, current: false, cardName: '来店ありがとう会員・通常' },
    { cardId: 'b', ordinal: 1, count: 2, current: true, cardName: '来店ありがとう会員・特別' },
  ])).toBe('前のカード1枚目に1個、今のカード1枚目に2個。')
})

it('未登録の氏名は敬称を付けずに表示する', () => {
  expect(friendLabel({ displayName: null })).toBe('お名前未登録')
  expect(friendHonorific(friendLabel({ displayName: null }))).toBe('お名前未登録')
  expect(friendHonorific(null)).toBe('お名前未登録')
  expect(friendHonorific('花子')).toBe('花子さん')
})
