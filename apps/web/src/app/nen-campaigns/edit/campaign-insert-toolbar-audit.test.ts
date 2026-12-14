// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  settings: vi.fn(),
  forms: vi.fn(),
  overview: vi.fn(),
  loginUsers: vi.fn(),
  friends: vi.fn(),
  tags: vi.fn(),
  candidates: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('key=order_thanks'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '公式A' } }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      interpolation: { candidates: apiMock.candidates },
      nenCampaigns: { ...actual.api.nenCampaigns, settings: apiMock.settings, overview: apiMock.overview },
      forms: { ...actual.api.forms, list: apiMock.forms },
      friends: { ...actual.api.friends, list: apiMock.friends },
      accountSettings: { ...actual.api.accountSettings, getTestRecipientLoginUsers: apiMock.loginUsers },
      tags: { ...actual.api.tags, list: apiMock.tags },
    },
  }
})

import NenCampaignEditV8 from '@/v8/nen-campaigns/edit'
import MessageComposer from '@/components/shared/message-composer'

beforeEach(() => {
  apiMock.candidates.mockImplementation(async (request) => ({ success: true, data: { ...request, targetAccountIds: request.targetAccountIds ?? [request.accountId], capabilities: { dateOffset: true, daysUntil: true }, candidates: [{ id: 'name', token: '{{name}}', label: '名前', category: 'name', type: 'text', source: { kind: 'builtin', accountId: 'account-a' }, disabledReason: null, example: '見本のお名前', perRecipient: true }] } }))
  apiMock.settings.mockResolvedValue({
    success: true,
    data: [{
      campaignKey: 'order_thanks', label: '注文ありがとうございます', category: 'transactional',
      triggerEvent: 'ec.order.arrived', delayDays: 3, deliveryTime: '10:00', isEnabled: true,
      title: '注文御礼', bodyText: 'こんにちは', buttonLabel: null, buttonUrl: null, imageUrl: null,
      dedupWindowDays: 30, excludeFormRespondents: false, afterActions: [], formIssue: null, updatedAt: '2026-08-25T10:00:00+09:00',
    }],
  })
  apiMock.forms.mockResolvedValue({ success: true, data: [] })
  apiMock.overview.mockResolvedValue({ success: true, data: { jobs: { pendingByCampaign: { order_thanks: 0 } } } })
  apiMock.loginUsers.mockResolvedValue({ success: true, data: [] })
  apiMock.friends.mockResolvedValue({ success: true, data: [] })
  apiMock.tags.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('NEN配信の差し込み欄の共通利用', () => {
  it('NEN配信編集と共通MessageComposerの両方で共通の選択窓から選んで本文へ差し込める', async () => {
    render(React.createElement(NenCampaignEditV8, { campaignKey: 'order_thanks' }))
    const body = await screen.findByLabelText('配信本文')
    await waitFor(() => expect(body.textContent).toContain('こんにちは'))
    const insertRow = document.querySelector('[data-message-insert-row]')
    expect(insertRow).not.toBeNull()
    const insertBtn = insertRow!.querySelector('button') as HTMLButtonElement
    expect(insertBtn).not.toBeNull()
    fireEvent.click(insertBtn)
    fireEvent.click(await screen.findByRole('button', { name: '名前を差し込む' }))
    await waitFor(() => expect((body.textContent ?? '').length).toBeGreaterThan('こんにちは'.length))
    cleanup()

    function ComposerHost() {
      const [bubbles, setBubbles] = useState([{ id: 'b-1', type: 'text', content: { text: '' } }])
      return React.createElement(MessageComposer, {
        bubbles,
        accountId: 'account-a',
        onChange: (index: number, next: { id: string; type: string; content: Record<string, unknown> }) =>
          setBubbles((cur) => cur.map((b, i) => (i === index ? next : b))),
        onMove: vi.fn(),
        onDelete: vi.fn(),
        onAdd: vi.fn(),
        onPickTemplate: vi.fn(),
        onSaveTemplate: vi.fn(),
        onCompose: vi.fn(),
      } as never)
    }
    render(React.createElement(ComposerHost))
    expect(document.querySelector('[data-message-insert-row]')).not.toBeNull()
  })
})
