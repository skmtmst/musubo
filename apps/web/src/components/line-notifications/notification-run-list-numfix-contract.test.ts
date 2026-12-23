// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/line-notifications',
}))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => 'owner',
  usePermissionLockReason: () => null,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineNotifications: {
        ...actual.api.lineNotifications,
        operatorRules: {
          ...actual.api.lineNotifications.operatorRules,
          list: vi.fn(async () => ({ success: true, data: { items: [], summary: { total: 0, published: 0, draft: 0, recipients: 0 } } })),
        },
        deliveries: vi.fn(async () => ({
          success: true,
          data: {
            items: [{
              id: 'd-1', recipientType: 'customer', notificationName: '発送のお知らせ',
              source: 'EC連携', sourceEventId: 'ev-1', friendId: 'f-1', friendName: '山田太郎',
              orderNumber: 'NEN-1', channel: 'line', status: 'failed', reason: '通信失敗',
              receivedAt: '2026-10-01T01:00:00+09:00', acceptedAt: null, clickedAt: null,
              attemptCount: 2, recordVersion: 1, version: 1, retryAvailable: true,
            }],
            summary: { accepted: 0, failed: 1, excluded: 0, pending: 0 },
            coverage: { source: 'notification_delivery_ledger', unassignedHistoricalRowsExcluded: true, attemptHistoryAvailable: true, retryAvailable: true },
          },
          pagination: { total: 1, limit: 20, offset: 0 },
        })),
      },
    },
  }
})

import OperatorTab from '@/v8/settings/line-notifications/operator-tab'
import RunsTab from '@/v8/settings/line-notifications/runs-tab'

const css = readFileSync(join(__dirname, '../../v8/settings/line-notifications/screen.module.css'), 'utf8')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('LINE通知の検索欄・履歴行の文字契約', () => {
  it('運用者タブの検索欄と記録タブの日時・試行履歴を共通部品と専用クラスで描画する', async () => {
    render(React.createElement(OperatorTab, {
      lineAccountId: 'acc-1',
      canManage: true,
      exportOpen: false,
      onExportClose: vi.fn(),
    }))
    expect(await screen.findByRole('searchbox', { name: 'お知らせを検索' })).toBeTruthy()
    cleanup()

    render(React.createElement(RunsTab, {
      lineAccountId: 'acc-1',
      mode: 'failures',
      canManage: true,
    } as never))
    expect(await screen.findByText('山田太郎')).toBeTruthy()
    expect(document.body.textContent).toContain('2')
    // font-weight / font-size トークンは happy-dom で実測できないため CSS を確認する。
    expect(css).toMatch(/\.runWhen\s*\{[\s\S]*?font-weight: 600/)
    expect(css).toMatch(/\.runAttempts\s*\{[\s\S]*?font-size: var\(--tpl-sb-row-sub\)/)
  })
})
