import { within } from '@testing-library/react'
import { favoriteFiltersMenu } from '@/test-utils/favorite-filters'
// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  fetchApi: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/automations/runs',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: 'A店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/layout/merged-tabs', () => ({ default: () => null }))
vi.mock('@/v8/automations/shell', async (orig) => {
  const actual = await orig<typeof import('@/v8/automations/shell')>()
  return {
    ...actual,
    useAutomationRunManage: () => ({ canOperate: true, canExport: true }),
  }
})
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn(async () => ({ success: true, data: { id: 'owner-1', role: 'owner' } })) },
      commonActions: { ...actual.api.commonActions, list: vi.fn(async () => ({ success: true, data: [] })) },
      automations: {
        ...actual.api.automations,
        list: vi.fn(async () => ({ success: true, data: [] })),
        templates: vi.fn(async () => ({ success: true, data: [] })),
      },
    },
  }
})

import AutomationRunsPage from '@/v8/automations/runs'

function makeItem(index: number) {
  return {
    id: `run-${index}`,
    occurredAt: '2026-09-20T01:00:00.000Z',
    subject: `顧客${index}さん`,
    accountLabel: 'A店',
    triggerLabel: '友だち追加',
    status: 'succeeded',
    detail: '完了',
    durationMs: 120,
    automationName: '予約案内',
    canRetry: false,
    versionNumber: 1,
    isTest: false,
    canCancel: false,
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  window.history.replaceState({}, '', '/automations/runs')
  window.dispatchEvent(new PopStateEvent('popstate'))
  fx.fetchApi.mockReset().mockImplementation(async (url: string) => {
    const params = new URL(url, 'http://worker.test').searchParams
    const offset = Number(params.get('offset') ?? '0')
    const limit = Number(params.get('limit') ?? '20')
    const count = Math.min(limit, Math.max(0, 35 - offset))
    const items = Array.from({ length: count }, (_, i) => makeItem(offset + i + 1))
    return {
      success: true,
      data: {
        summary: { total: 35, executed: 35, skipped: 0, failed: 0, mostRunName: '予約案内', mostRunCount: 35 },
        items,
        pagination: { total: 35, limit, offset },
      },
    }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function advanceDebounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(450)
  })
}

describe('実行記録のページ送りと表示範囲', () => {
  it('2ページ目へ進むとoffset=20で取得して表示範囲を更新し、絞り込み変更で先頭ページへ戻す', async () => {
    const { container } = render(React.createElement(AutomationRunsPage))
    await advanceDebounce()

    expect(screen.getByText('顧客1さん')).toBeTruthy()
    expect(container.textContent).toContain('1〜20')

    // 2ページ目へ進むと offset=20 で再取得し、21〜35件が表示される
    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    await advanceDebounce()

    const page2Url = fx.fetchApi.mock.calls.at(-1)?.[0] as string
    expect(new URL(page2Url, 'http://worker.test').searchParams.get('offset')).toBe('20')
    expect(screen.getByText('顧客21さん')).toBeTruthy()
    expect(container.textContent).toContain('21〜35')

    // 絞り込み条件を切り替えると offset=0 に戻る
    const filterTab = within(favoriteFiltersMenu()).getByRole('menuitem', { name: /失敗/ })
    fireEvent.click(filterTab)
    await advanceDebounce()

    const resetUrl = fx.fetchApi.mock.calls.at(-1)?.[0] as string
    expect(new URL(resetUrl, 'http://worker.test').searchParams.get('offset')).toBe('0')
  })
})
