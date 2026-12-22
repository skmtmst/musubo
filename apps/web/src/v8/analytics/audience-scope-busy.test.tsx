// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  push: vi.fn(),
  list: vi.fn(),
  latestRun: vi.fn(),
  run: vi.fn(),
  createResultAudience: vi.fn(),
  fields: vi.fn(),
  runCross: vi.fn(),
  crossResult: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: net.push }),
}))
vi.mock('@/components/shared/list-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: net.push }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: {
        ...actual.api.friendFields,
        list: (...args: unknown[]) => net.fields(...args),
      },
      analytics: {
        ...actual.api.analytics,
        runCross: (...args: unknown[]) => net.runCross(...args),
        crossResult: (...args: unknown[]) => net.crossResult(...args),
        createResultAudience: (...args: unknown[]) => net.createResultAudience(...args),
        v6Funnels: {
          ...actual.api.analytics.v6Funnels,
          list: (...args: unknown[]) => net.list(...args),
          latestRun: (...args: unknown[]) => net.latestRun(...args),
          run: (...args: unknown[]) => net.run(...args),
        },
      },
    },
  }
})
vi.mock('./parts', () => ({
  RANGES: [
    { days: 7, label: '過去7日' },
    { days: 30, label: '過去30日' },
  ],
  downloadCsv: vi.fn(),
  formatAnalyticsDate: vi.fn(() => '10/01'),
  formatAnalyticsDateTime: vi.fn(() => '10/01 12:00'),
  rangeFor: vi.fn(() => ({ from: '2026-10-01', to: '2026-10-31' })),
  useRegisterExport: vi.fn(),
}))
vi.mock('./common', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./common')>()
  return {
    ...actual,
    RangePickerV8: ({
      onChange,
      onRangeChange,
    }: {
      onChange: (days: number) => void
      onRangeChange: (range: { from: string; to: string }) => void
    }) => (
      <div>
        <button type="button" onClick={() => onChange(7)}>
          7日に切り替え
        </button>
        <button type="button" onClick={() => onChange(30)}>
          30日に切り替え
        </button>
        <button type="button" onClick={() => onRangeChange({ from: '2026-10-01', to: '2026-10-10' })}>
          カスタム期間に切り替え
        </button>
      </div>
    ),
  }
})

import { resetListUrlState } from '@/components/shared/list-url-state'
import FunnelV8 from './funnel'
import CrossV8 from './cross'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const measurableRun = {
  runId: 'run-1',
  state: 'available' as const,
  stateReason: null,
  cohortFrom: '2026-10-01T00:00:00.000Z',
  cohortTo: '2026-10-31T00:00:00.000Z',
  dataCutoffAt: '2026-10-31T00:00:00.000Z',
  versionNumber: 1,
  groups: [
    {
      key: 'all',
      label: '全体',
      entrants: 100,
      steps: [
        { stepOrder: 1, label: '友だち追加', reached: 100, conversionFromPrevious: null, droppedAfter: 40, inProgressAfter: 10 },
        { stepOrder: 2, label: '購入完了', reached: 50, conversionFromPrevious: 0.5, droppedAfter: 0, inProgressAfter: 0 },
      ],
    },
  ],
}

beforeEach(() => {
  vi.resetAllMocks()
  // 期間はURLへ遅延保存される。前の試験の確定済み・書きかけを両方捨てる。
  resetListUrlState()
  window.history.replaceState(null, '', '/analytics')
  net.list.mockResolvedValue({
    success: true,
    data: [
      { id: 'f-1', name: '購入ファネル', status: 'active', windowDays: 30, createdAt: '2026-10-01', confirmationRevision: 1, currentVersion: { id: 'v1', versionNumber: 1, createdAt: '2026-10-01' }, migrationState: 'ready' },
      { id: 'f-2', name: '予約ファネル', status: 'active', windowDays: 14, createdAt: '2026-10-01', confirmationRevision: 1, currentVersion: { id: 'v2', versionNumber: 1, createdAt: '2026-10-01' }, migrationState: 'ready' },
    ],
  })
  net.latestRun.mockResolvedValue({ success: true, data: measurableRun })
  net.fields.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  resetListUrlState()
  window.history.replaceState(null, '', '/analytics')
})

describe('ファネルの対象者作成における条件変更時の待ち状態とロック解除', () => {
  it('対象者を作っている途中で期間を変えると audienceBusy が解け、古い通信の完了は新しい条件の待ち状態やロックに触らない', async () => {
    const hold1 = deferred<{ success: boolean; data: { id: string } }>()
    const hold2 = deferred<{ success: boolean; data: { id: string } }>()
    net.createResultAudience.mockReturnValueOnce(hold1.promise).mockReturnValueOnce(hold2.promise)
    const initialRun = deferred<{ success: true; data: typeof measurableRun }>()
    net.latestRun.mockReturnValueOnce(initialRun.promise)

    render(<FunnelV8 accountId="acc-1" canManage />)
    await waitFor(() => expect(net.latestRun).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: '対象者を開く' })).toBeNull()
    await act(async () => {
      initialRun.resolve({ success: true, data: measurableRun })
    })

    const friendsButton = await screen.findByRole('button', { name: '対象者を開く' })
    expect((friendsButton as HTMLButtonElement).disabled).toBe(false)
    const broadcastButton = screen.getByRole('button', { name: 'この対象者へ配信を作る' })

    fireEvent.click(friendsButton)
    await waitFor(() => expect(friendsButton.getAttribute('aria-busy')).toBe('true'))
    expect((broadcastButton as HTMLButtonElement).disabled).toBe(true)
    expect(net.createResultAudience).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '7日に切り替え' }))

    await waitFor(() => {
      expect(friendsButton.getAttribute('aria-busy')).toBeNull()
      expect((friendsButton as HTMLButtonElement).disabled).toBe(false)
      expect((broadcastButton as HTMLButtonElement).disabled).toBe(false)
    })

    fireEvent.click(broadcastButton)
    fireEvent.click(broadcastButton)
    await waitFor(() => expect(broadcastButton.getAttribute('aria-busy')).toBe('true'))
    expect(net.createResultAudience).toHaveBeenCalledTimes(2)

    await act(async () => {
      hold1.resolve({ success: true, data: { id: 'aud-old' } })
      await Promise.resolve()
    })

    expect(net.push).not.toHaveBeenCalled()
    expect(broadcastButton.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(broadcastButton)
    expect(net.createResultAudience).toHaveBeenCalledTimes(2)

    await act(async () => {
      hold2.resolve({ success: true, data: { id: 'aud-new' } })
      await Promise.resolve()
    })

    await waitFor(() => expect(broadcastButton.getAttribute('aria-busy')).toBeNull())
    expect(net.push).toHaveBeenCalledTimes(1)
    expect(net.push).toHaveBeenCalledWith('/broadcasts/new?audienceId=aud-new')
  })

  it('対象者を作っている途中でカスタム期間に変えた場合も古い待ち状態が解けて古い遷移を行わない', async () => {
    const hold = deferred<{ success: boolean; data: { id: string } }>()
    net.createResultAudience.mockReturnValueOnce(hold.promise)

    render(<FunnelV8 accountId="acc-1" canManage />)

    const friendsButton = await screen.findByRole('button', { name: '対象者を開く' })
    fireEvent.click(friendsButton)
    await waitFor(() => expect(friendsButton.getAttribute('aria-busy')).toBe('true'))

    fireEvent.click(screen.getByRole('button', { name: 'カスタム期間に切り替え' }))

    await waitFor(() => {
      expect(friendsButton.getAttribute('aria-busy')).toBeNull()
      expect((friendsButton as HTMLButtonElement).disabled).toBe(false)
    })

    await act(async () => {
      hold.resolve({ success: true, data: { id: 'aud-stale-range' } })
      await Promise.resolve()
    })

    expect(net.push).not.toHaveBeenCalled()
    expect((friendsButton as HTMLButtonElement).disabled).toBe(false)
  })

  it('対象者を作っている途中で別のファネルへ切り替えると古い待ち状態が解け、切り替え先ですぐ操作できる', async () => {
    const hold1 = deferred<{ success: boolean; data: { id: string } }>()
    const hold2 = deferred<{ success: boolean; data: { id: string } }>()
    net.createResultAudience.mockReturnValueOnce(hold1.promise).mockReturnValueOnce(hold2.promise)
    net.latestRun
      .mockResolvedValueOnce({ success: true, data: measurableRun })
      .mockResolvedValueOnce({ success: true, data: { ...measurableRun, runId: 'run-2' } })

    render(<FunnelV8 accountId="acc-1" canManage />)

    const friendsButton = await screen.findByRole('button', { name: '対象者を開く' })
    fireEvent.click(friendsButton)
    await waitFor(() => expect(friendsButton.getAttribute('aria-busy')).toBe('true'))
    expect(net.createResultAudience).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'ファネル' }))
    const picker = await screen.findByRole('dialog')
    fireEvent.click(within(picker).getByText('予約ファネル'))
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))

    const nextFriendsButton = await screen.findByRole('button', { name: '対象者を開く' })
    await waitFor(() => {
      expect(nextFriendsButton.getAttribute('aria-busy')).toBeNull()
      expect((nextFriendsButton as HTMLButtonElement).disabled).toBe(false)
    })

    fireEvent.click(nextFriendsButton)
    await waitFor(() => expect(nextFriendsButton.getAttribute('aria-busy')).toBe('true'))
    expect(net.createResultAudience).toHaveBeenCalledTimes(2)

    await act(async () => {
      hold1.resolve({ success: true, data: { id: 'aud-funnel-1' } })
      await Promise.resolve()
    })
    expect(net.push).not.toHaveBeenCalled()
    expect(nextFriendsButton.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      hold2.resolve({ success: true, data: { id: 'aud-funnel-2' } })
      await Promise.resolve()
    })
    await waitFor(() => expect(nextFriendsButton.getAttribute('aria-busy')).toBeNull())
    expect(net.push).toHaveBeenCalledExactlyOnceWith('/friends?audienceId=aud-funnel-2')
  })

  it('対象者作成の通信中に期間を切り替えて元の期間へ戻しても通信が終わるまで同じ条件へ二重送信しない', async () => {
    const hold = deferred<{ success: boolean; data: { id: string } }>()
    net.createResultAudience.mockReturnValue(hold.promise)

    render(<FunnelV8 accountId="acc-1" canManage />)

    const friendsButton = await screen.findByRole('button', { name: '対象者を開く' })
    fireEvent.click(friendsButton)
    await waitFor(() => expect(net.createResultAudience).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '7日に切り替え' }))
    await waitFor(() => expect(friendsButton.getAttribute('aria-busy')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '30日に切り替え' }))
    fireEvent.click(friendsButton)
    expect(net.createResultAudience).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.resolve({ success: true, data: { id: 'aud-30d' } })
      await Promise.resolve()
    })
  })
})
