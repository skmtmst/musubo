// @vitest-environment happy-dom
import { findDetailMenuItem } from '@/test-utils/detail-menu'
import React, { act } from 'react'
import { fireEvent, screen, within } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import RemindersPage from './page'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/*
 * V8「サクサク感」C①・E：リマインダ一覧の行パネル。
 * 行を押すと右に詳細パネル（↑↓で次の行）。「詳細を見る」は詳細へ進む。
 */

const pushes: string[] = []
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push(url: string) { pushes.push(url) }, replace() {}, prefetch() {} }),
  usePathname: () => '/reminders',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({
  selectedAccountId: 'account-a', selectedAccount: null, loading: false,
}) }))

const toast = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({
  ...await original<typeof import('@/components/shared/toast')>(), notifyToast: toast,
}))

let root: Root
let host: HTMLDivElement
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
})
const reminder = (id: string, name: string) => ({
  id, name, description: null, isActive: true, lifecycleStatus: 'published',
  triggerType: 'friend_field', deliveryMode: 'time', triggerOffsetMinutes: 0,
  sendAtTime: '09:00', folderId: null, stepCount: 2,
  timingSummary: '基準日の 3日前 09:00', hasFailure: false,
  plannedDeliveries: 5, failedCount: 0, nextScheduledAt: '2026-10-10 09:00',
  displayOrder: 0, createdAt: '2026-09-01 00:00', updatedAt: '2026-09-02 00:00',
})
let role = 'admin'
function handler(url: URL) {
  if (url.pathname === '/api/staff/me') return response({ success: true, data: { role } })
  if (url.pathname === '/api/folders') return response({ success: true, data: [], unfiledCount: 0 })
  if (url.pathname === '/api/list-stats') {
    return response({
      success: true,
      data: {
        tags: {}, marks: {}, searches: {}, templates: {}, scenarios: {},
        reminders: { total: 2, active: 2, waiting: 0, sentThisMonth: 0, failed: 0 },
      },
    })
  }
  if (url.pathname === '/api/reminders') {
    return response({
      success: true,
      data: { items: [reminder('r1', '一つ目'), reminder('r2', '二つ目')], total: 2, limit: 20 },
    })
  }
  return response({ success: true, data: {} })
}
async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}
async function eventually(check: () => void, timeout = 3000) {
  const started = Date.now()
  while (true) {
    try { check(); return } catch (error) {
      if (Date.now() - started >= timeout) throw error
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
  }
}
beforeEach(() => {
  role = 'admin'
  toast.mockClear()
  pushes.length = 0
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.stubGlobal('fetch', vi.fn((input: URL | RequestInfo) =>
    Promise.resolve(handler(new URL(String(input))))))
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
})

async function openFirstRow() {
  await act(async () => { root.render(<RemindersPage />) })
  await eventually(() => {
    if (!host.textContent?.includes('一つ目')) throw new Error('row not loaded')
  })
  const firstRow = host.querySelector('tbody tr')
  if (!firstRow) throw new Error('no rows')
  await act(async () => {
    firstRow.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await settle()
}

test('行を押すと詳細パネルが開き、次の行へ移れる', async () => {
  await openFirstRow()
  await eventually(() => {
    const panel = document.body.querySelector('[data-design-part="detail-panel"]')
    if (!panel || !panel.textContent?.includes('一つ目')) throw new Error('panel not open')
  })
  const next = document.body.querySelector('button[aria-label="次の行"]') as HTMLButtonElement
  await act(async () => { next.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  await eventually(() => {
    const panel = document.body.querySelector('[data-design-part="detail-panel"]')
    if (!panel?.textContent?.includes('二つ目')) throw new Error('did not move')
  })
})

test('パネルの「詳細を見る」は詳細へ進む', async () => {
  await openFirstRow()
  await eventually(() => {
    if (!document.body.querySelector('[data-design-part="detail-panel"]')) throw new Error('panel not open')
  })
  const open = [...document.body.querySelectorAll('button')].find((b) => b.textContent === '詳細を見る')
  if (!open) throw new Error('no detail button')
  await act(async () => { open.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(pushes).toEqual(['/reminders/detail?id=r1'])
})

// 変更操作は灰色＋理由で残し、本文と詳細への移動は使える。
test.each(['viewer', 'staff'])('%s は詳細を読めるが、編集・複製・削除は実行できない', async (readonlyRole) => {
  role = readonlyRole
  await openFirstRow()
  const panel = await screen.findByRole('dialog')
  const edit = within(panel).getByRole('button', { name: '編集する', exact: true })
  expect(edit.getAttribute('aria-disabled')).toBe('true')
  for (const label of ['複製する', '削除する']) {
    const item = await findDetailMenuItem(label, panel)
    expect(item.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(item)
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.querySelector('[data-design-part="dialog"]')).toBeNull()
  }
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
  expect(within(panel).getByRole('button', { name: '詳細を見る' })).toBeTruthy()
})

test('管理者は主・副とメニューから編集・複製・削除を使える', async () => {
  await openFirstRow()
  const panel = await screen.findByRole('dialog')
  expect(within(panel).getByRole('button', { name: '編集する' })).toBeTruthy()
  for (const label of ['複製する', '削除する']) expect((await findDetailMenuItem(label, panel)).getAttribute('aria-disabled')).not.toBe('true')
})

test('複製は複製元のIDを添えて下書きを作り、断られた理由をそのまま知らせる', async () => {
  const error = '条件に含まれる対応マークが見つかりません（削除された可能性があります）。'
  const created: unknown[] = []
  vi.stubGlobal('fetch', vi.fn((input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/reminders/r1/draft') return Promise.resolve(response({ success: true, data: { settings: { name: '一つ目', steps: [] } } }))
    if (url.pathname === '/api/reminders/drafts') {
      created.push(JSON.parse(String(init?.body)))
      return Promise.resolve(response({ success: false, error }, 422))
    }
    return Promise.resolve(handler(url))
  }))
  await openFirstRow()
  fireEvent.click(await findDetailMenuItem('複製する', await screen.findByRole('dialog')))
  await eventually(() => expect(toast).toHaveBeenCalledWith(error, { tone: 'error' }))
  expect(created).toEqual([{ name: '一つ目 のコピー', steps: [], copiedFromReminderId: 'r1' }])
})
