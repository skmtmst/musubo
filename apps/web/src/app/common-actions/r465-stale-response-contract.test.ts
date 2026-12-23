// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'account-a',
  versionId: 'ca-1',
  list: vi.fn(),
  get: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(fx.versionId ? `id=${fx.versionId}` : ''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/use-manual-href', () => ({ useManualHref: () => null }))
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => true }))
vi.mock('@/v8/automations/shell', async (orig) => ({
  ...(await orig<typeof import('@/v8/automations/shell')>()),
  useAutomationManage: () => true,
  useAutomationRunManage: () => ({ canExport: true }),
  useAutomationTabCounts: () => ({ rules: 0, commonActions: 1, runs: 0 }),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonActions: {
        ...actual.api.commonActions,
        list: fx.list,
        get: fx.get,
        csvUrl: vi.fn().mockReturnValue('/export.csv'),
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
    },
  }
})

import CommonActions from '@/v8/automations/common-actions'
import VersionsPage from './versions/page'

const summary = { total: 1, published: 1, draft: 0, oldVersion: 0, unused: 0, archived: 0, actions: 1, bindings: 0, outdated: 0, outdatedItems: 0, executions: 0, failures: 0 }

beforeEach(() => {
  window.history.replaceState({}, '', '/common-actions')
  window.dispatchEvent(new PopStateEvent('popstate'))
  fx.accountId = 'account-a'
  fx.versionId = 'ca-1'
  fx.list.mockReset().mockResolvedValue({ success: true, data: [], summary, pagination: { total: 0 } })
  fx.get.mockReset()
})

afterEach(cleanup)

describe('共通アクション一覧と版画面の古い応答破棄', () => {
  it('一覧はアカウント切替後に届いた古い応答で現在の表示を上書きしない', async () => {
    let resolveOld!: (v: unknown) => void
    fx.list
      .mockReturnValueOnce(new Promise((r) => { resolveOld = r }))
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'ca-b', name: 'B店の共通アクション', description: null, status: 'published', draftVersion: null, publishedVersion: 1, actionCount: 1, bindingCount: 0, oldVersionBindingCount: 0, executionCountThisMonth: 0, failureCountThisMonth: 0, lastRunAt: null, updatedAt: '2026-12-01T00:00:00Z' }],
        summary,
        pagination: { total: 1 },
      })

    const view = render(React.createElement(CommonActions))
    fx.accountId = 'account-b'
    view.rerender(React.createElement(CommonActions))

    await screen.findByText('B店の共通アクション')
    await act(async () => {
      resolveOld({
        success: true,
        data: [{ id: 'ca-a', name: 'A店の古いアクション', description: null, status: 'published', draftVersion: null, publishedVersion: 1, actionCount: 1, bindingCount: 0, oldVersionBindingCount: 0, executionCountThisMonth: 0, failureCountThisMonth: 0, lastRunAt: null, updatedAt: '2026-12-01T00:00:00Z' }],
        summary,
        pagination: { total: 1 },
      })
    })
    expect(screen.getByText('B店の共通アクション')).toBeTruthy()
    expect(screen.queryByText('A店の古いアクション')).toBeNull()
  })

  it('版画面は対象切替後に届いた古い応答で詳細を上書きしない', async () => {
    let resolveOld!: (v: unknown) => void
    fx.get
      .mockReturnValueOnce(new Promise((r) => { resolveOld = r }))
      .mockResolvedValueOnce({
        success: true,
        data: {
          id: 'ca-2', name: '新しい共通アクション', description: null, status: 'published',
          currentPublishedVersionId: 'v1', currentDraftVersionId: null,
          versions: [{ id: 'v1', versionNumber: 1, status: 'published', draftRevision: 1, actions: [], createdAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-01T00:00:00Z' }],
          bindings: [],
        },
      })

    const view = render(React.createElement(VersionsPage))
    fx.versionId = 'ca-2'
    view.rerender(React.createElement(VersionsPage))

    await screen.findByText(/新しい共通アクション/)
    await act(async () => {
      resolveOld({
        success: true,
        data: {
          id: 'ca-1', name: '古い共通アクション', description: null, status: 'published',
          currentPublishedVersionId: 'v1', currentDraftVersionId: null,
          versions: [], bindings: [],
        },
      })
    })
    expect(screen.getByText(/新しい共通アクション/)).toBeTruthy()
    expect(screen.queryByText(/古い共通アクション/)).toBeNull()
  })
})
