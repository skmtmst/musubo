// @vitest-environment happy-dom
/*
 * 流入URLの保存前表示（未入力は例示、入力中は見本URL、見本QRは出さない）を実描画で確かめる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = 'http://worker.test'
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/inflow-links/new',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/pools-availability', () => ({ isPoolsFeatureAvailable: async () => false }))

import InflowCreateV8 from '@/v8/inflow-links/new/create'

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/scenarios') return json({ success: true, data: { items: [], total: 0, limit: 200, sort: [] } })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('流入URLの保存前表示', () => {
  it('REF未入力では例示URLと未発行案内を出し、REF入力後は見本URLと発行案内を出し、見本QRは出さない', async () => {
    render(React.createElement(InflowCreateV8))
    // 末尾の文字は自動で入る。空にした時だけ例の URL と未発行の案内に戻る。
    expect(await screen.findByText(/^http:\/\/worker\.test\/r\/line-[a-z0-9]{8}$/)).toBeTruthy()
    fireEvent.change(document.getElementById('ir-ref') as HTMLInputElement, { target: { value: '' } })
    expect(screen.getByText('例：http://worker.test/r/summer-ig')).toBeTruthy()
    expect(screen.getByText('まだ発行されていません')).toBeTruthy()
    expect(document.body.textContent).not.toContain('見本のQR')

    const refInput = document.getElementById('ir-ref') as HTMLInputElement
    fireEvent.change(refInput, { target: { value: 'autumn-pop' } })
    expect(screen.getByText('http://worker.test/r/autumn-pop')).toBeTruthy()
    expect(screen.getByText('発行するとできます')).toBeTruthy()
    expect(screen.queryByText('まだ発行されていません')).toBeNull()
    expect(document.body.textContent).not.toContain('見本のQR')
  })
})
