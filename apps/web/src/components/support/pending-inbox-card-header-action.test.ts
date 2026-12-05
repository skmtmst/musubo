// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  fetchApi: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  loadStaffIdentity: async () => ({ success: false, error: 'none' }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, fetchApi: net.fetchApi }
})

import PendingInboxCard from './pending-inbox-card'

beforeEach(() => {
  net.fetchApi.mockReset().mockResolvedValue({
    success: true,
    data: {
      summary: { total: 1, line: 1, email: 0, emailUnread: 0, oldestWaitMinutes: 5 },
      items: [
        {
          id: 'line:f1',
          channel: 'line',
          customerName: '山田花子',
          preview: '配送日について確認させてください',
          lastIncomingAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        },
      ],
    },
  })
})

afterEach(cleanup)

describe('対応が必要な受信カードの構造と列幅', () => {
  it('更新時刻の行には受信箱へのリンクを入れず、共通表で状態列を80px固定幅にする', async () => {
    const { container } = render(React.createElement(PendingInboxCard))
    expect((await screen.findAllByText('山田花子')).length).toBeGreaterThan(0)

    // 行き先リンクはカード見出し側にあり、更新時刻の行には含まない
    const inboxLink = screen.getByRole('link', { name: /受信箱へ/ })
    expect(inboxLink.getAttribute('href')).toBe('/chats')
    const updateRow = container.querySelector('.justify-end') as HTMLElement | null
    expect(updateRow).not.toBeNull()
    expect(updateRow!.querySelector('a[href="/chats"]')).toBeNull()

    // 共通表（DataTable）で描画し、状態列は80px固定幅・割合指定は使わない
    const table = screen.getByRole('table')
    expect(table.closest('[data-shared-table], [class*="table"]')).not.toBeNull()
    const statusHeader = screen.getByRole('columnheader', { name: '状態' })
    expect(statusHeader.style.width).toBe('80px')
    for (const cell of Array.from(table.querySelectorAll('th, td'))) {
      expect(cell.className).not.toContain('w-[10%]')
      expect(cell.className).not.toContain('w-[40%]')
    }
  })
})
