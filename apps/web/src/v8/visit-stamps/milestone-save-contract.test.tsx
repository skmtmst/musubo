// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { openStampPart } from '@/test-utils/visit-stamp-part'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  role: 'owner' as string | null,
  cards: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  nextTier: vi.fn(),
  paperRequests: vi.fn(),
  reviewPaper: vi.fn(),
  wallet: vi.fn(),
  grant: vi.fn(),
  reverse: vi.fn(),
  setPin: vi.fn(),
  pins: vi.fn(async () => ({ success: true, data: [] })),
  current: vi.fn(async () => ({
    success: true,
    data: { cardId: 'c', cardName: 'c', tier: null, balance: 0, slots: null, hasWallet: false },
  })),
  revoke: vi.fn(),
  friendsList: vi.fn(),
  friendsGet: vi.fn(),
  staffList: vi.fn(),
  entries: vi.fn(),
  paperPhoto: vi.fn(),
  uploadImage: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.accountId,
    accounts: [{ id: 'acc-1', name: '銀座店' }],
  }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fx.role,
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('@/components/shared/toast', () => ({
  ...(() => {
    const notifyToast = vi.fn()
    return { notifyToast, notifySaved: notifyToast }
  })(),
}))
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useRouter: () => ({ push: fx.push, replace: fx.replace, back: vi.fn() }),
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
    notificationSettings: vi.fn(async () => ({ success: true, data: { version: 0, enabled: false, enabledAt: null, consumesMessages: 1, preview: { normal: '通常の見本', reward: '特典の見本' } } })),
    saveNotificationSettings: vi.fn(),
    storefrontQr: vi.fn(async () => ({ success: true, data: null })),
    cards: fx.cards,
    save: fx.save,
    create: fx.create,
    nextTier: fx.nextTier,
    paperRequests: fx.paperRequests,
    reviewPaper: fx.reviewPaper,
    wallet: fx.wallet,
    grant: fx.grant,
    reverse: fx.reverse,
    setPin: fx.setPin,
    pins: fx.pins,
    current: fx.current,
    revoke: fx.revoke,
    entries: fx.entries,
    paperPhoto: fx.paperPhoto,
  },
}))
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    friends: { list: fx.friendsList, get: fx.friendsGet },
    staff: { list: fx.staffList },
    uploads: { image: fx.uploadImage },
  },
  describeSaveFailure: (e: unknown) => (e instanceof Error ? e.message : '保存できませんでした。'),
}))

import { flushListUrlState } from '@/components/shared/list-url-state'
import VisitStampsV8 from './visit-stamps'
import { forgetAllCardCreateKeys, forgetUnsettledWrites } from './unsettled-writes'

const baseCard = {
  id: 'card-1',
  name: '来店スタンプカード',
  accountIds: ['acc-1'],
  active: true,
  version: 2,
  expectedVersion: 2,
  settings: {
    mode: 'visit' as const,
    amountUnit: 1000,
    maxPerVisit: 3,
    firstVisitBonus: 1,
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
  vi.clearAllMocks()
  fx.paperRequests.mockResolvedValue({ success: true, data: [] })
  fx.friendsList.mockResolvedValue({ success: true, data: { items: [] } })
  fx.friendsGet.mockResolvedValue({ success: true, data: { id: 'f1', displayName: '見本 花子' } })
  fx.staffList.mockResolvedValue({ success: true, data: [{ id: 's1', name: '店員', role: 'owner' }] })
  fx.entries.mockResolvedValue({ success: true, data: { items: [], total: 0, page: 1, pageSize: 20 } })
})

afterEach(() => cleanup())

describe('カードの方式に応じた保存指定と案内文の出し分け', () => {
  it('使っても残る方式のカードを保存・次の種類を追加するときは rewardRule に milestone を載せて送る', async () => {
    const milestoneCard = { ...baseCard, rewardRule: 'milestone' as const }
    fx.cards.mockResolvedValue({ success: true, data: [milestoneCard], milestoneEnabled: true })
    fx.save.mockResolvedValue({ success: true, data: { ...milestoneCard, name: '更新カード', version: 3 } })
    fx.nextTier.mockResolvedValue({
      success: true,
      data: {
        card: { ...milestoneCard, version: 3 },
        nextCard: { ...milestoneCard, id: 'card-silver', version: 1 },
      },
    })

    render(<VisitStampsV8 />)
    const look = await openStampPart('カードの見た目')
    fireEvent.change(within(look).getByDisplayValue('来店スタンプカード'), { target: { value: '更新カード' } })
    fireEvent.click(within(look).getByRole('button', { name: '保存する' }))

    await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))
    expect(fx.save.mock.calls[0][1]).toMatchObject({
      name: '更新カード',
      rewardRule: 'milestone',
      expectedVersion: 2,
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'カードの見た目' })).toBeNull())

    const rewards = await openStampPart('特典')
    expect(within(rewards).getByText('使ってもスタンプは減らない')).toBeTruthy()
    expect(within(rewards).getByText('使うか次のスタンプで新カード')).toBeTruthy()
    fireEvent.click(within(rewards).getByRole('button', { name: 'ゴールしたら' }))
    fireEvent.click(await screen.findByRole('radio', { name: '次の種類（シルバー）にする' }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    fireEvent.click(within(rewards).getByRole('button', { name: '保存する' }))

    await waitFor(() => expect(fx.nextTier).toHaveBeenCalledTimes(1))
    expect(fx.nextTier.mock.calls[0][1]).toMatchObject({
      card: { rewardRule: 'milestone' },
      next: { rewardRule: 'milestone' },
    })
  })

  it('旗が有効な未作成店舗では、新規カードの案内文と作成送信を使っても残る方式にする', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [], milestoneEnabled: true })
    fx.create.mockResolvedValue({
      success: true,
      data: { ...baseCard, rewardRule: 'milestone' as const, version: 1 },
    })

    render(<VisitStampsV8 />)
    const rewards = await openStampPart('特典')
    expect(within(rewards).getByText('使うか次のスタンプで新カード')).toBeTruthy()
    fireEvent.click(within(rewards).getByRole('button', { name: 'ゴールしたらの説明' }))
    expect(
      await screen.findByText(
        'ゴールの特典を使うか、次にスタンプが付くと、次のカードになります。使っていない特典は、前のカードの期限まで使えます。',
      ),
    ).toBeTruthy()
    fireEvent.click(within(rewards).getByRole('button', { name: 'キャンセル' }))

    fireEvent.click(await screen.findByRole('button', { name: 'このカードを始める' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    expect(fx.create.mock.calls[0][0]).toMatchObject({ rewardRule: 'milestone' })
  })

  it('旗が無効で残高方式のカードでは、特典・ゴール・取り消し確認・新規作成を残高方式の文と指定に保つ', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [baseCard], milestoneEnabled: false })
    fx.entries.mockResolvedValue({
      success: true,
      data: {
        items: [
          {
            id: 'v-1',
            cardId: 'card-1',
            friendId: 'f1',
            accountId: 'acc-1',
            kind: 'visit',
            delta: 1,
            actorId: null,
            reason: '',
            createdAt: '2026-01-13T03:05:00.000Z',
            originalId: null,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    })

    const view = render(<VisitStampsV8 />)
    const rewards = await openStampPart('特典')
    expect(within(rewards).getByText('使うとスタンプが 5 個へる')).toBeTruthy()
    expect(within(rewards).getByText('使ったら新しいカードへ')).toBeTruthy()
    fireEvent.click(within(rewards).getByRole('button', { name: 'ゴールしたらの説明' }))
    expect(
      await screen.findByText('ゴールの特典を使うと、次のカードを受け取れます。選んだカードの名前が欄に出ます。'),
    ).toBeTruthy()
    fireEvent.click(within(rewards).getByRole('button', { name: 'キャンセル' }))

    fireEvent.click(screen.getByRole('tab', { name: 'スタンプ履歴' }))
    const table = await screen.findByRole('table', { name: 'スタンプ履歴' })
    fireEvent.click(within(table).getByRole('button', { name: /記録のその他操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'この記録を取り消す' }))
    const visitDialog = await screen.findByRole('alertdialog', { name: '記録を取り消す' })
    expect(
      within(visitDialog).getByText('スタンプの数を元に戻します。取り消したことも記録に残ります。'),
    ).toBeTruthy()
    expect(visitDialog.textContent).not.toContain('使用済みのままです')
    view.unmount()
  })

  it('旗が無効な未作成店舗では、残高方式の案内文のまま rewardRule を付けずに作成する', async () => {
    fx.cards.mockResolvedValue({ success: true, data: [], milestoneEnabled: false })
    fx.create.mockResolvedValue({ success: true, data: { ...baseCard, version: 1 } })
    render(<VisitStampsV8 />)
    const rewards = await openStampPart('特典')
    expect(within(rewards).getByText('使ったら新しいカードへ')).toBeTruthy()
    fireEvent.click(within(rewards).getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(await screen.findByRole('button', { name: 'このカードを始める' }))
    await waitFor(() => expect(fx.create).toHaveBeenCalledTimes(1))
    expect(fx.create.mock.calls[0][0].rewardRule).toBeUndefined()
  })
})
