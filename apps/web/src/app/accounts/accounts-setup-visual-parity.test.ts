// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  redirect: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  redirect: fx.redirect,
  useRouter: () => ({ push: fx.push, replace: fx.replace, refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/accounts',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'a1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
  usePageChrome: () => ({}),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: { get: vi.fn(async () => ({ success: true, data: { style: 'standard', styleSelected: true } })) },
}))
vi.mock('@/components/accounts/account-ordering', () => ({
  default: () => React.createElement('div', { 'data-testid': 'account-ordering' }, '階層編集'),
}))
vi.mock('@/components/hq/notice-line-register-dialog', () => ({ default: () => null }))
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,QR' } }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [{ id: 'a1', name: '本店アカウント', channelId: '1234567890', isActive: true, parentLineAccountId: null, archivedAt: null, webhook: { status: 'matched' } }],
        }),
      },
      staff: { ...actual.api.staff, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      lineAccountTags: { ...actual.api.lineAccountTags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import AccountsPage from './page'
import NewAccountPage from './new/page'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.redirect.mockReset()
  fx.push.mockReset()
  fx.replace.mockReset()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"success":true,"data":{}}', { status: 200, headers: { 'content-type': 'application/json' } })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('LINEアカウント一覧と新規登録の構成', () => {
  it('一覧は他画面へ転送せず、初期表示に階層編集部品を差し込まない', async () => {
    render(React.createElement(AccountsPage))
    await screen.findByText('本店アカウント')
    expect(fx.redirect).not.toHaveBeenCalled()
    expect(fx.replace).not.toHaveBeenCalledWith('/hq')
    expect(screen.queryByTestId('account-ordering')).toBeNull()
  })

  it('新規登録は転送せず、古い直入力欄（トークン・LIFF ID・タイムゾーン）を出さない', async () => {
    const { container } = render(React.createElement(NewAccountPage))
    await screen.findByRole('heading', { level: 1 })
    expect(fx.redirect).not.toHaveBeenCalled()
    expect(fx.replace).not.toHaveBeenCalledWith('/restaurant-test/stores/new')
    expect(container.querySelector('#channel-access-token')).toBeNull()
    expect(container.querySelector('#liff-id')).toBeNull()
    expect(container.querySelector('#account-timezone')).toBeNull()
  })
})
