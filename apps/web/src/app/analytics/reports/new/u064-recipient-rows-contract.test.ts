// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findPickerDialog, pickEntities } from '@/components/shared/entity-picker-test-helpers'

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
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
    if (url.pathname === '/api/staff/me') {
      return new Response(JSON.stringify({ success: true, data: { role: 'owner' } }), { status: 200 })
    }
    if (url.pathname.startsWith('/api/analytics/report-schedules')) {
      return new Response(JSON.stringify({
        success: true,
        data: {
          items: [],
          options: {
            timeZone: 'Asia/Tokyo',
            savedAnalyses: [],
            recipients: [
              { id: 'u-1', name: '長い名前の担当者さん', role: 'owner', email: 'u1@example.com', lineLinked: true },
            ],
          },
        },
      }), { status: 200 })
    }
    return new Response(JSON.stringify({ success: true, data: { data: { state: 'unavailable', metrics: {} } } }), { status: 200 })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('レポート通知先の行リスト表示', () => {
  it('選択候補は氏名titleと役割ラベルを持ち、選んだ宛先を1人1行のリストで確認できる', async () => {
    const { container } = render(React.createElement(NewReportPage))
    const trigger = await screen.findByRole('button', { name: 'レポートを受け取る人' })

    // ピッカー内の候補行に氏名の全文titleと役割が出る
    trigger.click()
    const picker = await findPickerDialog()
    const nameEl = picker.querySelector('[title="長い名前の担当者さん"]')
    expect(nameEl).not.toBeNull()
    expect(picker.textContent).toContain('オーナー')
    screen.getByRole('button', { name: 'キャンセル' }).click()

    // 選択後は選んだ宛先が表示され、未選択メッセージが消える
    await pickEntities('レポートを受け取る人', ['長い名前の担当者さん'])
    expect(container.textContent).toContain('長い名前の担当者さん')
    expect(container.textContent).not.toContain('受け取る人を1人以上選んでください')
  })
})
