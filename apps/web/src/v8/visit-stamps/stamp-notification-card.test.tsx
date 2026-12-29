// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VisitStampStoreGroupCard } from '@line-crm/shared'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  role: 'owner' as string | null,
  notificationSettings: vi.fn(),
  saveNotificationSettings: vi.fn(),
  cards: vi.fn(),
  groupCard: vi.fn(),
  saveStoreRules: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  paperRequests: vi.fn(),
  reviewPaper: vi.fn(),
  entries: vi.fn(),
  pins: vi.fn(async () => ({ success: true, data: [] })),
  friendsList: vi.fn(),
  friendsGet: vi.fn(),
  staffList: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.accountId,
    accounts: [
      { id: 'acc-1', name: '見本 銀座店' },
      { id: 'acc-2', name: '見本 渋谷店' },
    ],
  }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fx.role,
  useStaffIdentity: () => ({ accountScope: 'all' }),
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/components/shared/toast', () => {
  const notifyToast = vi.fn()
  return { notifyToast, notifySaved: notifyToast }
})
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useRouter: () => ({ push: vi.fn(), replace: fx.replace, back: vi.fn() }),
    usePathname: () => '/visit-stamps',
    useSearchParams: () => {
      const search = useSyncExternalStore(
        listener => {
          window.addEventListener('popstate', listener)
          return () => window.removeEventListener('popstate', listener)
        },
        () => window.location.search,
      )
      return new URLSearchParams(search)
    },
  }
})
vi.mock('@/lib/visit-stamps-api', () => ({
  visitStampsApi: {
    notificationSettings: fx.notificationSettings,
    saveNotificationSettings: fx.saveNotificationSettings,
    cards: fx.cards,
    groupCard: fx.groupCard,
    saveStoreRules: fx.saveStoreRules,
    save: fx.save,
    create: fx.create,
    paperRequests: fx.paperRequests,
    reviewPaper: fx.reviewPaper,
    entries: fx.entries,
    pins: fx.pins,
    storefrontQr: vi.fn(async () => ({ success: true, data: null })),
    current: vi.fn(async () => ({
      success: true,
      data: { cardId: 'card-1', cardName: 'c', tier: null, balance: 0, slots: null, hasWallet: false },
    })),
  },
  visitStampMilestoneApi: {},
}))
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    friends: { list: fx.friendsList, get: fx.friendsGet },
    staff: { list: fx.staffList },
    uploads: { image: vi.fn() },
  },
  describeSaveFailure: (e: unknown) => (e instanceof Error ? e.message : '保存できませんでした。'),
}))

import { flushListUrlState } from '@/components/shared/list-url-state'
import { notifyToast } from '@/components/shared/toast'
import { StampNotificationCard, useStampNotificationSettings } from './stamp-notification-card'
import VisitStampsV8 from './visit-stamps'
import { forgetAllCardCreateKeys, forgetUnsettledWrites } from './unsettled-writes'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeSettingsResponse = (
  enabled: boolean,
  version: number,
  normal = 'サーバー見本（通常）：スタンプが1個たまりました。',
  reward = 'サーバー見本（特典）：ゴール特典に届きました。',
) => ({
  success: true as const,
  data: {
    version,
    enabled,
    enabledAt: enabled ? '2026-12-28T12:00:00.000Z' : null,
    consumesMessages: 1,
    preview: { normal, reward },
  },
})

const baseCard = {
  id: 'card-1',
  name: '見本 来店スタンプカード',
  accountIds: ['acc-1', 'acc-2'],
  active: true,
  version: 2,
  expectedVersion: 2,
  settings: {
    mode: 'visit' as const,
    amountUnit: 1000,
    maxPerVisit: 3,
    firstVisitBonus: 0,
    expiryMonths: 6,
    timezone: 'Asia/Tokyo',
    slotCount: 10,
    multipliers: [],
    rankMultipliers: [],
    rewards: [
      { id: 'r1', name: 'ドリンク 1杯', stamps: 5 },
      { id: 'r2', name: 'デザート 1品', stamps: 10 },
    ],
  },
}

beforeEach(() => {
  fx.accountId = 'acc-1'
  fx.role = verifiedStaffRole('owner')
  forgetUnsettledWrites()
  forgetAllCardCreateKeys()
  flushListUrlState()
  window.history.replaceState(null, '', '/visit-stamps')
  fx.replace.mockImplementation((href: string) => {
    window.history.replaceState(null, '', href)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  fx.notificationSettings.mockResolvedValue(makeSettingsResponse(false, 0))
  fx.saveNotificationSettings.mockImplementation(async (_accountId: string, enabled: boolean, expectedVersion: number) =>
    makeSettingsResponse(enabled, expectedVersion + 1),
  )
  fx.cards.mockResolvedValue({ success: true, data: [baseCard] })
  fx.groupCard.mockResolvedValue({ success: true, data: null })
  fx.paperRequests.mockResolvedValue({ success: true, data: [] })
  fx.reviewPaper.mockResolvedValue({ success: true, data: { id: 'p1', status: 'approved' } })
  fx.entries.mockResolvedValue({ success: true, data: { items: [], total: 0, page: 1, pageSize: 20 } })
  fx.friendsList.mockResolvedValue({
    success: true,
    data: { items: [{ id: 'f1', displayName: 'みさき', metadata: { name: '見本 花子' } }] },
  })
  fx.friendsGet.mockResolvedValue({ success: true, data: { id: 'f1', displayName: 'みさき' } })
  fx.staffList.mockResolvedValue({ success: true, data: [{ id: 's1', name: '田村', role: 'staff' }] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('スタンプが増えたら LINE で知らせる（管理画面）', () => {
  it('最初はオフで送信枠1通の説明を出し、オンにすると API の preview（normal・reward）をそのまま見本に出す', async () => {
    render(<VisitStampsV8 />)
    const section = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    const toggle = await within(section).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(within(section).getByText(/送るたびに LINE の送信枠を 1 通使います/)).toBeTruthy()
    expect(screen.queryByText('サーバー見本（通常）：スタンプが1個たまりました。')).toBeNull()

    fireEvent.click(toggle)
    await waitFor(() => expect(fx.saveNotificationSettings).toHaveBeenCalledWith('acc-1', true, 0))
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    // 設定カードの中と右のスマホ見本の両方に API の preview 文面がそのまま出る
    expect(within(section).getByText('サーバー見本（通常）：スタンプが1個たまりました。')).toBeTruthy()
    expect(within(section).getByText('サーバー見本（特典）：ゴール特典に届きました。')).toBeTruthy()
    const previewAside = screen.getByRole('complementary', { name: 'お客さまの見え方' })
    expect(within(previewAside).getByText('サーバー見本（通常）：スタンプが1個たまりました。')).toBeTruthy()
    expect(within(previewAside).getByText('サーバー見本（特典）：ゴール特典に届きました。')).toBeTruthy()
  })

  it('使うと減る方式・特典に届く方式・グループ共通カードの参加店のすべてでその店の通知設定を出せる', async () => {
    // 1. 特典に届く方式（milestone）
    fx.cards.mockResolvedValueOnce({
      success: true,
      milestoneEnabled: true,
      data: [{ ...baseCard, rewardRule: 'milestone' as const }],
    })
    const first = render(<VisitStampsV8 />)
    expect(await screen.findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })).toBeTruthy()
    first.unmount()

    // 2. グループ共通カードの参加店
    const group: VisitStampStoreGroupCard = {
      id: 'g-1',
      name: '見本 グループ共通カード',
      active: true,
      version: 2,
      policy: {
        minAmountUnit: 500,
        maxAmountUnit: 2000,
        allowVisitMode: true,
        allowStoreRewards: true,
        maxStampsPerVisit: 10,
      },
      settings: { ...baseCard.settings, completion: 'repeat', nextCardId: null },
      store: {
        accountId: 'acc-1',
        rules: {
          mode: 'visit',
          amountUnit: 1000,
          maxPerVisit: 3,
          maxStackedStamps: 3,
          stackingOrder: 'bonus_then_multipliers',
          stampInterval: { mode: 'none' },
          firstVisitBonus: 0,
          receiptBonus: 0,
          multipliers: [],
          rankMultipliers: [],
          rewards: [],
        },
        transferMode: 'move',
        version: 5,
        joinedAt: '2026-12-27',
      },
    }
    fx.cards.mockResolvedValueOnce({
      success: true,
      milestoneEnabled: true,
      data: [{ ...baseCard, id: 'g-1', name: group.name, rewardRule: 'milestone' as const, shared: true }],
    })
    fx.groupCard.mockResolvedValueOnce({ success: true, data: group })
    render(<VisitStampsV8 />)
    expect(await screen.findByRole('button', { name: /グループ共通のカード/ })).toBeTruthy()
    const toggle = await screen.findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    fireEvent.click(toggle)
    await waitFor(() => expect(fx.saveNotificationSettings).toHaveBeenCalledWith('acc-1', true, 0))
  })

  it('保存で 409 が返ったらスイッチを保存済みの値に戻し、競合の知らせから最新を読み直して続けられる', async () => {
    fx.notificationSettings
      .mockResolvedValueOnce(makeSettingsResponse(false, 1))
      .mockResolvedValueOnce(makeSettingsResponse(true, 2))
    const conflictError = Object.assign(new Error('ほかの人が先に設定を保存しました'), { status: 409 })
    fx.saveNotificationSettings.mockRejectedValueOnce(conflictError)

    render(<VisitStampsV8 />)
    const section = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    const toggle = await within(section).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(toggle)
    await waitFor(() => expect(fx.saveNotificationSettings).toHaveBeenCalledWith('acc-1', true, 1))

    // 409 後は保存済みの false に戻り、共通の競合の帯が出る
    expect(await within(section).findByText('ほかの人が通知の設定を先に保存しました')).toBeTruthy()
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    // 最新（version=2, enabled=true）を読み直すと競合の帯が消え、次の保存は expectedVersion=2 で送る
    fireEvent.click(within(section).getByRole('button', { name: /最新を読み込んで続ける/ }))
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(within(section).queryByText('ほかの人が通知の設定を先に保存しました')).toBeNull()

    fx.saveNotificationSettings.mockResolvedValueOnce(makeSettingsResponse(false, 3))
    fireEvent.click(toggle)
    await waitFor(() => expect(fx.saveNotificationSettings).toHaveBeenLastCalledWith('acc-1', false, 2))
  })

  it('保存に失敗したらスイッチを保存済みの値へ戻して理由を出し、保存中の連打で2回送らない', async () => {
    const inflight = deferred<ReturnType<typeof makeSettingsResponse>>()
    fx.saveNotificationSettings.mockReturnValueOnce(inflight.promise)

    render(<VisitStampsV8 />)
    const section = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    const toggle = await within(section).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    // 連打しても PUT は 1 回だけ
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(fx.saveNotificationSettings).toHaveBeenCalledTimes(1)
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    await act(async () => {
      inflight.reject(new Error('通信が混み合っています。少し待ってからやり直してください。'))
    })

    // 保存済みの値（オフ）へ戻り、理由が出る
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(within(section).getByRole('alert').textContent).toContain('通信が混み合っています。少し待ってからやり直してください。')
    expect(screen.queryByText('サーバー見本（通常）：スタンプが1個たまりました。')).toBeNull()
  })

  it('サーバーが切り替えの欄の理由を返したらスイッチの下に出し、店を変えたら残さない', async () => {
    const reason = 'この店では通知をオンにできません。LINE の接続を確かめてください。'
    fx.saveNotificationSettings.mockRejectedValueOnce(Object.assign(new Error('invalid'), { status: 422, fields: { enabled: reason } }))

    const view = render(<VisitStampsV8 />)
    const toggle = await screen.findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    fireEvent.click(toggle)

    expect(await screen.findByText(reason)).toBeTruthy()
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByText('通知の設定を保存できませんでした')).toBeNull()

    fx.accountId = 'acc-2'
    view.rerender(<VisitStampsV8 />)
    await waitFor(() => expect(fx.notificationSettings).toHaveBeenLastCalledWith('acc-2'))
    await screen.findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(screen.queryByText(reason)).toBeNull()
  })

  it('読み込みに失敗した時は「オフ」のスイッチに見せず、状態不明として操作を止めて再読み込みできる', async () => {
    fx.notificationSettings
      .mockRejectedValueOnce(new Error('取得失敗'))
      .mockResolvedValueOnce(makeSettingsResponse(true, 4))

    render(<VisitStampsV8 />)
    const section = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(await within(section).findByText('状態が分かりません')).toBeTruthy()
    expect(within(section).getByText('通知の設定を読み込めませんでした')).toBeTruthy()
    // オフのスイッチに見せない・押せない
    expect(within(section).queryByRole('switch')).toBeNull()
    expect(fx.saveNotificationSettings).not.toHaveBeenCalled()

    fireEvent.click(within(section).getByRole('button', { name: 'もう一度読み込む' }))
    const toggle = await within(section).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(within(section).queryByText('状態が分かりません')).toBeNull()
  })

  it.each(['staff', 'viewer'] as const)('権限が %s の時は灰色の押せないスイッチと理由を出し、保存しない', async (roleName) => {
    fx.role = verifiedStaffRole(roleName)
    fx.notificationSettings.mockResolvedValue(makeSettingsResponse(true, 2))

    render(<VisitStampsV8 />)
    const section = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    const toggle = await within(section).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.getAttribute('aria-disabled')).toBe('true')
    expect(toggle.hasAttribute('data-permission-locked')).toBe(true)

    fireEvent.focus(toggle)
    const expectedReason = roleName === 'viewer' ? /閲覧のみ/ : /オーナー|管理者/
    expect(await screen.findByRole('tooltip')).toBeTruthy()
    expect(screen.getByRole('tooltip').textContent).toMatch(expectedReason)

    fireEvent.click(toggle)
    fireEvent.keyDown(toggle, { key: ' ' })
    expect(fx.saveNotificationSettings).not.toHaveBeenCalled()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('店を切り替えた時に前の店の値や見本を出さず、前の店の遅い返事で上書き・保存もしない', async () => {
    const storeBLoad = deferred<ReturnType<typeof makeSettingsResponse>>()
    const storeASave = deferred<ReturnType<typeof makeSettingsResponse>>()
    fx.notificationSettings.mockImplementation((accountId: string) => {
      if (accountId === 'acc-1') {
        return Promise.resolve(makeSettingsResponse(true, 5, '銀座店の通常見本', '銀座店の特典見本'))
      }
      return storeBLoad.promise
    })
    fx.saveNotificationSettings.mockImplementation((accountId: string) => {
      if (accountId === 'acc-1') return storeASave.promise
      return Promise.resolve(makeSettingsResponse(true, 1, '渋谷店の通常見本', '渋谷店の特典見本'))
    })

    const view = render(<VisitStampsV8 />)
    const sectionA = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    const toggleA = await within(sectionA).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggleA.getAttribute('aria-checked')).toBe('true')
    expect(within(sectionA).getByText('銀座店の通常見本')).toBeTruthy()

    // 銀座店で保存を走らせた途中で渋谷店へ切り替える
    fireEvent.click(toggleA)
    expect(fx.saveNotificationSettings).toHaveBeenCalledWith('acc-1', false, 5)

    fx.accountId = 'acc-2'
    view.rerender(<VisitStampsV8 />)

    // 渋谷店の読み込み完了前でも、銀座店の値・見本・スイッチは一切出ない
    const sectionB = await screen.findByRole('region', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(within(sectionB).queryByText('銀座店の通常見本')).toBeNull()
    expect(within(sectionB).queryByRole('switch')).toBeNull()

    // 銀座店の保存が後から完了しても、渋谷店には反映しない
    await act(async () => {
      storeASave.resolve(makeSettingsResponse(false, 6, '銀座店の通常見本', '銀座店の特典見本'))
    })
    expect(within(sectionB).queryByText('銀座店の通常見本')).toBeNull()

    // 渋谷店の設定（version=0, enabled=false）が届いたら渋谷店の版で保存する
    await act(async () => {
      storeBLoad.resolve(makeSettingsResponse(false, 0, '渋谷店の通常見本', '渋谷店の特典見本'))
    })
    const toggleB = await within(sectionB).findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggleB.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggleB)
    await waitFor(() => expect(fx.saveNotificationSettings).toHaveBeenLastCalledWith('acc-2', true, 0))
  })

  it('同じ部品のまま accountId が切り替わっても、前の店の値・見本・版を引き継がない', async () => {
    function Harness({ accountId }: { accountId: string }) {
      const state = useStampNotificationSettings({
        accountId,
        role: 'owner',
        canManage: true,
        formatFailure: (_caught, fallback) => fallback,
      })
      return <StampNotificationCard state={state} canManage />
    }

    const storeBLoad = deferred<ReturnType<typeof makeSettingsResponse>>()
    const storeASave = deferred<ReturnType<typeof makeSettingsResponse>>()
    fx.notificationSettings.mockImplementation((accountId: string) => {
      if (accountId === 'acc-1') {
        return Promise.resolve(makeSettingsResponse(true, 7, '銀座店の通常見本', '銀座店の特典見本'))
      }
      return storeBLoad.promise
    })
    fx.saveNotificationSettings.mockImplementation((accountId: string) => {
      if (accountId === 'acc-1') return storeASave.promise
      return Promise.resolve(makeSettingsResponse(true, 1, '渋谷店の通常見本', '渋谷店の特典見本'))
    })

    const view = render(<Harness accountId="acc-1" />)
    const toggleA = await screen.findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggleA.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('銀座店の通常見本')).toBeTruthy()

    fireEvent.click(toggleA)
    expect(fx.saveNotificationSettings).toHaveBeenCalledWith('acc-1', false, 7)

    // 再マウント無しで accountId だけ渋谷店に変える
    view.rerender(<Harness accountId="acc-2" />)
    expect(screen.queryByText('銀座店の通常見本')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()

    await act(async () => {
      storeASave.resolve(makeSettingsResponse(false, 8, '銀座店の通常見本', '銀座店の特典見本'))
    })
    expect(screen.queryByText('銀座店の通常見本')).toBeNull()

    await act(async () => {
      storeBLoad.resolve(makeSettingsResponse(false, 0, '渋谷店の通常見本', '渋谷店の特典見本'))
    })
    const toggleB = await screen.findByRole('switch', { name: 'スタンプが増えたら LINE で知らせる' })
    expect(toggleB.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggleB)
    await waitFor(() => expect(fx.saveNotificationSettings).toHaveBeenLastCalledWith('acc-2', true, 0))
  })

  it('紙のカードの申請を承認した時の知らせは、その店の通知設定がオンの時だけ LINE 通知を案内する', async () => {
    window.history.replaceState(null, '', '/visit-stamps?tab=paper')
    fx.paperRequests.mockResolvedValue({
      success: true,
      data: [{ id: 'p1', friend_id: 'f1', photo_url: '', stamps: 7, status: 'pending', created_at: '2026-01-12 11:14:00' }],
    })
    fx.notificationSettings.mockResolvedValueOnce(makeSettingsResponse(false, 0))

    const offView = render(<VisitStampsV8 />)
    fireEvent.click(await screen.findByRole('button', { name: '見本 花子さんの 7個を承認' }))
    await waitFor(() => expect(notifyToast).toHaveBeenCalledWith('7 個をカードに足しました。'))
    offView.unmount()

    vi.mocked(notifyToast).mockClear()
    fx.notificationSettings.mockResolvedValueOnce(makeSettingsResponse(true, 1))
    render(<VisitStampsV8 />)
    await waitFor(() => expect(fx.notificationSettings).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByRole('button', { name: '見本 花子さんの 7個を承認' }))
    await waitFor(() =>
      expect(notifyToast).toHaveBeenCalledWith('7 個をカードに足しました。お客さまに LINE でお知らせします。'),
    )
  })
})
