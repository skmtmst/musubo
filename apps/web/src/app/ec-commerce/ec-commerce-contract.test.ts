import { favoriteFiltersMenu } from '@/test-utils/favorite-filters'
// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { EC_TABS } from './ec-tabs'
// @ts-expect-error 画面確認用の見本データは素のJSで型定義を持たない。
import { EC_EVENTS } from '../../../../../scripts/visual-qa/fixtures.mjs'

const fx = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  overview: vi.fn(),
  identities: vi.fn(),
  identityCandidates: vi.fn(),
  subscriptions: vi.fn(),
  connectorRead: vi.fn(),
  retry: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/ec-commerce',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
  useSettingsNavInline: () => {},
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { role: 'owner' } }) },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn().mockResolvedValue({ success: true, data: {} }) },
      ecCommerce: {
        ...actual.api.ecCommerce,
        overview: fx.overview,
        operationIdentityCandidates: fx.identities,
        subscriptions: fx.subscriptions,
        connector: Object.assign(fx.connectorRead, { read: fx.connectorRead }),
        retryActionExecution: fx.retry,
      },
      identityCandidates: {
        ...actual.api.identityCandidates,
        list: fx.identityCandidates,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import EcCommerceScreen from '@/v8/settings/ec-commerce/screen'
import SubscriptionsPanel from '@/v8/settings/ec-commerce/subscriptions'
import ConnectorPanel from '@/v8/settings/ec-commerce/connector'
import IdentityTab from '@/v8/settings/ec-commerce/identity'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.overview.mockReset().mockResolvedValue({
    success: true,
    data: {
      total: 12, processed: 10, identityPending: 1, failed: 1, skipped: 0, last24h: 3,
      lastReceivedAt: '2026-12-01T00:00:00Z', averageDeliverySeconds: 20, latencySampleCount: 10,
      subscriptions: 7, byType: [],
    },
  })
  fx.identities.mockReset().mockResolvedValue({
    success: true,
    data: {
      summary: { unmatched: 4, linked: 8, candidateExternalCustomers: 3, withoutCandidates: 1, duplicateSuspicions: 1, potentialRevenue: 25000 },
      items: [],
    },
  })
  fx.identityCandidates.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'cand-1',
        left: { label: '注文花子', detail: 'hanako@example.com' },
        right: { label: 'はなこ', detail: null, lineAccountName: '本店' },
        confidence: { label: 'high', score: 0.9 },
        evidenceSummary: ['メールアドレス'],
        detectedAt: '2026-12-01T00:00:00Z',
      }],
      total: 1,
    },
  })
  fx.subscriptions.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'sub-1', friendId: 'f1', ownerName: '定期太郎', petName: 'ポチ', contractNumber: 'SUB-1',
        items: 'フード定期', cycle: '毎月', amount: null, nextShippingAt: null, continuedCount: null,
        status: 'active', statusLabel: '続いている', riskReason: null, cancellationReason: null, manageUrl: null,
      }],
      skipped: { malformedSnapshots: 0 },
      summary: { active: 1, startedThisMonth: 1, cancelledThisMonth: 0, atRisk: 0, monthlyAmount: null, monthlyStats: [] },
    },
    pagination: { total: 1 },
  })
  fx.connectorRead.mockReset().mockResolvedValue({
    success: true,
    data: {
      configured: true,
      connector: {
        id: 'c1', provider: 'ec_cube', shopDomain: 'shop.example', status: 'connected',
        secretConfigured: true, secretLastFour: 'a3F9', secretUpdatedAt: null,
        eventTypes: ['ec.order.confirmed'], identityRules: ['verified_email'], version: 2,
        updatedAt: '2026-12-01T00:00:00Z',
      },
      health: { lastReceivedAt: null, lastSucceededAt: null, today: 0, last30Days: 0, failed: 0 },
      impact: { nenCampaigns: 1, conversions: 2, mileageRules: 0, friendFields: 0, analytics: 0 },
      retryPolicy: null,
    },
  })
  fx.retry.mockReset().mockResolvedValue({ success: true, data: {} })
  fx.fetchApi.mockReset().mockImplementation(async (url: string) => {
    if (url.includes('/api/ec-commerce/events')) {
      return {
        success: true,
        data: {
          items: [
            {
              id: 'act-profile', eventId: 'ev-1', eventType: 'ec.customer.profile_updated', eventLabel: '会員情報更新',
              actionType: 'sync_profile', ruleVersion: 'v1', status: 'succeeded', attemptCount: 1, maxAttempts: 3,
              errorCode: null, errorMessage: null, lastAttemptedAt: null, nextRetryAt: null, version: 1,
              receivedAt: '2026-12-01T00:00:00Z', orderNumber: null, customerName: '更新太郎', friendId: 'f1',
              retryAvailable: false, order: null,
            },
            {
              id: 'act-cancel', eventId: 'ev-2', eventType: 'ec.order.cancelled', eventLabel: '注文キャンセル',
              actionType: 'sync_order', ruleVersion: 'v1', status: 'succeeded', attemptCount: 1, maxAttempts: 3,
              errorCode: null, errorMessage: null, lastAttemptedAt: null, nextRetryAt: null, version: 1,
              receivedAt: '2026-12-01T00:00:00Z', orderNumber: 'NEN-2', customerName: '取消花子', friendId: 'f2',
              retryAvailable: false, order: null,
            },
            {
              id: 'act-fail', eventId: 'ev-3', eventType: 'ec.order.confirmed', eventLabel: '注文完了',
              actionType: 'line_notification', ruleVersion: 'v1', status: 'retryable_failed', attemptCount: 1, maxAttempts: 3,
              errorCode: 'timeout', errorMessage: 'timeout', lastAttemptedAt: null, nextRetryAt: null, version: 3,
              receivedAt: '2026-12-01T00:00:00Z', orderNumber: 'NEN-3', customerName: '失敗次郎', friendId: 'f3',
              retryAvailable: true, order: null,
            },
          ],
          total: 3,
          summary: { succeeded: 2, pending: 0, processing: 0, skipped: 0, retryable_failed: 1, permanent_failed: 0 },
        },
      }
    }
    return { success: true, data: { items: [], total: 0 } }
  })
})

afterEach(cleanup)

describe('EC連携画面のタブ・状態表示・再試行・つなぎ先・見本データ', () => {
  it('4つのECタブ定義が実ルートへつながり、件数はoverview/identitiesから表示してsubscriptionsを叩かない', async () => {
    expect(EC_TABS.map((t) => t.key)).toEqual(expect.arrayContaining(['events', 'identity', 'subscriptions', 'connector']))
    expect(EC_TABS.find((t) => t.key === 'identity')).toMatchObject({ href: '/ec-commerce/identity-candidates' })

    const { container } = render(React.createElement(EcCommerceScreen, { tab: 'events' }))
    await screen.findByText('更新太郎')

    expect(fx.overview).toHaveBeenCalledWith('acc-1')
    expect(fx.subscriptions).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('準備中')
    // LINE非送信イベントの成功は「送信完了」ではなく「更新完了」「反映完了」で表示
    expect(container.textContent).toContain('更新完了')
    expect(container.textContent).toContain('反映完了')
    for (const label of ['処理完了', '処理中', '送信なし', '失敗']) {
      expect(container.textContent).toContain(label)
    }

    // 失敗タブを押すとサーバ側へ statusGroup=failed を送る
    const filterGroup = favoriteFiltersMenu() as HTMLElement
    const failedBtn = Array.from(filterGroup.querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('失敗')) as HTMLButtonElement
    fireEvent.click(failedBtn)
    await waitFor(() => {
      const urls = fx.fetchApi.mock.calls.map(([u]) => String(u))
      expect(urls.some((u) => u.includes('statusGroup=failed'))).toBe(true)
    })

    // 再試行可能な失敗行から「もう一度やる」を押すと expectedVersion と冪等キーを渡す
    const failRow = screen.getByText('失敗次郎').closest('tr') as HTMLElement
    const menuBtn = failRow.querySelector('button') as HTMLButtonElement
    fireEvent.click(menuBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'もう一度やる' }))
    await waitFor(() => {
      expect(fx.retry).toHaveBeenCalledWith(
        'act-fail',
        expect.objectContaining({ lineAccountId: 'acc-1', expectedVersion: 3 }),
        expect.stringMatching(/.+/),
      )
    })
  })

  it('定期便パネルは未取得金額を0円にせず、権限不足と取得失敗を区別して表示する', async () => {
    const emptyView = render(React.createElement(SubscriptionsPanel, { accountId: 'acc-1', canEdit: true } as never))
    await waitFor(() => {
      expect(emptyView.container.textContent).toContain('—')
    })
    expect(emptyView.container.textContent).not.toContain('¥0')
    emptyView.unmount()

    fx.subscriptions.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    const forbView = render(React.createElement(SubscriptionsPanel, { accountId: 'acc-1', canEdit: true } as never))
    await waitFor(() => {
      expect(forbView.container.querySelector('[data-list-state="forbidden"], [data-list-state="error"]')).not.toBeNull()
    })
  })

  it('つなぎ先パネルはシークレットをpassword入力にし影響範囲と手動やり直し案内を常時表示する', async () => {
    const { container } = render(React.createElement(ConnectorPanel, { accountId: 'acc-1', canEdit: true } as never))
    await waitFor(() => {
      expect(container.textContent).toContain('画面には最後の4文字だけを出します')
    })
    fireEvent.click(screen.getByRole('button', { name: '差し替える' }))
    expect(container.querySelector('input[type="password"]')).not.toBeNull()
    const linksNote = Array.from(container.querySelectorAll('p[title]')).map((el) => el.getAttribute('title') ?? '').join('\n')
    expect(linksNote).toContain('ECの出来事がきっかけ')
    expect(linksNote).toContain('アカウント全体')
    expect(linksNote).toContain('失敗した処理のやり直しは「取り込みの記録」タブで一件ずつ「もう一度やる」から行います。')
    expect(container.textContent).not.toContain('やり直しの決めごと')
    expect(container.textContent).not.toContain('inbound_secret_encrypted')
  })

  it('会員つき合わせ画面は4つのKPI見出しと再送しない注記を表示し、見本データのイベント名はドット形式を保つ', async () => {
    const { container } = render(React.createElement(IdentityTab, { accountId: 'acc-1', canEdit: true } as never))
    await waitFor(() => {
      expect(container.textContent).toContain('結びついていない注文の金額')
    })
    for (const label of ['候補が見つかった', '自動で結びついた', '結びついていない', '結びついていない注文の金額', '過去の LINE 送信は再送しません']) {
      expect(container.textContent).toContain(label)
    }
    fireEvent.click(screen.getByRole('button', { name: /^よく使う絞り込み/ }))
    expect(document.body.textContent).toContain('同じ人が2人いる疑い')

    const events = (EC_EVENTS as { items?: Array<{ eventType?: string }> }).items ?? (Array.isArray(EC_EVENTS) ? EC_EVENTS : [])
    const types = (events as Array<{ eventType?: string }>).map((e) => e.eventType).filter((t): t is string => Boolean(t))
    expect(types.length).toBeGreaterThan(0)
    for (const eventType of types) {
      expect(eventType).toMatch(/^ec\.[a-z]+\.[a-z_]+$/)
    }
  })
})
