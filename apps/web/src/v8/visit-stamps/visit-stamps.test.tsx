// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  role: 'owner' as string | null,
  cards: vi.fn(), save: vi.fn(), create: vi.fn(), paperRequests: vi.fn(), reviewPaper: vi.fn(), wallet: vi.fn(), grant: vi.fn(), reverse: vi.fn(), setPin: vi.fn(), pins: vi.fn(async () => ({ success: true, data: [] })), current: vi.fn(async () => ({ success: true, data: { cardId: 'c', cardName: 'c', tier: null, balance: 0, slots: null, hasWallet: false } })), revoke: vi.fn(),
  friendsList: vi.fn(), friendsGet: vi.fn(), staffList: vi.fn(), entries: vi.fn(), paperPhoto: vi.fn(),
  uploadImage: vi.fn(), replace: vi.fn(), transferLegacy: vi.fn(), useLegacy: vi.fn(), operation: vi.fn(), resume: vi.fn(),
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
  visitStampMilestoneApi: { wallet: fx.wallet, transferLegacy: fx.transferLegacy, useLegacy: fx.useLegacy, operation: fx.operation, resume: fx.resume },
}))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: { friends: { list: fx.friendsList, get: fx.friendsGet }, staff: { list: fx.staffList }, uploads: { image: fx.uploadImage } },
  describeSaveFailure: (e: unknown) => (e instanceof Error ? e.message : '保存できませんでした。'),
}))
import { flushListUrlState } from '@/components/shared/list-url-state'
vi.mock('./unsettled-notice', async (importOriginal) => ({ ...(await importOriginal<typeof import('./unsettled-notice')>()), reloadPage: vi.fn() }))
import VisitStampsV8 from './visit-stamps'
import { reloadPage } from './unsettled-notice'
import { forgetHeldStampOperationsInMemory, holdStampOperation, readHeldStampOperations } from './held-operation-memory'
import { forgetAllCardCreateKeys, forgetUnsettledWrites } from './unsettled-writes'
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
  sessionStorage.clear()
  forgetHeldStampOperationsInMemory()
  forgetUnsettledWrites()
  forgetAllCardCreateKeys()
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
    render(<VisitStampsV8 />)
    fireEvent.change(await screen.findByDisplayValue('然 来店スタンプカード'), { target: { value: '下書きのカード' } })
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    expect(fx.replace).toHaveBeenLastCalledWith('/visit-stamps?tab=paper&friend=f1&from=detail#card', { scroll: false })
    expect((await screen.findByRole('tab', { name: /紙のカードの移行/ })).getAttribute('aria-selected')).toBe('true')
    await screen.findByRole('button', { name: /さんの .*個を承認/ })
    const paperTable = document.querySelector('table[data-design="visit-stamp-paper"]')
    expect(paperTable?.parentElement?.getAttribute('data-column-sizing')).toBe('controls')
    expect(paperTable?.querySelector('tbody [data-cell-grow]')).not.toBeNull()
    expect(screen.queryByRole('textbox', { name: '使い方の説明' })).toBeNull()
    expect(screen.queryByRole('heading', { name: '店で手入力' })).toBeNull()
    expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
    expect(await screen.findByRole('heading', { name: '店で手入力' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
    expect(await screen.findByDisplayValue('下書きのカード')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ name: '下書きのカード' })))
  })

  it.each(['paper', 'history'])('共有URLの tab=%s で指定の内容を直接開く', async tab => {
    window.history.replaceState(null, '', `/visit-stamps?tab=${tab}`)
    render(<VisitStampsV8 />)
    const label = tab === 'paper' ? /紙のカードの移行/ : '押した・使った記録'
    expect((await screen.findByRole('tab', { name: label })).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: '使い方の説明' })).toBeNull()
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
    fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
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
    fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
    expect(screen.queryByRole('button', { name: '記録の表示件数' })).toBeNull()
    // 承認後の再読込が古いリクエストを追い越す場面を再現する。
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    fireEvent.click(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' }))
    await waitFor(() => expect(fx.entries).toHaveBeenCalledTimes(3))
    await act(async () => { finishOld({ success: true, data: { items: [], total: 88, page: 2, pageSize: 20 } }) })
    fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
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
    await screen.findByRole('tab', { name: '押した・使った記録' })
    expect(screen.getByText('閲覧のみで見ています。変える操作は管理者に頼んでください。')).toBeTruthy()
    expect((await screen.findByRole('button', { name: '押印を足す' })).hasAttribute('data-permission-locked')).toBe(true)
    expect(screen.queryByLabelText('友だちを探す')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
    await screen.findByRole('columnheader', { name: '状態・操作' })
    expect(screen.getAllByRole('button', { name: /個を承認$/ }).every((b) => b.hasAttribute('data-permission-locked'))).toBe(true)
    expect(screen.getAllByRole('button', { name: '却下' }).every((b) => b.hasAttribute('data-permission-locked'))).toBe(true)
  })

  it('受け取りボーナスと押印間隔は入力時に範囲外の理由をそれぞれ表示する', async () => {
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('然 来店スタンプカード')
    const bonus = screen.getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' })
    fireEvent.change(bonus, { target: { value: '99' } })
    expect(screen.getByText('受け取りボーナスは0〜50個です。')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '前の押印から' }))
    const hours = screen.getByRole('spinbutton', { name: '押印をあける時間' })
    fireEvent.change(hours, { target: { value: '30' } })
    expect(screen.getByText('押印の間隔は1〜23時間です。')).toBeTruthy()
    expect(screen.getByText('受け取りボーナスは0〜50個です。')).toBeTruthy()
    fireEvent.change(bonus, { target: { value: '2' } })
    expect(screen.queryByText('受け取りボーナスは0〜50個です。')).toBeNull()
    expect(screen.getByText('押印の間隔は1〜23時間です。')).toBeTruthy()
  })

  it('誤った受け取りボーナスは欄を赤くし、その欄に移動して保存を止める', async () => {
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('然 来店スタンプカード')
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
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('然 来店スタンプカード')
    fireEvent.change(screen.getByRole('textbox', { name: '使い方の説明' }), { target: { value: 'お店で1 個\n特典があります' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' }), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('radio', { name: /同じ日は1回/ }))
    expect(screen.getByLabelText('お客さまの見え方').textContent).toContain('お店で1 個')
    expect(screen.getByLabelText('お客さまの見え方').textContent).toContain('3 / 10')
    expect(screen.getByLabelText('お客さまの見え方').textContent).toContain('有効期限')
    // お客さまの見え方は右の列（スマホ枠）。左の列に ① カードの設定 → ② たまる決まり を縦に並べる。
    const look = document.querySelector<HTMLElement>('[data-template-region="preview"]')!
    expect(look.getAttribute('aria-label')).toBe('お客さまの見え方')
    expect(look.querySelector('[data-line-preview-part="phone"]')).toBeTruthy()
    const settingsCard = screen.getByLabelText('① カードの設定')
    expect(settingsCard.contains(look)).toBe(false)
    expect(settingsCard.parentElement).toBe(screen.getByLabelText('② たまる決まり').parentElement)
    expect(settingsCard.parentElement?.contains(look)).toBe(false)
    expect(within(look).queryByRole('button', { name: 'プレビューを隠す' })).toBeNull()
    expect(look.hidden).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ settings: expect.objectContaining({ instructions: 'お店で1 個\n特典があります', receiptBonus: 2, stampInterval: { mode: 'same_day' } }) })))
  })
  it('画像は既存のアップロードを使い、3MBを越える画像は預けない', async () => {
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('然 来店スタンプカード')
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
    const name = await screen.findByDisplayValue('然 来店スタンプカード')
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
    expect(await screen.findByDisplayValue('来店スタンプカード')).toBeTruthy()
    expect(screen.queryByDisplayValue('然 来店スタンプカード')).toBeNull()
    expect(screen.getByText('まだ公開していません')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ['acc-2'], expectedVersion: 0 })))
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('店を切り替えると、その店が入っているカードだけを出し直す（戻ると元のカード）', async () => {
    const view = render(<VisitStampsV8 />)
    expect(await screen.findByDisplayValue('然 来店スタンプカード')).toBeTruthy()
    fx.accountId = 'acc-2'
    view.rerender(<VisitStampsV8 />)
    expect(await screen.findByDisplayValue('来店スタンプカード')).toBeTruthy()
    expect(screen.getByText('まだ公開していません')).toBeTruthy()
    fx.accountId = 'acc-1'
    view.rerender(<VisitStampsV8 />)
    expect(await screen.findByDisplayValue('然 来店スタンプカード')).toBeTruthy()
    expect(screen.queryByText('まだ公開していません')).toBeNull()
  })

  it('店が選ばれていない時は、どの店のカードも出さず、保存の前に押せる店を選ばせる', async () => {
    fx.accountId = null
    render(<VisitStampsV8 />)
    expect(await screen.findByDisplayValue('来店スタンプカード')).toBeTruthy()
    expect(screen.queryByDisplayValue('然 来店スタンプカード')).toBeNull()
    expect(screen.getByText('まだ公開していません')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('③ 店で押すときで、押せる店を1つ以上選んでください。', { tone: 'error' }))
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
    fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
    expect(await screen.findByRole('button', { name: '押印を足す' })).toBeTruthy()
  })

  it('閲覧のみには変える操作を置かない', async () => {
    fx.role = verifiedStaffRole('viewer')
    render(<VisitStampsV8 />)
    await screen.findByDisplayValue('然 来店スタンプカード')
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
    await screen.findByRole('tab', { name: '押した・使った記録' })
    fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
    await waitFor(() => expect(fx.entries).toHaveBeenCalledWith({ accountId: 'acc-1', page: 1, pageSize: 20 }))
    expect(await screen.findByText('−10 個（特典）')).toBeTruthy()
    expect(screen.getByText('店員：田村（暗証番号）')).toBeTruthy()
    expect(await screen.findByText('あや')).toBeTruthy()
  })

  it('倍率のスイッチは止めるだけ（消さない）。重ねる順番と重ねたときの上限を別々に保存する', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ ...card, settings: { ...card.settings, multipliers: [{ name: '火曜の2倍デー', multiplier: 2, weekdays: [2] }] } }] })
    render(<VisitStampsV8 />)
    expect(await screen.findByText('火曜の2倍デー')).toBeTruthy()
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

it('変更していない設定は保存しない理由を出し、変更後に外す', async () => {
 render(<VisitStampsV8 />)
 await screen.findByDisplayValue(card.name)
 expect(screen.getByRole('button',{name:'保存する'}).getAttribute('aria-description')).toBe('変更していません')
 fireEvent.change(screen.getByDisplayValue(card.name), {target:{value:'新しいカード名'}})
 const save = screen.getByRole('button',{name:'保存する'}) as HTMLButtonElement
 expect(save.disabled).toBe(false); expect(save.hasAttribute('aria-description')).toBe(false)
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
 await screen.findByDisplayValue(card.name)
 const cancel = screen.getByRole('button',{name:'キャンセル'}) as HTMLButtonElement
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
  const sub = await screen.findByText('友だちがカードを受け取った時に押す数（0〜50）')
  expect(sub.getAttribute('title')).toBe('友だちがカードを受け取った時に押す数（0〜50）')
})

it.each(['owner', 'viewer', 'staff', null])('記録の名前リンクは友だち詳細の閲覧権限に従う（%s）', async role => {
  fx.role = verifiedStaffRole(role)
  window.history.replaceState(null, '', '/visit-stamps?tab=history')
  render(<VisitStampsV8 />)
  const table = await screen.findByRole('table', { name: '押した・使った記録' })
  await within(table).findByText('見本 183')
  const link = within(table).queryByRole('link', { name: '見本 183' })
  if (role === 'owner') expect(link?.getAttribute('href')).toBe('/friends/detail?id=f1')
  else expect(link).toBeNull()
})

it('取得できない友だちは詳細リンクを出さない', async () => {
  fx.friendsGet.mockRejectedValue(new Error('見つかりません'))
  window.history.replaceState(null, '', '/visit-stamps?tab=history')
  render(<VisitStampsV8 />)
  const table = await screen.findByRole('table', { name: '押した・使った記録' })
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
  const table = await screen.findByRole('table', { name: '押した・使った記録' })
  const link = await within(table).findByRole('link', { name: '見本 183' })
  expect(link.getAttribute('href')).toBe('/friends/detail?id=f1')
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
})

it('保存中は設定入力を待たせ、保存した内容が返るまで追加入力を反映しない', async () => {
  let finishSave!: (value: unknown) => void
  let finishReload!: (value: unknown) => void
  fx.save.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve }))
  render(<VisitStampsV8 />)
  const name = await screen.findByDisplayValue(card.name) as HTMLInputElement
  fireEvent.change(name, { target: { value: '見本の保存するカード' } })
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
  expect(name.readOnly || name.disabled).toBe(true)
  const slots = screen.getByRole('button', { name: 'マスの数' }) as HTMLButtonElement
  expect(slots.disabled || slots.getAttribute('aria-disabled') === 'true').toBe(true)
  const receipt = screen.getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' }) as HTMLInputElement
  expect(receipt.disabled || receipt.readOnly).toBe(true)
  expect((screen.getByRole('radio', { name: /来店.*1回.*1個/ }) as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '特典を足す' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '倍率を足す' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(name, { target: { value: '保存中の追加入力' } })
  expect(name.value).toBe('見本の保存するカード')
  fx.cards.mockImplementationOnce(() => new Promise(resolve => { finishReload = resolve }))
  await act(async () => { finishSave({ success: true, data: card }) })
  await waitFor(() => expect(finishReload).toBeTypeOf('function'))
  expect(name.readOnly || name.disabled).toBe(true)
  expect(receipt.disabled || receipt.readOnly).toBe(true)
  await act(async () => { finishReload({ success: true, data: [{ ...card, name: '見本の保存するカード', version: 4 }] }) })
  await waitFor(() => expect(name.readOnly || name.disabled).toBe(false))
  expect(name.value).toBe('見本の保存するカード')
  expect(fx.save.mock.calls[0][1]).toEqual(expect.objectContaining({ name: '見本の保存するカード', settings: card.settings, expectedVersion: 3 }))
})


it('設定の保存が失敗したら入力を再開でき、書きかけは残る', async () => {
  let fail!: (error: Error) => void
  fx.save.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  render(<VisitStampsV8 />)
  const name = await screen.findByDisplayValue(card.name) as HTMLInputElement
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

describe('旧ルールの返却分の入口', () => {
  const refund = (extra: Record<string, unknown> = {}) => ({ cardId: 'legacy-card-1', available: 10, transferable: 10, expiresAt: '2027-01-31T15:00:00.000Z', rewards: [{ id: 'old-r1', name: '旧デザート', stamps: 10 }], ...extra })
  const withRefund = (legacyRefund: unknown) => fx.entries.mockResolvedValue({ success: true, data: { items: [
    { id: 'e1', cardId: 'legacy-card-1', friendId: 'f1', accountId: 'acc-1', kind: 'redeem', delta: -10, actorId: 's1', reason: '旧デザート', createdAt: '2026-01-13T09:10:00.000Z', originalId: null },
    { id: 'r1', cardId: 'legacy-card-1', friendId: 'f1', accountId: 'acc-1', kind: 'reverse', delta: 10, actorId: 's1', reason: '取り消し', createdAt: '2026-01-14T09:10:00.000Z', originalId: 'e1', ...(legacyRefund ? { legacyRefund } : {}) },
  ], total: 2, page: 1, pageSize: 5 } })
  const openMenu = async (friendId?: string) => {
    window.history.replaceState(null, '', friendId ? `/visit-stamps?tab=history&friend=${friendId}` : '/visit-stamps?tab=history')
    render(<VisitStampsV8 />)
    await screen.findByRole('table', { name: '押した・使った記録' })
    fireEvent.click(screen.getAllByRole('button', { name: /記録のその他操作/ })[0])
  }
  const openDialog = async (friendId?: string) => {
    await openMenu(friendId)
    fireEvent.click(await screen.findByRole('menuitem', { name: '返った分の扱いを決める' }))
    return screen.findByRole('dialog', { name: '旧ルールの返却分' })
  }

  it('来店スタンプを任されていない店員には、入口を灰色＋理由で残す', async () => {
    fx.role = verifiedStaffRole('staff')
    withRefund(refund())
    await openMenu()
    const item = await screen.findByRole('menuitem', { name: /返った分の扱いを決める/ })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(item)
    expect(screen.queryByRole('dialog', { name: '旧ルールの返却分' })).toBeNull()
  })

  it('元の使用の行が別のページにある返却の行でも、入口を出して返却の行の id で開く', async () => {
    fx.entries.mockResolvedValue({ success: true, data: { items: [
      { id: 'r1', cardId: 'legacy-card-1', friendId: 'f1', accountId: 'acc-1', kind: 'reverse', delta: 10, actorId: 's1', reason: '旧特典の使用取消', createdAt: '2026-01-14T09:10:00.000Z', originalId: 'e1', legacyRefund: refund({ transferable: 4 }) },
    ], total: 6, page: 2, pageSize: 5 } })
    fx.transferLegacy.mockResolvedValue({ success: true, data: {} })
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '取り消した分を移す' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await waitFor(() => expect(fx.transferLegacy).toHaveBeenCalledWith('legacy-card-1', { accountId: 'acc-1', friendId: 'f1', refundEntryId: 'r1', count: 4, reason: '取り消した分を移す' }))
  })

  it('期限切れの印の返却は入口を出し、開くと移す・使うとも灰色＋理由（返った個数で書く）', async () => {
    // 端末の時計に頼らず、サーバーの期限切れの印で両方を灰色にする（期限の日付は先にしておく）。
    withRefund(refund({ available: 0, transferable: 0, expiresAt: '2999-01-01T00:00:00.000Z', expired: true }))
    const dialog = await openDialog()
    expect((within(dialog).getByRole('radio', { name: /今のカードへ移す/ }) as HTMLInputElement).disabled).toBe(true)
    expect((within(dialog).getByRole('radio', { name: /旧特典として使う/ }) as HTMLInputElement).disabled).toBe(true)
    expect(within(dialog).getByText('期限が切れているため移せません。')).toBeTruthy()
    expect(within(dialog).getByText('期限が切れているため使えません。')).toBeTruthy()
    expect(within(dialog).getByText(/返った10個の扱いを選びます/)).toBeTruthy()
  })

  it('印の無い行には入口を出さない', async () => {
    withRefund(null)
    await openMenu()
    await screen.findByRole('menuitem', { name: 'この記録を取り消す' }).catch(() => null)
    expect(screen.queryByRole('menuitem', { name: '返った分の扱いを決める' })).toBeNull()
  })

  it('移す：旧カードの版の id と返却の行の id・移せる上限で送り、記録を読む', async () => {
    withRefund(refund({ transferable: 4 }))
    fx.transferLegacy.mockResolvedValue({ success: true, data: {} })
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '取り消した分を移す' } })
    const before = fx.entries.mock.calls.length
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await waitFor(() => expect(fx.transferLegacy).toHaveBeenCalledOnce())
    expect(fx.transferLegacy).toHaveBeenCalledWith('legacy-card-1', { accountId: 'acc-1', friendId: 'f1', refundEntryId: 'r1', count: 4, reason: '取り消した分を移す' })
    await waitFor(() => expect(fx.entries.mock.calls.length).toBeGreaterThan(before))
  })

  it('移せる分が0・使える旧特典が無い時は、どちらも理由を出して選べない', async () => {
    withRefund(refund({ transferable: 0, rewards: [] }))
    const dialog = await openDialog()
    expect((within(dialog).getByRole('radio', { name: /今のカードへ移す/ }) as HTMLInputElement).disabled).toBe(true)
    expect((within(dialog).getByRole('radio', { name: /旧特典として使う/ }) as HTMLInputElement).disabled).toBe(true)
    expect(within(dialog).getByText('今のカードへ移せる分が残っていません。')).toBeTruthy()
    expect(within(dialog).getByText('返った分で使える旧特典がありません。')).toBeTruthy()
  })

  it('来店スタンプを任された店員は移すを選べず、使うは旧カードの版の id で送る', async () => {
    fx.role = verifiedStaffRole('staff', ['/visit-stamps'])
    withRefund(refund())
    fx.useLegacy.mockResolvedValue({ success: true, data: { id: 'u1', status: 'used', staffId: 's1', staffName: '田村', wallet: {} } })
    const dialog = await openDialog()
    const transfer = within(dialog).getByRole('radio', { name: /今のカードへ移す/ }) as HTMLInputElement
    fireEvent.click(transfer)
    expect(transfer.checked).toBe(false)
    fireEvent.click(within(dialog).getByRole('radio', { name: /旧特典として使う/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '使う旧特典' }))
    fireEvent.click(within(await screen.findByRole('option', { name: /旧デザート/ })).getByRole('button'))
    fireEvent.change(dialog.querySelector('#vs-legacy-pin') as HTMLInputElement, { target: { value: '1234' } })
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '旧特典を使う' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await waitFor(() => expect(fx.useLegacy).toHaveBeenCalledOnce())
    expect(fx.useLegacy.mock.calls[0][0]).toBe('legacy-card-1')
    expect(fx.useLegacy.mock.calls[0][1]).toMatchObject({ accountId: 'acc-1', friendId: 'f1', rewardId: 'old-r1', reason: '旧特典を使う', pin: '1234' })
    expect(fx.transferLegacy).not.toHaveBeenCalled()
  })

  it.each(['連打', '再読み込み'] as const)('受け付け中の帯は%sでも安全に扱う（連打は送信1回・再読み込みでも帯が残る）', async (mode) => {
    withRefund(refund({ transferable: 4 }))
    fx.transferLegacy.mockRejectedValue(Object.assign(new Error('処理中'), { code: 'operation_pending', data: { operationId: 'op-resume' } }))
    fx.operation.mockResolvedValue({ success: true, data: { id: 'op-resume', status: 'pending', total: 4, applied: 1 } })
    fx.resume.mockImplementation(() => new Promise(() => {}))
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '返却分を移す' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    const button = await screen.findByRole('button', { name: '続ける' })
    if (mode === '連打') {
      act(() => { button.click(); button.click() })
      expect(fx.resume).toHaveBeenCalledTimes(1)
      return
    }
    cleanup()
    forgetHeldStampOperationsInMemory()
    render(<VisitStampsV8 />)
    await screen.findByRole('table', { name: '押した・使った記録' })
    expect(await screen.findByRole('button', { name: '続ける' })).toBeTruthy()
    expect(screen.getByText(/見本 183さんの旧特典の移動（1 \/ 4）/)).toBeTruthy()
  })

  it('別の端末・保存の無い画面でも、サーバーの記録で受け付け中の移動を帯に出し、旧カードの組で続ける', async () => {
    withRefund(refund({ available: 0, transferable: 0, pendingOperationId: 'op-srv' }))
    fx.operation.mockResolvedValue({ success: true, data: { id: 'op-srv', status: 'pending', total: 3, applied: 1 } })
    fx.resume.mockResolvedValue({ success: true, data: { id: 'op-srv', status: 'completed', total: 3, applied: 3 } })
    window.history.replaceState(null, '', '/visit-stamps?tab=history&friend=f1')
    render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '続ける' }))
    await waitFor(() => expect(fx.resume).toHaveBeenCalledTimes(1))
    expect(fx.resume.mock.calls[0]).toEqual(['legacy-card-1', 'acc-1', 'f1', 'op-srv'])
    expect(fx.operation.mock.calls.every((call) => call[0] === 'legacy-card-1')).toBe(true)
  })

  it('状態を読めない時も、帯と［続ける］を残す（数は出さない）', async () => {
    withRefund(refund({ transferable: 4 }))
    fx.transferLegacy.mockRejectedValue(Object.assign(new Error('処理中'), { code: 'operation_pending', data: { operationId: 'op-x' } }))
    fx.operation.mockRejectedValue(new Error('通信できません'))
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '返却分を移す' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    expect(await screen.findByText('処理中：見本 183さんの旧特典の移動。［続ける］で進めます')).toBeTruthy()
    expect(screen.getByRole('button', { name: '続ける' })).toBeTruthy()
  })

  it('本人を選んでいても、旧カードの操作は今のカードの ID を混ぜず旧カードの組で続ける', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [{ ...card, rewardRule: 'milestone' }] })
    withRefund(refund({ transferable: 4 }))
    fx.transferLegacy.mockRejectedValue(Object.assign(new Error('処理中'), { code: 'operation_pending', data: { operationId: 'op-same-friend' } }))
    fx.operation.mockResolvedValue({ success: true, data: { id: 'op-same-friend', status: 'pending', total: 4, applied: 1 } })
    fx.resume.mockResolvedValue({ success: true, data: { id: 'op-same-friend', status: 'completed', total: 4, applied: 4 } })
    const dialog = await openDialog('f1')
    await screen.findByRole('region', { name: '今のカード' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '取り消した分を移す' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    fireEvent.click(await screen.findByRole('button', { name: '続ける' }))
    await waitFor(() => expect(fx.resume).toHaveBeenCalled())
    expect(fx.resume.mock.calls[0]).toEqual(['legacy-card-1', 'acc-1', 'f1', 'op-same-friend'])
  })

  it('移すが受け付け中で返ったら、選んでいる人に関係なく「誰の・何の処理か」の帯を出し、同じ店・お客さま・旧カードの組で続ける', async () => {
    withRefund(refund({ transferable: 4 }))
    fx.transferLegacy.mockRejectedValue(Object.assign(new Error('処理中'), { code: 'operation_pending', data: { operationId: 'op-9' } }))
    fx.operation.mockResolvedValue({ success: true, data: { id: 'op-9', status: 'pending', total: 4, applied: 1 } })
    fx.resume.mockResolvedValue({ success: true, data: { id: 'op-9', status: 'completed', total: 4, applied: 4 } })
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '取り消した分を移す' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    expect(await screen.findByText(/旧特典の移動（1 \/ 4）/)).toBeTruthy()
    expect(fx.operation).toHaveBeenCalledWith('legacy-card-1', 'acc-1', 'f1', 'op-9')
    const before = fx.entries.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '続ける' }))
    await waitFor(() => expect(fx.resume).toHaveBeenCalledWith('legacy-card-1', 'acc-1', 'f1', 'op-9'))
    await waitFor(() => expect(screen.queryByText(/旧特典の移動（/)).toBeNull())
    await waitFor(() => expect(fx.entries.mock.calls.length).toBeGreaterThan(before))
    for (const call of [...fx.operation.mock.calls, ...fx.resume.mock.calls]) expect(call.slice(0, 3)).toEqual(['legacy-card-1', 'acc-1', 'f1'])
  })

  describe('店を替えた後に届いた返事は、今の店の画面に出さない（控えは送った店の分として書く・消す）', () => {
    type Outcome = '受け付け中' | '完了' | '失敗' | '時間切れ'
    type Route = 'A→Bの後' | 'A→B→Aの後' | 'Bも処理中'
    const outcomes: Outcome[] = ['受け付け中', '完了', '失敗', '時間切れ']
    const routes: Route[] = ['A→Bの後', 'A→B→Aの後', 'Bも処理中']
    const heldIds = (account: string) => readHeldStampOperations(account).map((h) => h.key.operationId)
    const switchTo = (view: ReturnType<typeof render>, account: string) => { fx.accountId = account; view.rerender(<VisitStampsV8 />) }
    const heldB = { key: { operationId: 'op-b', cardId: 'legacy-card-1', accountId: 'acc-2', friendId: 'f2' }, friendName: '佐藤', what: '旧特典の移動' }

    it.each(outcomes.flatMap((o) => routes.map((r) => [o, r] as const)))('A の返事が「%s」で %s に届く', async (outcome, route) => {
      withRefund(refund({ transferable: 4 }))
      if (route === 'Bも処理中') holdStampOperation(heldB)
      fx.operation.mockImplementation(async (_c: string, _a: string, _f: string, id: string) => ({ success: true, data: { id, status: 'pending', total: 4, applied: 1 } }))
      let settle: { resolve: (v: unknown) => void; reject: (e: unknown) => void } = { resolve: () => {}, reject: () => {} }
      fx.transferLegacy.mockImplementation(() => new Promise((resolve, reject) => { settle = { resolve, reject } }))
      window.history.replaceState(null, '', '/visit-stamps?tab=history')
      const view = render(<VisitStampsV8 />)
      await screen.findByRole('table', { name: '押した・使った記録' })
      fireEvent.click(screen.getAllByRole('button', { name: /記録のその他操作/ })[0])
      fireEvent.click(await screen.findByRole('menuitem', { name: '返った分の扱いを決める' }))
      const dialog = await screen.findByRole('dialog', { name: '旧ルールの返却分' })
      fireEvent.click(within(dialog).getByRole('radio', { name: /今のカードへ移す/ }))
      fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '返却分を移す' } })
      fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
      await waitFor(() => expect(fx.transferLegacy).toHaveBeenCalledTimes(1))
      switchTo(view, 'acc-2')
      await screen.findByRole('table', { name: '押した・使った記録' })
      if (route === 'A→B→Aの後') { switchTo(view, 'acc-1'); await screen.findByRole('table', { name: '押した・使った記録' }) }
      if (route === 'Bも処理中') expect(await screen.findByText(/佐藤さんの旧特典の移動（/)).toBeTruthy()
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '旧ルールの返却分' })).toBeNull())
      const entriesBefore = fx.entries.mock.calls.length
      vi.mocked(notifyToast).mockClear()
      await act(async () => {
        if (outcome === '受け付け中') settle.reject(Object.assign(new Error('処理中'), { code: 'operation_pending', data: { operationId: 'op-a' } }))
        else if (outcome === '完了') settle.resolve({ success: true, data: { id: 'op-a', status: 'completed', total: 4, applied: 4 } })
        else if (outcome === '失敗') settle.reject(new Error('移せませんでした（見本の誤り）'))
        else settle.reject(Object.assign(new Error('時間切れ（見本）'), { name: 'TimeoutError' }))
      })
      // 控え：A は送った店の分として書く（受け付け中だけ残る）。B の控えには触らない。
      expect(heldIds('acc-1')).toEqual(outcome === '受け付け中' ? ['op-a'] : [])
      expect(heldIds('acc-2')).toEqual(route === 'Bも処理中' ? ['op-b'] : [])
      // 画面：古い返事の知らせ・窓・誤り・記録の読み込みは出さない。
      expect(notifyToast).not.toHaveBeenCalled()
      expect(screen.queryByRole('dialog', { name: '旧ルールの返却分' })).toBeNull()
      expect(screen.queryByText(/見本の誤り|時間切れ/)).toBeNull()
      expect(fx.entries.mock.calls.length).toBe(entriesBefore)
      const bandA = screen.queryByText(/見本 183さんの旧特典の移動（/)
      if (route === 'A→B→Aの後' && outcome === '受け付け中') expect(await screen.findByText(/見本 183さんの旧特典の移動（/)).toBeTruthy()
      else expect(bandA).toBeNull()
      if (route === 'Bも処理中') expect(screen.getByText(/佐藤さんの旧特典の移動（/)).toBeTruthy()
      // 誤りの文は窓どうしで共有する。後から開いた A の窓（暗証番号）にも古い返事の誤りを持ち込まない。
      if (route === 'A→B→Aの後') {
        fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
        fireEvent.click(await screen.findByRole('button', { name: '設定する' }))
        const pinDialog = await screen.findByRole('dialog', { name: '店員の暗証番号' })
        expect(within(pinDialog).queryByText(/見本の誤り|時間切れ/)).toBeNull()
      }
    })

    it('同じ店で［続ける］が完了したら、帯の控えを消し、タブを替えて戻っても帯を作らない', async () => {
      withRefund(refund({ transferable: 4 }))
      holdStampOperation({ key: { operationId: 'op-a', cardId: 'legacy-card-1', accountId: 'acc-1', friendId: 'f1' }, friendName: '見本 183', what: '旧特典の移動' })
      fx.operation.mockResolvedValue({ success: true, data: { id: 'op-a', status: 'pending', total: 4, applied: 1 } })
      fx.resume.mockResolvedValue({ success: true, data: { id: 'op-a', status: 'completed', total: 4, applied: 4 } })
      window.history.replaceState(null, '', '/visit-stamps?tab=history')
      render(<VisitStampsV8 />)
      fireEvent.click(await screen.findByRole('button', { name: '続ける' }))
      await waitFor(() => expect(screen.queryByText(/見本 183さんの旧特典の移動（/)).toBeNull())
      expect(heldIds('acc-1')).toEqual([])
      // 消えた控えから帯を作り直さない（終わった操作の状態を読みに行かない）。
      fx.operation.mockImplementation(() => new Promise(() => {}))
      const reads = fx.operation.mock.calls.length
      fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
      await screen.findByDisplayValue('然 来店スタンプカード')
      fireEvent.click(screen.getByRole('tab', { name: '押した・使った記録' }))
      await screen.findByRole('table', { name: '押した・使った記録' })
      await act(async () => {})
      expect(screen.queryByText(/見本 183さんの旧特典の移動/)).toBeNull()
      expect(fx.operation.mock.calls.length).toBe(reads)
    })

    it('A の遅い［続ける］の完了は、B へ替えた後に届いても A の控えだけを消し、B の帯は残す', async () => {
      withRefund(refund({ transferable: 4 }))
      holdStampOperation({ key: { operationId: 'op-a', cardId: 'legacy-card-1', accountId: 'acc-1', friendId: 'f1' }, friendName: '見本 183', what: '旧特典の移動' })
      holdStampOperation(heldB)
      fx.operation.mockImplementation(async (_c: string, _a: string, _f: string, id: string) => ({ success: true, data: { id, status: 'pending', total: 4, applied: 1 } }))
      let done: (v: unknown) => void = () => {}
      fx.resume.mockImplementation(() => new Promise((resolve) => { done = resolve }))
      window.history.replaceState(null, '', '/visit-stamps?tab=history')
      const view = render(<VisitStampsV8 />)
      fireEvent.click(await screen.findByRole('button', { name: '続ける' }))
      await waitFor(() => expect(fx.resume).toHaveBeenCalledWith('legacy-card-1', 'acc-1', 'f1', 'op-a'))
      switchTo(view, 'acc-2')
      expect(await screen.findByText(/佐藤さんの旧特典の移動（/)).toBeTruthy()
      const entriesBefore = fx.entries.mock.calls.length
      await act(async () => { done({ success: true, data: { id: 'op-a', status: 'completed', total: 4, applied: 4 } }) })
      expect(heldIds('acc-1')).toEqual([])
      expect(heldIds('acc-2')).toEqual(['op-b'])
      expect(screen.getByText(/佐藤さんの旧特典の移動（/)).toBeTruthy()
      expect(screen.queryByText(/見本 183さんの旧特典の移動（/)).toBeNull()
      expect(fx.entries.mock.calls.length).toBe(entriesBefore)
    })
  })
})

describe('店を替えた後に届いたほかの操作の返事も、今の店の画面に出さない', () => {
  type Op = '紙の承認' | '紙の却下' | '手入力' | '記録の取り消し' | '暗証番号の保存' | '設定の保存' | '背景画像'
  const ops: Op[] = ['紙の承認', '紙の却下', '手入力', '記録の取り消し', '暗証番号の保存', '設定の保存', '背景画像']
  const later = () => {
    let settle: { resolve: (v: unknown) => void; reject: (e: unknown) => void } = { resolve: () => {}, reject: () => {} }
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject } })
    return { promise, settle: () => settle }
  }
  const tabOf: Record<Op, string> = { 紙の承認: 'paper', 紙の却下: 'paper', 手入力: 'history', 記録の取り消し: 'history', 暗証番号の保存: 'settings', 設定の保存: 'settings', 背景画像: 'settings' }
  const sent: Record<Op, () => unknown[]> = {
    紙の承認: () => fx.reviewPaper.mock.calls, 紙の却下: () => fx.reviewPaper.mock.calls, 手入力: () => fx.grant.mock.calls, 記録の取り消し: () => fx.reverse.mock.calls,
    暗証番号の保存: () => fx.setPin.mock.calls, 設定の保存: () => fx.save.mock.calls, 背景画像: () => fx.uploadImage.mock.calls,
  }
  const send = async (op: Op) => {
    if (op === '紙の承認') fireEvent.click(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' }))
    else if (op === '紙の却下') {
      fireEvent.click(await screen.findByRole('button', { name: '却下' }))
      const dialog = await screen.findByRole('alertdialog', { name: '申請を却下する' })
      fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '写真が読めない' } })
      fireEvent.click(within(dialog).getByRole('button', { name: '却下する' }))
    } else if (op === '手入力') {
      await screen.findByRole('heading', { name: '店で手入力' })
      fireEvent.change(screen.getByPlaceholderText('例：紙のカードを確かめて回収済み'), { target: { value: 'レシートあり' } })
      fireEvent.click(screen.getByRole('button', { name: '押印を足す' }))
    } else if (op === '記録の取り消し') {
      fireEvent.click((await screen.findAllByRole('button', { name: /記録のその他操作/ }))[0])
      fireEvent.click(await screen.findByRole('menuitem', { name: 'この記録を取り消す' }))
      const dialog = await screen.findByRole('alertdialog', { name: '記録を取り消す' })
      fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '記録の誤り' } })
      fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }))
    } else if (op === '暗証番号の保存') {
      fireEvent.click(await screen.findByRole('button', { name: '設定する' }))
      const dialog = await screen.findByRole('dialog', { name: '店員の暗証番号' })
      fireEvent.change(within(dialog).getByLabelText('暗証番号（4桁）'), { target: { value: '1234' } })
      fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
    } else if (op === '設定の保存') {
      fireEvent.change(await screen.findByDisplayValue('然 来店スタンプカード'), { target: { value: '新しいカード' } })
      fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    } else {
      await screen.findByDisplayValue('然 来店スタンプカード')
      fireEvent.change(screen.getByLabelText('背景画像を追加（ファイル）'), { target: { files: [new File(['image'], 'card.png', { type: 'image/png' })] } })
    }
    await waitFor(() => expect(sent[op]()).toHaveLength(1))
  }
  const loads = () => [fx.paperRequests.mock.calls.length, fx.entries.mock.calls.length, fx.cards.mock.calls.length, fx.pins.mock.calls.length]

  it.each(ops.flatMap((op) => (['成功', '失敗'] as const).flatMap((outcome) => (['A→Bの後', 'A→B→Aの後'] as const).map((route) => [op, outcome, route] as const))))(
    '%s の返事が「%s」で %s に届く', async (op, outcome, route) => {
      fx.cards.mockResolvedValue({ success: true, data: [{ ...card, accountIds: ['acc-1', 'acc-2'] }] })
      const reply = later()
      for (const mock of [fx.reviewPaper, fx.grant, fx.reverse, fx.setPin, fx.save, fx.uploadImage]) mock.mockImplementation(() => reply.promise)
      window.history.replaceState(null, '', `/visit-stamps?tab=${tabOf[op]}&friend=f1`)
      const view = render(<VisitStampsV8 />)
      await send(op)
      fx.accountId = 'acc-2'; view.rerender(<VisitStampsV8 />)
      if (route === 'A→B→Aの後') { await act(async () => {}); fx.accountId = 'acc-1'; view.rerender(<VisitStampsV8 />) }
      await act(async () => {})
      const before = loads()
      vi.mocked(notifyToast).mockClear()
      await act(async () => {
        if (outcome === '成功') reply.settle().resolve(op === '背景画像' ? { success: true, data: { url: 'https://example.test/images/late.png' } } : { success: true, data: card })
        else reply.settle().reject(new Error('見本の誤り（遅い返事）'))
      })
      await act(async () => {})
      expect(notifyToast).not.toHaveBeenCalled()
      expect(screen.queryByText(/見本の誤り/)).toBeNull()
      expect(loads()).toEqual(before)
      expect(screen.queryByAltText('背景画像')).toBeNull()
      // 誤りの文は窓どうしで共有する。後から開いた窓（暗証番号）にも古い返事の誤りを持ち込まない。
      if (outcome === '失敗' && op !== '暗証番号の保存') {
        if (tabOf[op] !== 'settings') fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
        fireEvent.click(await screen.findByRole('button', { name: '設定する' }))
        const pinDialog = await screen.findByRole('dialog', { name: '店員の暗証番号' })
        expect(within(pinDialog).queryByText(/見本の誤り/)).toBeNull()
      }
    })
})

describe('店を替えた後に届いた読み込みの返事は、今の店の画面に書かない（画面は店ごとに新しく作る）', () => {
  const routes = ['A→Bの後', 'A→B→Aの後'] as const
  const deferred = () => {
    let settle: { resolve: (v: unknown) => void; reject: (e: unknown) => void } = { resolve: () => {}, reject: () => {} }
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject } })
    return { promise, resolve: (v: unknown) => settle.resolve(v), reject: (e: unknown) => settle.reject(e) }
  }
  const entriesOf = (accountId: string, why: string) => ({ success: true, data: { items: [
    { id: `e-${accountId}`, cardId: 'card-1', friendId: 'f1', accountId, kind: 'visit', delta: 1, actorId: null, reason: why, createdAt: '2026-01-12T03:05:00.000Z', originalId: null },
  ], total: 1, page: 1, pageSize: 20 } })
  const switchTo = async (view: ReturnType<typeof render>, account: string) => { fx.accountId = account; view.rerender(<VisitStampsV8 />); await act(async () => {}) }
  const go = async (view: ReturnType<typeof render>, route: typeof routes[number]) => {
    await switchTo(view, 'acc-2')
    if (route === 'A→B→Aの後') await switchTo(view, 'acc-1')
  }
  beforeEach(() => {
    fx.cards.mockResolvedValue({ success: true, data: [{ ...card, accountIds: ['acc-1', 'acc-2'] }] })
    fx.entries.mockImplementation(async ({ accountId }: { accountId: string }) => entriesOf(accountId, accountId === 'acc-1' ? 'A店の記録' : 'B店の記録'))
  })

  it.each(routes)('紙の承認の後の一覧の読み込みが %s に届いても、一覧と記録を前の店で書き換えない', async (route) => {
    const late = deferred()
    let aReads = 0
    fx.paperRequests.mockImplementation((accountId: string) => {
      if (accountId === 'acc-1' && ++aReads === 2) return late.promise
      return Promise.resolve({ success: true, data: [{ id: accountId === 'acc-1' ? 'p1' : 'p2', friend_id: 'f1', photo_url: '', stamps: accountId === 'acc-1' ? 7 : 3, status: 'pending', created_at: '2026-01-12 11:14:00' }] })
    })
    window.history.replaceState(null, '', '/visit-stamps?tab=paper')
    const view = render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '見本 183さんの 7個を承認' }))
    await waitFor(() => expect(aReads).toBe(2))
    await go(view, route)
    const here = route === 'A→Bの後' ? '3個を承認' : '7個を承認'
    expect(await screen.findByRole('button', { name: new RegExp(here) })).toBeTruthy()
    const entriesBefore = fx.entries.mock.calls.length
    vi.mocked(notifyToast).mockClear()
    await act(async () => { late.resolve({ success: true, data: [] }) })
    await act(async () => {})
    // 前の店の画面の続き（一覧の後の記録の読み込み）は走らず、今の店の一覧はそのまま。
    expect(fx.entries.mock.calls.length).toBe(entriesBefore)
    expect(screen.getByRole('button', { name: new RegExp(here) })).toBeTruthy()
    expect(notifyToast).not.toHaveBeenCalled()
  })

  it.each(routes)('設定の保存の後のカードの読み込みが %s に届いても、今の店の入力を書き換えない', async (route) => {
    const late = deferred()
    let reads = 0
    fx.cards.mockImplementation(() => (++reads === 2 ? late.promise : Promise.resolve({ success: true, data: [{ ...card, accountIds: ['acc-1', 'acc-2'] }] })))
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    const view = render(<VisitStampsV8 />)
    fireEvent.change(await screen.findByDisplayValue('然 来店スタンプカード'), { target: { value: 'A店で保存' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(reads).toBe(2))
    await go(view, route)
    // 今の店の画面のカードの読み込みが終わってから入力する（A→B は3回目、A→B→A は4回目）。
    await waitFor(() => expect(reads).toBe(route === 'A→Bの後' ? 3 : 4))
    await act(async () => {})
    fireEvent.change(await screen.findByDisplayValue('然 来店スタンプカード'), { target: { value: '今の店で入力中' } })
    vi.mocked(notifyToast).mockClear()
    await act(async () => { late.resolve({ success: true, data: [{ ...card, name: '前の店の返事', accountIds: ['acc-1', 'acc-2'] }] }) })
    await act(async () => {})
    expect(screen.getByDisplayValue('今の店で入力中')).toBeTruthy()
    expect(screen.queryByDisplayValue('前の店の返事')).toBeNull()
    expect(notifyToast).not.toHaveBeenCalled()
  })

  it.each(routes)('前の店のカード・申請・記録の読み込みの失敗が %s に届いても、誤りを出さない', async (route) => {
    const cardsA = deferred(), paperA = deferred(), logA = deferred()
    // 今の店の画面の読み込みは、前の店の失敗が届くまで待たせる（読み込み中は誤りの表示が出る形）。
    const hereLoads = deferred()
    let cardsReads = 0, paperReads = 0, logReads = 0
    fx.cards.mockImplementation(() => (++cardsReads === 1 ? cardsA.promise : hereLoads.promise.then(() => ({ success: true, data: [{ ...card, accountIds: ['acc-1', 'acc-2'] }] }))))
    fx.paperRequests.mockImplementation(() => (++paperReads === 1 ? paperA.promise : hereLoads.promise.then(() => ({ success: true, data: [] }))))
    fx.entries.mockImplementation(({ accountId }: { accountId: string }) => (++logReads === 1 ? logA.promise : hereLoads.promise.then(() => entriesOf(accountId, accountId === 'acc-1' ? 'A店の記録' : 'B店の記録'))))
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    const view = render(<VisitStampsV8 />)
    await waitFor(() => { expect(cardsReads).toBe(1); expect(paperReads).toBe(1); expect(logReads).toBe(1) })
    await go(view, route)
    await act(async () => {
      const failure = new Error('見本の誤り（前の店の読み込み）')
      cardsA.reject(failure); paperA.reject(failure); logA.reject(failure)
    })
    await act(async () => {})
    expect(screen.queryByText(/見本の誤り/)).toBeNull()
    await act(async () => { hereLoads.resolve(undefined) })
    const here = route === 'A→Bの後' ? 'B店の記録' : 'A店の記録'
    expect(await screen.findByText(here)).toBeTruthy()
    expect(screen.queryByText(/見本の誤り/)).toBeNull()
    expect(screen.getByRole('table', { name: '押した・使った記録' })).toBeTruthy()
  })
})

describe('結果が分かっていない書き込みは、店を替えて戻っても同じ鍵のまま（二重に送らない）', () => {
  const deferred = () => {
    let settle: { resolve: (v: unknown) => void; reject: (e: unknown) => void } = { resolve: () => {}, reject: () => {} }
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject } })
    return { promise, resolve: (v: unknown) => settle.resolve(v), reject: (e: unknown) => settle.reject(e) }
  }
  const switchTo = async (view: ReturnType<typeof render>, account: string) => { fx.accountId = account; view.rerender(<VisitStampsV8 />); await act(async () => {}) }
  const networkFailure = () => Object.assign(new Error('通信できませんでした（見本）'), { name: 'TypeError' })
  const stampButton = () => screen.getByRole('button', { name: '押印を足す' }) as HTMLButtonElement
  beforeEach(() => {
    fx.cards.mockResolvedValue({ success: true, data: [{ ...card, accountIds: ['acc-1', 'acc-2'] }] })
  })
  const sendStamp = async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=history&friend=f1')
    const view = render(<VisitStampsV8 />)
    await screen.findByRole('heading', { name: '店で手入力' })
    fireEvent.change(screen.getByPlaceholderText('例：紙のカードを確かめて回収済み'), { target: { value: 'レシートあり' } })
    fireEvent.click(screen.getByRole('button', { name: '1個ふやす' }))
    fireEvent.click(stampButton())
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(1))
    return view
  }

  it.each(['戻る前', '戻った後', '来ない'] as const)('手入力の返事が A→B→A の「%s」に届く', async (timing) => {
    const reply = deferred()
    fx.grant.mockImplementationOnce(() => reply.promise)
    const view = await sendStamp()
    await switchTo(view, 'acc-2')
    if (timing === '戻る前') await act(async () => { reply.resolve({ success: true, data: {} }) })
    await switchTo(view, 'acc-1')
    await screen.findByRole('heading', { name: '店で手入力' })
    if (timing === '戻る前') {
      expect(screen.queryByText(/前の押印/)).toBeNull()
      return
    }
    // 戻った A の画面は控えを読み、結果が分かるまで新しい押印を送らない。
    expect(await screen.findByText(/前の押印（見本 183さん・2 個）の結果を確かめています/)).toBeTruthy()
    expect(stampButton().disabled).toBe(true)
    fireEvent.click(stampButton())
    await act(async () => {})
    expect(fx.grant).toHaveBeenCalledTimes(1)
    if (timing === '来ない') return
    await act(async () => { reply.resolve({ success: true, data: {} }) })
    await waitFor(() => expect(screen.queryByText(/前の押印/)).toBeNull())
    expect(fx.grant).toHaveBeenCalledTimes(1)
  })

  it('通信が切れて結果が分からない押印は、戻った A で［確かめる］を押すと同じ組・同じ鍵で送る', async () => {
    const reply = deferred()
    fx.grant.mockImplementationOnce(() => reply.promise)
    const view = await sendStamp()
    const first = fx.grant.mock.calls[0]
    await switchTo(view, 'acc-2')
    await act(async () => { reply.reject(networkFailure()) })
    await switchTo(view, 'acc-1')
    expect(await screen.findByText(/前の押印（見本 183さん・2 個）の結果が分かりません/)).toBeTruthy()
    expect(stampButton().disabled).toBe(true)
    // 内容を変えても新しい押印は送らない。
    fireEvent.click(screen.getByRole('button', { name: '1個ふやす' }))
    fireEvent.click(stampButton())
    expect(fx.grant).toHaveBeenCalledTimes(1)
    fx.grant.mockResolvedValueOnce({ success: true, data: {} })
    fireEvent.click(screen.getByRole('button', { name: '確かめる' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(2))
    expect(fx.grant.mock.calls[1]).toEqual(first)
    await waitFor(() => expect(screen.queryByText(/前の押印/)).toBeNull())
    expect(stampButton().disabled).toBe(false)
  })

  it.each([
    ['時間切れ（408）', () => Object.assign(new Error('時間切れ（見本）'), { status: 408 })],
    ['処理中（409・operation_pending）', () => Object.assign(new Error('押印を処理中です（見本）'), { status: 409, code: 'operation_pending', data: { operationId: 'op-busy' } })],
  ] as const)('%s で返った押印は結果が分からないので控えを残し、［確かめる］で同じ組・同じ鍵を送る', async (label, failure) => {
    fx.operation.mockResolvedValue({ success: true, data: { id: 'op-busy', status: 'pending', total: 2, applied: 0 } })
    fx.grant.mockRejectedValueOnce(failure())
    await sendStamp()
    const first = fx.grant.mock.calls[0]
    expect(await screen.findByText(/前の押印（見本 183さん・2 個）の結果が分かりません/)).toBeTruthy()
    expect(stampButton().disabled).toBe(true)
    if (label.startsWith('処理中')) expect(await screen.findByText(/見本 183さんの手入力の押印/)).toBeTruthy()
    expect(notifyToast).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tone: 'error' }))
    fx.grant.mockResolvedValueOnce({ success: true, data: {} })
    fireEvent.click(screen.getByRole('button', { name: '確かめる' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(2))
    expect(fx.grant.mock.calls[1]).toEqual(first)
    await waitFor(() => expect(screen.queryByText(/前の押印/)).toBeNull())
  })

  const startNewCard = async (name = '新しいカード') => {
    fx.cards.mockResolvedValue({ success: true, data: [] })
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    const view = render(<VisitStampsV8 />)
    fireEvent.change(await screen.findByDisplayValue('来店スタンプカード'), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    return view
  }

  it.each([
    ['通信断', () => Promise.reject(networkFailure())],
    ['503', () => Promise.reject(Object.assign(new Error('混み合っています（見本）'), { status: 503 }))],
    ['408（時間切れ）', () => Promise.reject(Object.assign(new Error('時間切れ（見本）'), { status: 408 }))],
    ['ID の無い成功', () => Promise.resolve({ success: true, data: {} })],
    ['成功の印の無い返事', () => Promise.resolve({ data: { id: 'card-new' } })],
  ] as const)('新しいカードの作成が「%s」なら、帯と［画面を読み直す］だけを出し、失敗の知らせは出さない', async (_label, answer) => {
    fx.create.mockImplementationOnce(answer)
    await startNewCard()
    expect(await screen.findByText('保存の結果が分かりません')).toBeTruthy()
    expect(screen.getByText('画面を読み直して、カードの内容を見てください')).toBeTruthy()
    expect(notifyToast).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tone: 'error' }))
    expect(screen.queryByRole('button', { name: '確かめる' })).toBeNull()
    expect((screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '画面を読み直す' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
    expect(fx.create).toHaveBeenCalledTimes(1)
  })

  it('新しいカードの送信の鍵は UUID で、結果が分からないまま店を往復してもう一度作っても同じ鍵で送る（サーバーが2枚目を作らない）', async () => {
    const reply = deferred()
    fx.create.mockImplementationOnce(() => reply.promise)
    const view = await startNewCard()
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    await switchTo(view, 'acc-2'); await switchTo(view, 'acc-1')
    fx.create.mockResolvedValueOnce({ success: true, data: card, alreadyCreated: true, sameInput: false })
    fireEvent.change(await screen.findByDisplayValue('来店スタンプカード'), { target: { value: 'もう一度作る' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(2))
    const [first, second] = fx.create.mock.calls.map(c => c[0].requestId)
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    expect(second).toBe(first)
    await act(async () => { reply.reject(networkFailure()) })
  })

  it('同じ鍵で中身の違うカードがすでにあれば、「保存しました」と言わず「すでに作られています」と今の内容を出す', async () => {
    fx.create.mockResolvedValueOnce({ success: true, data: card, alreadyCreated: true, sameInput: false })
    await startNewCard('変えた名前')
    fx.cards.mockResolvedValue({ success: true, data: [card] })
    expect(await screen.findByText('このカードはすでに作られています')).toBeTruthy()
    expect(notifyToast).not.toHaveBeenCalledWith('来店スタンプの設定を保存しました。')
    expect(screen.queryByRole('button', { name: '画面を読み直す' })).toBeNull()
  })

  it('同じ鍵で同じ中身なら（再送が届いただけ）保存できた扱い。一覧にその id が載ったら鍵を捨て、次に作るカードは別の鍵', async () => {
    const reply = deferred()
    fx.create.mockImplementationOnce(() => reply.promise)
    const used = await (async () => {
      const view = await startNewCard()
      await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
      const key = fx.create.mock.calls[0][0].requestId as string
      // 保存の後に読む一覧に、その id のカードが載る。
      fx.cards.mockResolvedValue({ success: true, data: [{ ...card, id: key, accountIds: ['acc-1'] }] })
      await act(async () => { reply.resolve({ success: true, data: { ...card, id: key, accountIds: ['acc-1'] }, alreadyCreated: true, sameInput: true }) })
      await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('来店スタンプの設定を保存しました。'))
      view.unmount()
      return key
    })()
    expect(screen.queryByText('このカードはすでに作られています')).toBeNull()
    fx.create.mockClear()
    await startNewCard('2枚目')
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    expect(fx.create.mock.calls[0][0].requestId).not.toBe(used)
  })

  it('新しいカードの下書きを［キャンセル］で捨てたら、次の保存は別の鍵', async () => {
    fx.create.mockRejectedValueOnce(Object.assign(new Error('名前が長すぎます（見本）'), { status: 422 }))
    await startNewCard()
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    const first = fx.create.mock.calls[0][0].requestId
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.change(await screen.findByDisplayValue('来店スタンプカード'), { target: { value: '別のカード' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(2))
    expect(fx.create.mock.calls[1][0].requestId).not.toBe(first)
  })

  it('外れた画面が始めた一覧の読み込みに鍵の id が載っても、今の画面の鍵は消さない。今の画面が自分で読んだ一覧に載った時だけ消す', async () => {
    const reply = deferred()
    fx.create.mockImplementationOnce(() => reply.promise)
    const view = await startNewCard()
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    const key = fx.create.mock.calls[0][0].requestId as string
    const made = { ...card, id: key, accountIds: ['acc-1'] }
    // 保存の後に前の画面が始める一覧の読み込みは、店を往復した後に届く。
    const oldList = deferred()
    fx.cards.mockImplementationOnce(() => oldList.promise)
    await act(async () => { reply.resolve({ success: true, data: made }) })
    await waitFor(() => expect(fx.cards).toHaveBeenCalled())
    await switchTo(view, 'acc-2')
    fx.cards.mockResolvedValue({ success: true, data: [] })
    await switchTo(view, 'acc-1')
    await act(async () => { oldList.resolve({ success: true, data: [made] }) })
    expect(window.sessionStorage.getItem('visit-stamp-create-key:acc-1')).toBe(key)
    // 今の画面の下書きから送ると同じ鍵。今の画面が読んだ一覧に載ったら、そこで初めて鍵を捨てる。
    fx.create.mockResolvedValueOnce({ success: true, data: made, alreadyCreated: true, sameInput: true })
    fx.cards.mockResolvedValue({ success: true, data: [made] })
    fireEvent.change(await screen.findByDisplayValue('来店スタンプカード'), { target: { value: 'もう一度作る' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(2))
    expect(fx.create.mock.calls[1][0].requestId).toBe(key)
    await waitFor(() => expect(window.sessionStorage.getItem('visit-stamp-create-key:acc-1')).toBeNull())
  })

  it('結果が分からない間に新しいカードの下書きを［キャンセル］で捨てたら鍵も捨て、もう一度画面を開いて作るカードは別の鍵', async () => {
    fx.create.mockRejectedValueOnce(networkFailure())
    const view = await startNewCard()
    expect(await screen.findByText('保存の結果が分かりません')).toBeTruthy()
    const first = fx.create.mock.calls[0][0].requestId as string
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(window.sessionStorage.getItem('visit-stamp-create-key:acc-1')).toBeNull()
    await switchTo(view, 'acc-2'); await switchTo(view, 'acc-1')
    fireEvent.change(await screen.findByDisplayValue('来店スタンプカード'), { target: { value: '別のカード' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(2))
    expect(fx.create.mock.calls[1][0].requestId).not.toBe(first)
  })

  describe.each(['戻る前', '戻った後'] as const)('前の画面の作成の成功が A→B→A の「%s」に届く', (timing) => {
    it.each(['空', '失敗'] as const)('戻った A の一覧の読み込みが「%s」でも、同じ下書きから送ると同じ鍵（サーバーが同じカードを返す）', async (listed) => {
      const reply = deferred()
      fx.create.mockImplementationOnce(() => reply.promise)
      const view = await startNewCard()
      await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
      const key = fx.create.mock.calls[0][0].requestId as string
      const success = { success: true, data: { ...card, id: key, accountIds: ['acc-1'] } }
      await switchTo(view, 'acc-2')
      if (timing === '戻る前') await act(async () => { reply.resolve(success) })
      // 戻った A の一覧は、作成が入る前に読んだ物（空）か、読めない。
      if (listed === '空') fx.cards.mockResolvedValue({ success: true, data: [] })
      else fx.cards.mockRejectedValue(Object.assign(new Error('読み込めませんでした（見本）'), { status: 503 }))
      await switchTo(view, 'acc-1')
      if (timing === '戻った後') await act(async () => { reply.resolve(success) })
      // 前の画面の成功は、今の画面に「保存しました」も帯も出さない。
      expect(notifyToast).not.toHaveBeenCalledWith('来店スタンプの設定を保存しました。')
      expect(screen.queryByText(/保存の結果/)).toBeNull()
      if (listed === '失敗') return
      fx.create.mockResolvedValueOnce({ ...success, alreadyCreated: true, sameInput: false })
      fireEvent.change(await screen.findByDisplayValue('来店スタンプカード'), { target: { value: 'もう一度作る' } })
      fireEvent.click(screen.getByRole('button', { name: '保存する' }))
      await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(2))
      expect(fx.create.mock.calls[1][0].requestId).toBe(key)
      expect(await screen.findByText('このカードはすでに作られています')).toBeTruthy()
    })
  })

  it('結果が分からない押印の再送が断られても（429・422）鍵を残し、失敗の知らせを出さず、読み直す案内に替える', async () => {
    fx.grant.mockRejectedValueOnce(networkFailure())
    const view = await sendStamp()
    const first = fx.grant.mock.calls[0]
    expect(await screen.findByText('前の押印（見本 183さん・2 個）の結果が分かりません')).toBeTruthy()
    expect(screen.getByText('［確かめる］を押すと、同じ内容で確かめます')).toBeTruthy()
    // 429 は分からない返事。鍵は残る。
    fx.grant.mockRejectedValueOnce(Object.assign(new Error('混雑しています（見本）'), { status: 429 }))
    fireEvent.click(screen.getByRole('button', { name: '確かめる' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('［確かめる］を押すと、同じ内容で確かめます')).toBeTruthy()
    // はっきり断られても外さず、読み直して記録を見る案内に替える。鍵は同じ。
    fx.grant.mockRejectedValueOnce(Object.assign(new Error('押印を足せませんでした（見本）'), { status: 422 }))
    fireEvent.click(screen.getByRole('button', { name: '確かめる' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(3))
    expect(await screen.findByText('読み直して、記録に出ているか見てください')).toBeTruthy()
    expect(screen.getByText('前の押印（見本 183さん・2 個）の結果が分かりません')).toBeTruthy()
    for (const call of fx.grant.mock.calls) expect(call).toEqual(first)
    // 最初の1回が入ったか分からないので、どの返事でも失敗の知らせは出さない。
    expect(notifyToast).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tone: 'error' }))
    expect(stampButton().disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '確かめる' })).toBeNull()
    // 記録を読めても外さない。
    await switchTo(view, 'acc-2'); await switchTo(view, 'acc-1')
    await screen.findByRole('table', { name: '押した・使った記録' })
    expect(screen.getByText('読み直して、記録に出ているか見てください')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '画面を読み直す' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
    expect(fx.grant).toHaveBeenCalledTimes(3)
  })

  it('閲覧のみの人には帯の文だけを出し、［確かめる］・［画面を読み直す］は出さない', async () => {
    fx.grant.mockRejectedValueOnce(networkFailure())
    const view = await sendStamp()
    expect(await screen.findByRole('button', { name: '確かめる' })).toBeTruthy()
    fx.role = verifiedStaffRole('viewer'); view.rerender(<VisitStampsV8 />)
    await act(async () => {})
    expect(screen.getByText('前の押印（見本 183さん・2 個）の結果が分かりません')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '確かめる' })).toBeNull()
    expect(screen.queryByRole('button', { name: '画面を読み直す' })).toBeNull()
    expect(fx.grant).toHaveBeenCalledTimes(1)
  })

  it('サーバーが断った押印（4xx）は結果が分かったので控えを外し、内容を変えて押せる', async () => {
    fx.grant.mockRejectedValueOnce(Object.assign(new Error('押印を足せませんでした（見本）'), { status: 422 }))
    await sendStamp()
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('押印を足せませんでした（見本）', expect.anything()))
    expect(screen.queryByText(/前の押印/)).toBeNull()
    expect(stampButton().disabled).toBe(false)
  })

  it('旧特典の使用は、結果が分かるまで同じ店では別の内容で使えず、同じ特典と理由なら同じ鍵で確かめる', async () => {
    fx.entries.mockResolvedValue({ success: true, data: { items: [
      { id: 'e1', cardId: 'legacy-card-1', friendId: 'f1', accountId: 'acc-1', kind: 'redeem', delta: -10, actorId: 's1', reason: '旧デザート', createdAt: '2026-01-13T09:10:00.000Z', originalId: null },
      { id: 'r1', cardId: 'legacy-card-1', friendId: 'f1', accountId: 'acc-1', kind: 'reverse', delta: 10, actorId: 's1', reason: '取り消し', createdAt: '2026-01-14T09:10:00.000Z', originalId: 'e1', legacyRefund: { cardId: 'legacy-card-1', available: 20, transferable: 0, expiresAt: '2027-01-31T15:00:00.000Z', rewards: [{ id: 'old-r1', name: '旧デザート', stamps: 10 }] } },
    ], total: 2, page: 1, pageSize: 5 } })
    const reply = deferred()
    fx.useLegacy.mockImplementationOnce(() => reply.promise)
    window.history.replaceState(null, '', '/visit-stamps?tab=history')
    const view = render(<VisitStampsV8 />)
    const decide = async (reason: string) => {
      await screen.findByRole('table', { name: '押した・使った記録' })
      fireEvent.click(screen.getAllByRole('button', { name: /記録のその他操作/ })[0])
      fireEvent.click(await screen.findByRole('menuitem', { name: '返った分の扱いを決める' }))
      const dialog = await screen.findByRole('dialog', { name: '旧ルールの返却分' })
      fireEvent.click(within(dialog).getByRole('radio', { name: /旧特典として使う/ }))
      fireEvent.click(within(dialog).getByRole('button', { name: '使う旧特典' }))
      fireEvent.click(within(await screen.findByRole('option', { name: /旧デザート/ })).getByRole('button'))
      fireEvent.change(dialog.querySelector('#vs-legacy-pin') as HTMLInputElement, { target: { value: '1234' } })
      fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: reason } })
      fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
      return dialog
    }
    await decide('旧特典を使う')
    await waitFor(() => expect(fx.useLegacy).toHaveBeenCalledTimes(1))
    const first = fx.useLegacy.mock.calls[0][1]
    await switchTo(view, 'acc-2')
    await switchTo(view, 'acc-1')
    expect(await screen.findByText(/前の旧特典の使用の結果を確かめています/)).toBeTruthy()
    const dialog = await decide('旧特典を使う')
    expect(await within(dialog).findByText(/前の旧特典の使用の結果を確かめています/)).toBeTruthy()
    expect(fx.useLegacy).toHaveBeenCalledTimes(1)
    // 通信が切れて結果が分からなくなった後は、同じ特典と理由なら同じ鍵で送る（別の理由なら送らない）。
    await act(async () => { reply.reject(networkFailure()) })
    expect(await screen.findByText(/前の旧特典の使用の結果が分かりません/)).toBeTruthy()
    // 窓には失敗の文ではなく、同じ内容なら二重に使わずに確かめると出す。
    expect(await within(dialog).findByText('結果が分かりませんでした。同じ特典と理由で［決める］を押すと、二重に使わずに確かめます。')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '別の理由' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await act(async () => {})
    expect(fx.useLegacy).toHaveBeenCalledTimes(1)
    // 同じ鍵の再送がはっきり断られても外さず、窓と帯は読み直して記録を見る案内にする（失敗の文は出さない）。
    fx.useLegacy.mockRejectedValueOnce(Object.assign(new Error('暗証番号が違います（見本）'), { status: 422 }))
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '旧特典を使う' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await waitFor(() => expect(fx.useLegacy).toHaveBeenCalledTimes(2))
    expect(await within(dialog).findByText('結果が分かりませんでした。画面を読み直して、記録に出ているか見てください。')).toBeTruthy()
    expect(screen.getByText('読み直して、記録に出ているか見てください')).toBeTruthy()
    expect(screen.queryByText('暗証番号が違います（見本）')).toBeNull()
    fx.useLegacy.mockResolvedValueOnce({ success: true, data: { id: 'u1', status: 'used', staffId: 's1', staffName: '田村', wallet: {} } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await waitFor(() => expect(fx.useLegacy).toHaveBeenCalledTimes(3))
    expect(fx.useLegacy.mock.calls[1][1].requestId).toBe(first.requestId)
    expect(fx.useLegacy.mock.calls[2][1].requestId).toBe(first.requestId)
    await waitFor(() => expect(screen.queryByText(/前の旧特典の使用/)).toBeNull())
  })
})

describe('カードの読み込みの成功と失敗は番号で比べる', () => {
  it('権限が決まった後の読み込みの失敗を、後から届いた前の読み込みの成功で消さない', async () => {
    fx.role = null as unknown as typeof fx.role
    let firstResolve: (v: unknown) => void = () => {}
    let secondReject: (e: unknown) => void = () => {}
    let reads = 0
    fx.cards.mockImplementation(() => (++reads === 1 ? new Promise((resolve) => { firstResolve = resolve }) : new Promise((_r, reject) => { secondReject = reject })))
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    const view = render(<VisitStampsV8 />)
    await waitFor(() => expect(reads).toBe(1))
    fx.role = verifiedStaffRole('owner'); view.rerender(<VisitStampsV8 />)
    await waitFor(() => expect(reads).toBe(2))
    await act(async () => { secondReject(new Error('新しい読み込みの誤り（見本）')) })
    expect(await screen.findByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    await act(async () => { firstResolve({ success: true, data: [{ ...card, name: '古い読み込みのカード' }] }) })
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(screen.queryByDisplayValue('古い読み込みのカード')).toBeNull()
  })
})

describe('権限の確定を待つ間のカードの読み込みは、捨てずに出し、確定したら1回読む（読み込み中のまま止まらない）', () => {
  const deferred = () => {
    let settle: (v: unknown) => void = () => {}
    const promise = new Promise((resolve) => { settle = resolve })
    return { promise, resolve: (v: unknown) => settle(v) }
  }
  const named = (name: string) => ({ success: true, data: [{ ...card, name }] })
  it.each(['確定の前に届く', '確定の後に届く'] as const)('最初の読み込みが%s', async (timing) => {
    fx.role = null as unknown as typeof fx.role
    const first = deferred(), second = deferred()
    let reads = 0
    fx.cards.mockImplementation(() => (++reads === 1 ? first.promise : second.promise))
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    const view = render(<VisitStampsV8 />)
    await waitFor(() => expect(reads).toBe(1))
    if (timing === '確定の前に届く') {
      await act(async () => { first.resolve(named('権限を待つ間のカード')) })
      expect(await screen.findByDisplayValue('権限を待つ間のカード')).toBeTruthy()
    }
    fx.role = verifiedStaffRole('owner'); view.rerender(<VisitStampsV8 />)
    await waitFor(() => expect(reads).toBe(2))
    await act(async () => { second.resolve(named('確定した後のカード')) })
    expect(await screen.findByDisplayValue('確定した後のカード')).toBeTruthy()
    if (timing === '確定の後に届く') {
      // 後から始めた読み込みの結果を、古い返事で上書きしない。
      await act(async () => { first.resolve(named('権限を待つ間のカード')) })
      await act(async () => {})
      expect(screen.getByDisplayValue('確定した後のカード')).toBeTruthy()
    }
    expect(reads).toBe(2)
  })
})
