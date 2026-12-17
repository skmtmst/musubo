// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  search: 'tab=points',
  definitions: vi.fn(),
  report: vi.fn(),
  issueIngestSecret: vi.fn(),
  definitionEvents: vi.fn(),
  ingestionEvents: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/v8/affiliates/affiliators', () => ({ default: () => <div data-testid="affiliators-tab">紹介者一覧</div> }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '支店' }] }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => verifiedStaffRole('owner') }))
vi.mock('@/lib/use-managed-folders', () => ({ useManagedFolders: () => ({ folders: [], status: 'ready', reload: vi.fn() }) }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      conversions: {
        ...actual.api.conversions,
        definitions: (...args: unknown[]) => fx.definitions(...args),
        definitionReport: (...args: unknown[]) => fx.report(...args),
        issueIngestSecret: (...args: unknown[]) => fx.issueIngestSecret(...args),
        definitionEvents: (...args: unknown[]) => fx.definitionEvents(...args),
        ingestionEvents: (...args: unknown[]) => fx.ingestionEvents(...args),
      },
    },
  }
})

import ConversionListV8 from './list'
import AffiliatesV8 from '@/v8/affiliates/affiliates'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const samplePoint = {
  id: 'cv-1',
  lineAccountId: 'acc-1',
  name: '購入完了',
  state: 'active' as const,
  status: 'active' as const,
  sourceType: 'ec_order_confirmed',
  sourceConfig: {},
  measureMethod: 'webhook' as const,
  targetUrl: null,
  ingest: { configured: true, disabledAt: null },
  deduplicationMode: 'every' as const,
  deduplicationWindowDays: null,
  valueMode: 'none' as const,
  value: null,
  reversalPolicy: 'keep' as const,
  attributionDays: 30,
  count30d: 3,
  value30d: 0,
  metrics: { netCount: 3, netValue: 0 },
  usageCount: 0,
  usageNames: [],
  folderId: null,
  version: 1,
  stoppedAt: null,
  updatedAt: '2026-10-01T00:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.definitions.mockImplementation(async (params?: { lineAccountId?: string }) => ({
    success: true,
    data: {
      items: params?.lineAccountId === 'acc-2' ? [] : [samplePoint],
      pagination: { total: params?.lineAccountId === 'acc-2' ? 0 : 1, nextCursor: null },
      stateCounts: { active: 1, stopped: 0, draft: 0, invalid: 0, sourceStopped: 0 },
    },
  }))
  fx.report.mockResolvedValue({
    success: true,
    data: { kpis: { netCount: 3, previousNetCount: 0, netValue: 0 }, byDefinition: [] },
  })
  fx.definitionEvents.mockResolvedValue({ success: true, data: { items: [] } })
  fx.ingestionEvents.mockResolvedValue({ success: true, data: { items: [] } })
})

afterEach(() => {
  cleanup()
})

describe('成果地点一覧の店切替時の旧窓クローズと対象別ロック保持', () => {
  it('詳細窓を開いたまま店を切り替えると前の店の詳細窓を閉じ、元の店へ戻しても鍵発行の通信完了まで二重送信しない', async () => {
    const holdIssue = deferred<{ success: boolean; data: { secret: string } }>()
    fx.issueIngestSecret.mockReturnValue(holdIssue.promise)

    const view = render(<ConversionListV8 accountId="acc-1" />)
    const rowMenu = await screen.findByRole('button', { name: /購入完了.*操作/ })
    fireEvent.click(rowMenu)
    fireEvent.click(await screen.findByRole('menuitem', { name: '成果地点の詳細を見る' }))

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '鍵を出し直す' }))
    await waitFor(() => expect(fx.issueIngestSecret).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<ConversionListV8 accountId="acc-2" />)
    expect(screen.queryByRole('dialog')).toBeNull()

    fx.accountId = 'acc-1'
    view.rerender(<ConversionListV8 accountId="acc-1" />)
    const rowMenuBack = await screen.findByRole('button', { name: /購入完了.*操作/ })
    fireEvent.click(rowMenuBack)
    fireEvent.click(await screen.findByRole('menuitem', { name: '成果地点の詳細を見る' }))
    const dialogBack = await screen.findByRole('dialog')
    fireEvent.click(within(dialogBack).getByRole('button', { name: '鍵を出し直す' }))
    expect(fx.issueIngestSecret).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdIssue.resolve({ success: true, data: { secret: 'sec-1' } })
      await Promise.resolve()
    })
  })

  it('affiliates 配下を未変更のまま実際の親ページ AffiliatesV8（?tab=points）で鍵発行の通信中に別タブへ切り替えて戻しても issueIngestSecret を2回呼ばない', async () => {
    const holdIssue = deferred<{ success: boolean; data: { secret: string } }>()
    fx.issueIngestSecret.mockReturnValue(holdIssue.promise)
    fx.search = 'tab=points'

    const view = render(<AffiliatesV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /購入完了.*操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '成果地点の詳細を見る' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '鍵を出し直す' }))
    await waitFor(() => expect(fx.issueIngestSecret).toHaveBeenCalledTimes(1))

    // 別タブへ切り替えて ConversionListV8（key=tab）をアンマウントし、再度 points タブへ戻す
    fx.search = 'tab=affiliates'
    view.rerender(<AffiliatesV8 />)
    expect(screen.getByTestId('affiliators-tab')).toBeTruthy()

    fx.search = 'tab=points'
    view.rerender(<AffiliatesV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /購入完了.*操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '成果地点の詳細を見る' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '鍵を出し直す' }))
    expect(fx.issueIngestSecret).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdIssue.resolve({ success: true, data: { secret: 'sec-1' } })
      await Promise.resolve()
    })
  })
})
