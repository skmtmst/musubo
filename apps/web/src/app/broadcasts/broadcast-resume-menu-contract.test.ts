// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  push: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: fx.push, replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/broadcasts',
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }] }),
  useOptionalAccount: () => ({ selectedAccountId: 'account-a' }),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/broadcasts/broadcast-form', () => ({ default: () => null }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        list: fx.list,
        savedViews: { ...actual.api.broadcasts.savedViews, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: vi.fn().mockResolvedValue({ success: true, data: { delivery: { quotaLimit: 100, quotaUsed: 0 } } }) },
    },
  }
})

import BroadcastListV8 from '@/v8/broadcasts/list'

const items = [
  {
    id: 'bc-draft', title: '書きかけ配信', status: 'draft', displayStatus: 'draft',
    messageType: 'text', messageContent: '下書き', targetType: 'all', totalCount: 0, successCount: 0,
    scheduledAt: null, sentAt: null, createdAt: '2026-12-01T00:00:00.000Z', lineAccountId: 'account-a',
  },
  {
    id: 'bc-sched', title: '予約中配信', status: 'scheduled', displayStatus: 'scheduled',
    messageType: 'text', messageContent: '予約', targetType: 'all', totalCount: 10, successCount: 0,
    scheduledAt: '2026-12-20T01:00:00.000Z', sentAt: null, createdAt: '2026-12-01T00:00:00.000Z', lineAccountId: 'account-a',
  },
  {
    id: 'bc-sent', title: '送信済み配信', status: 'sent', displayStatus: 'sent',
    messageType: 'text', messageContent: '完了', targetType: 'all', totalCount: 10, successCount: 10,
    scheduledAt: null, sentAt: '2026-11-20T01:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z', lineAccountId: 'account-a',
  },
]

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.push.mockReset()
  fx.list.mockReset().mockResolvedValue({
    success: true,
    data: items,
    pagination: { total: 3, limit: 20, cursor: 0, nextCursor: null },
  })
})

afterEach(cleanup)

describe('一斉配信一覧の下書き再開メニュー', () => {
  it('下書きと予約中の行メニューにだけ「編集を続ける」を出し、同じIDのdraftURLで開く', async () => {
    render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('書きかけ配信')

    // 操作列に独立した「編集」枠ボタンを置かず、メニュー内から開く
    expect(screen.queryByRole('link', { name: '編集' })).toBeNull()

    // 下書き行のメニューに「編集を続ける」があり、/broadcasts/new?draft=bc-draft を開く
    fireEvent.click(screen.getByRole('button', { name: /書きかけ配信.*操作/ }))
    const draftResume = await screen.findByRole('menuitem', { name: '編集を続ける' })
    expect(draftResume.getAttribute('href')).toBe('/broadcasts/new?draft=bc-draft')
    expect(draftResume.getAttribute('href')).not.toContain('duplicateFrom=')

    // 予約中行にも「編集を続ける」がある
    fireEvent.click(screen.getByRole('button', { name: /予約中配信.*操作/ }))
    const schedResume = await screen.findByRole('menuitem', { name: '編集を続ける' })
    expect(schedResume.getAttribute('href')).toBe('/broadcasts/new?draft=bc-sched')

    // 送信済み行には「編集を続ける」を出さない
    fireEvent.click(screen.getByRole('button', { name: /送信済み配信.*操作/ }))
    expect(screen.queryByRole('menuitem', { name: '編集を続ける' })).toBeNull()
  })
})
