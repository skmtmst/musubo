// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/events/bookings',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A', role: 'owner' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))

import BookingsPage from './page'

afterEach(cleanup)

describe('イベント申込の選び直し', () => {
  it('イベント未指定時はエラー文言だけでなく一覧へ戻る入口を出す', () => {
    render(React.createElement(BookingsPage))
    expect(screen.getByText('どのイベントの申込かが決まっていません')).toBeTruthy()
    const backLink = screen.getByRole('link', { name: 'イベント一覧へ戻る' })
    expect(backLink.getAttribute('href')).toBe('/events')
  })
})
