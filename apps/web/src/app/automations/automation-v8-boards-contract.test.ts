// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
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
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => true }))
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
      tagGroups: { ...actual.api.tagGroups, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      friends: { ...actual.api.friends, list: vi.fn().mockResolvedValue({ success: true, data: { items: [], total: 0 } }) },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      friendFields: { ...actual.api.friendFields, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      supportMarks: { ...actual.api.supportMarks, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn().mockResolvedValue({ success: true, data: {} }) },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      automations: {
        ...actual.api.automations,
        list: fx.list,
        draftResources: vi.fn().mockResolvedValue({ success: true, data: { tags: [], scenarios: [], templates: [], commonActions: [], forms: [] } }),
      },
    },
  }
})

import AutomationListV8 from '@/v8/automations/list'
import { NewAutomationV8 } from '@/v8/automations/create/create'

beforeEach(() => {
  fx.list.mockReset().mockResolvedValue({
    success: true,
    data: [{
      id: 'rule-1', name: '問い合わせ通知', description: null, eventType: 'message_received',
      triggerConfig: {}, conditions: {}, actions: [{ type: 'notify_staff', params: {} }],
      isActive: true, priority: 1, lineAccountId: 'account-a', status: 'active',
      versionId: 'v1', version: 1, confirmationRevision: 1, executionCount30d: 0,
      failureCount30d: 0, lastRunAt: null, createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-09-30T00:00:00.000Z',
    }],
    summary: { active: 1, stopped: 0, executionCount30d: 0, failureCount30d: 0 },
  })
})

afterEach(cleanup)

describe('オートメーション一覧・下書き仕上げの1人で試す操作', () => {
  it('一覧の行メニューに「1人で試す」を表示する', async () => {
    render(React.createElement(AutomationListV8))
    fireEvent.click(await screen.findByRole('button', { name: 'ルール「問い合わせ通知」の操作' }))
    expect(await screen.findByRole('menuitem', { name: /1人で試す/ })).toBeTruthy()
  })

  it('下書き作成・仕上げ画面に「1人で試す」ボタンを表示する', async () => {
    render(React.createElement(NewAutomationV8, { chrome: 'create' }))
    expect(await screen.findByRole('button', { name: '1人で試す' })).toBeTruthy()
  })
})
