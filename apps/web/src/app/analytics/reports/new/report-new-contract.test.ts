// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  writes: 0,
  options: null as null | { timeZone: string; savedAnalyses: unknown[]; recipients: Array<{ id: string; name: string; role: string; email: string; lineLinked: boolean }> },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _p, replace: _r, ...props }: React.ComponentProps<'a'> & { href: string; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/analytics/reports/new',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: vi.fn(),
  usePageCrumbs: vi.fn(),
  usePageChrome: () => ({ title: null, fullWidth: false }),
}))

import NewReportPage from './page'

beforeEach(() => {
  fx.options = null
  fx.writes = 0
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    if (init?.method && !['GET', 'OPTIONS'].includes(init.method)) fx.writes += 1
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
    if (url.pathname === '/api/staff/me') {
      return new Response(JSON.stringify({ success: true, data: { role: 'owner' } }), { status: 200 })
    }
    if (url.pathname.startsWith('/api/analytics/report-schedules')) {
      return new Response(JSON.stringify({
        success: true,
        data: { items: [], options: fx.options },
      }), { status: 200 })
    }
    return new Response(JSON.stringify({ success: true, data: { data: { state: 'unavailable', metrics: {} } } }), { status: 200 })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('定期レポート作成の初期状態と空の宛先制御', () => {
  it('設定オプションが無いときは空状態「受け取るログインユーザーがいません」を出し、フォーム表示時は板ID H5UoIu で初期宛先を空のまま押せる保存で検査する', async () => {
    const { container } = render(React.createElement(NewReportPage))

    expect(await screen.findByText('受け取るログインユーザーがいません')).toBeTruthy()
    expect(container.querySelector('[data-list-state="empty"]')).not.toBeNull()
    cleanup()

    // 受信者候補が複数あっても初期状態では自動選択せず、押すと欄を検査して送信を止める
    fx.options = {
      timeZone: 'Asia/Tokyo',
      savedAnalyses: [],
      recipients: [
        { id: 'u-1', name: '担当A', role: 'owner', email: 'a@example.com', lineLinked: true },
        { id: 'u-2', name: '担当B', role: 'admin', email: 'b@example.com', lineLinked: true },
      ],
    }
    const view2 = render(React.createElement(NewReportPage))
    expect(await screen.findByRole('button', { name: 'レポートを受け取る人' })).toBeTruthy()
    expect(view2.container.querySelector('[data-design-node="H5UoIu"]')).not.toBeNull()
    expect(view2.container.textContent).not.toContain('report@example.com')
    const footer = view2.container.querySelector('[data-template-region="footer"]') as HTMLElement
    const submit2 = footer.querySelector('button[data-variant="primary"]') as HTMLButtonElement
    expect(submit2).not.toBeNull()
    expect(submit2.disabled).toBe(false)
    fireEvent.change(screen.getByPlaceholderText('例：週次まとめ'), { target: { value: '週次レポート' } })
    fireEvent.click(submit2)
    expect(fx.writes).toBe(0)
    expect(await screen.findByText(/保存できません。/)).toBeTruthy()
    expect(document.querySelector('#report-recipients')?.getAttribute('aria-invalid')).toBe('true')
  })
})
