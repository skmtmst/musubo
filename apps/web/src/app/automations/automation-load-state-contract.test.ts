// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  setStatus: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  create: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/automations',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: 'A店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/use-running-version', () => ({
  useRunningVersion: () => ({ detail: { deploy_env: 'staging' }, statusText: '稼働版を確認' }),
}))
vi.mock('@/lib/line-accounts-cache', () => ({
  loadLineAccounts: vi.fn().mockResolvedValue({ success: true, data: [{ id: 'account-a', name: 'A店' }] }),
}))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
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
        list: fx.list,
        setStatus: fx.setStatus,
        update: fx.update,
        delete: fx.remove,
        create: fx.create,
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import AutomationListV8 from '@/v8/automations/list'

function makeRule(index: number) {
  return {
    id: `rule-${index}`,
    name: `自動ルール${String(index).padStart(2, '0')}`,
    description: null,
    eventType: 'message_received',
    triggerConfig: {},
    conditions: {},
    actions: [{ type: 'notify_staff', params: {} }],
    isActive: true,
    priority: 1,
    lineAccountId: 'account-a',
    status: 'active',
    versionId: `v-${index}`,
    version: 1,
    confirmationRevision: 2,
    executionCount30d: 1,
    failureCount30d: 0,
    lastRunAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-09-30T00:00:00.000Z',
  }
}

beforeEach(() => {
  window.history.replaceState({}, '', '/automations')
  window.dispatchEvent(new PopStateEvent('popstate'))
  fx.list.mockReset()
  fx.setStatus.mockReset().mockResolvedValue({ success: true, data: makeRule(1) })
  fx.update.mockReset()
  fx.remove.mockReset()
  fx.create.mockReset()
})

afterEach(cleanup)

describe('オートメーション一覧の状態遷移とページ送り', () => {
  it('一覧には旧作成フォームを置かず、保管操作はsetStatus(archived)だけを使う', async () => {
    fx.list.mockResolvedValue({
      success: true,
      data: [makeRule(1)],
      summary: { active: 1, stopped: 0, executionCount30d: 1, failureCount30d: 0 },
    })

    const { container } = render(React.createElement(AutomationListV8))
    await screen.findByText('自動ルール01')
    expect(container.textContent).not.toContain('新規オートメーションを作成')

    fireEvent.click(screen.getByRole('button', { name: 'ルール「自動ルール01」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '保管する' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '保管する' }))

    await waitFor(() => {
      expect(fx.setStatus).toHaveBeenCalledWith('rule-1', 'archived', 2)
    })
    expect(fx.update).not.toHaveBeenCalled()
    expect(fx.remove).not.toHaveBeenCalled()
    expect(fx.create).not.toHaveBeenCalled()
  })

  it('ページ送りで2ページ目へ進み、先頭ページ以降のルールを表示できる', async () => {
    const items = Array.from({ length: 25 }, (_, i) => makeRule(i + 1))
    fx.list.mockResolvedValue({
      success: true,
      data: items,
      summary: { active: 25, stopped: 0, executionCount30d: 25, failureCount30d: 0 },
    })

    render(React.createElement(AutomationListV8))
    await screen.findByText('自動ルール01')
    expect(screen.queryByText('自動ルール21')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    expect(await screen.findByText('自動ルール21')).toBeTruthy()
    expect(screen.queryByText('自動ルール01')).toBeNull()
  })
})
