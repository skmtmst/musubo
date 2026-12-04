// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  notifications: vi.fn(),
  actions: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acc-1',
    accounts: [{ id: 'acc-1', name: 'テスト店', displayName: 'テスト店' }],
    loading: false,
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonActions: { ...actual.api.commonActions, resources: async () => ({ success: true, data: { tags: [], scenarios: [], templates: [], webhooks: [], richMenuPages: [] } }) },
      accountSettings: { ...actual.api.accountSettings, getTestRecipients: async () => ({ success: true, data: [] }) },
    },
    webinarApi: {
      ...actual.webinarApi,
      notifications: mocks.notifications,
      actions: mocks.actions,
      testNotificationRecipients: async () => ({ success: true, data: { count: 0, recipients: [] } }),
    },
  }
})

import NotificationsPane from '@/v8/webinar-edit/notifications'

beforeEach(() => {
  mocks.notifications.mockResolvedValue({
    success: true,
    data: {
      settings: {
        webinarId: 'web-1',
        version: 1,
        registrationEnabled: true,
        dayBeforeEnabled: true,
        dayBeforeTime: '18:00',
        hourBeforeEnabled: true,
        hourBeforeMinutes: 60,
        startEnabled: false,
        missedEnabled: true,
        missedTime: '20:00',
        missedWindowDays: 7,
        completedEnabled: false,
        updatedAt: '2026-10-01T00:00:00Z',
      },
      overview: { total: 10, sent: 10, failed: 0, skipped: 0 },
    },
  })
  mocks.actions.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('ウェビナーの通知設定', () => {
  it('素のselect要素を使わず、共通のSelect部品で通知タイミングを選べる', async () => {
    const { container } = render(
      React.createElement(NotificationsPane, {
        ctx: {
          webinar: { id: 'web-1', accountId: 'acc-1', title: '体験ウェビナー', status: 'draft', schedule: [] } as never,
          editor: { messages: [] } as never,
          readOnly: false,
        } as never,
        chrome: {
          step: 'notifications',
          steps: [],
          onStep: vi.fn(),
        } as never,
        onDirtyChange: vi.fn(),
        registerSave: vi.fn(),
      }),
    )

    expect((await screen.findAllByText(/前日|直前|申込/)).length).toBeGreaterThan(0)
    expect(container.querySelectorAll('select').length).toBe(0)
    expect(container.querySelectorAll('[aria-haspopup="listbox"]').length).toBeGreaterThan(0)
  })
})
