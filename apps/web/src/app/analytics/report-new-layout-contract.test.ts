// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('@/components/shared/select', () => ({
  default: ({ 'aria-label': label, value, onChange, options, size }: {
    'aria-label'?: string
    value: string
    onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
    size?: string
  }) =>
    React.createElement(
      'select',
      { 'aria-label': label, 'data-select-size': size ?? 'standard', value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) },
      options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label)),
    ),
}))

import NewReportPage from './reports/new/page'

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
    if (url.pathname === '/api/staff/me') {
      return new Response(JSON.stringify({ success: true, data: { role: 'owner' } }), { status: 200 })
    }
    if (url.pathname.startsWith('/api/analytics/report-schedules')) {
      return new Response(JSON.stringify({
        success: true,
        data: { items: [], options: { timeZone: 'Asia/Tokyo', savedAnalyses: [], recipients: [] } },
      }), { status: 200 })
    }
    return new Response(JSON.stringify({ success: true, data: { data: { state: 'unavailable', metrics: {} } } }), { status: 200 })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('定期レポートの入力欄幅と通知ルール表示', () => {
  it('間隔・送る曜日・送る日はすべてfull幅で描画され、集計する期間と「続いた日数」の条件を持つ', async () => {
    render(React.createElement(NewReportPage))

    const cadence = await screen.findByLabelText('間かく')
    expect(cadence.getAttribute('data-select-size')).toBe('full')
    const weekday = screen.getByLabelText('送る曜日')
    expect(weekday.getAttribute('data-select-size')).toBe('full')

    fireEvent.change(cadence, { target: { value: 'monthly' } })
    const monthDay = await screen.findByLabelText('送る日')
    expect(monthDay.getAttribute('data-select-size')).toBe('full')

    expect(screen.getByText('集計する期間')).toBeTruthy()

    // 成果0件の知らせ条件では「続いた日数」ラベルが出る
    const zeroConvBtn = screen.getByText(/成果.*0件|コンバージョン.*0件|成果が0/)
    fireEvent.click(zeroConvBtn)
    await waitFor(() => {
      expect(screen.getByText('続いた日数')).toBeTruthy()
    })
  })
})
