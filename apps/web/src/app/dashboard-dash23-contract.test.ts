// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SideCard } from '@/components/dashboard/side-cards'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, loading: false }),
}))

import DashboardPage from '@/v8/dashboard/dashboard'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ダッシュボードの運用アラート見出しと省略防止', () => {
  it('SideCard の見出しには truncate を付けず、ダッシュボードに「運用アラート」を描画する', async () => {
    const cardView = render(React.createElement(SideCard, { title: '運用アラート' }, React.createElement('p', null, '中身')))
    const heading = screen.getByRole('heading', { level: 2, name: '運用アラート' })
    expect(heading.className).not.toContain('truncate')
    cardView.unmount()

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: false, error: 'none' }), { status: 404 }))
    render(React.createElement(DashboardPage))
    expect(await screen.findByRole('heading', { name: '運用アラート' })).toBeTruthy()
  })
})
