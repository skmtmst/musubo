// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
  return {
    listOperator: vi.fn(),
    testOperator: vi.fn(),
    stopOperator: vi.fn(),
    publishOperator: vi.fn(),
    runsPage: vi.fn(),
    retryDelivery: vi.fn(),
    fetchApi: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/line-notifications',
  useSearchParams: () => new URLSearchParams(''),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    useStaffRole: () => 'owner',
    isOwnerRole: (role: string | null) => role === 'owner',
    canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
  }
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: mocks.fetchApi,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: 'owner' } }) },
      lineNotifications: {
        ...actual.api.lineNotifications,
        operatorRules: {
          ...actual.api.lineNotifications.operatorRules,
          list: mocks.listOperator,
          test: mocks.testOperator,
          stop: mocks.stopOperator,
          publish: mocks.publishOperator,
        },
        deliveries: mocks.runsPage,
        notificationRuns: mocks.runsPage,
        retryDelivery: mocks.retryDelivery,
      },
      ecCommerce: {
        ...actual.api.ecCommerce,
        notificationRuns: mocks.runsPage,
      },
    },
  }
})

import { flushListUrlState } from '@/components/shared/list-url-state'
import OperatorTab from './operator-tab'
import RunsTab from './runs-tab'

const RULES = [
  {
    id: 'op-1',
    name: '大口注文のお知らせ',
    eventType: 'ec.order.paid',
    status: 'published',
    recipientCount: 3,
    occurredToday: 5,
    conditions: { recipientLabel: '店長', scheduleLabel: 'いつでも', importance: 'important' },
  },
  {
    id: 'op-2',
    name: '在庫僅少のお知らせ',
    eventType: 'ec.order.paid',
    status: 'published',
    recipientCount: 2,
    occurredToday: 1,
    conditions: { recipientLabel: '担当', scheduleLabel: 'いつでも', importance: 'normal' },
  },
]

beforeEach(() => {
  window.history.replaceState(null, '', '/line-notifications')
  flushListUrlState()
  mocks.listOperator.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: RULES,
      summary: { total: 2, published: 2, stopped: 0, missingRecipients: 0, recipients: 3, acceptedToday: 6, excludedToday: 0 },
    },
  })
  mocks.testOperator.mockReset()
  mocks.stopOperator.mockReset()
  mocks.publishOperator.mockReset()
  mocks.runsPage.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          id: 'run-fail-1',
          recipientType: 'customer',
          notificationName: '発送完了のお知らせ',
          source: 'ec',
          sourceEventId: 'ev-1',
          friendId: 'fr-1',
          friendName: '山田 太郎',
          orderNumber: 'ORD-101',
          channel: 'line',
          status: 'failed',
          reason: '一時的な通信失敗',
          receivedAt: '2026-10-01T00:00:00Z',
          acceptedAt: null,
          attemptCount: 1,
          retryAvailable: true,
          nextRetryAt: null,
          clickedAt: null,
          version: 1,
          executionMode: 'automatic',
          resolved: false,
        },
      ],
      summary: { failed: 1 },
      coverage: { source: 'notification_delivery_ledger' },
    },
    pagination: { total: 1, limit: 20, offset: 0 },
  })
  mocks.retryDelivery.mockReset()
  mocks.fetchApi.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('設定・LINE通知の処理中スピナー・二度押し防止・連動回転防止', () => {
  it('運用者タブの行内「自分にテスト」は二度押ししても1回しか送らず、押した行だけスピナーが出て他行は連動せず、失敗時に戻る', async () => {
    let rejectTest!: (reason?: unknown) => void
    mocks.testOperator.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectTest = reject }),
    )

    render(<OperatorTab lineAccountId="acc-1" canManage exportOpen={false} onExportClose={() => {}} />)
    await screen.findByText('大口注文のお知らせ')

    const testButtons = screen.getAllByRole('button', { name: '自分にテスト' })
    expect(testButtons).toHaveLength(2)

    fireEvent.click(testButtons[0]!)
    fireEvent.click(testButtons[0]!)

    expect(mocks.testOperator).toHaveBeenCalledTimes(1)
    expect(mocks.testOperator).toHaveBeenCalledWith('op-1', 'acc-1')

    await waitFor(() => {
      expect(testButtons[0]!.getAttribute('aria-busy')).toBe('true')
    })
    // 2行目の「自分にテスト」は連動して回らない
    expect(testButtons[1]!.getAttribute('aria-busy')).not.toBe('true')

    await act(async () => {
      rejectTest(new Error('network'))
    })
    await waitFor(() => {
      expect(testButtons[0]!.getAttribute('aria-busy')).not.toBe('true')
      expect((testButtons[0] as HTMLButtonElement).disabled).toBe(false)
    })
  })

  it('送れなかったもの詳細で「送信を再試行する」を押したとき、隣の「対応済みにする」は連動して回らない', async () => {
    let resolveRetry!: (value: unknown) => void
    mocks.retryDelivery.mockImplementationOnce(
      () => new Promise((resolve) => { resolveRetry = resolve }),
    )

    render(<RunsTab lineAccountId="acc-1" mode="failures" />)
    fireEvent.click(await screen.findByRole('button', { name: '発送完了のお知らせ' }))

    const dialog = screen.getByRole('dialog', { name: '記録の詳細' })
    const retryBtn = within(dialog).getByRole('button', { name: '送信を再試行する' })
    const resolveBtn = within(dialog).getByRole('button', { name: '対応済みにする' })

    fireEvent.click(retryBtn)

    await waitFor(() => {
      expect(retryBtn.getAttribute('aria-busy')).toBe('true')
    })
    expect(resolveBtn.getAttribute('aria-busy')).not.toBe('true')
    expect((resolveBtn as HTMLButtonElement).disabled).toBe(true)

    await act(async () => {
      resolveRetry({ success: true, data: { accepted: true } })
    })
  })

  it('運用者タブで「止める」や「公開」の通信中に、押していない同じ行の「自分にテスト」が連動して回らず「送信中…」にならない', async () => {
    mocks.listOperator.mockResolvedValue({
      success: true,
      data: {
        items: [
          ...RULES,
          {
            id: 'op-3',
            name: '新着予約のお知らせ',
            eventType: 'booking.created',
            status: 'draft',
            recipientCount: 2,
            occurredToday: 0,
            conditions: { recipientLabel: '受付', scheduleLabel: 'いつでも', importance: 'normal' },
          },
        ],
        summary: { total: 3, published: 2, stopped: 1, missingRecipients: 0, recipients: 3, acceptedToday: 6, excludedToday: 0 },
      },
    })

    let resolveStop!: (value: unknown) => void
    mocks.stopOperator.mockImplementationOnce(
      () => new Promise((resolve) => { resolveStop = resolve }),
    )
    let resolvePublish!: (value: unknown) => void
    mocks.publishOperator.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePublish = resolve }),
    )

    render(<OperatorTab lineAccountId="acc-1" canManage exportOpen={false} onExportClose={() => {}} />)
    await screen.findByText('大口注文のお知らせ')

    // 1. 「止める」の通信中、同じ行（op-1）の「自分にテスト」が連動回転しないことを確かめる
    const row1 = document.querySelector('tr[data-row-id="op-1"]') as HTMLElement
    fireEvent.click(within(row1).getByRole('button', { name: '大口注文のお知らせの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))

    expect(mocks.stopOperator).toHaveBeenCalledTimes(1)
    expect(mocks.stopOperator).toHaveBeenCalledWith('op-1', 'acc-1')

    const row1TestBtn = within(row1).getByRole('button', { name: /自分にテスト|送信中/ }) as HTMLButtonElement
    expect(row1TestBtn.disabled).toBe(true)
    expect(row1TestBtn.getAttribute('aria-busy')).not.toBe('true')
    expect(row1TestBtn.textContent).toBe('自分にテスト')

    await act(async () => {
      resolveStop({ success: true, data: { id: 'op-1', status: 'draft' } })
    })
    await screen.findByText('新着予約のお知らせ')

    // 2. 「公開」の通信中、同じ行（op-3）の「自分にテスト」が連動回転しないことも確かめる
    const row3 = document.querySelector('tr[data-row-id="op-3"]') as HTMLElement
    fireEvent.click(within(row3).getByRole('button', { name: '新着予約のお知らせの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '公開' }))

    expect(mocks.publishOperator).toHaveBeenCalledTimes(1)
    expect(mocks.publishOperator).toHaveBeenCalledWith('op-3', 'acc-1')

    const row3TestBtn = within(row3).getByRole('button', { name: /自分にテスト|送信中/ }) as HTMLButtonElement
    expect(row3TestBtn.disabled).toBe(true)
    expect(row3TestBtn.getAttribute('aria-busy')).not.toBe('true')
    expect(row3TestBtn.textContent).toBe('自分にテスト')

    await act(async () => {
      resolvePublish({ success: true, data: { id: 'op-3', status: 'published' } })
    })
  })
})
