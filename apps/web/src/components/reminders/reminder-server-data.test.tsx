// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReminderValidationResult } from '@line-crm/shared'

const mocks = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  getDraft: vi.fn(),
  validateDraft: vi.fn(),
  previewDraft: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/reminders',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: mocks.fetchApi,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      listStats: { get: async () => ({ success: true, data: { reminders: { active: 1, stopped: 0, draft: 0, sentThisMonth: 0 } } }) },
      accountSettings: { ...actual.api.accountSettings, getTestRecipients: async () => ({ success: true, data: [] }) },
      reminders: {
        ...actual.api.reminders,
        getDraft: mocks.getDraft,
        validateDraft: mocks.validateDraft,
        previewDraft: mocks.previewDraft,
      },
    },
  }
})

import ReminderEditV8, { reminderAudienceCounts } from '@/v8/reminders/edit'
import RemindersListV8 from '@/v8/reminders/list'

beforeEach(() => {
  mocks.fetchApi.mockReset().mockResolvedValue({
    success: true,
    data: { items: [], total: 0, limit: 20, offset: 0 },
  })
  mocks.getDraft.mockReset().mockResolvedValue({
    success: true,
    data: {
      reminderId: 'rem-1',
      versionId: 'ver-1',
      versionNumber: 1,
      status: 'draft',
      settings: {
        name: '予約前日リマインド',
        description: null,
        lineAccountId: 'acc-1',
        triggerType: 'booking',
        deliveryMode: 'time',
        triggerFieldId: null,
        triggerEventId: null,
        repeatYearly: false,
        leapYearPolicy: 'feb28',
        triggerOffsetMinutes: null,
        sendAtTime: null,
        targetTagId: null,
        folderId: null,
        targetCondition: null,
        stopConditions: {
          bookingCancelled: true,
          supportMarkCompleted: false,
          daysAfterTarget: 7,
          friendBlocked: true,
        },
        steps: [
          {
            stableStepId: 'st-1',
            offsetMinutes: 0,
            messageType: 'text',
            messageContent: '{{name}}様、ご予約ありがとうございます',
            offsetDays: -1,
            sendAtTime: '18:00',
            templateId: null,
          },
        ],
      },
      lastTestStatus: null,
      lastTestedAt: null,
      publishedAt: null,
    },
  })
  mocks.validateDraft.mockReset().mockResolvedValue({
    success: true,
    data: { valid: true, checks: [], audience: { matched: 17, excluded: 3 } },
  })
  mocks.previewDraft.mockReset().mockResolvedValue({
    success: true,
    data: { targetDate: '2026-10-05T00:00:00.000Z', items: [], summary: { audience: 17, next7Days: 17, next30Days: 17, duplicateCount: 0 } },
  })
})

afterEach(cleanup)

describe('リマインダ公開フローと一覧の実データ表示', () => {
  it('TargetStageはvalidate応答の対象人数を表示し、固定ダミー人数を出さない', async () => {
    const validation: ReminderValidationResult = {
      valid: true,
      checks: [],
      audience: { matched: 17, excluded: 3 },
    }
    expect(reminderAudienceCounts(validation)).toEqual({ matched: 17, excluded: 3, total: 20 })

    const { container } = render(React.createElement(ReminderEditV8, { reminderId: 'rem-1', stage: 'target' }))
    const band = await screen.findByLabelText(/当てはまる 20 人・送る予定 17 人・除く 3 人/)
    expect(band).toBeTruthy()
    expect(container.textContent).toContain('17 人')
    expect(container.textContent).toContain('20 人')
    expect(container.textContent).not.toContain('426人')
  })

  it('テスト段は実差し込みの取得元を表示し、架空の例値を出さない', async () => {
    const { container } = render(React.createElement(ReminderEditV8, { reminderId: 'rem-1', stage: 'test' }))
    const destination = await screen.findByLabelText('送り先')
    expect(destination.getAttribute('title')).toContain('テストで使う値')
    expect(destination.getAttribute('title')).toContain('本番での取得元')
    expect(container.textContent).not.toContain('8/23 01:30')
    expect(container.textContent).not.toContain('Demo Person')
  })

  it('一覧の検索語はサーバー一覧APIへqクエリで渡す', async () => {
    render(React.createElement(RemindersListV8))
    const search = await screen.findByRole('searchbox')
    fireEvent.change(search, { target: { value: '予約前日' } })
    await waitFor(() => {
      const urls = mocks.fetchApi.mock.calls.map((c) => String(c[0]))
      expect(urls.some((u) => u.includes('q=') && decodeURIComponent(u).includes('予約前日'))).toBe(true)
    })
  })
})
