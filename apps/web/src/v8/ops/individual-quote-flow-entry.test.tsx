// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* 運営の個別見積もり：申込の id が無い直開きと、読み込みの失敗の案内。 */
const nav = vi.hoisted(() => ({ search: '' }))
const ops = vi.hoisted(() => ({ get: vi.fn(), list: vi.fn() }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(nav.search),
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    ops: { ...actual.api.ops, applications: { ...actual.api.ops.applications, get: (...args: unknown[]) => ops.get(...args) } },
    individualQuotes: { ...actual.api.individualQuotes, operations: { ...actual.api.individualQuotes.operations, list: (...args: unknown[]) => ops.list(...args) } },
  } }
})
import IndividualQuoteFlow from './individual-quote-flow'

beforeEach(() => {
  window.history.replaceState(null, '', '/ops/applications/quote')
  document.documentElement.dataset.theme = 'v8'
})
afterEach(() => { cleanup(); vi.clearAllMocks(); nav.search = '' })

it('申込の id が無いときは読み込みの失敗と言わず、申込が指定されていないと案内して申込の一覧へ戻す', async () => {
  render(<IndividualQuoteFlow />)
  expect(await screen.findByText('見積もりを作る申込が指定されていません')).toBeTruthy()
  expect(screen.getByRole('link', { name: '申込アカウントへ' }).getAttribute('href')).toBe('/ops/applications')
  expect(screen.queryByText(/表示できませんでした/)).toBeNull()
  expect(ops.get).not.toHaveBeenCalled()
})

it('運営の画面の読み込みの失敗は、契約者向けのお問い合わせ（/hq/support）へ送らない', async () => {
  nav.search = 'id=app-1'
  ops.get.mockResolvedValue({ success: false, error: 'failed' })
  ops.list.mockResolvedValue({ success: true, data: [] })
  render(<IndividualQuoteFlow />)
  expect(await screen.findByText('個別見積もりを読み込めませんでした')).toBeTruthy()
  expect(document.querySelector('a[href="/hq/support"]')).toBeNull()
  expect(screen.getByText(/運営の管理者に知らせてください/)).toBeTruthy()
})
