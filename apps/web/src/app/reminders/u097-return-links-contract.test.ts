// @vitest-environment happy-dom
/*
 * 友だち情報欄の移行画面で、アカウント未選択と対象なしの両方に一覧へ戻るリンクがあることを実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: null as string | null,
  query: 'id=missing-field',
  listFields: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/tags/fields/migrate',
  useSearchParams: () => new URLSearchParams(fx.query),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: {
        ...actual.api.friendFields,
        list: fx.listFields,
      },
    },
  }
})

import FieldMigrateV8 from '@/v8/tags/field-migrate'

beforeEach(() => {
  fx.accountId = null
  fx.query = 'id=missing-field'
  fx.listFields.mockReset().mockResolvedValue({ success: true, data: [] })
})

afterEach(cleanup)

describe('一覧へ戻る操作を置く', () => {
  it('タグの移行はアカウント未選択と対象なしの両方で友だち情報欄の一覧へ戻れる', async () => {
    const view = render(React.createElement(FieldMigrateV8))
    const noAccountLink = await screen.findByRole('link', { name: '友だち情報欄の一覧へ戻る' })
    expect(noAccountLink.getAttribute('href')).toBe('/tags?tab=fields')
    view.unmount()

    fx.accountId = 'account-a'
    render(React.createElement(FieldMigrateV8))
    expect(await screen.findByText('移行元の項目が見つかりません')).toBeTruthy()
    const missingLink = screen.getByRole('link', { name: '友だち情報欄の一覧へ戻る' })
    expect(missingLink.getAttribute('href')).toBe('/tags?tab=fields')
  })
})
