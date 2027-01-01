// @vitest-environment happy-dom
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { openStampPart } from '@/test-utils/visit-stamp-part'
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
    notificationSettings: vi.fn(async () => ({ success: true, data: { version: 0, enabled: false, enabledAt: null, consumesMessages: 1, preview: { normal: '通常の見本', reward: '特典の見本' } } })),
    saveNotificationSettings: vi.fn(),
    storefrontQr: vi.fn(async () => ({ success: true, data: null })),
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
import { forgetHeldStampOperationsInMemory } from './held-operation-memory'
import { forgetAllCardCreateKeys, forgetUnsettledWrites } from './unsettled-writes'
import { notifyToast } from '@/components/shared/toast'

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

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
afterEach(() => { cleanup(); vi.clearAllMocks(); verifiedStaffRole(null); window.history.replaceState(null, '', '/') })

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

  const draftAndStartCard = async (name: string) => {
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue('来店スタンプカード'), { target: { value: name } })
    fireEvent.click(within(look).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'カードの見た目' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'このカードを始める' }))
  }
  const startNewCard = async (name = '新しいカード') => {
    fx.cards.mockResolvedValue({ success: true, data: [] })
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    const view = render(<VisitStampsV8 />)
    await draftAndStartCard(name)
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
    expect((screen.getByRole('button', { name: 'このカードを始める' }) as HTMLButtonElement).disabled).toBe(true)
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
    await draftAndStartCard('もう一度作る')
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(2))
    const [first, second] = fx.create.mock.calls.map(c => c[0].requestId)
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    expect(second).toBe(first)
    await act(async () => { reply.reject(networkFailure()) })
  })

  it('同じ鍵で中身の違うカードがすでにあれば、「保存しました」と言わず「すでに作られています」と今の内容を出す', async () => {
    fx.create.mockResolvedValueOnce({ success: true, data: card, alreadyCreated: true, sameInput: false })
    fx.cards.mockResolvedValueOnce({ success: true, data: [] }).mockResolvedValue({ success: true, data: [card] })
    window.history.replaceState(null, '', '/visit-stamps?tab=settings')
    render(<VisitStampsV8 />)
    await draftAndStartCard('変えた名前')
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
    await draftAndStartCard('別のカード')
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
    const oldList = deferred()
    fx.cards.mockImplementationOnce(() => oldList.promise)
    await act(async () => { reply.resolve({ success: true, data: made }) })
    await waitFor(() => expect(fx.cards).toHaveBeenCalled())
    await switchTo(view, 'acc-2')
    fx.cards.mockResolvedValue({ success: true, data: [] })
    await switchTo(view, 'acc-1')
    await act(async () => { oldList.resolve({ success: true, data: [made] }) })
    expect(window.sessionStorage.getItem('visit-stamp-create-key:acc-1')).toBe(key)
    fx.create.mockResolvedValueOnce({ success: true, data: made, alreadyCreated: true, sameInput: true })
    fx.cards.mockResolvedValue({ success: true, data: [made] })
    await draftAndStartCard('もう一度作る')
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
    await draftAndStartCard('別のカード')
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
      if (listed === '空') fx.cards.mockResolvedValue({ success: true, data: [] })
      else fx.cards.mockRejectedValue(Object.assign(new Error('読み込めませんでした（見本）'), { status: 503 }))
      await switchTo(view, 'acc-1')
      if (timing === '戻った後') await act(async () => { reply.resolve(success) })
      expect(notifyToast).not.toHaveBeenCalledWith('来店スタンプの設定を保存しました。')
      expect(screen.queryByText(/保存の結果/)).toBeNull()
      if (listed === '失敗') return
      fx.create.mockResolvedValueOnce({ ...success, alreadyCreated: true, sameInput: false })
      fx.cards.mockResolvedValue({ success: true, data: [{ ...card, id: key, accountIds: ['acc-1'] }] })
      await draftAndStartCard('もう一度作る')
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
    fx.grant.mockRejectedValueOnce(Object.assign(new Error('混雑しています（見本）'), { status: 429 }))
    fireEvent.click(screen.getByRole('button', { name: '確かめる' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('［確かめる］を押すと、同じ内容で確かめます')).toBeTruthy()
    fx.grant.mockRejectedValueOnce(Object.assign(new Error('押印を足せませんでした（見本）'), { status: 422 }))
    fireEvent.click(screen.getByRole('button', { name: '確かめる' }))
    await waitFor(() => expect(fx.grant).toHaveBeenCalledTimes(3))
    expect(await screen.findByText('読み直して、記録に出ているか見てください')).toBeTruthy()
    expect(screen.getByText('前の押印（見本 183さん・2 個）の結果が分かりません')).toBeTruthy()
    for (const call of fx.grant.mock.calls) expect(call).toEqual(first)
    expect(notifyToast).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tone: 'error' }))
    expect(stampButton().disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '確かめる' })).toBeNull()
    await switchTo(view, 'acc-2'); await switchTo(view, 'acc-1')
    await screen.findByRole('table', { name: 'スタンプ履歴' })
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
      await screen.findByRole('table', { name: 'スタンプ履歴' })
      fireEvent.click(screen.getAllByRole('button', { name: /記録のその他操作/ })[0])
      fireEvent.click(await screen.findByRole('menuitem', { name: '返った分の扱いを決める' }))
      const dialog = await screen.findByRole('dialog', { name: '旧ルールの返却分' })
      fireEvent.click(within(dialog).getByRole('radio', { name: /旧特典として使う/ }))
      await pickEntity('使う旧特典', /旧デザート/)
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
    await act(async () => { reply.reject(networkFailure()) })
    expect(await screen.findByText(/前の旧特典の使用の結果が分かりません/)).toBeTruthy()
    expect(await within(dialog).findByText('結果が分かりませんでした。同じ特典と理由で［決める］を押すと、二重に使わずに確かめます。')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(/理由/), { target: { value: '別の理由' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '決める' }))
    await act(async () => {})
    expect(fx.useLegacy).toHaveBeenCalledTimes(1)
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
    expect(screen.queryByText(/^古い読み込みのカード・/)).toBeNull()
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
      expect(await screen.findByText(/^権限を待つ間のカード・/)).toBeTruthy()
    }
    fx.role = verifiedStaffRole('owner'); view.rerender(<VisitStampsV8 />)
    await waitFor(() => expect(reads).toBe(2))
    await act(async () => { second.resolve(named('確定した後のカード')) })
    expect(await screen.findByText(/^確定した後のカード・/)).toBeTruthy()
    if (timing === '確定の後に届く') {
      await act(async () => { first.resolve(named('権限を待つ間のカード')) })
      await act(async () => {})
      expect(screen.getByText(/^確定した後のカード・/)).toBeTruthy()
    }
    expect(reads).toBe(2)
  })
})
