// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutgoingWebhookOverview } from '@/lib/api'

const state = vi.hoisted(() => ({
  tab: 'outgoing' as 'outgoing' | 'incoming',
  toasts: [] as Array<{ message: string; options?: Record<string, unknown> }>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/webhooks',
  useSearchParams: () => new URLSearchParams([['tab', state.tab]]),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null, accounts: [], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/toast', async (original) => {
  const actual = await original<typeof import('@/components/shared/toast')>()
  return {
    ...actual,
    notifyToast: (message: string, options?: Record<string, unknown>) => {
      state.toasts.push({ message, options })
      return actual.notifyToast(message, options as never)
    },
  }
})

import WebhooksPage from './page'

function makeOutgoing(overrides: Partial<OutgoingWebhookOverview> = {}): OutgoingWebhookOverview {
  return {
    id: 'wh-1',
    name: '顧客台帳（CRM）',
    url: 'https://crm.example.com/line/hook',
    eventTypes: ['friend.added'],
    hasSecret: true,
    isActive: true,
    createdAt: '2026-06-02T00:00:00.000Z',
    updatedAt: '2026-09-30T10:12:00.000Z',
    deliverySummary: {
      periodDays: 30,
      total: 10,
      succeeded: 10,
      failed: 0,
      pending: 0,
      successRate: 1,
      lastResult: { status: 'succeeded', responseStatus: 200, completedAt: '2026-09-30T10:12:00.000Z', failureReason: null },
      canRetry: false,
    },
    ...overrides,
  }
}

const inlet = {
  id: 'in-1',
  name: '申込フォーム',
  sourceType: 'form',
  hasSecret: true,
  isActive: true,
  createdAt: '2026-06-02T00:00:00.000Z',
  updatedAt: '2026-09-30T10:12:00.000Z',
}

const inletDetail = {
  ...inlet,
  version: 1,
  identityMatching: { methods: [{ kind: 'verified_email', path: 'email' }], onNotFound: 'create_candidate' },
  actions: [{ refKind: 'tag', refId: 'tag-1', refVersionId: null, displayName: 'フォーム申込' }],
  actionExecution: { state: 'connected', reason: null },
  latestSample: null,
  templateFields: [],
  pendingUnmatched: 0,
  previousSecretUsableUntil: null,
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

beforeEach(() => {
  state.tab = 'outgoing'
  state.toasts = []
  document.documentElement.dataset.theme = 'v8'
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.theme
})

describe('外部連携のV8画面と切替の二度押し防止・失敗時復帰', () => {
  it('送り先の切替中は切り替え中を表示し、同じ行の再押下は待たせつつ別の行は切り替えられ、失敗時は戻して再試行を案内する', async () => {
    const outgoingList = [
      makeOutgoing({ id: 'wh-1', name: '顧客台帳（CRM）', isActive: true }),
      makeOutgoing({ id: 'wh-2', name: '予約連携', isActive: true }),
    ]
    const pendingUpdates: Record<string, (response: Response) => void> = {}
    const updateCalls: string[] = []
    let listCalls = 0

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/staff/me') || url.includes('/staff/me')) return json({ success: true, data: { role: 'owner' } })
      if (url.includes('/api/webhooks/incoming')) return json({ success: true, data: [] })
      if (url.includes('/api/webhooks/outgoing/') && init?.method && init.method !== 'GET') {
        const id = url.includes('wh-2') ? 'wh-2' : 'wh-1'
        updateCalls.push(id)
        return new Promise<Response>((resolve) => { pendingUpdates[id] = resolve })
      }
      if (url.includes('/api/webhooks/outgoing')) {
        listCalls += 1
        return json({ success: true, data: outgoingList })
      }
      if (url.includes('/interactions')) {
        return json({ success: true, data: { summary: { total: 10, outgoing: 10, incoming: 0, succeeded: 10, failed: 0, resultUnknown: 0, outgoingFailed: 0, retryable: 0, averageDurationMs: 100 } } })
      }
      return json({ success: true, data: [] })
    })

    const { container } = render(React.createElement(WebhooksPage))
    const board = await waitFor(() => {
      const el = container.querySelector('[data-design-node="ZSbFY"], [data-design-node="AsfFB"]') as HTMLElement | null
      expect(el).not.toBeNull()
      return el!
    })
    await within(board).findByText('顧客台帳（CRM）')
    const initialListCalls = listCalls

    // 1行目の「…」→「止める」を押す
    fireEvent.click(within(board).getByRole('button', { name: '「顧客台帳（CRM）」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    expect(updateCalls).toEqual(['wh-1'])
    expect(board.textContent).toContain('切り替え中')

    // 処理中に同じ行をもう一度押しても2回目の送信をせず待機を案内する
    fireEvent.click(within(board).getByRole('button', { name: '「顧客台帳（CRM）」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /動かす|止める/ }))
    expect(updateCalls).toEqual(['wh-1'])
    expect(state.toasts.some((item) => item.message.includes('返事が来るまでお待ちください。'))).toBe(true)

    // 別の行（予約連携）は止められずに切り替えられる
    fireEvent.click(within(board).getByRole('button', { name: '「予約連携」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    expect(updateCalls).toEqual(['wh-1', 'wh-2'])

    // 1行目が失敗したら元に戻り、再試行の知らせが出る（再読込しない）
    await act(async () => { pendingUpdates['wh-1'](json({ success: false, error: 'boom' })) })
    expect(state.toasts.some((item) => item.message.includes('状態は変わっていません') && item.options?.actionLabel === 'もう一度')).toBe(true)
    expect(listCalls).toBe(initialListCalls)

    // 2行目が成功したら一覧を読み直す
    await act(async () => { pendingUpdates['wh-2'](json({ success: true, data: makeOutgoing({ id: 'wh-2', isActive: false }) })) })
    await waitFor(() => expect(listCalls).toBeGreaterThan(initialListCalls))
  })

  it('受け取り口の切替も処理中を示して二度押しを止め、失敗時は元へ戻して再試行を案内する', async () => {
    state.tab = 'incoming'
    let resolveToggle!: (response: Response) => void
    let toggleCalls = 0

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/staff/me') || url.includes('/staff/me')) return json({ success: true, data: { role: 'owner' } })
      if (url.includes('/api/webhooks/outgoing')) return json({ success: true, data: [] })
      if (url.includes('/api/webhooks/incoming/in-1') && init?.method && init.method !== 'GET') {
        toggleCalls += 1
        return new Promise<Response>((resolve) => { resolveToggle = resolve })
      }
      if (url.includes('/api/webhooks/incoming/in-1?')) return json({ success: true, data: inletDetail })
      if (url.includes('/unmatched')) return json({ success: true, data: [], total: 0 })
      if (url.includes('/api/webhooks/incoming')) return json({ success: true, data: [inlet] })
      if (url.includes('/interactions')) {
        return json({ success: true, data: { summary: { total: 10, outgoing: 0, incoming: 10, succeeded: 10, failed: 0, resultUnknown: 0, outgoingFailed: 0, retryable: 0, averageDurationMs: 100 } } })
      }
      return json({ success: true, data: [] })
    })

    const { container } = render(React.createElement(WebhooksPage))
    const board = await waitFor(() => {
      const el = container.querySelector('[data-design-node="gW0F2"]') as HTMLElement | null
      expect(el).not.toBeNull()
      return el!
    })
    expect((await within(board).findAllByText('申込フォーム')).length).toBeGreaterThan(0)

    const toggle = within(board).getByRole('switch')
    fireEvent.click(toggle)
    expect(toggleCalls).toBe(1)
    expect(board.textContent).toContain('切り替え中')

    // 同じスイッチの再押下は送信を増やさない
    fireEvent.click(toggle)
    expect(toggleCalls).toBe(1)

    await act(async () => { resolveToggle(json({ success: false, error: 'boom' })) })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(state.toasts.some((item) => item.message.includes('状態は変わっていません') && item.options?.actionLabel === 'もう一度')).toBe(true)
  })
})
