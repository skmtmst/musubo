// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { openStampPart } from '@/test-utils/visit-stamp-part'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  role: 'owner' as string | null,
  cards: vi.fn(), save: vi.fn(), create: vi.fn(), paperRequests: vi.fn(), reviewPaper: vi.fn(), wallet: vi.fn(), grant: vi.fn(), reverse: vi.fn(), setPin: vi.fn(), pins: vi.fn(async () => ({ success: true, data: [] })), current: vi.fn(async () => ({ success: true, data: { cardId: 'c', cardName: 'c', tier: null, balance: 0, slots: null, hasWallet: false } })), revoke: vi.fn(),
  friendsList: vi.fn(), friendsGet: vi.fn(), staffList: vi.fn(), entries: vi.fn(), paperPhoto: vi.fn(),
  uploadImage: vi.fn(), replace: vi.fn(), push: vi.fn(),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '銀座店' }, { id: 'acc-2', name: '渋谷店' }] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => fx.role, canManageRole: (r: string | null) => r === 'owner' || r === 'admin' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/components/shared/toast', () => ({ ...(() => { const notifyToast = vi.fn(); return { notifyToast, notifySaved: notifyToast } })() }))
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useRouter: () => ({ push: fx.push, replace: fx.replace, back: vi.fn() }),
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
    cards: fx.cards, save: fx.save, create: fx.create, paperRequests: fx.paperRequests, reviewPaper: fx.reviewPaper,
    wallet: fx.wallet, grant: fx.grant, reverse: fx.reverse, setPin: fx.setPin, pins: fx.pins, current: fx.current, revoke: fx.revoke, entries: fx.entries, paperPhoto: fx.paperPhoto,
  },
}))
vi.mock('@/lib/api', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  api: { friends: { list: fx.friendsList, get: fx.friendsGet }, staff: { list: fx.staffList }, uploads: { image: fx.uploadImage } },
  describeSaveFailure: (e: unknown) => (e instanceof Error ? e.message : '保存できませんでした。'),
}))
import { flushListUrlState } from '@/components/shared/list-url-state'
import VisitStampsV8 from './visit-stamps'
import { notifyToast } from '@/components/shared/toast'
import { forgetAllCardCreateKeys, forgetUnsettledWrites } from './unsettled-writes'

const card = {
  id: 'card-1', name: '然 来店スタンプカード', accountIds: ['acc-1'], active: true, version: 3, expectedVersion: 3,
  settings: {
    mode: 'visit' as const, amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 1, expiryMonths: 6, timezone: 'Asia/Tokyo',
    multipliers: [], rankMultipliers: [], rewards: [{ id: 'r1', name: 'ドリンク 1杯', stamps: 5 }, { id: 'r2', name: 'デザート 1品', stamps: 10 }],
  },
}

beforeEach(() => {
  fx.accountId = 'acc-1'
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


const START_NOTE = 'そのままでも始められます。あとから変えられます'
const rows = () => screen.findByRole('region', { name: '来店スタンプの設定' })
/** 「カードの見た目」の窓で名前を変える。保存はまだ押さない。 */
const typeName = async (from: string, to: string) => {
  const look = await openStampPart('カードの見た目')
  fireEvent.change(within(look).getByDisplayValue(from), { target: { value: to } })
  return look
}
const press = (box: HTMLElement, name: string) => fireEvent.click(within(box).getByRole('button', { name }))
const closed = (name: string) => waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
/** まだカードが無い店で、窓の［保存する］で下書きに入れる。 */
const draftName = async (from: string, to: string) => { press(await typeName(from, to), '保存する'); await closed('カードの見た目') }
const unsavedNote = () => document.querySelector('[data-form-save-status][data-dirty="true"]')
const start = () => screen.getByRole('button', { name: 'このカードを始める' })
const unload = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented }
const leave = () => { const link = document.createElement('a'); link.href = '/tags'; link.textContent = 'タグへ'; document.body.append(link); fireEvent.click(link); link.remove() }
const emptyCards = () => fx.cards.mockResolvedValue({ success: true, data: [] })

it('未作成の初期表示はそのまま始められると伝え、離脱を妨げない', async () => {
  emptyCards()
  render(<VisitStampsV8 />)
  expect(within(await rows()).getByText(/^来店スタンプカード・/)).toBeTruthy()
  expect(screen.queryByText(START_NOTE)).not.toBeNull()
  expect(unsavedNote()).toBeNull()
  expect(start().hasAttribute('disabled')).toBe(false)
  expect(unload()).toBe(false)
  expect(fx.create).not.toHaveBeenCalled()
})

it('未作成のキャンセルは初期値へ戻し、離脱の確認を残さない', async () => {
  emptyCards()
  render(<VisitStampsV8 />)
  await draftName('来店スタンプカード', '入力中のカード')
  expect(within(await rows()).getByText(/^入力中のカード・/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(within(await rows()).getByText(/^来店スタンプカード・/)).toBeTruthy()
  expect(unsavedNote()).toBeNull()
  expect(unload()).toBe(false)
  expect(fx.create).not.toHaveBeenCalled()
})

it('未作成でも入力したら離脱を確認し、留まると入力を保ち、確定後だけ移る', async () => {
  emptyCards()
  render(<VisitStampsV8 />)
  await draftName('来店スタンプカード', '入力中のカード')
  expect(unsavedNote()).not.toBeNull()
  expect(unload()).toBe(true)
  leave()
  expect(screen.queryByRole('dialog')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect(screen.queryByText(/^入力中のカード・/)).not.toBeNull()
  expect(fx.push).not.toHaveBeenCalled()
  leave()
  fireEvent.click(screen.getByRole('button', { name: '保存せずに移る' }))
  expect(fx.push).toHaveBeenCalledWith('/tags')
  expect(fx.create).not.toHaveBeenCalled()
})

it('未作成の入力を初期値に戻せば変更の案内と離脱確認を消し、そのまま始められる', async () => {
  emptyCards()
  render(<VisitStampsV8 />)
  await draftName('来店スタンプカード', '別のカード')
  expect(unload()).toBe(true)
  await draftName('別のカード', '来店スタンプカード')
  expect(unsavedNote()).toBeNull()
  expect(screen.queryByText(START_NOTE)).not.toBeNull()
  expect(unload()).toBe(false)
  expect(start().hasAttribute('disabled')).toBe(false)
})

it('未作成の設定変更も離脱確認の対象となり、タブを往復して保持する', async () => {
  emptyCards()
  render(<VisitStampsV8 />)
  const look = await openStampPart('カードの見た目')
  expect(within(look).getByText(/まだお客さまには出ません/)).toBeTruthy()
  fireEvent.change(within(look).getByRole('textbox', { name: '使い方の説明' }), { target: { value: 'ご来店ごとに押します' } })
  press(look, '保存する')
  await closed('カードの見た目')
  expect(unload()).toBe(true)
  fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'カードの設定' }))
  expect(within(await openStampPart('カードの見た目')).getByDisplayValue('ご来店ごとに押します')).toBeTruthy()
  expect(unsavedNote()).not.toBeNull()
  expect(fx.create).not.toHaveBeenCalled()
})

it('保存済みカードは窓で変えた時だけ離脱を確認し、破棄すると保存した内容へ戻る', async () => {
  render(<VisitStampsV8 />)
  await rows()
  expect(screen.queryByText(START_NOTE)).toBeNull()
  expect(screen.queryByRole('button', { name: 'このカードを始める' })).toBeNull()
  expect(unload()).toBe(false)
  const look = await typeName(card.name, '更新したカード')
  expect(within(look).getByText(/お客さまのカードにすぐ反映されます/)).toBeTruthy()
  expect(unload()).toBe(true)
  press(look, 'キャンセル')
  fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
  await closed('カードの見た目')
  expect(within(await rows()).getByText(/^然 来店スタンプカード・/)).toBeTruthy()
  expect(unload()).toBe(false)
  expect(fx.save).not.toHaveBeenCalled()
})

it('未作成の設定で始めたらカードを読み直し、始める帯と未保存の案内を消す', async () => {
  const saved = { ...card, name: '新しいカード' }
  fx.cards.mockResolvedValueOnce({ success: true, data: [] }).mockResolvedValue({ success: true, data: [saved] })
  fx.create.mockResolvedValue({ success: true, data: saved })
  render(<VisitStampsV8 />)
  await draftName('来店スタンプカード', saved.name)
  fireEvent.click(start())
  await waitFor(() => expect(fx.create).toHaveBeenCalledWith(expect.objectContaining({ name: saved.name, accountIds: ['acc-1'], active: true, expectedVersion: 0 })))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'このカードを始める' })).toBeNull())
  expect(screen.queryByText(START_NOTE)).toBeNull()
  expect(unsavedNote()).toBeNull()
  await waitFor(() => expect(unload()).toBe(false))
})

it('未作成の保存失敗は入力と離脱確認を保ち、成功まで勝手に移らない', async () => {
  emptyCards()
  // はっきり断られた（4xx）時は失敗の知らせを出す。状態の無い失敗は結果が分からない扱いで、帯だけになる。
  fx.create.mockRejectedValue(Object.assign(new Error('保存できませんでした。'), { status: 422 }))
  render(<VisitStampsV8 />)
  await draftName('来店スタンプカード', '保存待ちのカード')
  fireEvent.click(start())
  await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('保存できませんでした。', expect.anything()))
  expect(within(await rows()).getByText(/^保存待ちのカード・/)).toBeTruthy()
  expect(unload()).toBe(true)
  expect(fx.push).not.toHaveBeenCalled()
})

it.each(['empty', 'saved'] as const)('カードの%s初期値は描画が落ち着いても変更として扱わない', async kind => {
  if (kind === 'empty') emptyCards()
  render(<VisitStampsV8 />)
  await screen.findByText(kind === 'empty' ? /^来店スタンプカード・/ : /^然 来店スタンプカード・/)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(unsavedNote()).toBeNull()
  expect(unload()).toBe(false)
})

it('取得待ちの間は未作成かどうかを断定せず、保存操作も出さない', () => {
  fx.cards.mockReturnValue(new Promise(() => {}))
  render(<VisitStampsV8 />)
  expect(screen.queryByText(START_NOTE)).toBeNull()
  expect(unsavedNote()).toBeNull()
  expect(screen.queryByRole('button', { name: 'このカードを始める' })).toBeNull()
  expect(unload()).toBe(false)
})

it.each(['viewer', 'staff'])('役割%sは設定を変えられず、初期値で離脱を妨げない', async role => {
  emptyCards(); fx.role = role
  render(<VisitStampsV8 />)
  const look = await openStampPart('カードの見た目')
  expect(within(look).getByDisplayValue('来店スタンプカード').hasAttribute('readonly')).toBe(true)
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
  expect(within(look).queryByText(/保存すると|保存しても/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'このカードを始める' })).toBeNull()
  expect(unload()).toBe(false)
})

const pickTwelve = async () => {
  const look = await openStampPart('カードの見た目')
  fireEvent.click(within(look).getByRole('button', { name: 'マスの数' }))
  fireEvent.click(screen.getByRole('button', { name: '12 個' }))
  press(look, '保存する')
}

it('公開中カードのマス数を変える場合だけ、カードの方式に合わせた影響を確認して保存する', async () => {
  fx.cards.mockResolvedValue({ success: true, data: [{ ...card, rewardRule: 'milestone' as const }], milestoneEnabled: true })
  fx.save.mockResolvedValue({ success: true, data: { ...card, rewardRule: 'milestone' as const, version: 4, expectedVersion: 4 } })
  render(<VisitStampsV8 />)
  await pickTwelve()
  const dialog = screen.getByRole('dialog', { name: 'マスの数を変更しますか？' })
  expect(within(dialog).getByText('次に発行するカードから変わります。お客さまが今持っているカードは、そのままです。マスより多い個数を必要とする特典は、新しいマスの数に合わせて変わります。')).toBeTruthy()
  expect(dialog.textContent).not.toContain('マス表示が変わります')
  expect(fx.save).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: '変更して保存する' }))
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
  expect(fx.save.mock.calls[0][1].settings.slotCount).toBe(12)
  expect(fx.save.mock.calls[0][1].rewardRule).toBe('milestone')
  await closed('カードの見た目')
})

it('残高方式の公開中カードでマス数を変える確認窓は、即時反映の案内文を出す', async () => {
  render(<VisitStampsV8 />)
  await pickTwelve()
  const dialog = screen.getByRole('dialog', { name: 'マスの数を変更しますか？' })
  expect(within(dialog).getByText('お客さまのカードのマス表示が変わります。マスより多い個数を必要とする特典は、新しいマスの数に合わせて変わります。')).toBeTruthy()
  expect(dialog.textContent).not.toContain('次に発行するカードから変わります')
})

it('確認を取り消すと保存せず、窓と入力したマス数を保持する', async () => {
  render(<VisitStampsV8 />)
  await pickTwelve()
  fireEvent.click(within(screen.getByRole('dialog', { name: 'マスの数を変更しますか？' })).getByRole('button', { name: 'キャンセル' }))
  expect(fx.save).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'マスの数' }).textContent).toContain('12')
})

it('停止中カードのマス数変更は確認なしで保存する', async () => {
  fx.cards.mockResolvedValue({ success: true, data: [{...card, active:false}] })
  render(<VisitStampsV8 />)
  await pickTwelve()
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('dialog', { name: 'マスの数を変更しますか？' })).toBeNull()
})

it('公開中でもマス数以外の変更は確認なしで保存する', async () => {
  render(<VisitStampsV8 />)
  press(await typeName(card.name, '新しい名前'), '保存する')
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('dialog', { name: 'マスの数を変更しますか？' })).toBeNull()
  await closed('カードの見た目')
})

it('会員ランクの編集は上の窓で開き、キャンセルしてから変更をまとめて保存できる', async () => {
  fx.cards.mockResolvedValue({ success: true, data: [{ ...card, settings: { ...card.settings, rankMultipliers: [{ tagName: '常連', multiplier: 2 }] } }] })
  render(<VisitStampsV8 />)
  let bonus = await openStampPart('ボーナス・倍率')
  const toggle = () => screen.getByRole('switch', { name: '会員ランクの倍率を使う' })
  fireEvent.click(toggle())
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle())
  let dialog = await screen.findByRole('dialog', { name: '会員ランクの倍率' })
  expect(within(dialog).getAllByRole('button', { name: 'キャンセル' })).toHaveLength(1)
  expect(within(dialog).getAllByRole('button', { name: '変更する' })).toHaveLength(1)
  press(dialog, 'キャンセル')
  await closed('会員ランクの倍率')
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  press(bonus, 'キャンセル')
  fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
  await closed('ボーナス・倍率')
  bonus = await openStampPart('ボーナス・倍率')
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '会員ランクの倍率のその他操作' }))
  fireEvent.click(await screen.findByText('ランクと倍率を変更する'))
  dialog = await screen.findByRole('dialog', { name: '会員ランクの倍率' })
  fireEvent.change(within(dialog).getByLabelText('倍率'), { target: { value: '3' } })
  press(dialog, '変更する')
  expect(unload()).toBe(true)
  await closed('会員ランクの倍率')
  press(bonus, '保存する')
  await waitFor(() => expect(fx.save).toHaveBeenCalled())
  expect(JSON.stringify(fx.save.mock.calls)).toContain('"multiplier":3')
})

it('始める帯は、カードが無い店の設定タブだけに出す', async () => {
  emptyCards()
  const created = render(<VisitStampsV8 />)
  await rows()
  expect(start().closest('[data-shared-part="sticky-bar"]')?.textContent).toContain(START_NOTE)
  fireEvent.click(screen.getByRole('tab', { name: /紙のカードの移行/ }))
  expect(screen.queryByText(START_NOTE)).toBeNull()
  created.unmount()
  window.history.replaceState(null, '', '/visit-stamps')
  fx.cards.mockResolvedValue({ success: true, data: [card] })
  render(<VisitStampsV8 />)
  await rows()
  expect(document.querySelector('[data-shared-part="sticky-bar"]')).toBeNull()
})

it('ほかの人が先に保存していたら窓を閉じ、比べる・読み直すの知らせを出す', async () => {
  fx.save.mockRejectedValue(Object.assign(new Error('ほかの人が先に保存しました。'), { status: 409 }))
  render(<VisitStampsV8 />)
  press(await typeName(card.name, '新しい名前'), '保存する')
  expect(await screen.findByText('ほかの人が来店スタンプを先に保存しました')).toBeTruthy()
  await closed('カードの見た目')
  // 送れなかった内容を「変更なし」と扱わず、開き直して保存すればもう一度送る。
  const again = await openStampPart('カードの見た目')
  expect(within(again).getByDisplayValue('新しい名前')).toBeTruthy()
  press(again, '保存する')
  await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(2))
})

it('画像の登録中に窓を閉じたら、あとから届いた画像を下書きに入れない', async () => {
  let finish!: (value: unknown) => void
  fx.uploadImage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  render(<VisitStampsV8 />)
  const look = await openStampPart('カードの見た目')
  fireEvent.change(within(look).getByLabelText('背景画像を追加（ファイル）'), { target: { files: [new File(['image'], 'card.png', { type: 'image/png' })] } })
  await waitFor(() => expect(fx.uploadImage).toHaveBeenCalled())
  press(look, 'キャンセル')
  await closed('カードの見た目')
  await act(async () => { finish({ success: true, data: { url: 'https://example.test/images/late.png' } }) })
  expect(unload()).toBe(false)
  press(await typeName(card.name, '新しい名前'), '保存する')
  await waitFor(() => expect(fx.save).toHaveBeenCalled())
  expect(JSON.stringify(fx.save.mock.calls)).not.toContain('late.png')
})

it('別の窓に誤りがあって移った時も、破棄すれば保存してある内容へ戻る', async () => {
  fx.cards.mockResolvedValue({ success: true, data: [{ ...card, settings: { ...card.settings, completion: 'next_card', nextCardId: 'gone' } }] })
  render(<VisitStampsV8 />)
  press(await typeName(card.name, '変えかけの名前'), '保存する')
  const rewards = await screen.findByRole('dialog', { name: '特典' })
  press(rewards, 'キャンセル')
  fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
  await closed('特典')
  expect(within(await rows()).getByText(/^然 来店スタンプカード・/)).toBeTruthy()
  expect(unload()).toBe(false)
  expect(fx.save).not.toHaveBeenCalled()
})

it('窓を開いたまま店が替わったら窓を閉じ、前の店の入力を持ち込まない', async () => {
  fx.cards.mockResolvedValue({ success: true, data: [card, { ...card, id: 'card-2', name: '渋谷のカード', accountIds: ['acc-2'] }] })
  const view = render(<VisitStampsV8 />)
  await typeName(card.name, '銀座だけの名前')
  fx.accountId = 'acc-2'
  view.rerender(<VisitStampsV8 />)
  await closed('カードの見た目')
  expect(within(await rows()).getByText(/^渋谷のカード・/)).toBeTruthy()
  expect(screen.queryByText(/銀座だけの名前/)).toBeNull()
  expect(unload()).toBe(false)
})

it('保存中は、特典・ボーナス・たまり方の窓の追加や入力も止める', async () => {
  fx.save.mockImplementation(() => new Promise(() => {}))
  const locked = (node: HTMLElement) => (node as HTMLInputElement).disabled || (node as HTMLInputElement).readOnly === true
  const first = render(<VisitStampsV8 />)
  const bonus = await openStampPart('ボーナス・倍率')
  const receipt = within(bonus).getByRole('spinbutton', { name: 'カードを受け取った時のボーナス' })
  fireEvent.change(receipt, { target: { value: '2' } })
  press(bonus, '保存する')
  await waitFor(() => expect(locked(receipt)).toBe(true))
  expect(locked(within(bonus).getByRole('button', { name: '倍率を足す' }))).toBe(true)
  first.unmount()
  render(<VisitStampsV8 />)
  const earn = await openStampPart('たまり方')
  fireEvent.click(within(earn).getByRole('radio', { name: '会計の金額で' }))
  press(earn, '保存する')
  await waitFor(() => expect(locked(within(earn).getByRole('radio', { name: '会計の金額で' }))).toBe(true))
})

it('店頭のQRの行は、カードを始めてから出す', async () => {
  emptyCards()
  render(<VisitStampsV8 />)
  expect(within(await rows()).queryByRole('button', { name: /^店頭のQR/ })).toBeNull()
})
