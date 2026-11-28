// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({ role: 'owner' as string | null, list: vi.fn(), stats: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/friends',
}))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'A', loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn() }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => fx.role }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => false }) }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/operators-cache', () => ({ loadOperators: async () => ({ success: true, data: [] }) }))
// 選ぶ欄の部品は自分の試験が持つ。ここで見たいのは選んだ値が一覧の取り方へ届くことなので素の select にする。
vi.mock('@/components/shared/select', () => ({
  default: ({ options, value, onChange, 'aria-label': label }: { options: { value: string; label: string }[]; value: string; onChange: (value: string) => void; 'aria-label'?: string }) => (
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}))
vi.mock('@/components/shared/entity-select', () => import('@/test-utils/entity-select-mock'))
vi.mock('@/lib/api/helpers/gap3', async original => ({
  ...await original<typeof import('@/lib/api/helpers/gap3')>(),
  memberRanksApi: { program: async () => ({ success: false, error: 'off' }), friend: async () => ({ success: false, error: 'off' }) },
}))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { ...actual.api.friends, list: fx.list },
      friendStats: { get: fx.stats },
      tags: { list: async () => ({ success: true, data: [] }) },
      scenarios: { list: async () => ({ success: true, data: [] }) },
    },
  }
})

import List from '@/v8/friends/list/list'

beforeEach(() => {
  window.history.replaceState(null, '', '/friends')
  sessionStorage.clear()
  fx.role = 'owner'
  fx.list.mockReset().mockResolvedValue({ success: true, data: { items: [{ id: 'f1', displayName: '見本', tags: [], metadata: {}, createdAt: '2026-10-01T00:00:00Z', updatedAt: 'v1', isFollowing: true }], total: 240 } })
  fx.stats.mockReset().mockResolvedValue({ success: false, error: 'down' })
})
afterEach(() => { cleanup(); sessionStorage.clear() })

it('友だち一覧で省略されたページ番号から最後へ進める', async () => {
  render(<List />)
  const navigation = () => screen.getByRole('navigation', { name: '友だち一覧のページ' })
  await screen.findByRole('navigation', { name: '友だち一覧のページ' })
  await waitFor(() => expect(within(navigation()).getByLabelText('3ページ目へ').hasAttribute('disabled')).toBe(false))
  fireEvent.click(within(navigation()).getByLabelText('3ページ目へ'))
  for (const offset of ['40', '60', '80']) {
    await waitFor(() => expect(fx.list.mock.calls.at(-1)?.[0]).toMatchObject({ offset }))
    await waitFor(() => expect(within(navigation()).getByLabelText('次のページ').hasAttribute('disabled')).toBe(false))
    fireEvent.click(within(navigation()).getByLabelText('次のページ'))
  }
  await waitFor(() => expect(within(navigation()).getAllByRole('button', { name: /ページ目へ/ }).map(button => button.textContent)).toEqual(['1', '6', '12']))
  expect(within(navigation()).getAllByText('…')).toHaveLength(2)
  expect(within(navigation()).getByLabelText('6ページ目へ').getAttribute('aria-current')).toBe('page')
  await waitFor(() => expect(within(navigation()).getByLabelText('12ページ目へ').hasAttribute('disabled')).toBe(false))
  fireEvent.click(within(navigation()).getByLabelText('12ページ目へ'))
  await waitFor(() => expect(fx.list.mock.calls.at(-1)?.[0]).toMatchObject({ offset: '220', limit: 20 }))
})
