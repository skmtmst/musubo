// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/analytics',
  useSearchParams: () => new URLSearchParams(),
}))

const fixture = vi.hoisted(() => ({ get: vi.fn(), conversations: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', () => ({
  inboxResponseApi: { get: fixture.get, conversations: fixture.conversations },
}))

import InboxResponse from './inbox-response'

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('店舗を切り替えた瞬間から前の店舗の担当別集計を隠す', async () => {
  fixture.get
    .mockResolvedValueOnce({
      data: {
        period: { from: '2026-10-01', to: '2026-10-30', days: 30 },
        byStaff: [{ staffId: 's', name: '担当者A', count: 2, conversationCount: 1, medianFirstResponseMinutes: 5, withinSlaRate: 100 }],
        automatic: { count: 0 },
        weekly: [],
      },
    })
    .mockImplementation(() => new Promise(() => {}))

  const view = render(<InboxResponse accountId="a" />)
  await screen.findByText('担当者A')
  view.rerender(<InboxResponse accountId="b" />)
  expect(screen.queryByText('担当者A')).toBeNull()
})

it('会話数を押すと、その担当の会話一覧を開き、共通の緑リンクで受信箱へ移動できる', async () => {
  fixture.get.mockResolvedValue({
    data: {
      period: { from: '2026-10-01', to: '2026-10-30', days: 30 },
      byStaff: [{ staffId: 's', name: '担当者A', count: 2, conversationCount: 1, medianFirstResponseMinutes: 5, withinSlaRate: 100 }],
      automatic: { count: 3 },
      weekly: [{ week: '2026-10-12', count: 2, medianFirstResponseMinutes: 5 }],
    },
  })
  fixture.conversations.mockResolvedValue({
    data: {
      items: [{ chatId: 'c', friendId: 'f', name: 'お客さまA', respondedAt: '2026-10-15T00:20:00.000Z' }],
      nextOffset: null,
    },
  })

  render(<InboxResponse accountId="a" />)
  fireEvent.click(await screen.findByRole('button', { name: '2 件（1 会話）' }))
  const link = await screen.findByRole('link', { name: /お客さまA/ })
  expect(link.getAttribute('href')).toBe('/chats?friend=f')
  expect(fixture.conversations).toHaveBeenCalledWith('a', '2026-10-01', '2026-10-30', 's', 0)
  expect(screen.getByText('自動応答（送信数）')).toBeTruthy()
})

it('集計が空のときは空状態の案内を表示し、通信エラー時は再試行できる', async () => {
  fixture.get
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({
      data: {
        period: { from: '2026-10-01', to: '2026-10-30', days: 30 },
        byStaff: [],
        automatic: { count: 0 },
        weekly: [],
      },
    })

  render(<InboxResponse accountId="a" />)
  fireEvent.click(await screen.findByRole('button', { name: 'もう一度読み込む' }))
  expect(await screen.findByText('この期間の返信記録はありません')).toBeTruthy()
})
