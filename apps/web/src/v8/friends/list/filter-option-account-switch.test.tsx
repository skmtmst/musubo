// @vitest-environment happy-dom
/*
 * 友だち一覧の候補は、種類ごとに届いた順で出す。
 * アカウントを切り替えたら、前のアカウントの候補を詳細条件などの窓へ渡さない。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => '/friends' }))
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }))
const account = vi.hoisted(() => ({ id: 'A' }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: account.id, loading: false }) }))
vi.mock('@/components/friends/advanced-search-dialog', () => ({ default: ({ tags }: { tags: Array<{ name: string }> }) => <output aria-label="詳細条件へ渡すタグ">{tags.map((tag) => tag.name).join('・')}</output> }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn() }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => false }) }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
const net = vi.hoisted(() => ({ tags: vi.fn(), operators: vi.fn(), scenarios: vi.fn() }))
vi.mock('@/lib/operators-cache', () => ({ loadOperators: (...args: unknown[]) => net.operators(...args) }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { list: async () => ({ success: true, data: { items: [], total: 0 } }) },
      friendStats: { get: async () => ({ success: false }) },
      tags: { list: (...args: unknown[]) => net.tags(...args) },
      scenarios: { list: (...args: unknown[]) => net.scenarios(...args) },
    },
  }
})

import List from './list'

beforeEach(() => {
  account.id = 'A'
  net.tags.mockReset().mockResolvedValue({ success: true, data: [{ id: 't1', name: 'VIP' }] })
  net.operators.mockReset().mockResolvedValue({ success: true, data: [{ id: 'u1', name: 'Kenta' }] })
  net.scenarios.mockReset().mockResolvedValue({ success: true, data: [{ id: 's1', name: 'あいさつ' }] })
})
afterEach(() => { cleanup(); sessionStorage.clear(); window.history.replaceState(null, '', '/friends') })

const valueOf = (buttonName: string) => (screen.getByRole('button', { name: buttonName }).closest('[data-entity-picker-field]') as HTMLElement | null)?.textContent ?? ''

test('シナリオの候補が届かなくても、届いたタグは名前で出す', async () => {
  window.history.replaceState(null, '', '/friends?tag=t1')
  net.scenarios.mockReset().mockReturnValue(new Promise(() => {}))
  render(<List />)
  await waitFor(() => expect(valueOf('タグで絞り込む')).toBe('タグ：VIP'))
})

test('アカウントを切り替えたら、前のアカウントのタグを詳細条件へ渡さない', async () => {
  const view = render(<List />)
  await waitFor(() => expect(screen.getByLabelText('詳細条件へ渡すタグ').textContent).toBe('VIP'))
  account.id = 'B'
  net.tags.mockReset().mockReturnValue(new Promise(() => {}))
  view.rerender(<List />)
  await waitFor(() => expect(screen.getByLabelText('詳細条件へ渡すタグ').textContent).toBe(''))
})

test('切り替えた先でタグを読めなくても、前のアカウントのタグを詳細条件へ渡さない', async () => {
  const view = render(<List />)
  await waitFor(() => expect(screen.getByLabelText('詳細条件へ渡すタグ').textContent).toBe('VIP'))
  account.id = 'B'
  net.tags.mockReset().mockResolvedValue({ success: false, error: 'offline' })
  view.rerender(<List />)
  await waitFor(() => expect(valueOf('タグで絞り込む')).toBe('タグ：すべて'))
  expect(screen.getByLabelText('詳細条件へ渡すタグ').textContent).toBe('')
})
