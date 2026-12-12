// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// apiクライアントは起動時にAPI URLを要求する。実通信はfetch差替で止める。
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import RemindersPage from './page'

/*
 * 数の帯の2つ目は、一覧の集計の `waiting`（取り消し・送り終わりの前の登録の行数）をそのまま出す。
 * 期間で絞らず、同じ友だちの別の登録もそれぞれ数えるので、「今後7日」「通」「人」とは言わない。
 * 予約・イベント予約のお知らせは別の仕組みで送るので、予約に送信予定があってもここは0件のことがある。
 * 数の対象と値は変えず、名前・単位・補足・題の説明で、数えている範囲を正しく示す。
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/reminders',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({
  selectedAccountId: 'account-a', selectedAccount: null, loading: false,
}) }))

let root: Root
let host: HTMLDivElement
let waiting = 0
const response = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

function handler(url: URL) {
  if (url.pathname === '/api/staff/me') return response({ success: true, data: { role: 'admin' } })
  if (url.pathname === '/api/folders') return response({ success: true, data: [], unfiledCount: 0 })
  if (url.pathname === '/api/list-stats') {
    return response({
      success: true,
      data: {
        tags: {}, marks: {}, searches: {}, templates: {}, scenarios: {},
        reminders: { total: 1, active: 1, waiting, sentThisMonth: 3, failed: 0 },
      },
    })
  }
  if (url.pathname === '/api/reminders') return response({ success: true, data: { items: [], total: 0, limit: 20 } })
  return response({ success: true, data: {} })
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

/** 数の帯の2つ目のマス（登録の件数）。 */
function registrationCell() {
  const label = host.querySelector('[data-design="KPIs"] [data-kpi-label][title="有効な登録"]')
  return label?.closest<HTMLElement>('[data-kpi-presentation]') ?? null
}

beforeEach(() => {
  waiting = 0
  const values = new Map<string, string>()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)) },
    removeItem: (key: string) => { values.delete(key) },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    return handler(url)
  }))
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.documentElement.removeAttribute('data-theme')
  vi.unstubAllGlobals()
})

test('予約に送信予定があっても0のとき、登録の件数でこの一覧のリマインダだけを数えていると読める', async () => {
  await act(async () => root.render(<RemindersPage />))
  await eventually(() => expect(registrationCell()?.textContent ?? '数の帯に「有効な登録」のマスが無い').toContain('0件'))
  const cell = registrationCell()!
  const band = host.querySelector('[data-design="KPIs"]')!
  // 期間・通数・人数の言い方を残さない（集計は期間なし・登録ごと）。
  expect(cell.querySelector('[data-kpi-detail] > span')?.textContent).toBe('この一覧のリマインダ')
  expect(cell.textContent).not.toMatch(/今後7日|通|人/)
  expect(band.querySelector('[data-kpi-label][title="これから送る"]')).toBeNull()

  const trigger = cell.querySelector<HTMLButtonElement>('button[aria-label="有効な登録の説明"]')
  expect(trigger, '題から数える範囲の説明を開ける').not.toBeNull()
  expect(trigger!.textContent).toBe('有効な登録')
  await act(async () => { trigger!.click() })

  const note = cell.querySelector('[role="note"]')
  expect(trigger!.getAttribute('aria-expanded')).toBe('true')
  expect(trigger!.getAttribute('aria-describedby')).toBe(note?.id)
  expect(note?.textContent).toContain('この一覧のリマインダで')
  expect(note?.textContent).toContain('登録の件数です')
  expect(note?.textContent).toContain('同じ友だちの別の登録もそれぞれ1件')
  expect(note?.textContent).toContain('予約・イベント予約に合わせて送るお知らせは含まず')
  expect(note?.textContent).toContain('予約の詳細')
})

test('名前と説明を直しても、数は一覧の集計の値のまま件で出す', async () => {
  waiting = 8
  await act(async () => root.render(<RemindersPage />))
  await eventually(() => expect(registrationCell()?.textContent ?? '数の帯に「有効な登録」のマスが無い').toContain('8件'))
  // 説明は登録の件数のマスだけ。ほかの数のマスの題は押せる説明にしない。
  const band = host.querySelector('[data-design="KPIs"]')!
  const explained = [...band.querySelectorAll('button[aria-label$="の説明"]')].map(button => button.getAttribute('aria-label'))
  expect(explained).toEqual(['有効な登録の説明'])
})
