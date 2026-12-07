// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/webhooks',
  useSearchParams: () => new URLSearchParams([['tab', 'incoming']]),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null, accounts: [], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))

import WebhooksPage from './page'

const emptySourceInlet = {
  id: 'in-empty',
  name: '未分類の受け取り口',
  sourceType: '',
  hasSecret: true,
  isActive: true,
  createdAt: '2026-06-02T00:00:00.000Z',
  updatedAt: '2026-09-30T10:12:00.000Z',
}

const emptySourceDetail = {
  ...emptySourceInlet,
  version: 1,
  identityMatching: { methods: [], onNotFound: 'create_candidate' },
  actions: [],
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
  document.documentElement.dataset.theme = 'v8'
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.theme
})

describe('外部連携の「どこから来るか」の見本選択と表示', () => {
  it('未設定は「その他」と出し、内部語を出さず、自由入力で保存後に再度開くと見本選択へ戻る', async () => {
    const inlets = [emptySourceInlet]
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/staff/me') || url.includes('/staff/me')) return json({ success: true, data: { role: 'owner' } })
      if (url.includes('/api/webhooks/outgoing')) return json({ success: true, data: [] })
      if (url.includes('/api/webhooks/incoming') && init?.method === 'POST') {
        const created = { ...emptySourceInlet, id: 'in-2', name: '自作ツール', sourceType: 'custom-app' }
        inlets.push(created)
        return json({ success: true, data: { ...created, secret: 'a'.repeat(32) } })
      }
      if (url.includes('/api/webhooks/incoming/in-empty?')) return json({ success: true, data: emptySourceDetail })
      if (url.includes('/api/webhooks/incoming/in-2?')) return json({ success: true, data: { ...emptySourceDetail, id: 'in-2', name: '自作ツール', sourceType: 'custom-app' } })
      if (url.includes('/unmatched')) return json({ success: true, data: [], total: 0 })
      if (url.includes('/api/webhooks/incoming')) return json({ success: true, data: inlets })
      if (url.includes('/interactions')) {
        return json({ success: true, data: { summary: { total: 0, outgoing: 0, incoming: 0, succeeded: 0, failed: 0, resultUnknown: 0, outgoingFailed: 0, retryable: 0, averageDurationMs: 0 } } })
      }
      return json({ success: true, data: [] })
    })

    const { container } = render(React.createElement(WebhooksPage))
    const board = await waitFor(() => {
      const el = container.querySelector('[data-design-node="gW0F2"]') as HTMLElement | null
      expect(el).not.toBeNull()
      return el!
    })
    expect((await within(board).findAllByText('未分類の受け取り口')).length).toBeGreaterThan(0)
    expect(board.textContent).not.toContain('ソースタイプ')
    expect(board.textContent).toContain('その他')

    fireEvent.click(within(board).getByRole('button', { name: /受け取り口を作る/ }))
    const dialog = await screen.findByRole('dialog', { name: '受け取る設定を追加' })
    expect(dialog.textContent).toContain('どこから来るか')
    expect(dialog.textContent).not.toContain('ソースタイプ')

    fireEvent.click(within(dialog).getByLabelText('どこから来るか'))
    fireEvent.click(within(await screen.findByRole('option', { name: 'その他（自分で書く）' })).getByRole('button'))
    fireEvent.change(within(dialog).getByLabelText('どこから来るか（自由入力）'), { target: { value: 'custom-app' } })
    fireEvent.change(within(dialog).getByPlaceholderText('体験申込フォーム（自社サイト）'), { target: { value: '自作ツール' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '作る' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '受け取る設定を追加' })).toBeNull())

    // 保存後に再度開くと自由入力欄は消え、見本選択へ戻っている
    fireEvent.click(within(board).getByRole('button', { name: /受け取り口を作る/ }))
    const reopened = await screen.findByRole('dialog', { name: '受け取る設定を追加' })
    expect(within(reopened).queryByLabelText('どこから来るか（自由入力）')).toBeNull()
    expect(within(reopened).getByLabelText('どこから来るか').textContent).toContain('LINE公式アカウント')
  })
})
