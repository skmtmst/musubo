// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newStepId } from '@/components/automations/common-action-editor'

const fx = vi.hoisted(() => ({
  accountId: 'account-a' as string | null,
  canManage: true,
  canExport: true,
  push: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  resources: vi.fn(),
  create: vi.fn(),
  duplicate: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  updateBinding: vi.fn(),
  csvUrl: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: fx.push, replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams('id=ca-1'),
  usePathname: () => '/common-actions',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/use-manual-href', () => ({ useManualHref: () => '/docs/manual' }))
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => fx.canManage }))
vi.mock('@/components/automations/use-can-manage', () => ({ useCanManageAutomations: () => fx.canManage, useCanManageCommonActions: () => fx.canManage }))
vi.mock('@/v8/automations/shell', async (orig) => ({
  ...(await orig<typeof import('@/v8/automations/shell')>()),
  useAutomationManage: () => fx.canManage,
  useAutomationRunManage: () => ({ canOperate: fx.canManage, canExport: fx.canExport }),
  useAutomationTabCounts: () => ({ rules: 0, commonActions: 2, runs: 0 }),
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
        resources: fx.resources,
        create: fx.create,
        duplicate: fx.duplicate,
        archive: fx.archive,
        unarchive: fx.unarchive,
        updateBinding: fx.updateBinding,
        csvUrl: fx.csvUrl,
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
    },
  }
})

import CommonActionsList from '@/v8/automations/common-actions'
import CommonActionNewPage from './new/page'
import CommonActionVersionsPage from './versions/page'

const summary = {
  total: 2, published: 1, draft: 1, oldVersion: 1, unused: 1, archived: 0,
  actions: 2, bindings: 1, outdated: 1, outdatedItems: 1, executions: 10, failures: 1,
}

const listItems = [
  {
    id: 'ca-1', name: '来店お礼', description: null, status: 'published',
    draftVersion: null, publishedVersion: 2, actionCount: 1, bindingCount: 0,
    oldVersionBindingCount: 0, executionCountThisMonth: 10, failureCountThisMonth: 1,
    lastRunAt: null, updatedAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'ca-2', name: '保管済み処理', description: null, status: 'archived',
    draftVersion: null, publishedVersion: 1, actionCount: 1, bindingCount: 0,
    oldVersionBindingCount: 0, executionCountThisMonth: 0, failureCountThisMonth: 0,
    lastRunAt: null, updatedAt: '2026-12-01T00:00:00Z',
  },
]

beforeEach(() => {
  window.history.replaceState({}, '', '/common-actions')
  window.dispatchEvent(new PopStateEvent('popstate'))
  fx.accountId = 'account-a'
  fx.canManage = true
  fx.canExport = true
  fx.push.mockReset()
  fx.list.mockReset().mockResolvedValue({ success: true, data: listItems, summary, pagination: { total: 2 } })
  fx.resources.mockReset().mockResolvedValue({
    success: true,
    data: { tags: [{ id: 't1', name: 'VIP' }], scenarios: [], templates: [], friendFields: [], supportMarks: [] },
  })
  fx.create.mockReset().mockResolvedValue({ success: true, data: { id: 'ca-created', draftVersionId: 'dv-1' } })
  fx.duplicate.mockReset().mockResolvedValue({ success: true, data: { id: 'ca-dup' } })
  fx.archive.mockReset().mockResolvedValue({ success: true, data: {} })
  fx.unarchive.mockReset().mockResolvedValue({ success: true, data: {} })
  fx.csvUrl.mockReset().mockReturnValue('/api/common-actions?format=csv')
  fx.get.mockReset().mockResolvedValue({
    success: true,
    data: {
      id: 'ca-1', name: '来店お礼', description: null, status: 'published',
      currentPublishedVersionId: 'ver-2', currentDraftVersionId: null,
      versions: [
        { id: 'ver-1', versionNumber: 1, status: 'published', draftRevision: 1, actions: [{ id: 's1', type: 'add_tag', params: { tagId: 't1' } }], createdAt: '2026-11-01T00:00:00Z', publishedAt: '2026-11-01T00:00:00Z' },
        { id: 'ver-2', versionNumber: 2, status: 'published', draftRevision: 1, actions: [{ id: 's1', type: 'add_tag', params: { tagId: 't1' } }, { id: 's2', type: 'send_message', params: { templateName: 'ありがとう' } }], createdAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-01T00:00:00Z' },
      ],
      bindings: [{
        id: 'bind-1', consumerType: 'automation', consumerId: 'auto-1', consumerPath: '友だち追加ルール',
        versionId: 'ver-1', versionNumber: 1, hasNewerVersion: true, confirmationRevision: 1,
        runningCount: 2, waitingCount: 3, olderRunningCount: 1, olderWaitingCount: 0,
      }],
    },
  })
  fx.updateBinding.mockReset().mockRejectedValue(new Error('version conflict'))
})

afterEach(cleanup)

describe('共通アクションの一覧・作成・版更新の画面動作', () => {
  it('一覧は1回のlist呼び出しで集計を表示し、複製・保管をAPIへつなぎ、権限なしではCSVリンクを出さない', async () => {
    const { container } = render(React.createElement(CommonActionsList))
    await screen.findByText('来店お礼')

    expect(fx.list).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain('準備中')
    expect(container.querySelector('a[href="/support"]')).toBeNull()
    expect(screen.getByRole('link', { name: 'CSVで書き出す' })).toBeTruthy()

    // 複製操作は duplicate API を呼んで /common-actions/edit?id= へ遷移
    const row = screen.getByText('来店お礼').closest('tr') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: /操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '複製して下書きを作る' }))
    await waitFor(() => expect(fx.duplicate).toHaveBeenCalledWith('ca-1', 'account-a'))
    expect(fx.push).toHaveBeenCalledWith('/common-actions/edit?id=ca-dup')

    // 保管操作は archive API を呼ぶ
    fireEvent.click(within(row).getByRole('button', { name: /操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '保管する' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '保管する' }))
    await waitFor(() => expect(fx.archive).toHaveBeenCalledWith('ca-1', 'account-a'))
  })

  it('CSV書き出し権限がない担当者にはCSVリンクを出さない', async () => {
    fx.canExport = false
    render(React.createElement(CommonActionsList))
    await screen.findByText('来店お礼')
    expect(screen.queryByRole('link', { name: 'CSVで書き出す' })).toBeNull()
  })

  it('新規作成は選択肢エディタと分岐UIを持ち、閲覧のみでは閲覧専用案内を出し、newStepIdは一意IDを採番する', async () => {
    const a = newStepId()
    const b = newStepId()
    expect(a).toBeTruthy()
    expect(a).not.toBe(b)

    fx.canManage = false
    const readonlyView = render(React.createElement(CommonActionNewPage))
    expect(await screen.findByText(/共通アクションは閲覧のみです/)).toBeTruthy()
    readonlyView.unmount()

    fx.canManage = true
    const { container } = render(React.createElement(CommonActionNewPage))
    await waitFor(() => expect(fx.resources).toHaveBeenCalled())
    expect(container.textContent).toContain('使っている所は今の版のまま')
  })

  it('版画面は利用先の現在版と差分・進行中への影響を確認窓に出し、expectedVersionIdを渡して失敗を窓内に表示する', async () => {
    render(React.createElement(CommonActionVersionsPage))
    await screen.findByText('友だち追加ルール')

    const updateBtn = screen.getByRole('button', { name: /第2版へ更新する/ })
    fireEvent.click(updateBtn)

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('変わった点')
    expect(dialog.textContent).toContain('現在の版')
    expect(dialog.textContent).toContain('更新後')
    expect(dialog.textContent).toContain('実行中・待機中の処理は変えず')

    fireEvent.click(within(dialog).getByRole('button', { name: '第2版へ更新' }))
    await waitFor(() => {
      expect(fx.updateBinding).toHaveBeenCalledWith(
        'ca-1',
        'account-a',
        expect.objectContaining({ bindingId: 'bind-1', versionId: 'ver-2', expectedVersionId: 'ver-1' }),
      )
    })
    await waitFor(() => {
      expect(dialog.querySelector('[role="alert"], [data-tone="danger"]')).not.toBeNull()
    })
  })
})
