// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  role: 'owner' as string | null,
  cards: vi.fn(), save: vi.fn(), create: vi.fn(), paperRequests: vi.fn(), reviewPaper: vi.fn(), wallet: vi.fn(), grant: vi.fn(), reverse: vi.fn(), setPin: vi.fn(), pins: vi.fn(async () => ({ success: true, data: [] })), current: vi.fn(async () => ({ success: true, data: { cardId: 'c', cardName: 'c', tier: null, balance: 0, slots: null, hasWallet: false } })), revoke: vi.fn(),
  friendsList: vi.fn(), friendsGet: vi.fn(), staffList: vi.fn(), entries: vi.fn(), paperPhoto: vi.fn(),
  uploadImage: vi.fn(), replace: vi.fn(),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '銀座店' }, { id: 'acc-2', name: '渋谷店' }] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => fx.role, canManageRole: (r: string | null) => r === 'owner' || r === 'admin' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/components/shared/toast', () => ({ ...(() => { const notifyToast = vi.fn(); return { notifyToast, notifySaved: notifyToast } })() }))
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useRouter: () => ({ push: vi.fn(), replace: fx.replace, back: vi.fn() }),
    usePathname: () => '/visit-stamps',
    useSearchParams: () => {
      const search = useSyncExternalStore(
        listener => { window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener) },
        () => window.location.search,
      )
      return new URLSearchParams(search)
    },
  }
})
vi.mock('@/lib/visit-stamps-api', () => ({
  visitStampsApi: {
    storefrontQr:vi.fn(async()=>({success:true,data:null})),
    cards: fx.cards, save: fx.save, create: fx.create, paperRequests: fx.paperRequests, reviewPaper: fx.reviewPaper,
    wallet: fx.wallet, grant: fx.grant, reverse: fx.reverse, setPin: fx.setPin, pins: fx.pins, current: fx.current, revoke: fx.revoke, entries: fx.entries, paperPhoto: fx.paperPhoto,
  },
}))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: { friends: { list: fx.friendsList, get: fx.friendsGet }, staff: { list: fx.staffList }, uploads: { image: fx.uploadImage } },
  describeSaveFailure: (e: unknown) => (e instanceof Error ? e.message : '保存できませんでした。'),
}))
import { flushListUrlState } from '@/components/shared/list-url-state'
import VisitStampsV8 from './visit-stamps'
import { forgetUnsettledWrites } from './unsettled-writes'
import { notifyToast } from '@/components/shared/toast'
import { tierChain, nextTierInput, choosesNextTier } from './tiers'
import type { VisitStampCard } from '@line-crm/shared'

const settings = {
  mode: 'visit' as const, amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 0, expiryMonths: 6, timezone: 'Asia/Tokyo',
  multipliers: [], rankMultipliers: [], rewards: [{ id: 'r1', name: 'デザート 1品', stamps: 10 }],
}
const normal: VisitStampCard = { id: 'card-1', name: '来店カード', accountIds: ['acc-1', 'acc-2'], active: true, version: 2, expectedVersion: 2, settings }

beforeEach(() => {
  fx.accountId = 'acc-1'
  flushListUrlState()
  window.history.replaceState(null, '', '/visit-stamps')
  fx.replace.mockImplementation((href: string) => { window.history.replaceState(null, '', href); window.dispatchEvent(new PopStateEvent('popstate')) })
  fx.role = verifiedStaffRole('owner')
  fx.cards.mockResolvedValue({ success: true, data: [normal] })
  fx.save.mockImplementation(async (id: string, body: object) => ({ success: true, data: { ...body, id } }))
  fx.create.mockResolvedValue({ success: true, data: { ...normal, id: 'card-silver' } })
  fx.paperRequests.mockResolvedValue({ success: true, data: [] })
  fx.friendsList.mockResolvedValue({ success: true, data: { items: [{ id: 'f1', displayName: 'みさき', metadata: { name: '見本 115' } }] } })
  fx.friendsGet.mockImplementation(async (id: string) => ({ success: true, data: { id, displayName: 'みさき' } }))
  fx.staffList.mockResolvedValue({ success: true, data: [{ id: 's1', name: '田村', role: 'staff' }, { id: 's2', name: '木村', role: 'staff' }] })
  fx.pins.mockResolvedValue({ success: true, data: [{ staffId: 's1', configured: true, locked: false }] })
  fx.entries.mockResolvedValue({ success: true, data: { items: [], total: 0, page: 1, pageSize: 20 } })
  fx.current.mockResolvedValue({ success: true, data: { cardId: 'card-silver', cardName: '来店カード（シルバー）', tier: 'silver', balance: 3, slots: 10, hasWallet: true } })
  fx.revoke.mockResolvedValue({ success: true, data: { cardId: 'card-silver', friendId: 'f1', revoked: 3 } })
  vi.mocked(notifyToast).mockClear()
  forgetUnsettledWrites()
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('カードの種類のつなぎ方', () => {
  it('種類の札があるカードだけを次へたどり、札の無い次のカードは種類にしない', () => {
    const silver = { ...normal, id: 'card-silver', settings: { ...settings, tier: 'silver' as const } }
    const linked = { ...normal, settings: { ...settings, tier: 'normal' as const, completion: 'next_card' as const, nextCardId: 'card-silver' } }
    expect(tierChain([linked, silver], linked).map(c => c.id)).toEqual(['card-1', 'card-silver'])
    const plain = { ...normal, settings: { ...settings, completion: 'next_card' as const, nextCardId: 'card-silver' } }
    expect(tierChain([plain, silver], plain).map(c => c.id)).toEqual(['card-1'])
  })
  it('次の種類のカードは前の設定を写し、名前に種類を付け、ゴールしたらは同じカードにする', () => {
    const made = nextTierInput('来店カード（ノーマル）', { ...settings, tier: 'normal', completion: 'next_card', nextCardId: null, upgradeAfterGoals: 2 }, 'silver')
    expect(made.name).toBe('来店カード（シルバー）')
    expect(made.settings).toMatchObject({ tier: 'silver', completion: 'repeat', nextCardId: null })
    expect(made.settings.upgradeAfterGoals).toBeUndefined()
    expect(choosesNextTier({ ...settings, tier: 'normal', completion: 'next_card', nextCardId: null }, null)).toBe(true)
    expect(choosesNextTier({ ...settings, completion: 'next_card', nextCardId: 'x' }, null)).toBe(false)
  })
})

describe('来店スタンプの設定（種類・店で押すとき）', () => {
  it('「次の種類にする」を選ぶと回数の欄と種類の切り替えが出て、保存でシルバーを作ってからつなぐ', async () => {
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('来店カード')
    expect(screen.queryByRole('radiogroup', { name: 'カードの種類' }) ?? screen.queryByRole('group', { name: 'カードの種類' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'ゴールしたら' }))
    fireEvent.click(await screen.findByRole('radio', { name: '次の種類（シルバー）にする' }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    expect(await screen.findByText(/回ゴールしたら、シルバーに上がります/)).toBeTruthy()
    fireEvent.change(screen.getByRole('spinbutton', { name: '上がるまでのゴールの回数' }), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalled())
    expect(fx.create).toHaveBeenCalledWith(expect.objectContaining({ name: '来店カード（シルバー）', accountIds: ['acc-1', 'acc-2'], expectedVersion: 0,
      settings: expect.objectContaining({ tier: 'silver', completion: 'repeat' }) }))
    expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ settings: expect.objectContaining({ tier: 'normal', completion: 'next_card', nextCardId: 'card-silver', upgradeAfterGoals: 2 }) }))
  })

  const chooseSilverAndSave = async () => {
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('来店カード')
    fireEvent.click(screen.getByRole('button', { name: 'ゴールしたら' }))
    fireEvent.click(await screen.findByRole('radio', { name: '次の種類（シルバー）にする' }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    await screen.findByText(/回ゴールしたら、シルバーに上がります/)
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  }

  it.each([
    ['失敗（500）', () => Object.assign(new Error('保存できませんでした（見本）'), { status: 500 })],
    ['競合（409）', () => Object.assign(new Error('ほかの人が先に保存しました（見本）'), { status: 409 })],
  ] as const)('シルバーを作った後に元のカードの保存が%sでも、作ったことを知らせ、もう一度の保存では作らずにつなぐ', async (_label, failure) => {
    fx.save.mockRejectedValueOnce(failure())
    await chooseSilverAndSave()
    await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('次の種類のカードは作りました。元のカードはまだ保存できていません。もう一度保存すると、作ったカードにつなぎます。', expect.objectContaining({ tone: 'error' })))
    expect(fx.create).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(2))
    expect(fx.create).toHaveBeenCalledTimes(1)
    expect(fx.save).toHaveBeenLastCalledWith('card-1', expect.objectContaining({ settings: expect.objectContaining({ tier: 'normal', completion: 'next_card', nextCardId: 'card-silver' }) }))
  })

  it('シルバーの作成の結果が分からない時は、元のカードを保存せず、もう一度の保存でも作らない（帯だけ）', async () => {
    fx.create.mockRejectedValueOnce(Object.assign(new Error('通信できませんでした（見本）'), { name: 'TypeError' }))
    await chooseSilverAndSave()
    expect(await screen.findByText('前のカードの作成の結果が分かりません')).toBeTruthy()
    expect(notifyToast).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tone: 'error' }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('「…」の奥ではなく ③ 店で押すときに、押せる店のチェックと店員の暗証番号の状態を出す（番号は出さない）', async () => {
    render(<VisitStampsV8 />)
    const places = await screen.findByRole('region', { name: '③ 店で押すとき' })
    expect(screen.queryByRole('button', { name: 'カードの設定の操作' })).toBeNull()
    expect(within(places).getByRole('checkbox', { name: '銀座店' })).toBeTruthy()
    await waitFor(() => expect(within(places).getByText('設定済み')).toBeTruthy())
    expect(within(places).getByText('未設定')).toBeTruthy()
    expect(within(places).getByRole('button', { name: '変える' })).toBeTruthy()
    fireEvent.click(within(places).getByRole('checkbox', { name: '渋谷店' }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ accountIds: ['acc-1'] })))
  })

  it('店で手入力で友だちを選ぶと今のカードを出し、管理者は確かめてから失効させられる', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=history&friend=f1')
    render(<VisitStampsV8 />)
    expect(await screen.findByText('今のカード：シルバー・3 / 10 個')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'カードを失効させる' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'カードを失効させますか？' })
    expect(fx.revoke).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '失効させる' }))
    await waitFor(() => expect(fx.revoke).toHaveBeenCalledWith('card-silver', 'f1', 'acc-1', expect.any(String)))
  })

  it('店員は今のカードを見られるが、失効のボタンは出さない', async () => {
    fx.role = verifiedStaffRole('staff', ['/visit-stamps'])
    window.history.replaceState(null, '', '/visit-stamps?tab=history&friend=f1')
    render(<VisitStampsV8 />)
    expect(await screen.findByText('今のカード：シルバー・3 / 10 個')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'カードを失効させる' })).toBeNull()
  })

  it('暗証番号の状態や今のカードの返事の形が違っても画面を落とさず、確認中のままにする', async () => {
    fx.pins.mockResolvedValue({ success: true, data: { items: [] } } as never)
    fx.current.mockResolvedValue({ success: true, data: { items: [] } } as never)
    window.history.replaceState(null, '', '/visit-stamps')
    const view = render(<VisitStampsV8 />)
    const places = await screen.findByRole('region', { name: '③ 店で押すとき' })
    await waitFor(() => expect(fx.pins).toHaveBeenCalled())
    expect(within(places).getAllByText('確認中').length).toBeGreaterThan(0)
    view.unmount()
    window.history.replaceState(null, '', '/visit-stamps?tab=history&friend=f1')
    render(<VisitStampsV8 />)
    await waitFor(() => expect(fx.current).toHaveBeenCalled())
    expect(screen.queryByText(/今のカード/)).toBeNull()
    expect(screen.getByRole('heading', { name: '店で手入力' })).toBeTruthy()
  })
})
