// @vitest-environment happy-dom
/*
 * リマインダ一覧の状態（失敗・空・閲覧のみ・狭幅）に各板IDが付くことを実描画で確かめる。
 * 編集の競合（k32cn・比べる・読み直し）は reminder-save-conflict-react.test.tsx が実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fx = vi.hoisted(() => ({ narrow: false }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => fx.narrow }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/reminders',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null, loading: false }),
}))

import RemindersPage from './page'

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

let mode: 'normal' | 'empty' | 'error' | 'viewer' = 'normal'

beforeEach(() => {
  mode = 'normal'
  fx.narrow = false
  document.documentElement.dataset.theme = 'v8'
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.pathname === '/api/staff/me') return response({ success: true, data: { role: mode === 'viewer' ? 'viewer' : 'owner' } })
    if (url.pathname === '/api/folders') return response({ success: true, data: [], unfiledCount: 0 })
    if (url.pathname === '/api/list-stats') return response({ success: true, data: { reminders: { total: 1, active: 1, waiting: 0, sentThisMonth: 0, failed: 0 } } })
    if (url.pathname === '/api/reminders') {
      if (mode === 'error') return response({ success: false, error: 'down' }, 500)
      if (mode === 'empty') return response({ success: true, data: { items: [], total: 0, limit: 20 } })
      return response({
        success: true,
        data: {
          items: [{
            id: 'r-1', name: '予約前のお知らせ', description: null, isActive: true, lifecycleStatus: 'published',
            triggerType: 'booking', deliveryMode: 'time', triggerOffsetMinutes: 0, sendAtTime: '09:00',
            folderId: null, stepCount: 1, timingSummary: '前日 09:00', hasFailure: false, plannedDeliveries: 1,
            failedCount: 0, nextScheduledAt: null, displayOrder: 0, createdAt: '2026-09-01 00:00', updatedAt: '2026-09-02 00:00',
          }],
          total: 1,
          limit: 20,
        },
      })
    }
    return response({ success: true, data: {} })
  }))
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
  vi.unstubAllGlobals()
})

describe('リマインダの残りの板ID', () => {
  it('失敗と未作成のどちらにも RrYYJ の板IDが付く', async () => {
    mode = 'error'
    const first = render(React.createElement(RemindersPage))
    await screen.findByText('リマインダを読み込めませんでした')
    expect(document.querySelector('[data-design-node="RrYYJ"]')).not.toBeNull()
    first.unmount()

    mode = 'empty'
    render(React.createElement(RemindersPage))
    await screen.findByText('まだリマインダがありません')
    expect(document.querySelector('[data-design-node="RrYYJ"]')).not.toBeNull()
  })

  it('閲覧のみの人には a5C1p の帯が出る', async () => {
    mode = 'viewer'
    render(React.createElement(RemindersPage))
    await waitFor(() => expect(document.querySelector('[data-design-node="a5C1p"]')?.textContent).toContain('閲覧のみで見ています'))
  })

  it('狭い幅では Iffil、通常幅では apLqS になる', async () => {
    const wide = render(React.createElement(RemindersPage))
    await screen.findByText('予約前のお知らせ')
    expect(document.querySelector('[data-design-node="apLqS"]')).not.toBeNull()
    wide.unmount()

    fx.narrow = true
    render(React.createElement(RemindersPage))
    await screen.findByText('予約前のお知らせ')
    expect(document.querySelector('[data-design-node="Iffil"]')).not.toBeNull()
  })
})
