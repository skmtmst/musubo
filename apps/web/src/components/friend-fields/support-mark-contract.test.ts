// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  archiveImpact: vi.fn(),
  archive: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/tags/marks/edit',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '店舗A' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      supportMarks: {
        ...actual.api.supportMarks,
        list: net.list,
        create: net.create,
        archiveImpact: net.archiveImpact,
        archive: net.archive,
        automationRules: async () => ({ success: true, data: [] }),
        reorder: async () => ({ success: true, data: null }),
      },
      listStats: {
        get: async () => ({ success: true, data: { marks: { unanswered: 0, inProgress: 0, resolved: 0, changedLast7: 0 } } }),
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import MarkEditor from '@/v8/tags/mark-editor'
import SupportMarkList from '@/v8/tags/marks-tab'

const usedMark = {
  id: 'mk-used',
  name: '要連絡',
  color: '#3B82F6',
  isDefault: false,
  autoOnInbound: false,
  displayOrder: 0,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  version: 1,
  isInherited: false,
  automationRules: [],
  friendCount: 5,
}

beforeEach(() => {
  net.list.mockReset().mockResolvedValue({ success: true, data: [usedMark] })
  net.create.mockReset()
  net.archiveImpact.mockReset().mockResolvedValue({
    success: true,
    data: {
      mark: usedMark,
      friendCount: 5,
      usedIn: { broadcasts: 0, scenarios: 0, autoReplies: 0, savedSearches: 0, automations: 0 },
      automationRules: [],
      displayTargets: [],
      replacementOptions: [{ id: 'mk-other', name: '確認済み', color: '#10B981' }],
      canArchive: true,
      impactRevision: 'mk-used:1:5:0:0:0:0:0',
      checkedAt: '2026-09-27T00:00:00+09:00',
      expectedVersion: 1,
    },
  })
  net.archive.mockReset()
})

afterEach(cleanup)

describe('V8 対応マークの保存失敗・保管安全', () => {
  it('編集画面の保存失敗で生のAPI内部エラーを画面に出さない', async () => {
    net.create.mockRejectedValueOnce(new ApiError(500, 'D1_ERROR: SQLITE_CONSTRAINT internal'))
    const { container } = render(React.createElement(MarkEditor))
    const input = await screen.findByRole('textbox', { name: 'マーク名' })
    fireEvent.change(input, { target: { value: '新規マーク' } })
    fireEvent.click(screen.getByRole('button', { name: '対応マークを作る' }))

    await waitFor(() => expect(net.create).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(container.textContent).not.toContain('D1_ERROR')
    expect(container.textContent).not.toContain('SQLITE_CONSTRAINT')
  })

  it('友だちが付いているマークの保管では強制フラグを送らず、失敗時も生エラーを出さない', async () => {
    net.archive.mockRejectedValueOnce(new ApiError(500, 'D1_ERROR: internal archive leak'))
    render(React.createElement(SupportMarkList, { accountId: 'acc-1', canEdit: true }))
    const table = await screen.findByRole('table')
    await act(async () => {
      fireEvent.click(within(table).getByRole('button', { name: '対応マーク「要連絡」の操作' }))
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '保管する' }))
    })
    const dialog = await screen.findByRole('alertdialog', { name: '「要連絡」を保管しますか' })
    expect(dialog.textContent).not.toContain('D1_ERROR')

    // 置き換え先が選ばれた状態で保管を実行し、force を送らず、失敗時も生エラーを出さない
    expect(within(dialog).getByLabelText('選択中の置き換え先：確認済み')).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '置き換えて保管する' }))
    })
    await waitFor(() => expect(net.archive).toHaveBeenCalledTimes(1))
    const payload = net.archive.mock.calls[0][2] as Record<string, unknown>
    expect('force' in payload).toBe(false)
    expect(dialog.textContent).not.toContain('D1_ERROR')
  })
})
