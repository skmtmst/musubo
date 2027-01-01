// @vitest-environment happy-dom
/*
 * お知らせの記録：LINE が受け付けた行は「LINEが受け付けました」と書く。
 * 受け付けただけで、届いた・開いたとは言わない。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

const run = vi.hoisted(() => ({ channel: 'line', recipientType: 'customer' }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/line-notifications',
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const page = () => ({
    success: true,
    data: {
      items: [{
        id: 'r1', recipientType: run.recipientType, notificationName: '注文', source: 'ec', sourceEventId: 'e', friendId: 'f', friendName: '田中',
        orderNumber: 'A-1', channel: run.channel, status: 'accepted', reason: null, receivedAt: '2026-10-01T00:00:00Z', acceptedAt: '2026-10-01T00:00:05Z', attemptCount: 1,
        retryAvailable: false, nextRetryAt: null, clickedAt: null, version: 1, executionMode: 'automatic',
      }],
      summary: { accepted: 1 },
      coverage: { source: 'notification_delivery_ledger' },
    },
    pagination: { total: 1, limit: 20, offset: 0 },
  })
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: 'owner' } }) },
      lineNotifications: { ...actual.api.lineNotifications, deliveries: async () => page(), notificationRuns: async () => page() },
      ecCommerce: { ...actual.api.ecCommerce, notificationRuns: async () => page() },
    },
  }
})

import RunsTab from './runs-tab'
afterEach(() => { cleanup(); run.channel = 'line'; run.recipientType = 'customer' })

test('LINE が受け付けた行は「LINEが受け付けました」と書き、届いた・開いたとは言わない', async () => {
  const view = render(<RunsTab lineAccountId="acc" mode="history" />)
  expect((await screen.findAllByText('LINEが受け付けました')).length).toBeGreaterThan(0)
  expect(view.container.textContent).not.toContain('届きました')
  expect(view.container.textContent).not.toContain('開きました')
  expect(screen.getByText('1件中 1〜1件')).toBeTruthy()
  expect(screen.getByText('（このページ内の絞り込み：1／1件）')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '次のページ' })).toBeNull()
})

test.each([
  ['email', 'メールを送りました'],
  ['in_app', '管理画面に出しました'],
  ['constructor', '受け付けました'],
])('お店の人への知らせ（%s）は、LINEと言わず届け方の言葉で書く', async (channel, label) => {
  run.channel = channel
  run.recipientType = 'operator'
  const view = render(<RunsTab lineAccountId="acc" mode="history" />)
  expect(await screen.findByText(label)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '注文' }))
  expect((await screen.findByRole('dialog')).textContent).toContain(`状態：${label}`)
  expect(view.container.ownerDocument.body.textContent).not.toContain('LINEが受け付けました')
})
