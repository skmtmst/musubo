// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  tab: 'templates',
  push: vi.fn(),
  templates: vi.fn(),
  createDraftFromTemplate: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: fx.push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/automations',
  useSearchParams: () => new URLSearchParams(fx.tab ? `tab=${fx.tab}` : ''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => verifiedStaffRole('owner'),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      automations: {
        ...actual.api.automations,
        list: vi.fn().mockResolvedValue({ success: true, data: [], summary: { active: 0, stopped: 0, executionCount30d: 0, failureCount30d: 0 } }),
        templates: fx.templates,
        createDraftFromTemplate: fx.createDraftFromTemplate,
      },
      commonActions: { ...actual.api.commonActions, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import AutomationsPage from './page'

beforeEach(() => {
  fx.tab = 'templates'
  fx.push.mockReset()
  fx.templates.mockReset()
  fx.createDraftFromTemplate.mockReset()
})

afterEach(cleanup)

describe('オートメーション見本タブと下書き作成', () => {
  it('見本タブを表示し、見本選択で公開せず下書き作成から編集画面へ遷移する', async () => {
    fx.templates.mockResolvedValue({
      success: true,
      data: [{ key: 'welcome', name: '友だち追加のあいさつ', description: '説明', triggerLabel: '友だちになったとき', actionLabel: 'メッセージを送る' }],
    })
    fx.createDraftFromTemplate.mockResolvedValue({
      success: true,
      data: { id: 'draft-42', draftVersionId: 'ver-1' },
    })

    render(React.createElement(AutomationsPage))
    await screen.findByText('友だち追加のあいさつ')

    fireEvent.click(screen.getByRole('button', { name: 'この見本で下書きを作る' }))
    await waitFor(() => {
      expect(fx.createDraftFromTemplate).toHaveBeenCalledWith(
        'welcome',
        'account-a',
        expect.stringMatching(/.+/),
      )
    })
    expect(fx.push).toHaveBeenCalledWith('/automations/drafts?id=draft-42')
  })

  it('見本の取得失敗と空一覧を別々に表示し、失敗時に下書き画面へ移さない', async () => {
    fx.templates.mockResolvedValue({ success: false, error: 'server failure' })
    const first = render(React.createElement(AutomationsPage))
    await waitFor(() => {
      expect(first.container.textContent).toContain('見本を読み込めませんでした')
    })
    expect(fx.push).not.toHaveBeenCalled()
    first.unmount()

    fx.templates.mockResolvedValue({ success: true, data: [] })
    const second = render(React.createElement(AutomationsPage))
    await waitFor(() => {
      expect(second.container.textContent).toContain('使える見本はまだありません')
    })
  })
})
