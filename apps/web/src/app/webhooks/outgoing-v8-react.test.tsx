import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { querySupplementaryPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import WebhooksPage from './page'
import type { OutgoingWebhookOverview } from '@/lib/api'

/*
 * ★V8 外部連携の一覧（板 ・状態 ・閲覧のみ ）の契約。
 * `<html data-theme="v8">` の下でだけ新しい一覧（src/v8/webhooks/outgoing）に
 * 切り替わり、見本が決めた帯・表・札が出ることを実DOMで固定する。
 * 閲覧のみには押せない作るボタンを置かない（2026-10-06 オーナー決定）。
 * 互換経路では従来の一覧が出ることも固定する。
 */
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/webhooks',
  useSearchParams: () => new URLSearchParams([['tab', 'outgoing']]),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({
  selectedAccountId: 'account-a', selectedAccount: null, accounts: [], loading: false,
}) }))

// 1440 の板で見る。狭い幅の板は道具の段の並びだけが違う。
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))

let staffRole = 'owner'
vi.mock('@/lib/staff-role', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/staff-role')>()
  return { ...original, useStaffRole: () => staffRole }
})

let root: Root
let host: HTMLDivElement

function outgoing(overrides: Partial<OutgoingWebhookOverview> = {}): OutgoingWebhookOverview {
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
      total: 1204,
      succeeded: 1204,
      failed: 0,
      pending: 0,
      successRate: 1,
      lastResult: { status: 'succeeded', responseStatus: 200, completedAt: '2026-09-30T10:12:00.000Z', failureReason: null },
      canRetry: false,
    },
    ...overrides,
  }
}

let outgoingItems: OutgoingWebhookOverview[] = [outgoing()]
let folderItems: unknown[] = []

const json = (data: unknown, status = 200) => new Response(
  JSON.stringify(data),
  { status, headers: { 'Content-Type': 'application/json' } },
)

beforeEach(() => {
  outgoingItems = [outgoing()]
  folderItems = []
  staffRole = verifiedStaffRole('owner')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/staff/me') || url.includes('/staff/me')) {
      return json({ success: true, data: { role: staffRole } })
    }
    if (url.includes('/api/folders')) {
      return json({ success: true, data: folderItems })
    }
    if (url.includes('/incoming')) return json({ success: true, data: [] })
    if (url.includes('/api/webhooks/outgoing')) {
      return json({ success: true, data: outgoingItems })
    }
    if (url.includes('/interactions')) {
      return json({ success: true, data: { summary: {
        total: 2146, outgoing: 1734, incoming: 412, succeeded: 2144,
        failed: 2, resultUnknown: 0, outgoingFailed: 2, retryable: 2, averageDurationMs: 400,
      } } })
    }
    return json({ success: false, error: 'not found' }, 404)
  })
})

afterEach(() => {
  verifiedStaffRole(null)
  act(() => { root.unmount() })
  host.remove()
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-theme')
})

async function renderPage() {
  await act(async () => {
    root.render(<WebhooksPage />)
  })
  await act(async () => {})
}

test('v8 では ZSbFY の一覧（帯・表・動いているの札）が出る', async () => {
  document.documentElement.dataset.theme = 'v8'
  await renderPage()
  const board = host.querySelector('[data-design-node="ZSbFY"]')
  expect(board).not.toBeNull()
  expect(board?.textContent).toContain('外部連携')
  expect(board?.textContent).toContain('こちらから送る')
  // 数の帯：口にある数だけ出す（送り先 6→1件・今月送った 1,734回）。
  expect(board?.textContent).toContain('1,734')
  // 表の行：いつ送るか・送るもの・ようすの札。
  expect(board?.textContent).toContain('友だちになった')
  expect(board?.querySelector('[data-template-region="content"]')?.closest('[data-page-template="list"]')).toBe(board)
  expect(board?.querySelector('[data-template-region="content"]')?.textContent).toContain('友だちになった')
  expect(board?.textContent).toContain('有効')
  // 板  行の右端は「…」だけ。中身を見る・やり直すはその中。
  expect(board?.querySelector('[aria-label="「顧客台帳（CRM）」の操作"]')).not.toBeNull()
  expect([...board!.querySelectorAll('a, button')].some((element) => element.textContent === '中身を見る')).toBe(false)
})

test('v8 で失敗がある行は失敗ありの札と失敗の内訳が出る', async () => {
  outgoingItems = [outgoing({
    id: 'wh-2', name: '予約台帳',
    deliverySummary: {
      periodDays: 30, total: 128, succeeded: 126, failed: 2, pending: 0, successRate: 0.98,
      lastResult: { status: 'failed', responseStatus: 500, completedAt: '2026-09-30T09:58:00.000Z', failureReason: 'timeout' },
      canRetry: true,
    },
  })]
  document.documentElement.dataset.theme = 'v8'
  await renderPage()
  const board = host.querySelector('[data-design-node="ZSbFY"]')
  expect(board?.textContent).toContain('失敗あり')
  expect(board?.textContent).toContain('失敗 2 回')
  // 板  行3の「…」の中に「失敗をやり直す」が入る。
  await act(async () => { (board!.querySelector('[aria-label="「予約台帳」の操作"]') as HTMLButtonElement).click() })
  expect([...document.querySelectorAll('[role="menuitem"]')].some((node) => node.textContent?.includes('失敗をやり直す'))).toBe(true)
})

test('v8 の左のフォルダの列（共通・種類 webhook）で絞れる。フォルダに入った送り先は名前の前にそのフォルダの色の丸', async () => {
  document.documentElement.dataset.theme = 'v8'
  folderItems = [{ id: 'f-crm', kind: 'webhook', name: '顧客', parentId: null, displayOrder: 0, color: '#16a34a', createdAt: '', updatedAt: '' }]
  outgoingItems = [outgoing({ folderId: 'f-crm' } as Partial<OutgoingWebhookOverview>), outgoing({ id: 'wh-2', name: '在庫連携' })]
  await renderPage()
  await act(async () => {})
  const nav = host.querySelector('nav[aria-label="フォルダ"]') as HTMLElement
  expect(nav.querySelector('button[title="顧客"]')?.textContent).toContain('1')
  expect(nav.querySelector('button[title="未分類"]')?.textContent).toContain('1')
  expect(host.querySelector('tr[data-row-id="wh-1"] [aria-label="フォルダ：顧客"]')).not.toBeNull()
  expect(host.querySelector('tr[data-row-id="wh-2"] [data-folder-dot]')?.getAttribute('data-folder-dot')).toBe('unfiled')
  await act(async () => { (nav.querySelector('button[title="顧客"]') as HTMLButtonElement).click() })
  expect(host.querySelector('tr[data-row-id="wh-1"]')).not.toBeNull()
  expect(host.querySelector('tr[data-row-id="wh-2"]')).toBeNull()
  await act(async () => { (nav.querySelector('button[title="未分類"]') as HTMLButtonElement).click() })
  expect(host.querySelector('tr[data-row-id="wh-1"]')).toBeNull()
  expect(host.querySelector('tr[data-row-id="wh-2"]')).not.toBeNull()
  await act(async () => { (nav.querySelector('button[title="すべて"]') as HTMLButtonElement).click() })
})

test('v8 の行の名前の前にフォルダの丸が付く。フォルダに入っていない送り先は灰色の丸（閲覧のみでも出す）', async () => {
  staffRole = verifiedStaffRole('staff')
  document.documentElement.dataset.theme = 'v8'
  await renderPage()
  const row = host.querySelector('[data-design-node="ZSbFY"] tr[data-row-id="wh-1"]')
  const dots = row?.querySelectorAll('[data-folder-dot]') ?? []
  expect(dots).toHaveLength(1)
  expect(dots[0].getAttribute('data-folder-dot')).toBe('unfiled')
})

test('v8 で何も無いときは wWrpY の「まだ無い」が出る', async () => {
  outgoingItems = []
  document.documentElement.dataset.theme = 'v8'
  await renderPage()
  const board = host.querySelector('[data-design-node="ZSbFY"]')
  expect(board?.textContent).toContain('まだ送り先がありません')
})

test('v8 の閲覧のみ（l5SRfT）は帯が出て、［送り先を作る］は押せない形で理由を伝え、設定は置かない', async () => {
  staffRole = verifiedStaffRole('staff')
  document.documentElement.dataset.theme = 'v8'
  await renderPage()
  const board = host.querySelector('[data-design-node="ZSbFY"]')
  expect(board).not.toBeNull()
  expect(board?.textContent).toContain('この画面の変える操作は、オーナーか管理者だけができます。')
  const clickable = [...board!.querySelectorAll('a, button')]
  // 作る口は空白にせず、押せない本物のボタン。行き先へのリンクは置かない。
  const creates = clickable.filter((element) => element.textContent?.includes('送り先を作る'))
  expect(creates.length).toBeGreaterThan(0)
  for (const create of creates) {
    expect(create.tagName).toBe('BUTTON')
    expect(create.getAttribute('aria-disabled')).toBe('true')
    expect(create.hasAttribute('href')).toBe(false)
    const reason = document.getElementById(create.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toBe('この操作はオーナーか管理者だけができます。')
  }
  const create = creates[0] as HTMLButtonElement
  const before = window.location.href
  await act(async () => { create.click() })
  expect(window.location.href).toBe(before)
  // キーボードで焦点を当てると理由の吹き出しが出る（マウスは部品の試験で見る）。
  await act(async () => { create.focus() })
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('この操作はオーナーか管理者だけができます。')
  await act(async () => { create.blur() })
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  expect(clickable.some((element) => element.textContent === '設定')).toBe(false)
  // 見るだけの操作（送信の記録を見る）は行の「…」の中に残る。
  const trigger = board!.querySelector('[aria-label="「顧客台帳（CRM）」の操作"]') as HTMLButtonElement
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.click() })
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent ?? '')
  expect(items.some((text) => text.includes('送信の記録を見る'))).toBe(true)
  for (const action of ['直す', '止める', '削除する', '試しに送る', '鍵を作り直す']) expect(items).not.toContain(action)
})

test('旧テーマ属性でも現役の一覧が出て ZSbFY が出る', async () => {
  await renderPage()
  expect(host.querySelector('[data-design-node="ZSbFY"]')).not.toBeNull()
})

test('v8 の動かす・止めるは押した瞬間に札が変わり、失敗したら戻る', async () => {
  document.documentElement.dataset.theme = 'v8'
  let resolveUpdate: ((response: Response) => void) | null = null
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/staff/me') || url.includes('/staff/me')) {
      return json({ success: true, data: { role: staffRole } })
    }
    if (url.includes('/incoming')) return json({ success: true, data: [] })
    if (url.includes('/api/webhooks/outgoing') && init?.method && init.method !== 'GET') {
      return new Promise<Response>((resolve) => { resolveUpdate = resolve })
    }
    if (url.includes('/api/webhooks/outgoing')) {
      return json({ success: true, data: outgoingItems })
    }
    if (url.includes('/interactions')) {
      return json({ success: true, data: { summary: {
        total: 2146, outgoing: 1734, incoming: 412, succeeded: 2144,
        failed: 2, resultUnknown: 0, outgoingFailed: 2, retryable: 2, averageDurationMs: 400,
      } } })
    }
    return json({ success: false, error: 'not found' }, 404)
  })
  await renderPage()
  const board = host.querySelector('[data-design-node="ZSbFY"]')!
  expect(board.textContent).toContain('有効')
  // 「…」を開いて「止める」を押す。口の返事を待たず札が変わる。
  const settingButton = [...board.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === '「顧客台帳（CRM）」の操作')!
  expect(settingButton.getAttribute('aria-haspopup')).toBe('menu')
  expect(settingButton.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { settingButton.click() })
  expect(settingButton.getAttribute('aria-expanded')).toBe('true')
  const stopItem = ([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent?.includes('止める')) ?? querySupplementaryPageAction('止める'))!
  await act(async () => { (stopItem as HTMLElement).click() })
  expect(board.textContent).toContain('停止中')
  // 口が失敗したら札が戻り、知らせに「もう一度」が出る。
  await act(async () => { resolveUpdate!(json({ success: false, error: 'boom' })) })
  expect(board.textContent).toContain('有効')
  // 帯や絞り込みの「動いている」でなく、その行の札が元の「有効」へ戻ったかを見る。
  const row = board.querySelector('[data-row-id="wh-1"]')!
  expect(row.textContent).toContain('有効')
  expect(row.textContent).not.toContain('停止中')
})

test('v8 で行を右クリックすると「設定」と同じ操作が押した位置に出る', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/staff/me') || url.includes('/staff/me')) {
      return json({ success: true, data: { role: staffRole } })
    }
    if (url.includes('/incoming')) return json({ success: true, data: [] })
    if (url.includes('/api/webhooks/outgoing') && init?.method === 'PUT') {
      return json({ success: true, data: outgoing() })
    }
    if (url.includes('/api/webhooks/outgoing')) {
      return json({ success: true, data: outgoingItems })
    }
    if (url.includes('/interactions')) {
      return json({ success: true, data: { summary: {
        total: 2146, outgoing: 1734, incoming: 412, succeeded: 2144,
        failed: 2, resultUnknown: 0, outgoingFailed: 2, retryable: 2, averageDurationMs: 400,
      } } })
    }
    return json({ success: false, error: 'not found' }, 404)
  })
  document.documentElement.dataset.theme = 'v8'
  await renderPage()
  const board = host.querySelector('[data-design-node="ZSbFY"]')!
  const row = board.querySelector('tbody tr') as HTMLElement
  await act(async () => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 200 }))
  })
  const menu = document.querySelector('[role="menu"]')
  expect(menu?.getAttribute('aria-label')).toBe('送り先の操作')
  const layer = document.querySelector('[data-context-menu]')
  expect(layer?.getAttribute('style')).toContain('left: 300px')
  expect(layer?.getAttribute('style')).toContain('top: 200px')
  // 「設定」と同じ中身が出る。
  for (const label of ['止める', '直す', '鍵を作り直す', '削除する', '試しに送る']) {
    expect(menu?.textContent).toContain(label)
  }
  // 右クリックから「止める」を押すと「設定」と同じく札が変わる。
  const stopItem = ([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === '止める') ?? querySupplementaryPageAction('止める')) as HTMLElement
  await act(async () => { stopItem.click() })
  expect(board.textContent).toContain('停止中')
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

test('v8 の読み込み中は表の形の骨組みが出て「読み込み中」の文字は無い', async () => {
  document.documentElement.dataset.theme = 'v8'
  vi.useFakeTimers()
  try {
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}))
    await act(async () => {
      root.render(<WebhooksPage />)
    })
    // 骨組みは0.3秒待ってから出る。
    await act(async () => {
      vi.advanceTimersByTime(350)
    })
    const board = host.querySelector('[data-design-node="ZSbFY"]')
    expect(board?.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(board?.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(0)
    expect(board?.textContent).not.toContain('読み込み中')
  } finally {
    vi.useRealTimers()
  }
})
