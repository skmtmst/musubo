// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: 'tab=score',
    adjust: vi.fn(),
    publishRules: vi.fn(),
    rules: vi.fn(),
    friends: vi.fn(),
    friendsV6: vi.fn(),
    earningRulesV6: vi.fn(),
    rewards: vi.fn(),
    adjustmentApprovals: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/mileage',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-a', accounts: [{ id: 'acc-a', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      mileage: {
        ...actual.api.mileage,
        friendsV6: (...args: unknown[]) => fx.friendsV6(...args),
        earningRulesV6: (...args: unknown[]) => fx.earningRulesV6(...args),
        rewards: (...args: unknown[]) => fx.rewards(...args),
        adjustmentApprovals: (...args: unknown[]) => fx.adjustmentApprovals(...args),
      },
      actionScores: {
        ...actual.api.actionScores,
        adjust: (...args: unknown[]) => fx.adjust(...args),
        publishRules: (...args: unknown[]) => fx.publishRules(...args),
        rules: (...args: unknown[]) => fx.rules(...args),
        friends: (...args: unknown[]) => fx.friends(...args),
      },
    },
  }
})

import { ScoreAdjustDialog } from './score'
import MileageV8 from './mileage'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.search = 'tab=score'
  fx.earningRulesV6.mockResolvedValue({ success: true, data: { items: [], pagination: { total: 0 } } })
  fx.rewards.mockResolvedValue({ success: true, data: { rewards: [] } })
  fx.friendsV6.mockResolvedValue({ success: true, data: { balanceSource: 'musubo', items: [], pagination: { total: 0 }, summary: { totalMembers: 0, totalAvailable: 0, expiringSoon: 0 } } })
  fx.adjustmentApprovals.mockResolvedValue({ success: true, data: { items: [] } })
  fx.friends.mockResolvedValue({ success: true, data: { items: [], pagination: { total: 0 }, distribution: { high: 0, normal: 0, low: 0 } } })
  fx.rules.mockResolvedValue({
    success: true,
    data: {
      configured: true,
      status: 'draft',
      currentDraftVersionId: 'dv-1',
      currentPublishedVersionId: null,
      draftConfiguration: {
        rules: [{ id: 'r1', eventType: 'follow', label: '友だち追加', points: 10, enabled: true }],
        bands: { highMin: 80, normalMin: 30 },
      },
      publishedConfiguration: null,
    },
  })
})

afterEach(() => {
  cleanup()
})

describe('行動スコア調整窓のアンマウント・店切替時のロック保持と完了照合', () => {
  it('行動スコアの手動調整通信中に窓が張り直されても古い完了で新しい窓を閉じず、親側ロックで通信完了まで二重送信しない', async () => {
    const holdAdjust = deferred<{ success: boolean }>()
    fx.adjust.mockReturnValue(holdAdjust.promise)
    const onCancel = vi.fn()
    const onCompleted = vi.fn(async () => {})
    const sharedLocks = new Set<string>()

    function Host({ accountId, friendName }: { accountId: string; friendName: string }) {
      return (
        <ScoreAdjustDialog
          key={accountId}
          accountId={accountId}
          friendId="f-1"
          friendName={friendName}
          currentScore={50}
          highMin={80}
          normalMin={30}
          band="normal"
          onCancel={onCancel}
          onCompleted={onCompleted}
          inFlightAdjusts={sharedLocks}
        />
      )
    }

    const view = render(<Host accountId="acc-a" friendName="A店顧客" />)
    fireEvent.change(screen.getByLabelText(/理由/), { target: { value: '調整理由A' } })
    fireEvent.click(screen.getByRole('button', { name: /点減らす/ }))
    await waitFor(() => expect(fx.adjust).toHaveBeenCalledTimes(1))

    view.rerender(<Host accountId="acc-b" friendName="B店顧客" />)
    view.rerender(<Host accountId="acc-a" friendName="A店顧客" />)
    fireEvent.change(screen.getByLabelText(/理由/), { target: { value: '調整理由A2' } })
    fireEvent.click(screen.getByRole('button', { name: /点減らす/ }))
    expect(fx.adjust).toHaveBeenCalledTimes(1)

    view.rerender(<Host accountId="acc-b" friendName="B店顧客" />)
    onCancel.mockClear()
    onCompleted.mockClear()

    await act(async () => {
      holdAdjust.resolve({ success: true })
      await Promise.resolve()
    })

    expect(onCancel).not.toHaveBeenCalled()
    expect(onCompleted).not.toHaveBeenCalled()
  })

  it('実際の親ページ MileageV8 の行動スコアタブでルール公開（publishDraft）の通信中に残高タブへ切り替えて戻し、再度公開を押しても publishRules を2回呼ばない', async () => {
    const holdPublish = deferred<{ success: boolean; data: unknown }>()
    fx.publishRules.mockReturnValue(holdPublish.promise)
    fx.search = 'tab=score'

    const view = render(<MileageV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /スコアのルールを公開/ }))
    fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
    await waitFor(() => expect(fx.publishRules).toHaveBeenCalledTimes(1))

    // 残高タブへ切り替えて ScoreTab（key=tab）をアンマウントし、再び行動スコアタブへ戻す
    fx.search = 'tab=balances'
    view.rerender(<MileageV8 />)
    fx.search = 'tab=score'
    view.rerender(<MileageV8 />)

    fireEvent.click(await screen.findByRole('button', { name: /スコアのルールを公開/ }))
    fireEvent.click(await screen.findByRole('button', { name: '公開する' }))
    expect(fx.publishRules).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdPublish.resolve({ success: true, data: { configured: true, status: 'published', currentDraftVersionId: null, currentPublishedVersionId: 'pv-1', draftConfiguration: null, publishedConfiguration: { rules: [], bands: { highMin: 80, normalMin: 30 } } } })
      await Promise.resolve()
    })
  })
})
