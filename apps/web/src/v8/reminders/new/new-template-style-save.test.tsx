// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_STYLES, type AccountStyle } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  account: 'account-a',
  style: 'restaurant' as AccountStyle,
  foldersList: vi.fn(),
  friendFieldsList: vi.fn(),
  listEvents: vi.fn(),
  createDraft: vi.fn(),
  routerPush: vi.fn(),
}))

vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn() }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fixture.account, loading: false }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ data: { style: fixture.style } }),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: fixture.routerPush, replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href }, children),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => true,
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: fixture.foldersList },
      friendFields: { ...actual.api.friendFields, list: fixture.friendFieldsList },
      reminders: {
        ...actual.api.reminders,
        createDraft: fixture.createDraft,
      },
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: 'owner' } }) },
    },
    eventsApi: { ...actual.eventsApi, listEvents: fixture.listEvents },
  }
})

import NewReminderV8 from './new'
import { reminderTemplatesForStyle } from '../basics-form'

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  fixture.account = 'account-a'
  vi.clearAllMocks()
  fixture.foldersList.mockResolvedValue({ success: true, data: [] })
  fixture.friendFieldsList.mockResolvedValue({ success: true, data: [] })
  fixture.listEvents.mockResolvedValue({ items: [], total: 0, limit: 100, sort: [] })
  fixture.createDraft.mockImplementation(async (settings) => ({
    success: true,
    data: {
      reminderId: 'rem-new',
      versionId: 'v-1',
      updatedAt: '2026-12-23T00:00:00Z',
      settings,
    },
  }))
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('リマインダ新規作成：選んだ業種別ひな形の本文がそのまま保存APIへ渡る', () => {
  it.each(ACCOUNT_STYLES)('%s スタイルで「予約の前日案内」を使うと、その業種の本文で保存される', async (style) => {
    fixture.style = style
    const expectedBody = reminderTemplatesForStyle(style)[0].step.messageContent

    render(<NewReminderV8 />)

    const templateButtons = screen.getAllByRole('button', { name: 'このひな形を使う' })
    fireEvent.click(templateButtons[0])

    fireEvent.change(screen.getByLabelText(/リマインダ名/), { target: { value: `前日案内-${style}` } })
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))

    await waitFor(() => expect(fixture.createDraft).toHaveBeenCalledTimes(1))
    const savedSettings = fixture.createDraft.mock.calls[0][0]
    expect(savedSettings.steps).toHaveLength(1)
    expect(savedSettings.steps[0].messageContent).toBe(expectedBody)

    if (style === 'consult') {
      expect(savedSettings.steps[0].messageContent).toContain('Google Meet')
    } else {
      expect(savedSettings.steps[0].messageContent).not.toContain('Google Meet')
    }
  })

  it('面談アカウントでひな形を選んだあとに飲食店アカウントへ切り替えると、面談のひな形を持ち越さない', async () => {
    fixture.style = 'consult'
    fixture.account = 'account-consult'
    const { rerender } = render(<NewReminderV8 />)

    fireEvent.click(screen.getAllByRole('button', { name: 'このひな形を使う' })[0])

    fixture.style = 'restaurant'
    fixture.account = 'account-restaurant'
    rerender(<NewReminderV8 />)

    fireEvent.change(screen.getByLabelText(/リマインダ名/), { target: { value: '飲食店の前日案内' } })
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))

    await waitFor(() => expect(fixture.createDraft).toHaveBeenCalledTimes(1))
    const savedSettings = fixture.createDraft.mock.calls[0][0]
    expect(savedSettings.steps).toHaveLength(0)
  })
})
