// @vitest-environment happy-dom
/*
 * リマインダ一覧の共通フォルダ欄（権限別）と共通 ListState のエラー報告案内を実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ListState, { PRESETS } from '@/components/shared/list-state'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/reminders',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null, loading: false }),
}))

import RemindersPage from './page'

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

let staffRole = 'owner'

beforeEach(() => {
  staffRole = 'owner'
  document.documentElement.dataset.theme = 'v8'
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.pathname === '/api/staff/me') return response({ success: true, data: { role: staffRole } })
    if (url.pathname === '/api/folders') return response({ success: true, data: [], unfiledCount: 0 })
    if (url.pathname === '/api/list-stats') return response({ success: true, data: { reminders: { total: 0, active: 0, waiting: 0, sentThisMonth: 0, failed: 0 } } })
    if (url.pathname === '/api/reminders') return response({ success: true, data: { items: [], total: 0, limit: 20 } })
    return response({ success: true, data: {} })
  }))
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
  vi.unstubAllGlobals()
})

describe('リマインダ一覧の空と失敗', () => {
  it('一覧のフォルダ欄を共通パネルで表示し、閲覧のみではフォルダ追加をロックする', async () => {
    const ownerView = render(React.createElement(RemindersPage))
    await screen.findByText('まだリマインダがありません')
    expect(document.querySelector('aside[data-shared-part="folder-column"] aside[aria-label="フォルダ"]')).not.toBeNull()
    const ownerAdd = screen.getByRole('button', { name: /フォルダを追加/ })
    expect(ownerAdd.getAttribute('aria-disabled')).not.toBe('true')
    ownerView.unmount()

    staffRole = 'viewer'
    render(React.createElement(RemindersPage))
    await screen.findByText('まだリマインダがありません')
    const viewerAdd = screen.getByRole('button', { name: /フォルダを追加/ })
    expect(viewerAdd.getAttribute('aria-disabled')).toBe('true')
  })

  it('共通部品が直らないときの行き先を持ち、PRESETS から参照できる', () => {
    expect(PRESETS.error.description).toContain('再読み込みしても直らない場合はエラー報告へ。')
    render(React.createElement(ListState, { kind: 'error', onRetry: () => {} }))
    expect(document.body.textContent).toContain('読み込めていないため件数は分かりません。')
    expect(document.body.textContent).toContain('管理者にお問い合わせください。')
    expect(screen.getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  })
})
