// @vitest-environment happy-dom
/*
 * 1152 の一覧でも名前の前にフォルダの丸を出すことを、実際の描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import V8EarningRulesTab from '@/v8/mileage/earning-rules'
import { MileageShell } from '@/v8/mileage/frame'
import { FolderDotName } from '@/components/shared/folder-dot'
import { ListFolderContext } from '@/components/shared/list-folder-context'
import type { MileageEarningRuleV6 } from '@/lib/api'

const calls = vi.hoisted(() => ({
  earningRulesV6: vi.fn(),
  history: vi.fn(),
  friendsV6: vi.fn(),
  updateRule: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  api: {
    mileage: {
      earningRulesV6: calls.earningRulesV6,
      history: calls.history,
      friendsV6: calls.friendsV6,
      updateRule: calls.updateRule,
    },
  },
  ApiError: class extends Error { status?: number },
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/mileage',
}))
vi.mock('@/lib/admin-session', () => ({ adminSessionHeaders: () => ({}) }))

const sampleRule: MileageEarningRuleV6 = {
  id: 'r1',
  published: {
    name: '購入マイル', eventType: 'purchase', source: null, amount: 10,
    initialStatus: 'available', validFrom: null, validUntil: null,
    status: 'published', updatedAt: '2026-09-01T00:00:00+09:00',
  },
  draft: {
    name: '購入マイル', eventType: 'purchase', source: null, amount: 10,
    initialStatus: 'available', validFrom: null, validUntil: null,
    expiresAfterDays: null, cancellationEventTypes: [],
    targetConditions: null, sortOrder: 0,
  },
  draftVersion: 1,
  draftUpdatedAt: '2026-09-01T00:00:00+09:00',
  publishedVersion: 1,
  metrics30d: { eligible: 0, granted: 0, grantedMiles: 0, excluded: 0 },
}

beforeEach(() => {
  calls.earningRulesV6.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [sampleRule],
      pagination: { total: 1, limit: 100, offset: 0 },
      unassignedLegacyCount: 0,
      measuredAt: '2026-09-01T00:00:00+09:00',
    },
  })
  calls.history.mockResolvedValue({ success: true, data: { summary: { byType: [] } } })
  calls.friendsV6.mockResolvedValue({
    success: true,
    data: {
      balanceSource: 'musubo',
      items: [],
      summary: { available: 0, totalMembers: 0, withBalanceCount: 0, pending: 0, monthChange: 0, rankCounts: [], expiringMiles30d: null, nextExpiringAt: null },
      pagination: { total: 0, limit: 1, offset: 0 },
      measuredAt: '2026-09-01T00:00:00+09:00',
    },
  })
})

afterEach(cleanup)

describe('1152 の一覧でも名前の前にフォルダの丸を出す', () => {
  it.each([false, true])('たまる決めごとの行は FolderDotName で名前を描き、フォルダ無しの間は型が丸を抑える（狭幅 %s）', async (narrow) => {
    render(
      React.createElement(
        MileageShell.Provider,
        { value: { tab: 'earning-rules', readonly: false, narrow, counts: {}, setCount: () => {} } },
        React.createElement(V8EarningRulesTab),
      ),
    )
    const row = (await screen.findByText('購入マイル')).closest('tr')!
    const nameCell = row.querySelector('[data-list-name]')
    expect(nameCell).not.toBeNull()
    expect(nameCell?.getAttribute('title')).toBe('購入マイル')
    expect(row.closest('[data-list-folders]')?.getAttribute('data-list-folders')).toBe('false')
    expect(row.querySelectorAll('[data-folder-dot]')).toHaveLength(0)
  })

  it('フォルダありの一覧では未分類・分類済みの丸を名前の前に出す', () => {
    const { container } = render(
      React.createElement(
        ListFolderContext.Provider,
        { value: true },
        React.createElement(FolderDotName, { folder: null }, '未分類の決めごと'),
        React.createElement(FolderDotName, { folder: { name: '会員', color: '#2f6fde' } }, '会員の決めごと'),
      ),
    )
    const dots = container.querySelectorAll('[data-folder-dot]')
    expect(dots).toHaveLength(2)
    expect(dots[0]?.getAttribute('data-folder-dot')).toBe('unfiled')
    expect(dots[0]?.getAttribute('aria-label')).toBe('フォルダ：未分類')
    expect(dots[1]?.getAttribute('data-folder-dot')).toBe('filed')
    expect(dots[1]?.getAttribute('aria-label')).toBe('フォルダ：会員')
  })
})
