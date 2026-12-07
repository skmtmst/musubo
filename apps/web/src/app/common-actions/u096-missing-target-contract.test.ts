// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  id: '',
  getGroup: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  accountState: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(fx.id ? `id=${fx.id}` : ''),
  usePathname: () => '/rich-menus/edit',
  useRouter: () => fx.router,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => fx.accountState,
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      richMenuGroups: {
        ...actual.api.richMenuGroups,
        get: fx.getGroup,
      },
      richMenus: {
        ...actual.api.richMenus,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
        listTemplates: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      forms: { ...actual.api.forms, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import { ApiError } from '@/lib/api'
import RichMenuEditPage from '../rich-menus/edit/page'

beforeEach(() => {
  fx.id = ''
  fx.getGroup.mockReset()
})

afterEach(cleanup)

describe('対象未指定・対象なし・権限なし・読込失敗の案内', () => {
  it('リッチメニュー編集は対象未指定で専用案内と一覧リンクを出し、技術文言を出さない', async () => {
    const { container } = render(React.createElement(RichMenuEditPage))
    expect(await screen.findByText('編集するリッチメニューが指定されていません')).toBeTruthy()
    expect(container.textContent).not.toContain('対象が指定されていません')
    expect(container.textContent).not.toContain('IDが不正')
    expect(container.querySelector('a[href="/rich-menus"]')).not.toBeNull()
  })

  it('リッチメニュー編集は404・403・500を別々に案内し、500では再試行で再取得する', async () => {
    fx.id = 'rm-1'
    fx.getGroup.mockRejectedValueOnce(new ApiError(404, 'not found'))
    const nf = render(React.createElement(RichMenuEditPage))
    expect(await screen.findByText('このリッチメニューは見つかりません')).toBeTruthy()
    nf.unmount()

    fx.getGroup.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    const forb = render(React.createElement(RichMenuEditPage))
    await waitFor(() => {
      expect(forb.container.querySelector('[data-list-state="forbidden"]')).not.toBeNull()
    })
    forb.unmount()

    fx.getGroup.mockRejectedValueOnce(new ApiError(500, 'boom')).mockRejectedValueOnce(new ApiError(404, 'not found'))
    render(React.createElement(RichMenuEditPage))
    const retryBtn = await screen.findByRole('button', { name: /もう一度読み込む/ })
    fireEvent.click(retryBtn)
    await waitFor(() => expect(fx.getGroup).toHaveBeenCalledTimes(4))
  })
})
