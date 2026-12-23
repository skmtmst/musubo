// @vitest-environment happy-dom
/*
 * リマインダ実行結果の通知名表示・内部友だちIDの非露出・未取得既読率の非0表示・planned絞り込みを実描画で確かめる。
 * 一覧の行メニュー（削除はメニュー内）・再試行・一時停止/再開は reminders-v8-list-react.test.tsx と
 * reminder-detail-facts-react.test.tsx が実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReminderDeliveryRunStatus, ReminderDeliveryRunsResponse } from '@/lib/api'

const nav = vi.hoisted(() => ({ query: 'id=rem-1' }))
const apiMock = vi.hoisted(() => ({ runs: vi.fn(), get: vi.fn() }))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/reminders/detail',
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: {
    reminders: {
      runs: apiMock.runs,
      get: apiMock.get,
      update: vi.fn(),
      delete: vi.fn(),
      retryRun: vi.fn(),
      registrants: { list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  },
}))

import ReminderDetailV8Page from '@/v8/reminders/detail'

const payload = (): ReminderDeliveryRunsResponse => ({
  reminder: {
    id: 'rem-1',
    lineAccountId: 'account-a',
    name: '予約前日のご案内',
    isActive: true,
    lifecycleStatus: 'published',
    stopConditions: null,
    hasPublishedVersion: true,
  },
  summary: { sent: 3, scheduled: 1, stopped: 0, errors: 0, targetCount: 10, nextScheduledAt: null },
  steps: [
    { id: 'st-1', stepNumber: 1, offsetMinutes: -1440, messageType: 'text', messageContent: '明日のご来店をお待ちしております', sent: 3, openRate: null, errors: 0 },
  ],
  items: [
    {
      id: 'run-1',
      friendId: 'internal-friend-secret-id',
      friendName: '見本 太郎',
      stepNumber: 1,
      scheduledAt: '2026-10-01T09:00:00Z',
      startedAt: '2026-10-01T09:00:01Z',
      completedAt: '2026-10-01T09:00:02Z',
      domainStatus: 'succeeded',
      attemptCount: 1,
      nextRetryAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      lineRequestId: null,
      reminderStepId: 'st-1',
      occurredAt: '2026-10-01T09:00:02Z',
      subject: '見本 太郎',
      accountLabel: '本店',
      triggerLabel: null,
      reference: null,
      status: 'succeeded',
      detail: null,
      durationMs: 1000,
      canRetry: false,
    },
  ],
  pagination: { total: 1, limit: 20, offset: 0 },
})

beforeEach(() => {
  nav.query = 'id=rem-1'
  apiMock.runs.mockReset().mockResolvedValue({ success: true, data: payload() })
  apiMock.get.mockReset().mockResolvedValue({
    success: true,
    data: { id: 'rem-1', name: '予約前日のご案内', isActive: true, triggerType: 'booking', deliveryMode: 'time', steps: [], createdAt: '', updatedAt: '' },
  })
})

afterEach(cleanup)

describe('リマインダ実行結果の表示', () => {
  it('通知名を本文から出し、内部の友だちIDや未取得の既読率0%を画面に出さない', async () => {
    render(React.createElement(ReminderDetailV8Page))
    expect(await screen.findByText('見本 太郎')).toBeTruthy()
    expect(screen.getByTitle('明日のご来店をお待ちしております')).toBeTruthy()
    expect(document.body.textContent).not.toContain('internal-friend-secret-id')
    expect(document.body.textContent).not.toContain('0%')
  })

  it('予定タブは公開契約の状態 planned で取得し、DB内部の queued を使わない', async () => {
    const allowed: ReminderDeliveryRunStatus[] = ['planned', 'succeeded', 'failed', 'skipped', 'cancelled']
    expect(allowed).toContain('planned')
    nav.query = 'id=rem-1&tab=schedule'
    render(React.createElement(ReminderDetailV8Page))
    await screen.findByText('予約前日のご案内')
    expect(apiMock.runs).toHaveBeenCalledWith('rem-1', expect.objectContaining({ status: 'planned' }))
    expect(apiMock.runs).not.toHaveBeenCalledWith('rem-1', expect.objectContaining({ status: 'queued' }))
  })
})
