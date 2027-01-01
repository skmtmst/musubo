// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { openStampPart } from '@/test-utils/visit-stamp-part'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  role: 'owner' as string | null,
  cards: vi.fn(), save: vi.fn(), create: vi.fn(), nextTier: vi.fn(), paperRequests: vi.fn(), reviewPaper: vi.fn(), wallet: vi.fn(), grant: vi.fn(), reverse: vi.fn(), setPin: vi.fn(), pins: vi.fn(async () => ({ success: true, data: [] })), current: vi.fn(async () => ({ success: true, data: { cardId: 'c', cardName: 'c', tier: null, balance: 0, slots: null, hasWallet: false } })), revoke: vi.fn(),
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
    notificationSettings: vi.fn(async () => ({ success: true, data: { version: 0, enabled: false, enabledAt: null, consumesMessages: 1, preview: { normal: '通常の見本', reward: '特典の見本' } } })),
    saveNotificationSettings: vi.fn(),
    storefrontQr:vi.fn(async()=>({success:true,data:null})),
    cards: fx.cards, save: fx.save, create: fx.create, nextTier: fx.nextTier, paperRequests: fx.paperRequests, reviewPaper: fx.reviewPaper,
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
import { forgetAllCardCreateKeys, forgetUnsettledWrites } from './unsettled-writes'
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
  fx.nextTier.mockImplementation(async (id: string, body: { card: object }) => ({ success: true, data: { card: { ...body.card, id }, nextCard: { ...normal, id: 'card-silver' } } }))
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
  forgetAllCardCreateKeys()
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

describe('来店スタンプの設定（種類・暗証番号）', () => {
  it('「次の種類にする」を選ぶと回数の欄と種類の切り替えが出て、保存は次の種類の口へ元カードの版と一緒に1回で送る', async () => {
    render(<VisitStampsV8 />)
    const rewards = await openStampPart('特典')
    expect(screen.queryByRole('radiogroup', { name: 'カードの種類' }) ?? screen.queryByRole('group', { name: 'カードの種類' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'ゴールしたら' }))
    fireEvent.click(await screen.findByRole('radio', { name: '次の種類（シルバー）にする' }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    expect(await screen.findByText(/回ゴールしたら、シルバーに上がります/)).toBeTruthy()
    fireEvent.change(screen.getByRole('spinbutton', { name: '上がるまでのゴールの回数' }), { target: { value: '2' } })
    fireEvent.click(within(rewards).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.nextTier).toHaveBeenCalledTimes(1))
    expect(fx.nextTier).toHaveBeenCalledWith('card-1', {
      card: expect.objectContaining({ expectedVersion: 2, accountIds: ['acc-1', 'acc-2'], settings: expect.objectContaining({ tier: 'normal', completion: 'next_card', nextCardId: null, upgradeAfterGoals: 2 }) }),
      next: expect.objectContaining({ name: '来店カード（シルバー）', accountIds: ['acc-1', 'acc-2'], expectedVersion: 0, settings: expect.objectContaining({ tier: 'silver', completion: 'repeat' }) }),
    })
    expect(fx.create).not.toHaveBeenCalled()
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('店員の暗証番号の窓に、店員ごとの状態を出す（番号は出さない）', async () => {
    render(<VisitStampsV8 />)
    const pins = await openStampPart('店員の暗証番号')
    expect(screen.queryByRole('button', { name: 'カードの設定の操作' })).toBeNull()
    await waitFor(() => expect(within(pins).getByText('設定済み')).toBeTruthy())
    expect(within(pins).getByText('未設定')).toBeTruthy()
    expect(within(pins).getByRole('button', { name: '変更する' })).toBeTruthy()
  })

  it('店の設定に押せる店のチェックは出さず、ほかの店でも使うカードは保存しても店の範囲を変えない', async () => {
    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    expect(screen.queryByRole('checkbox', { name: '渋谷店' })).toBeNull()
    fireEvent.change(within(look).getByDisplayValue('来店カード'), { target: { value: '新しい来店カード' } })
    fireEvent.click(within(look).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.save).toHaveBeenCalledWith('card-1', expect.objectContaining({ name: '新しい来店カード', accountIds: ['acc-1', 'acc-2'] })))
  })

  it.each(['staff', 'viewer'])('役割%sには店頭のQRと暗証番号の行を出さない', async role => {
    fx.role = role === 'staff' ? verifiedStaffRole('staff', ['/visit-stamps']) : verifiedStaffRole('viewer')
    render(<VisitStampsV8 />)
    const rows = await screen.findByRole('region', { name: '来店スタンプの設定' })
    expect(within(rows).getAllByRole('button')).toHaveLength(5)
    expect(within(rows).queryByRole('button', { name: /店頭のQR|店員の暗証番号/ })).toBeNull()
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
    const places = await openStampPart('店員の暗証番号')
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

describe('次の種類の保存（サーバーが元カードの版を見て1回で書く）', () => {
  const deferred = () => {
    let settle: { resolve: (v: unknown) => void; reject: (e: unknown) => void } = { resolve: () => {}, reject: () => {} }
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject } })
    return { promise, resolve: (v: unknown) => settle.resolve(v), reject: (e: unknown) => settle.reject(e) }
  }
  const saveButton = () => screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
  const chooseSilver = async () => {
    const rewards = await openStampPart('特典')
    fireEvent.click(within(rewards).getByRole('button', { name: 'ゴールしたら' }))
    fireEvent.click(await screen.findByRole('radio', { name: '次の種類（シルバー）にする' }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    await within(rewards).findByText(/回ゴールしたら、シルバーに上がります/)
    return rewards
  }
  const chooseSilverAndSave = async () => {
    const view = render(<VisitStampsV8 />)
    const rewards = await chooseSilver()
    fireEvent.click(within(rewards).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.nextTier).toHaveBeenCalledTimes(1))
    return view
  }
  const ok = { success: true, data: { card: normal, nextCard: { ...normal, id: 'card-silver' } } }
  const failure = (status?: number) => Object.assign(new Error('見本の失敗'), status ? { status } : { name: 'TypeError' })
  const reloadOnly = () => screen.queryAllByRole('button').filter(b => /確かめる|画面を読み直す/.test(b.textContent ?? '')).map(b => b.textContent)

  it.each([
    ['通信断', () => Promise.reject(failure())],
    ['503', () => Promise.reject(failure(503))],
    ['408（時間切れ）', () => Promise.reject(failure(408))],
    ['429（混雑）', () => Promise.reject(failure(429))],
    ['次のカードの ID が無い成功', () => Promise.resolve({ success: true, data: { card: normal } })],
    ['元カードの ID が違う成功', () => Promise.resolve({ success: true, data: { card: { ...normal, id: 'card-9' }, nextCard: { ...normal, id: 'card-silver' } } })],
    ['成功の印の無い返事', () => Promise.resolve({ data: ok.data })],
  ] as const)('「%s」は結果が分からない扱い：帯と［画面を読み直す］だけ、保存は止め、失敗の知らせは出さない', async (_label, answer) => {
    fx.nextTier.mockImplementationOnce(answer)
    await chooseSilverAndSave()
    expect(await screen.findByText('保存の結果が分かりません')).toBeTruthy()
    expect(screen.getByText('画面を読み直して、カードの内容を見てください')).toBeTruthy()
    expect(reloadOnly()).toEqual(['画面を読み直す'])
    expect(saveButton().disabled).toBe(true)
    expect(notifyToast).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tone: 'error' }))
    fireEvent.click(saveButton())
    await act(async () => {})
    expect(fx.nextTier).toHaveBeenCalledTimes(1)
  })

  it('成功したら、一覧を読み終えるまで保存を押せない形（処理中）にし、読み終えたら戻す', async () => {
    const reply = deferred(); const reread = deferred()
    fx.nextTier.mockImplementationOnce(() => reply.promise)
    await chooseSilverAndSave()
    fx.cards.mockImplementationOnce(() => reread.promise)
    await act(async () => { reply.resolve(ok) })
    // 一覧を読み終えるまでは「処理中」のまま押せない。
    const busy = screen.getByRole('button', { name: /処理中/ }) as HTMLButtonElement
    expect(busy.disabled || busy.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(screen.queryByText(/保存の結果/)).toBeNull()
    await act(async () => { reread.resolve({ success: true, data: [{ ...normal, version: 3 }] }) })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '特典' })).toBeNull())
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue('来店カード'), { target: { value: '来店カード2' } })
    await waitFor(() => expect(saveButton().disabled).toBe(false))
  })

  it('成功の後に一覧を読めなければ、［画面を読み直す］だけを出して保存を止める', async () => {
    const reply = deferred()
    fx.nextTier.mockImplementationOnce(() => reply.promise)
    await chooseSilverAndSave()
    fx.cards.mockRejectedValueOnce(failure(503))
    await act(async () => { reply.resolve(ok) })
    expect(await screen.findByText('一覧を読み込めなかったので、画面を読み直してください')).toBeTruthy()
    expect(reloadOnly()).toEqual(['画面を読み直す'])
    expect(saveButton().disabled).toBe(true)
  })

  it('409（ほかで変わった）は帯を出さず競合として扱い、作成も保存も送り直さない', async () => {
    fx.nextTier.mockRejectedValueOnce(Object.assign(new Error('ほかで変わりました。画面を読み直してください'), { status: 409 }))
    await chooseSilverAndSave()
    await act(async () => {})
    expect(screen.queryByText('保存の結果が分かりません')).toBeNull()
    expect(fx.nextTier).toHaveBeenCalledTimes(1)
    expect(fx.create).not.toHaveBeenCalled()
    expect(fx.save).not.toHaveBeenCalled()
  })

  it('公開準備がまだで次の種類を足せない時は、競合の帯を出さず、特典の小窓の「ゴールしたら」の下に理由を出す', async () => {
    fx.nextTier.mockRejectedValueOnce(Object.assign(new Error('今は次の種類を足せません。新しいスタンプカードの公開準備ができるまでお待ちください'), { status: 409, code: 'milestone_not_ready' }))
    await chooseSilverAndSave()
    const rewards = await screen.findByRole('dialog', { name: '特典' })
    expect(await within(rewards).findByText('今は次の種類を足せません。新しいスタンプカードの公開準備ができるまでお待ちください')).toBeTruthy()
    expect(screen.queryByText('ほかの人が来店スタンプを先に保存しました')).toBeNull()
    expect(screen.getByText(/回ゴールしたら、シルバーに上がります/)).toBeTruthy()
    expect(fx.nextTier).toHaveBeenCalledTimes(1)
  })

  it('次の種類を足す操作でない保存が「公開準備がまだ」で断られた時は、特典の小窓を開かず、押した窓の中に理由を出す', async () => {
    fx.save.mockRejectedValueOnce(Object.assign(new Error('新しいスタンプカードの公開準備ができていません'), { status: 409, code: 'milestone_not_ready' }))
    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue('来店カード'), { target: { value: '来店カード2' } })
    fireEvent.click(within(look).getByRole('button', { name: '保存する' }))
    expect(await within(look).findByText('新しいスタンプカードの公開準備ができていません')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: '特典' })).toBeNull()
    expect(screen.queryByText('ほかの人が来店スタンプを先に保存しました')).toBeNull()
    expect(fx.save).toHaveBeenCalledTimes(1)
    expect(fx.nextTier).not.toHaveBeenCalled()
  })

  it('はっきり断られた（422）時は下書きのまま知らせる', async () => {
    fx.nextTier.mockRejectedValueOnce(Object.assign(new Error('名前が長すぎます（見本）'), { status: 422 }))
    await chooseSilverAndSave()
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('名前が長すぎます（見本）', expect.objectContaining({ tone: 'error' })))
    expect(screen.queryByText(/保存の結果/)).toBeNull()
    expect(screen.getByText(/回ゴールしたら、シルバーに上がります/)).toBeTruthy()
  })

  it('店を往復してもう一度保存しても、送るのは元カードの同じ版（サーバーが2回目を断る条件）', async () => {
    const reply = deferred()
    fx.nextTier.mockImplementationOnce(() => reply.promise)
    const view = await chooseSilverAndSave()
    fx.accountId = 'acc-2'; view.rerender(<VisitStampsV8 />); await act(async () => {})
    fx.accountId = 'acc-1'; view.rerender(<VisitStampsV8 />); await act(async () => {})
    const rewards = await chooseSilver()
    fireEvent.click(within(rewards).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.nextTier).toHaveBeenCalledTimes(2))
    for (const [id, body] of fx.nextTier.mock.calls) { expect(id).toBe('card-1'); expect(body.card.expectedVersion).toBe(2) }
    await act(async () => { reply.resolve(ok) })
  })

  it('作成の無い保存も、成功の印の無い返事なら結果が分からない扱い', async () => {
    fx.save.mockResolvedValueOnce({ success: false, data: normal })
    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue('来店カード'), { target: { value: '来店カード2' } })
    fireEvent.click(within(look).getByRole('button', { name: '保存する' }))
    expect(await screen.findByText('保存の結果が分かりません')).toBeTruthy()
    expect(notifyToast).not.toHaveBeenCalledWith('来店スタンプの設定を保存しました。')
  })

  it('新しいカードで次の種類を選ぶと、作成の口へ next と送信の鍵を付けて1回で送る', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [] })
    fx.create.mockResolvedValueOnce({ success: true, data: { ...normal, id: 'card-new' }, nextCard: { ...normal, id: 'card-silver' } })
    render(<VisitStampsV8 />)
    const rewards = await chooseSilver()
    fireEvent.click(within(rewards).getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '特典' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'このカードを始める' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    expect(fx.create).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 0, requestId: expect.stringMatching(/.+/),
      settings: expect.objectContaining({ tier: 'normal', completion: 'next_card' }), next: expect.objectContaining({ expectedVersion: 0, settings: expect.objectContaining({ tier: 'silver' }) }) }))
    expect(fx.nextTier).not.toHaveBeenCalled()
  })

  it('結果が分からない間も、入力した内容が消える読み直しには離脱の確認が出る', async () => {
    fx.nextTier.mockRejectedValueOnce(failure())
    await chooseSilverAndSave()
    expect(await screen.findByText('保存の結果が分かりません')).toBeTruthy()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
