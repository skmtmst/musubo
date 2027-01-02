// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VisitStampIssuedCard, VisitStampRewardGroup } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'

const api = vi.hoisted(() => ({ cards: vi.fn(), groupCard: vi.fn(), current: vi.fn(), wallet: vi.fn(), entries: vi.fn(), issues: vi.fn(), leftovers: vi.fn() }))
vi.mock('@/lib/visit-stamps-api', () => ({ visitStampsApi: api, visitStampMilestoneApi: api }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'a', name: '本館' }, { id: 'b', name: 'カフェ' }] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'staff' }))
import StampsTab from './stamps-tab'

const ok = <T,>(data: T) => ({ success: true as const, data })
const reward = (stamps: number, name: string) => ({ id: name, name, stamps })
const DEFAULT_REWARDS = [reward(5, 'ドリンク'), reward(10, 'ケーキ')]
const card = (id: string, over: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => ({ id, name: `${id}カード`, active: true, accountIds: ['a', 'b'], version: 1, rewardRule: 'milestone', ...over, settings: { slotCount: 10, rewards: DEFAULT_REWARDS, ...settings } })
const groups = (five: VisitStampRewardGroup['status'], ten: VisitStampRewardGroup['status'] = 'unreached') => DEFAULT_REWARDS.map((item, i) => ({ stamps: item.stamps, rewards: [item], status: i ? ten : five, selectedRewardId: null, redemptionId: null }))
const current = (cardId: string, over = {}) => ok({ cardId, cardName: `${cardId}カード`, tier: null, balance: 0, slots: 10, hasWallet: true, ...over })
const wallet = (progress: number, over = {}) => ok({ wallet: { cardId: 'c', friendId: 'one', balance: progress, earnedTotal: progress, expiresAt: null, rewardRule: 'milestone', issuedCardId: 'i', issuedStatus: 'open', ordinal: 1, progress, slotCount: 10, rewardGroups: groups(progress >= 5 ? 'available' : 'unreached'), previousCards: [], hasMorePreviousCards: false, ...over }, entries: [] })
const issue = (id: string, over: Partial<VisitStampIssuedCard> = {}): VisitStampIssuedCard => ({ cardId: 'g', editionId: 'g', issuedCardId: id, ordinal: 1, progress: 3, slotCount: 10, balance: 3, expiresAt: null, issuedAt: '', status: 'open', revision: 1, rewardGroups: groups('unreached'), ...over })
const entry = (i: number, over = {}) => ({ id: `e${i}`, cardId: 'c', friendId: 'one', accountId: 'a', kind: 'manual', delta: 1, actorId: null, reason: `押印${i}`, createdAt: '2026-12-01T01:00:00.000Z', originalId: null, ...over })
const entries = (items: unknown[], total = items.length) => ok({ items, total, page: 1, pageSize: 10 })
const text = () => document.body.textContent ?? ''

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset()
  api.cards.mockResolvedValue(ok([card('c')])); api.groupCard.mockResolvedValue(ok(null))
  api.current.mockImplementation(async (id: string) => current(id)); api.wallet.mockResolvedValue(wallet(3)); api.entries.mockResolvedValue(entries([entry(1)]))
})
afterEach(cleanup)

describe('店だけのカード', () => {
  it('たまった数・次の特典・期限・履歴と、この人を選んだ来店スタンプへの入口を出す', async () => {
    api.wallet.mockResolvedValue(wallet(3, { expiresAt: '2099-03-31T03:00:00.000Z' }))
    render(<StampsTab friendId="one" accountId="a" />)
    const section = within(await screen.findByRole('region', { name: 'cカード' }))
    expect(section.getByText('3 / 10')).toBeTruthy()
    expect(section.getByText('ドリンク')).toBeTruthy()
    expect(section.getByText('使える特典はありません')).toBeTruthy()
    expect(section.getByText('2099/03/31')).toBeTruthy()
    const row = (await screen.findByText('押印1')).closest('tr')!
    expect(row.textContent).toContain('+1 個')
    expect(row.textContent).toContain('本館')
    expect(screen.getByRole('link', { name: '来店スタンプで開く' }).getAttribute('href')).toBe('/visit-stamps?friend=one')
    expect(screen.queryByRole('button', { name: /失効|取り消す|押す/ })).toBeNull()
  })

  it('前のカードに残った特典も、使える特典に数える', async () => {
    api.wallet.mockResolvedValue(wallet(6, { ordinal: 2, previousCards: [issue('old', { ordinal: 1, rewardGroups: groups('used', 'available') })] }))
    render(<StampsTab friendId="one" accountId="a" />)
    expect(await screen.findByText('ドリンク、前のカード（1枚目）：ケーキ')).toBeTruthy()
  })

  it('種類のあるカードは今の種類を1つだけ出す', async () => {
    api.cards.mockResolvedValue(ok([card('normal', {}, { tier: 'normal', completion: 'next_card', nextCardId: 'silver' }), card('silver', {}, { tier: 'silver' })]))
    api.current.mockResolvedValue(current('silver', { tier: 'silver' }))
    render(<StampsTab friendId="one" accountId="a" />)
    const section = within(await screen.findByRole('region', { name: 'silverカード' }))
    expect(section.getByText('シルバー')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'normalカード' })).toBeNull()
    expect(api.current).toHaveBeenCalledTimes(1)
    expect(api.wallet).toHaveBeenCalledWith('silver', 'a', 'one')
  })

  it('使うと減る旧カードは、残りで使える特典を出す', async () => {
    api.cards.mockResolvedValue(ok([card('c', { rewardRule: 'balance' })]))
    api.wallet.mockResolvedValue(ok({ wallet: { cardId: 'c', friendId: 'one', balance: 7, earnedTotal: 12, expiresAt: null }, entries: [] }))
    render(<StampsTab friendId="one" accountId="a" />)
    const section = within(await screen.findByRole('region', { name: 'cカード' }))
    expect(section.getByText('7 / 10')).toBeTruthy()
    expect(section.getByText('ドリンク')).toBeTruthy()
    expect(section.getByText('ケーキ')).toBeTruthy()
  })

  it('期限切れと停止中を印で知らせ、切れたカードの特典を使えると出さない', async () => {
    api.cards.mockResolvedValue(ok([card('c', { active: false })]))
    api.wallet.mockResolvedValue(wallet(6, { expiresAt: '2020-01-01T00:00:00.000Z', issuedStatus: 'expired', rewardGroups: groups('expired', 'expired') }))
    render(<StampsTab friendId="one" accountId="a" />)
    const section = within(await screen.findByRole('region', { name: 'cカード' }))
    expect(section.getByText('期限切れ')).toBeTruthy()
    expect(section.getByText('停止中')).toBeTruthy()
    expect(section.getByText('使える特典はありません')).toBeTruthy()
    expect(section.getByText('このカードは使えません')).toBeTruthy()
  })

  it('一度も押していない人は「まだスタンプはありません」だけを出す', async () => {
    api.current.mockResolvedValue(current('c', { hasWallet: false })); api.entries.mockResolvedValue(entries([]))
    render(<StampsTab friendId="one" accountId="a" />)
    await screen.findByText('まだスタンプはありません')
    expect(api.wallet).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'スタンプの履歴' })).toBeNull()
  })

  it('履歴はサーバーのページで送る', async () => {
    api.entries.mockImplementation(async ({ page }: { page: number }) => entries([entry(page * 100)], 12))
    render(<StampsTab friendId="one" accountId="a" />)
    await screen.findByText('押印100')
    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    await screen.findByText('押印200')
    expect(api.entries).toHaveBeenLastCalledWith({ accountId: 'a', friendId: 'one', page: 2, pageSize: 10 })
    expect(screen.queryByText('押印100')).toBeNull()
  })
})

describe('共通カードを使う店', () => {
  beforeEach(() => { api.cards.mockResolvedValue(ok([card('g', { shared: true })])); api.groupCard.mockResolvedValue(ok({ id: 'g' })); api.leftovers.mockResolvedValue(ok([])) })

  it('開くと書き込む口を呼ばず、発行したカードから今の1枚を出す', async () => {
    api.issues.mockResolvedValue(ok({ items: [issue('i2', { ordinal: 2 }), issue('i1', { status: 'closed', rewardGroups: groups('used', 'available') })], nextCursor: null }))
    render(<StampsTab friendId="one" accountId="a" />)
    const section = within(await screen.findByRole('region', { name: 'gカード' }))
    expect(section.getByText('3 / 10')).toBeTruthy()
    expect(section.getByText('2枚目のカード')).toBeTruthy()
    expect(section.getByText('前のカード（1枚目）：ケーキ')).toBeTruthy()
    expect(api.current).not.toHaveBeenCalled()
    expect(api.wallet).not.toHaveBeenCalled()
  })

  it('まだ移していない人を0個と出さない', async () => {
    api.issues.mockRejectedValue(new ApiError(404, 'カードが見つかりません'))
    render(<StampsTab friendId="one" accountId="a" />)
    await screen.findByText('この店では、まだこのカードを使っていません')
    expect(text()).not.toMatch(/0 \/ 10|まだスタンプはありません/)
  })

  it('前の店のカードに残った特典を、カードごとに1つへまとめ、いちばん早い期限を出す', async () => {
    api.issues.mockResolvedValue(ok({ items: [issue('i1')], nextCursor: null }))
    api.leftovers.mockResolvedValue(ok([
      { name: '前の会員カード', tier: 'silver', issued: issue('o2', { cardId: 'old', ordinal: 2, status: 'closed', expiresAt: '2099-05-31T03:00:00.000Z', rewardGroups: groups('available', 'used') }) },
      { name: '前の会員カード', tier: 'silver', issued: issue('o1', { cardId: 'old', ordinal: 1, status: 'closed', expiresAt: '2099-03-31T03:00:00.000Z', rewardGroups: groups('used', 'available') }) },
    ]))
    render(<StampsTab friendId="one" accountId="a" />)
    const section = within(await screen.findByRole('region', { name: '前の会員カード' }))
    expect(section.getByText('前のカード')).toBeTruthy()
    expect(section.getByText('シルバー')).toBeTruthy()
    expect(section.getByText('2枚目：ドリンク、1枚目：ケーキ')).toBeTruthy()
    expect(section.getByText('2099/03/31')).toBeTruthy()
    expect(section.getByText('いちばん早い特典の期限です')).toBeTruthy()
    expect(section.queryByText('たまった数')).toBeNull()
    expect(api.leftovers).toHaveBeenCalledWith('a', 'one')
  })

  it('前の店のカードだけ読めない時は、残りなしと出さず、共通カードの数は出す', async () => {
    api.issues.mockResolvedValue(ok({ items: [issue('i1')], nextCursor: null }))
    api.leftovers.mockRejectedValue(new ApiError(500))
    render(<StampsTab friendId="one" accountId="a" />)
    expect(await screen.findByText('3 / 10')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '前の店のカード' })).getByText('このカードの数を読み込めませんでした')).toBeTruthy()
  })

  it('一覧に共通カードの印が無くても、共通カードの店なら書き込む口を呼ばない', async () => {
    api.cards.mockResolvedValue(ok([card('old')]))
    api.leftovers.mockResolvedValue(ok([{ name: 'oldカード', tier: null, issued: issue('o1', { cardId: 'old', status: 'closed', rewardGroups: groups('used', 'available') }) }]))
    render(<StampsTab friendId="one" accountId="a" />)
    expect(await screen.findAllByRole('region', { name: 'oldカード' })).toHaveLength(1)
    expect(api.issues).not.toHaveBeenCalled()
    expect(api.current).not.toHaveBeenCalled()
    expect(api.wallet).not.toHaveBeenCalled()
  })

  it('共通カードの店かを確かめられない時は、どの口も読まずに失敗と出す', async () => {
    api.groupCard.mockRejectedValue(new ApiError(500))
    render(<StampsTab friendId="one" accountId="a" />)
    await screen.findByText('スタンプカードを読み込めませんでした')
    expect(api.current).not.toHaveBeenCalled()
    expect(api.issues).not.toHaveBeenCalled()
  })
})

describe('失敗と切り替え', () => {
  it('1枚の数だけ読めない時は、0個と出さず、ほかのカードと履歴は出す', async () => {
    api.cards.mockResolvedValue(ok([card('c'), card('d')]))
    api.wallet.mockImplementation(async (id: string) => { if (id === 'd') throw new ApiError(500); return wallet(3) })
    render(<StampsTab friendId="one" accountId="a" />)
    const broken = within(await screen.findByRole('region', { name: 'dカード' }))
    expect(broken.getByText('このカードの数を読み込めませんでした')).toBeTruthy()
    expect(broken.queryByText(/個/)).toBeNull()
    expect(screen.getByText('3 / 10')).toBeTruthy()
    expect(await screen.findByText('押印1')).toBeTruthy()
    api.wallet.mockResolvedValue(wallet(4))
    fireEvent.click(broken.getByRole('button', { name: /もう一度/ }))
    expect(await screen.findAllByText('4 / 10')).toHaveLength(2)
  })

  it('履歴だけ読めない時は、記録なしと出さず、読み直せる', async () => {
    api.entries.mockRejectedValueOnce(new ApiError(500))
    render(<StampsTab friendId="one" accountId="a" />)
    await screen.findByText('スタンプの履歴を読み込めませんでした')
    expect(await screen.findByText('3 / 10')).toBeTruthy()
    expect(text()).not.toContain('履歴はありません')
    fireEvent.click(screen.getByRole('button', { name: /もう一度/ }))
    await screen.findByText('押印1')
  })

  it('見る権限が無い人には理由を出す', async () => {
    const denied = new ApiError(403, '', 'FORBIDDEN')
    api.cards.mockRejectedValue(denied); api.entries.mockRejectedValue(denied)
    render(<StampsTab friendId="one" accountId="a" />)
    await screen.findByText('来店スタンプを見る権限がありません')
    expect(text()).toMatch(/頼んでください/)
    expect(text()).not.toContain('読み込めませんでした')
  })

  it.each([['人', { friendId: 'two', accountId: 'a' }], ['店', { friendId: 'one', accountId: 'b' }]])('%sを切り替えたら前の数と履歴をすぐ消し、遅れた返事も出さない', async (_, next) => {
    // 読み直しが始まる前の、切り替えた最初の1コマに出ている文字。
    let firstFrame = ''
    const Frame = (props: { friendId: string; accountId: string }) => { useLayoutEffect(() => { firstFrame = text() }, [props.friendId, props.accountId]); return <StampsTab {...props} /> }
    const view = render(<Frame friendId="one" accountId="a" />)
    await screen.findByText('3 / 10')
    await screen.findByText('押印1')
    let lateCards!: (value: unknown) => void, lateEntries!: (value: unknown) => void
    api.wallet.mockReturnValueOnce(new Promise((resolve) => { lateCards = resolve })); api.entries.mockReturnValueOnce(new Promise((resolve) => { lateEntries = resolve }))
    view.rerender(<Frame friendId="slow" accountId="a" />)
    expect(firstFrame).toContain('今のカード')
    expect(firstFrame).not.toMatch(/3 \/ 10|押印1/)
    await vi.waitFor(() => expect(api.wallet).toHaveBeenCalledTimes(2))
    api.wallet.mockResolvedValue(wallet(4)); api.entries.mockResolvedValue(entries([entry(3)]))
    view.rerender(<Frame {...next} />)
    await screen.findByText('4 / 10')
    await act(async () => { lateCards(wallet(9)); lateEntries(entries([entry(9)])) })
    expect(text()).not.toMatch(/9 \/ 10|押印9/)
    expect(text()).toContain('4 / 10')
    expect(text()).toContain('押印3')
  })
})
