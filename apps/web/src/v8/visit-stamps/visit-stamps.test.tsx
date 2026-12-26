// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { openStampPart } from '@/test-utils/visit-stamp-part'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { notifyToast } from '@/components/shared/toast'

const card = {
  id: 'card-1', name: '然 来店スタンプカード', accountIds: ['acc-1'], active: true, version: 3, expectedVersion: 3,
  settings: {
    mode: 'visit' as const, amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 1, expiryMonths: 6, timezone: 'Asia/Tokyo',
    multipliers: [], rankMultipliers: [], rewards: [{ id: 'r1', name: 'ドリンク 1杯', stamps: 5 }, { id: 'r2', name: 'デザート 1品', stamps: 10 }],
  },
}

beforeEach(() => {
  fx.accountId = 'acc-1'
  flushListUrlState()
  window.history.replaceState(null, '', '/visit-stamps')
  fx.replace.mockImplementation((href: string) => {
    window.history.replaceState(null, '', href)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  fx.role = verifiedStaffRole('owner')
  fx.uploadImage.mockResolvedValue({ success: true, data: { url: 'https://example.test/images/card.png' } })
  fx.cards.mockResolvedValue({ success: true, data: [card] })
  fx.save.mockResolvedValue({ success: true, data: card })
  fx.paperRequests.mockResolvedValue({ success: true, data: [{ id: 'p1', friend_id: 'f1', photo_url: '', stamps: 7, status: 'pending', created_at: '2026-01-12 11:14:00' }] })
  fx.reviewPaper.mockResolvedValue({ success: true, data: { id: 'p1', status: 'approved' } })
  fx.wallet.mockResolvedValue({ success: true, data: { wallet: { cardId: 'card-1', friendId: 'f1', balance: 3, earnedTotal: 3, expiresAt: null }, entries: [] } })
  fx.grant.mockResolvedValue({ success: true, data: {} })
  fx.friendsList.mockResolvedValue({ success: true, data: { items: [{ id: 'f1', displayName: 'みさき', metadata: { name: '見本 183' } }] } })
  fx.friendsGet.mockImplementation(async (id: string) => ({ success: true, data: { id, displayName: 'みさき' } }))
  fx.staffList.mockResolvedValue({ success: true, data: [{ id: 's1', name: '田村', role: 'staff' }] })
  fx.entries.mockResolvedValue({ success: true, data: { items: [
    { id: 'e1', cardId: 'card-1', friendId: 'f1', accountId: 'acc-1', kind: 'redeem', delta: -10, actorId: 's1', reason: 'デザート 1品', createdAt: '2026-01-13T09:10:00.000Z', originalId: null },
    { id: 'e2', cardId: 'card-1', friendId: 'f2', accountId: 'acc-1', kind: 'visit', delta: 1, actorId: null, reason: '', createdAt: '2026-01-12T03:05:00.000Z', originalId: null },
  ], total: 2, page: 1, pageSize: 5 } })
  fx.paperPhoto.mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }))
})
afterEach(() => { cleanup(); vi.clearAllMocks(); window.history.replaceState(null, '', '/') })

describe('来店スタンプ（管理画面）', () => {
  it('カード一覧の読込中は未保存の変更として扱わない', () => {
    fx.cards.mockReturnValue(new Promise(() => {}))
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    render(<VisitStampsV8 />)
    expect(screen.getByRole('heading', { name: '来店スタンプ' })).toBeTruthy()
    expect(screen.getByRole('tablist', { name: '来店スタンプの表示' })).toBeTruthy()
    expect(screen.queryByText('保存していない変更があります')).toBeNull()
    expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
  })

  it('取得失敗時も題とタブと再読み込みを保つ', async () => {
    fx.cards.mockRejectedValueOnce(new Error('取得失敗'))
    render(<VisitStampsV8 />)
    expect(await screen.findByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '来店スタンプ' })).toBeTruthy()
    expect(screen.getByRole('tablist', { name: '来店スタンプの表示' })).toBeTruthy()
  })

  it('タブを移っても下書きを保ち、URLの友だちと他の指定を残して保存の帯だけを切り替える', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=settings&friend=f1&from=detail#card')
    fx.cards.mockResolvedValue({ success: true, data: [] })
    fx.create.mockResolvedValue({ success: true, data: card })
    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue('来店スタンプカード'), { target: { value: '下書きのカード' } })
    fireEvent.click(within(look).getByRole('button', { name: '保存する' }))
    expect(fx.create).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('tab', { name: /紙のカードの移行/ }))
    expect(fx.replace).toHaveBeenLastCalledWith('/visit-stamps?tab=paper&friend=f1&from=detail#card', { scroll: false })
    expect((await screen.findByRole('tab', { name: /紙のカードの移行/ })).getAttribute('aria-selected')).toBe('true')
    await screen.findByRole('button', { name: /さんの .*個を承認/ })
    const paperTable = document.querySelector('table[data-design="visit-stamp-paper"]')
    expect(paperTable?.parentElement?.getAttribute('data-column-sizing')).toBe('controls')
    expect(paperTable?.querySelector('tbody [data-cell-grow]')).not.toBeNull()
    expect(screen.queryByRole('textbox', { name: '使い方の説明' })).toBeNull()
    expect(screen.queryByRole('heading', { name: '店で手入力' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'このカードを始める' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    expect(await screen.findByRole('heading', { name: '店で手入力' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'このカードを始める' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
    expect(within(await screen.findByRole('region', { name: '来店スタンプの設定' })).getByText(/^下書きのカード・/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'このカードを始める' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledWith(expect.objectContaining({ name: '下書きのカード' })))
  })

  it.each(['paper', 'history'])('共有URLの tab=%s で指定の内容を直接開く', async tab => {
    window.history.replaceState(null, '', `/visit-stamps?tab=${tab}`)
    render(<VisitStampsV8 />)
    const label = tab === 'paper' ? /紙のカードの移行/ : 'スタンプ履歴'
    expect((await screen.findByRole('tab', { name: label })).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('region', { name: '来店スタンプの設定' })).toBeNull()
  })

  it('知らないタブはカードの設定へ戻し、申請を読み終えるまで紙のカードのタブを出さない', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=unknown&friend=f1')
    fx.paperRequests.mockReturnValue(new Promise(() => {}))
    render(<VisitStampsV8 />)
    expect((await screen.findByRole('tab', { name: 'カードの設定' })).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('tab', { name: /紙のカードの移行/ })).toBeNull()
  })

  it('確かめていない申請が無ければ紙のカードのタブを出さず、1件以上なら注意色の数で出す', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=paper')
    fx.paperRequests.mockResolvedValue({ success: true, data: [{ id: 'p0', friend_id: 'f1', photo_url: '', stamps: 1, status: 'approved' }] })
    const view = render(<VisitStampsV8 />)
    await waitFor(() => expect(fx.paperRequests).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('tab', { name: 'カードの設定' }).getAttribute('aria-selected')).toBe('true'))
    expect(screen.queryByRole('tab', { name: /紙のカードの移行/ })).toBeNull()
    view.unmount()
    fx.paperRequests.mockResolvedValue({ success: true, data: [{ id: 'p1', friend_id: 'f1', photo_url: '', stamps: 1, status: 'pending' }] })
    render(<VisitStampsV8 />)
    const pending = await screen.findByRole('tab', { name: /紙のカードの移行.*1/ })
    expect(pending.querySelector('[data-tone="warning"]')).not.toBeNull()
  })

  it('確認待ちだけを数え、承認後に数の札を読み直す', async () => {
    fx.paperRequests.mockResolvedValueOnce({ success: true, data: [
      { id: 'p1', friend_id: 'f1', photo_url: '', stamps: 7, status: 'pending' },
      { id: 'p2', friend_id: 'f1', photo_url: '', stamps: 3, status: 'approved' },
      { id: 'p3', friend_id: 'f1', photo_url: '', stamps: 4, status: 'rejected' },
    ] }).mockResolvedValue({ success: true, data: [] })
    render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('tab', { name: /紙のカードの移行.*1/ }))
    fireEvent.click(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /紙のカードの移行/ })).toBeNull())
  })

  it('店舗を切り替えた後の古い申請の返事で、今の店の申請と件数を上書きしない', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=paper')
    let finishOld!: (value: unknown) => void
    fx.paperRequests.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
      .mockResolvedValue({ success: true, data: [{ id: 'new-paper', friend_id: 'f1', photo_url: '', stamps: 2, status: 'pending' }] })
    const { rerender } = render(<VisitStampsV8 />)
    await screen.findByRole('tab', { name: 'カードの設定' })
    fx.accountId = 'acc-2'
    rerender(<VisitStampsV8 />)
    expect(await screen.findByRole('button', { name: '見本 183さんの 2個を承認' })).toBeTruthy()
    await act(async () => { finishOld({ success: true, data: [{ id: 'old-paper', friend_id: 'f1', photo_url: '', stamps: 9, status: 'pending' }] }) })
    expect(screen.queryByRole('button', { name: '見本 183さんの 9個を承認' })).toBeNull()
    expect(screen.getByRole('tab', { name: /紙のカードの移行.*1/ })).toBeTruthy()
  })

  it('タブと開いたパネルを読み上げ用のIDで結び、キーボードでタブを切り替える', async () => {
    const pendingRequests = { success: true, data: [{ id: 'p1', friend_id: 'f1', photo_url: '', stamps: 7, status: 'pending', created_at: '2026-01-12 11:14:00' }] }
    let resolveRequests!: (value: typeof pendingRequests) => void
    fx.paperRequests.mockReturnValue(new Promise(resolve => { resolveRequests = resolve }))
    render(<VisitStampsV8 />)
    await screen.findByRole('tab', { name: 'カードの設定' })
    expect(screen.queryByRole('tab', { name: /紙のカードの移行/ })).toBeNull()
    await act(async () => resolveRequests(pendingRequests))
    const paper = await screen.findByRole('tab', { name: /紙のカードの移行/ })
    const settings = screen.getByRole('tab', { name: 'カードの設定' })
    const panel = screen.getByRole('tabpanel', { name: 'カードの設定' })
    expect(settings.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(settings.id)
    settings.focus()
    fireEvent.keyDown(settings, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(paper)
    expect(screen.getByRole('tabpanel', { name: 'カードの設定' })).toBeTruthy()
    fireEvent.click(document.activeElement!)
    expect(await screen.findByRole('tabpanel', { name: /紙のカードの移行/ })).toBeTruthy()
  })

  it('手入力欄の開閉は、タブを切り替えても保持する', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    render(<VisitStampsV8 />)
    const toggle = await screen.findByRole('button', { name: '店で手入力' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    expect((await screen.findByRole('button', { name: '店で手入力' })).getAttribute('aria-expanded')).toBe('true')
  })

  it('記録は次のページをAPIから読み、表示件数を変えたら先頭へ戻る', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    fx.entries.mockResolvedValue({ success: true, data: { items: [], total: 88, page: 1, pageSize: 20 } })
    render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '次のページ' }))
    await waitFor(() => expect(fx.entries).toHaveBeenLastCalledWith({ accountId: 'acc-1', page: 2, pageSize: 20 }))
    expect(await screen.findByText('88件中 21〜40件')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '記録の表示件数' }))
    fireEvent.click(await screen.findByRole('button', { name: '10件表示' }))
    await waitFor(() => expect(fx.entries).toHaveBeenLastCalledWith({ accountId: 'acc-1', page: 1, pageSize: 10 }))
    expect(await screen.findByText('88件中 1〜10件')).toBeTruthy()
  })

  it('古い記録の返事が遅れても、操作後に再取得した記録を上書きしない', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    let finishOld!: (value: unknown) => void
    fx.entries.mockResolvedValueOnce({ success: true, data: { items: [], total: 88, page: 1, pageSize: 20 } })
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
      .mockResolvedValue({ success: true, data: { items: [], total: 120, page: 2, pageSize: 20 } })
    render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '次のページ' }))
    await waitFor(() => expect(fx.entries).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
    // 未完の読込中に表示件数が残らないことも確認する。
    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    expect(screen.queryByRole('button', { name: '記録の表示件数' })).toBeNull()
    // 承認後の再読込が古いリクエストを追い越す場面を再現する。
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    fireEvent.click(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' }))
    await waitFor(() => expect(fx.entries).toHaveBeenCalledTimes(3))
    await act(async () => { finishOld({ success: true, data: { items: [], total: 88, page: 2, pageSize: 20 } }) })
    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    expect(await screen.findByText('120件中 21〜40件')).toBeTruthy()
    expect(screen.queryByText(/88件中/)).toBeNull()
  })

  it('記録の総数が減って今のページがなくなったら、最後のページを読み直す', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    fx.entries.mockResolvedValueOnce({ success: true, data: { items: [], total: 88, page: 1, pageSize: 20 } })
      .mockResolvedValue({ success: true, data: { items: [], total: 2, page: 1, pageSize: 20 } })
    render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '次のページ' }))
    await waitFor(() => expect(fx.entries).toHaveBeenCalledTimes(3))
    expect(fx.entries).toHaveBeenLastCalledWith({ accountId: 'acc-1', page: 1, pageSize: 20 })
    expect(await screen.findByText('2件中 1〜2件')).toBeTruthy()
    const pager = screen.getByText('2件中 1〜2件').closest('[data-pagination]')
    expect(pager).not.toBeNull()
    expect(pager!.querySelectorAll('button')).toHaveLength(0)
    expect(pager!.querySelector('[aria-current="page"]')).toBeNull()
  })

  it('閲覧のみは記録タブの押印と、移行タブの承認・却下を理由つきで止める', async () => {
    fx.role = verifiedStaffRole('viewer')
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    render(<VisitStampsV8 />)
    await screen.findByRole('tab', { name: 'スタンプ履歴' })
    expect(screen.getByText('閲覧のみで見ています。変える操作は管理者に頼んでください。')).toBeTruthy()
    expect((await screen.findByRole('button', { name: '押印を足す' })).hasAttribute('data-permission-locked')).toBe(true)
    expect(screen.queryByLabelText('友だちを探す')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    await screen.findByRole('columnheader', { name: '状態・操作' })
    expect(screen.getAllByRole('button', { name: /個を承認$/ }).every((b) => b.hasAttribute('data-permission-locked'))).toBe(true)
    expect(screen.getAllByRole('button', { name: '却下' }).every((b) => b.hasAttribute('data-permission-locked'))).toBe(true)
  })

  it('受け取りボーナスと押印間隔は入力時に範囲外の理由をそれぞれ表示する', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [] })
    render(<VisitStampsV8 />)
    await openStampPart('ボーナス・倍率')
    const bonus = screen.getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' })
    fireEvent.change(bonus, { target: { value: '99' } })
    expect(screen.getByText('受け取りボーナスは0〜50個です。')).toBeTruthy()
    fireEvent.change(bonus, { target: { value: '2' } })
    expect(screen.queryByText('受け取りボーナスは0〜50個です。')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'ボーナス・倍率' })).toBeNull())
    const earn = await openStampPart('たまり方')
    fireEvent.click(within(earn).getByRole('radio', { name: '前の押印から' }))
    const hours = within(earn).getByRole('spinbutton', { name: '押印をあける時間' })
    fireEvent.change(hours, { target: { value: '30' } })
    expect(screen.getByText('押印の間隔は1〜23時間です。')).toBeTruthy()
    // 誤りがあるうちは窓を閉じず、下書きにも入れない。
    fireEvent.click(within(earn).getByRole('button', { name: '保存する' }))
    expect(screen.getByRole('dialog', { name: 'たまり方' })).toBeTruthy()
    fireEvent.change(hours, { target: { value: '5' } })
    expect(screen.queryByText('押印の間隔は1〜23時間です。')).toBeNull()
  })

  it('誤った受け取りボーナスは欄を赤くし、その欄に移動して保存を止める', async () => {
    render(<VisitStampsV8 />)
    await openStampPart('ボーナス・倍率')
    const input = screen.getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' })
    fireEvent.change(input, { target: { value: '51' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '受け取りボーナスは0〜50個です。')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input)
    expect(fx.save).not.toHaveBeenCalled()
    expect(notifyToast).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '2' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledOnce())
  })
  it('説明・受け取りボーナス・間隔を見本と保存に反映する', async () => {
    fx.save.mockImplementation(async (_id: string, body: object) => {
      fx.cards.mockResolvedValue({ success: true, data: [{ ...card, ...body }] })
      return { success: true, data: card }
    })
    render(<VisitStampsV8 />)
    const lookPart = await openStampPart('カードの見た目')
    fireEvent.change(within(lookPart).getByRole('textbox', { name: '使い方の説明' }), { target: { value: 'お店で1 個\n特典があります' } })
    // 窓の中の見本と、右の列（スマホ枠）の見本の両方が、入力と同時に変わる。
    expect(within(lookPart).getAllByText(/お店で1 個/).length).toBeGreaterThan(1)
    const look = document.querySelector<HTMLElement>('[data-template-region="preview"]')!
    expect(look.getAttribute('aria-label')).toBe('お客さまの見え方')
    expect(look.textContent).toContain('お店で1 個')
    expect(look.textContent).toContain('3 / 10')
    expect(look.textContent).toContain('有効期限')
    expect(look.querySelector('[data-line-preview-part="phone"]')).toBeTruthy()
    expect(within(look).queryByRole('button', { name: 'プレビューを隠す', hidden: true })).toBeNull()
    expect(look.hidden).toBe(false)
    fireEvent.click(within(lookPart).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'カードの見た目' })).toBeNull())
    const rows = screen.getByRole('region', { name: '来店スタンプの設定' })
    expect(rows.contains(look)).toBe(false)

    const bonus = await openStampPart('ボーナス・倍率')
    fireEvent.change(within(bonus).getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' }), { target: { value: '2' } })
    fireEvent.click(within(bonus).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(within(rows).getByText(/受け取り \+2個/)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'ボーナス・倍率' })).toBeNull())

    const earn = await openStampPart('たまり方')
    fireEvent.click(within(earn).getByRole('radio', { name: /同じ日は1回/ }))
    fireEvent.click(within(earn).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenLastCalledWith('card-1', expect.objectContaining({ settings: expect.objectContaining({ instructions: 'お店で1 個\n特典があります', receiptBonus: 2, stampInterval: { mode: 'same_day' } }) })))
    expect(fx.save).toHaveBeenCalledTimes(3)
  })

  it('窓を閉じる前に変更を破棄するか確かめ、破棄したら一覧は元のまま', async () => {
    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue(card.name), { target: { value: '変えかけの名前' } })
    fireEvent.click(within(look).getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(await screen.findByRole('button', { name: '破棄する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'カードの見た目' })).toBeNull())
    expect(within(screen.getByRole('region', { name: '来店スタンプの設定' })).getByText(/^然 来店スタンプカード・/)).toBeTruthy()
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('マスを15個・30個にしても、見本に全部のマスを出す', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ ...card, settings: { ...card.settings, slotCount: 30 } }] })
    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    expect(within(look).getAllByLabelText(/^\d+ 個目/)).toHaveLength(30)
  })

  it('画像は既存のアップロードを使い、3MBを越える画像は預けない', async () => {
    render(<VisitStampsV8 />)
    await openStampPart('カードの見た目')
    const input = screen.getByLabelText('背景画像を追加（ファイル）')
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(3 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })] } })
    expect(fx.uploadImage).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [new File(['image'], 'card.png', { type: 'image/png' })] } })
    await screen.findByAltText('背景画像')
    expect(fx.uploadImage).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ settings: expect.objectContaining({ backgroundImageUrl: 'https://example.test/images/card.png' }) })))
  })
  it('カードの名前を変えて［保存する］で版を付けて保存する', async () => {
    render(<VisitStampsV8 />)
    const name = within(await openStampPart('カードの見た目')).getByDisplayValue('然 来店スタンプカード')
    fireEvent.change(name, { target: { value: '新しいカード' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ name: '新しいカード', expectedVersion: 3, accountIds: ['acc-1'] })))
  })

  it('紙のカードの申請を承認すると、その申請を承認で送る', async () => {
    render(<VisitStampsV8 />)
    await screen.findByRole('tab', { name: /紙のカードの移行/ })
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    fireEvent.click(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' }))
    await waitFor(() => expect(fx.reviewPaper).toHaveBeenCalledWith('p1', 'approve', expect.any(String)))
  })

  it('URL の友だちで店の手入力をすると、同じ requestId のまま理由とメモを送る', async () => {
    window.history.replaceState(null, '', '/visit-stamps?friend=f1')
    render(<VisitStampsV8 />)
    await screen.findByRole('heading', { name: '店で手入力' })
    fireEvent.change(screen.getByPlaceholderText('例：紙のカードを確かめて回収済み'), { target: { value: 'レシートあり' } })
    fireEvent.click(screen.getByRole('button', { name: '1個ふやす' }))
    fireEvent.click(screen.getByRole('button', { name: '押印を足す' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledWith('card-1', expect.objectContaining({ friendId: 'f1', count: 2, reason: '紙のカードから移す：レシートあり', source: 'paper' })))
  })

  it('いまの店が「押せる店」に入っていないカードは、この店のカードとして出さず、押印も送らない', async () => {
    // 渋谷店（acc-2）はカードの押せる店に入っていない。お客さまの画面（LIFF）も準備中になるので、管理画面も未作成として扱う。
    fx.accountId = 'acc-2'
    window.history.replaceState(null, '', '/visit-stamps?friend=f1')
    render(<VisitStampsV8 />)
    await screen.findByRole('heading', { name: '店で手入力' })
    expect(screen.getByText('カードを保存すると、店で押せるようになります。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '押印を足す' })).toBeNull()
    expect(screen.queryByRole('button', { name: /QR を出す/ })).toBeNull()
    expect(fx.grant).not.toHaveBeenCalled()
  })

  it('ほかの店だけのカードしか無い店では、そのカードを自分の店のカードとして見せず、保存してもそのカードを書き換えない', async () => {
    fx.accountId = 'acc-2'
    fx.create.mockResolvedValue({ success: true, data: { ...card, id: 'card-2', name: '来店スタンプカード', accountIds: ['acc-2'] } })
    render(<VisitStampsV8 />)
    expect(await screen.findByText(/^来店スタンプカード・/)).toBeTruthy()
    expect(screen.queryByText(/^然 来店スタンプカード/)).toBeNull()
    expect(screen.getByText('そのままでも始められます。あとから変えられます')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'このカードを始める' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['acc-2'], expectedVersion: 0 })))
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('店を切り替えると、その店が入っているカードだけを出し直す（戻ると元のカード）', async () => {
    const view = render(<VisitStampsV8 />)
    expect(await screen.findByText(/^然 来店スタンプカード・/)).toBeTruthy()
    fx.accountId = 'acc-2'
    view.rerender(<VisitStampsV8 />)
    expect(await screen.findByText(/^来店スタンプカード・/)).toBeTruthy()
    expect(screen.getByText('そのままでも始められます。あとから変えられます')).toBeTruthy()
    fx.accountId = 'acc-1'
    view.rerender(<VisitStampsV8 />)
    expect(await screen.findByText(/^然 来店スタンプカード・/)).toBeTruthy()
    expect(screen.queryByText('そのままでも始められます。あとから変えられます')).toBeNull()
  })

  it('店が選ばれていない時は、どの店のカードも出さず、保存せずに店の選び直しを知らせる', async () => {
    fx.accountId = null
    render(<VisitStampsV8 />)
    expect(await screen.findByText(/^来店スタンプカード・/)).toBeTruthy()
    expect(screen.queryByText(/^然 来店スタンプカード/)).toBeNull()
    expect(screen.getByText('そのままでも始められます。あとから変えられます')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'このカードを始める' }))
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('店を選び直してから、もう一度保存してください。', { tone: 'error' }))
    expect(fx.create).not.toHaveBeenCalled()
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('押せる店に入っている店では、押印のボタンを止めない', async () => {
    window.history.replaceState(null, '', '/visit-stamps?friend=f1')
    render(<VisitStampsV8 />)
    await screen.findByRole('heading', { name: '店で手入力' })
    const button = screen.getByRole('button', { name: '押印を足す' })
    expect(button.getAttribute('aria-disabled')).not.toBe('true')
    expect(document.body.textContent).not.toContain('「押せる店」に入っていません')
  })

  it('スタンプを任された担当者（staff）は承認と手入力ができ、カードの保存・暗証番号は出さない', async () => {
    fx.role = verifiedStaffRole('staff', ['/visit-stamps'])
    render(<VisitStampsV8 />)
    await screen.findByRole('tab', { name: /紙のカードの移行/ })
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    expect(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
    expect(screen.queryByRole('button', { name: /店員の暗証番号/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /特典を足す/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    expect(await screen.findByRole('button', { name: '押印を足す' })).toBeTruthy()
  })

  it('閲覧のみには変える操作を置かない', async () => {
    fx.role = verifiedStaffRole('viewer')
    render(<VisitStampsV8 />)
    // 行は開いて読めるが、窓には［閉じる］だけを置く。
    const look = await openStampPart('カードの見た目')
    expect(within(look).getByRole('button', { name: '閉じる' })).toBeTruthy()
    expect(within(look).queryByRole('button', { name: 'キャンセル' })).toBeNull()
    expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
    expect(screen.queryByRole('button', { name: /承認/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '却下' })).toBeNull()
    expect(screen.queryByRole('button', { name: '押印を足す' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'ファイルを選択する' })).toBeNull()
    expect(screen.queryByRole('button', { name: /色を選ぶ/ })).toBeNull()
    expect((screen.getByRole('textbox', { name: '使い方の説明' }) as HTMLTextAreaElement).readOnly).toBe(true)
  })

  it('④ は店全体の記録（口の entries）。友だちを選ばなくても、誰に・何個・誰がを新しい順に出す', async () => {
    fx.friendsGet.mockImplementation(async (id: string) => ({ success: true, data: { id, displayName: id === 'f2' ? 'あや' : 'みさき' } }))
    render(<VisitStampsV8 />)
    await screen.findByRole('tab', { name: 'スタンプ履歴' })
    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    await waitFor(() => expect(fx.entries).toHaveBeenCalledWith({ accountId: 'acc-1', page: 1, pageSize: 20 }))
    expect(await screen.findByText('−10 個（特典）')).toBeTruthy()
    expect(screen.getByText('店員：田村（暗証番号）')).toBeTruthy()
    expect(await screen.findByText('あや')).toBeTruthy()
  })

  it('倍率のスイッチは止めるだけ（消さない）。重ねる順番と重ねたときの上限を別々に保存する', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ ...card, settings: { ...card.settings, multipliers: [{ name: '火曜の2倍デー', multiplier: 2, weekdays: [2] }] } }] })
    render(<VisitStampsV8 />)
    const bonus = await openStampPart('ボーナス・倍率')
    expect(within(bonus).getByText('火曜の2倍デー')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: '火曜の2倍デーを使う' }))
    expect(screen.getByText(/止めています/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重ねたときの順番' }))
    fireEvent.click(await screen.findByRole('button', { name: '倍率のあとで初回ボーナス' }))
    fireEvent.click(screen.getByRole('button', { name: '重ねたときの上限' }))
    fireEvent.click(await screen.findByRole('button', { name: '1回 8 個まで' }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalled())
    const body = fx.save.mock.calls[0][1]
    expect(body.settings.multipliers).toEqual([expect.objectContaining({ name: '火曜の2倍デー', active: false, multiplier: 2 })])
    expect(body.settings).toMatchObject({ stackingOrder: 'multipliers_then_bonus', maxStackedStamps: 8, maxPerVisit: 3 })
  })

  it('紙のカードの写真は非公開の置き場から、担当店舗の権限で読む', async () => {
    fx.paperRequests.mockResolvedValue({ success: true, data: [{ id: 'p1', friend_id: 'f1', photo_url: 'https://api.example/api/liff/visit-stamps/paper-photos/ph-9', stamps: 7, status: 'pending', created_at: '2026-01-12 11:14:00' }] })
    render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('tab', { name: /紙のカードの移行/ }))
    await waitFor(() => expect(fx.paperPhoto).toHaveBeenCalledWith('acc-1', 'ph-9'))
  })
})

it('変更していない窓の［保存する］は、送らずに閉じる', async () => {
 render(<VisitStampsV8 />)
 const look = await openStampPart('カードの見た目')
 fireEvent.click(within(look).getByRole('button', { name: '保存する' }))
 await waitFor(() => expect(screen.queryByRole('dialog', { name: 'カードの見た目' })).toBeNull())
 expect(fx.save).not.toHaveBeenCalled()
})

// 109: 承認は主（右）、却下は危険副ボタン。並びは［却下］［承認］。
it('紙のカードの移行は［却下］［承認］の並びで承認が主', async () => {
  render(<VisitStampsV8 />)
  fireEvent.click(await screen.findByRole('tab', { name: /紙のカードの移行/ }))
  const approve = await screen.findByRole('button', { name: /さんの .*個を承認/ })
  const reject = screen.getByRole('button', { name: '却下' })
  expect(reject.getAttribute('data-variant')).toBe('danger-outline')
  expect(approve.getAttribute('data-variant')).toBe('primary')
  expect(Boolean(reject.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
})

it('B24: 開いた直後もキャンセルは押せる（保存中・画像登録中だけ押せない）', async () => {
 render(<VisitStampsV8 />)
 const look = await openStampPart('カードの見た目')
 const cancel = within(look).getByRole('button',{name:'キャンセル'}) as HTMLButtonElement
 expect(cancel.disabled).toBe(false)
 expect(cancel.hasAttribute('aria-description')).toBe(false)
})

afterEach(() => { verifiedStaffRole(null) })

it('紙の申請却下に対象の友だち・アカウント・環境を出す', async () => {
  fx.paperRequests.mockResolvedValue({ success: true, data: [{ id: 'p1', friend_id: 'f1', line_account_id: 'acc-1', photo_url: '', stamps: 7, status: 'pending' }] })
  window.history.replaceState(null, '', '/visit-stamps?tab=paper')
  render(<VisitStampsV8 />)
  fireEvent.click(await screen.findByRole('button', { name: '却下' }))
  const dialog = await screen.findByRole('alertdialog', { name: '申請を却下する' })
  expect(dialog.textContent).toContain('銀座店')
  expect(dialog.textContent).toContain('みさき')
  expect(dialog.textContent).toContain('環境')
})

it('記録取消の確認中にアカウントを変えたら古い取消を送らない', async () => {
  window.history.replaceState(null, '', '/visit-stamps?tab=history')
  const view = render(<VisitStampsV8 />)
  fireEvent.click((await screen.findAllByRole('button', { name: /記録のその他操作/ }))[0])
  fireEvent.click(await screen.findByRole('menuitem', { name: 'この記録を取り消す' }))
  const dialog = await screen.findByRole('alertdialog', { name: '記録を取り消す' })
  fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '記録の誤り' } })
  fx.accountId = 'acc-2'; view.rerender(<VisitStampsV8 />)
  const old = screen.queryByRole('alertdialog', { name: '記録を取り消す' })
  if (old) fireEvent.click(within(old).getByRole('button', { name: '取り消す' }))
  expect(fx.reverse).not.toHaveBeenCalled()
})

it('受け取りボーナスの補足は全文の題名を持つ', async () => {
  window.history.replaceState(null, '', '/visit-stamps?tab=settings')
  render(<VisitStampsV8 />)
  const sub = within(await openStampPart('ボーナス・倍率')).getByText('カードを受け取った時（0〜50）')
  expect(sub.getAttribute('title')).toBe('友だちがカードを受け取った時に押す数（0〜50）')
})

it.each(['owner', 'viewer', 'staff', null])('記録の名前リンクは友だち詳細の閲覧権限に従う（%s）', async role => {
  fx.role = verifiedStaffRole(role)
  window.history.replaceState(null, '', '/visit-stamps?tab=history')
  render(<VisitStampsV8 />)
  const table = await screen.findByRole('table', { name: 'スタンプ履歴' })
  await within(table).findByText('見本 183')
  const link = within(table).queryByRole('link', { name: '見本 183' })
  if (role === 'owner') expect(link?.getAttribute('href')).toBe('/friends/detail?id=f1')
  else expect(link).toBeNull()
})

it('取得できない友だちは詳細リンクを出さない', async () => {
  fx.friendsGet.mockRejectedValue(new Error('見つかりません'))
  window.history.replaceState(null, '', '/visit-stamps?tab=history')
  render(<VisitStampsV8 />)
  const table = await screen.findByRole('table', { name: 'スタンプ履歴' })
  await waitFor(() => expect(fx.friendsGet).toHaveBeenCalledWith('f2', { includeSubmissions: false }))
  expect(within(table).getByText('友だち').closest('a')).toBeNull()
  expect(within(table).queryByRole('link', { name: '友だち' })).toBeNull()
  await act(async () => { await Promise.resolve() })
  expect(fx.friendsGet).toHaveBeenCalledTimes(1)
})

it.each([false, true])('友だちを見る権限だけがある担当者にも名前リンクを出す（閲覧のみ=%s）', async readOnly => {
  verifiedStaffRole('staff')
  rememberStaffIdentity({ ...readStaffIdentity()!, readOnly, permissionViewKeys: ['/friends'] })
  fx.role = readOnly ? 'viewer' : 'staff'
  window.history.replaceState(null, '', '/visit-stamps?tab=history')
  render(<VisitStampsV8 />)
  const table = await screen.findByRole('table', { name: 'スタンプ履歴' })
  const link = await within(table).findByRole('link', { name: '見本 183' })
  expect(link.getAttribute('href')).toBe('/friends/detail?id=f1')
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
})

it('保存中は設定入力を待たせ、保存した内容が返るまで追加入力を反映しない', async () => {
  let finishSave!: (value: unknown) => void
  let finishReload!: (value: unknown) => void
  fx.save.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve }))
  render(<VisitStampsV8 />)
  const look = await openStampPart('カードの見た目')
  const name = within(look).getByDisplayValue(card.name) as HTMLInputElement
  fireEvent.change(name, { target: { value: '見本の保存するカード' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
  expect(name.readOnly || name.disabled).toBe(true)
  const slots = screen.getByRole('button', { name: 'マスの数' }) as HTMLButtonElement
  expect(slots.disabled || slots.getAttribute('aria-disabled') === 'true').toBe(true)
  // 保存中は窓を閉じられず、ほかの行の変更と混ざらない。
  fireEvent.click(within(look).getByRole('button', { name: 'キャンセル' }))
  expect(screen.getByRole('dialog', { name: 'カードの見た目' })).toBeTruthy()
  fireEvent.change(name, { target: { value: '保存中の追加入力' } })
  expect(name.value).toBe('見本の保存するカード')
  fx.cards.mockImplementationOnce(() => new Promise(resolve => { finishReload = resolve }))
  await act(async () => { finishSave({ success: true, data: card }) })
  await waitFor(() => expect(finishReload).toBeTypeOf('function'))
  expect(name.readOnly || name.disabled).toBe(true)
  await act(async () => { finishReload({ success: true, data: [{ ...card, name: '見本の保存するカード', version: 4 }] }) })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'カードの見た目' })).toBeNull())
  expect(screen.getByText(/^見本の保存するカード・/)).toBeTruthy()
  expect(fx.save.mock.calls[0][1]).toEqual(expect.objectContaining({ name: '見本の保存するカード', settings: card.settings, expectedVersion: 3 }))
})


it('設定の保存が失敗したら入力を再開でき、書きかけは残る', async () => {
  let fail!: (error: Error) => void
  fx.save.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  render(<VisitStampsV8 />)
  const look = await openStampPart('カードの見た目')
  const name = within(look).getByDisplayValue(card.name) as HTMLInputElement
  fireEvent.change(name, { target: { value: '見本の残す下書き' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(fail).toBeTypeOf('function'))
  expect(name.readOnly || name.disabled).toBe(true)
  await act(async () => { fail(new Error('見本の保存失敗')) })
  await waitFor(() => expect(name.readOnly || name.disabled).toBe(false))
  expect(name.value).toBe('見本の残す下書き')
  fireEvent.change(name, { target: { value: '見本のやり直す下書き' } })
  expect(name.value).toBe('見本のやり直す下書き')
})
