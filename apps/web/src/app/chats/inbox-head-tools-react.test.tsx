// @vitest-environment happy-dom
/*
 * 受信箱の頭の3つの印（F12）と保存した検索の入口（ID33）。
 * - 3つの印は並びのまま、印の下に字を出す（吹き出し＝title も残す）
 * - 絞り込み中だけ保存した検索の肩に小さな点
 * - 保存の入口は1つ：開くと上に保存したもの、下に「今の条件を保存する」
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ChatsPage from './page'

const fixture = vi.hoisted(() => ({
  params: new URLSearchParams(),
  attention: false,
}))

vi.mock('next/link', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => fixture.params,
  usePathname: () => '/chats',
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-a',
    selectedAccount: null,
    loading: false,
  }),
}))

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

function responseFor(url: URL): Response {
  if (url.pathname === '/api/chats') return json({ success: true, data: fixture.attention ? [
    { id: 'chat-a', friendId: 'friend-a', friendName: '注目の会話', isAttention: true, isUnread: false, status: 'resolved', lastMessageAt: null },
    { id: 'chat-b', friendId: 'friend-b', friendName: '通常の会話', isAttention: false, isUnread: false, status: 'resolved', lastMessageAt: null },
  ] : [] })
  if (url.pathname === '/api/chats/stats') {
    return json({ success: true, data: {
      total: 0, unread: 0, inProgress: 0, onHold: 0, resolved: 0,
      oldestUnansweredMinutes: null, assigneeUnread: [],
    } })
  }
  if (url.pathname === '/api/support/inbox') {
    return json({ success: true, data: { items: [], summary: { total: 0 } } })
  }
  if (url.pathname === '/api/operators') return json({ success: true, data: [] })
  if (url.pathname === '/api/inbox/saved-views' && url.searchParams.get('lineAccountId')) {
    return json({ success: true, data: [
      { id: 'view-1', name: '未対応だけ', conditions: {}, createdBy: null, isShared: false },
    ] })
  }
  if (url.pathname.endsWith('/read')) return json({ success: true, data: { isUnread: false } })
  return json({ success: true, data: [] })
}

async function eventually(check: () => void, timeout = 1_500): Promise<void> {
  const started = Date.now()
  while (true) {
    try {
      check()
      return
    } catch (error) {
      if (Date.now() - started >= timeout) throw error
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
  }
}

function typeSearch(host: HTMLElement, value: string) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="名前・メールアドレス・内容で検索"]')!
  expect(input).not.toBeNull()
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('頭の3つの印と保存した検索', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    fixture.params = new URLSearchParams()
    fixture.attention = false
    document.documentElement.dataset.theme = 'v8'
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    })
    vi.stubGlobal('fetch', (input: string | URL) => responseFor(new URL(String(input), 'http://localhost')))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    delete document.documentElement.dataset.theme
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('保存した検索は Escape と外側クリックで閉じ、再び開ける', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = host.querySelector('button[aria-label="保存した検索"]') as HTMLButtonElement
    await act(async () => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('「今の条件を保存する」を押すと保存した検索の浮き窓は閉じて保存の窓だけが残り、Escape で閉じるのは保存の窓だけ', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = host.querySelector('button[aria-label="保存した検索"]') as HTMLButtonElement
    await act(async () => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const save = [...document.body.querySelectorAll('button')].find((item) => item.textContent === '今の条件を保存する') as HTMLButtonElement
    await act(async () => { save.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); save.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.body.querySelector('[data-saved-views-panel]')).toBeNull()
    expect(document.body.querySelectorAll('[role="dialog"][aria-modal="true"]').length).toBe(1)
    await act(async () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.body.querySelectorAll('[role="dialog"][aria-modal="true"]').length).toBe(0)
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('絞り込みは外側を押すと閉じる', async () => {
    await act(async () => root.render(<ChatsPage />))
    const filter = host.querySelector('button[aria-label="絞り込み"]') as HTMLButtonElement
    await act(async () => filter.click())
    await eventually(() => expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')).not.toBeNull())
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(filter.getAttribute('aria-expanded')).toBe('false')
  })

  it('絞り込みを開いたまま保存した検索を押すと、保存した検索が開いたまま残る', async () => {
    await act(async () => root.render(<ChatsPage />))
    const filter = host.querySelector('button[aria-label="絞り込み"]') as HTMLButtonElement
    const saved = host.querySelector('button[aria-label="保存した検索"]') as HTMLButtonElement
    await act(async () => filter.click())
    await eventually(() => expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')).not.toBeNull())
    await act(async () => { saved.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); saved.click() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(saved.getAttribute('aria-expanded')).toBe('true')
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    expect(filter.getAttribute('aria-expanded')).toBe('false')
  })

  it('絞り込みの中の選ぶ窓を開いている間、絞り込みは閉じない', async () => {
    await act(async () => root.render(<ChatsPage />))
    const filter = host.querySelector('button[aria-label="絞り込み"]') as HTMLButtonElement
    await act(async () => filter.click())
    await eventually(() => expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')).not.toBeNull())
    const panel = document.querySelector('[role="dialog"][aria-label="絞り込み"]') as HTMLElement
    const assignee = panel.querySelector('button[aria-label="担当者で絞り込む"]') as HTMLButtonElement
    await act(async () => { assignee.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); assignee.click() })
    await eventually(() => expect([...document.querySelectorAll('[role="dialog"]')].some((item) => /担当者/.test(item.getAttribute('aria-label') ?? item.textContent ?? '') && item !== panel)).toBe(true))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    const picker = [...document.querySelectorAll('[role="dialog"]')].find((item) => item !== panel && !panel.contains(item)) as HTMLElement
    await act(async () => picker.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')).not.toBeNull()
  })

  it.each(['外側', 'Escape'] as const)('対応状況の候補を開いて%sを操作すると最上段だけ閉じる', async (mode) => {
    await act(async () => root.render(<ChatsPage />))
    const filter = host.querySelector<HTMLButtonElement>('button[aria-label="絞り込み"]')!
    await act(async () => { filter.focus(); filter.click() })
    const status = document.querySelector<HTMLButtonElement>('button[aria-label="対応状況で絞り込む"]')!
    await act(async () => { status.focus(); status.click() })
    const list = document.getElementById(status.getAttribute('aria-controls')!)!
    expect(list?.getAttribute('role')).toBe('listbox')
    expect(status.getAttribute('aria-expanded')).toBe('true')
    await act(async () => {
      if (mode === '外側') document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      else (document.activeElement ?? list).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect.soft(document.getElementById(list.id)).toBeNull()
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    if (mode === 'Escape') expect(document.activeElement).toBe(status)
  })

  it('保存した検索の読み込み中に閉じて開き直せる', async () => {
    let resolvePending!: (value: Response) => void
    const pending = new Promise<Response>(resolve => { resolvePending = resolve })
    vi.stubGlobal('fetch', (input: string | URL) => {
      const url = new URL(String(input), 'http://localhost')
      return url.pathname === '/api/inbox/saved-views' && url.searchParams.get('lineAccountId') ? pending : responseFor(url)
    })
    await act(async () => root.render(<ChatsPage />))
    const saved = host.querySelector<HTMLButtonElement>('button[aria-label="保存した検索"]')!
    await act(async () => saved.click())
    expect(saved.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(saved.getAttribute('aria-expanded')).toBe('false')
    await act(async () => resolvePending(responseFor(new URL('http://localhost/api/inbox/saved-views?lineAccountId=account-a'))))
    expect(saved.getAttribute('aria-expanded')).toBe('false')
    await act(async () => saved.click())
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    expect(saved.getAttribute('aria-expanded')).toBe('true')
  })

  it('絞り込みの中の候補を開いて外側を押すと、1回目は候補だけ・2回目で絞り込みが閉じる', async () => {
    await act(async () => root.render(<ChatsPage />))
    const filter = host.querySelector('button[aria-label="絞り込み"]') as HTMLButtonElement
    await act(async () => filter.click())
    await eventually(() => expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')).not.toBeNull())
    const panel = document.querySelector('[role="dialog"][aria-label="絞り込み"]') as HTMLElement
    const status = panel.querySelector('button[aria-label="対応状況で絞り込む"]') as HTMLButtonElement
    await act(async () => { status.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); status.click() })
    await eventually(() => expect(document.querySelectorAll('[data-menu-portal]').length).toBe(2))
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')?.querySelector('button[aria-label="対応状況で絞り込む"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('[data-menu-portal]').length).toBe(1)
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(filter.getAttribute('aria-expanded')).toBe('false')
  })

  it('絞り込みの中の候補を開いて絞り込みの中（候補の外）を押すと、候補だけ閉じて絞り込みは残る', async () => {
    await act(async () => root.render(<ChatsPage />))
    const filter = host.querySelector('button[aria-label="絞り込み"]') as HTMLButtonElement
    await act(async () => filter.click())
    await eventually(() => expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')).not.toBeNull())
    const panel = document.querySelector('[role="dialog"][aria-label="絞り込み"]') as HTMLElement
    const status = panel.querySelector('button[aria-label="対応状況で絞り込む"]') as HTMLButtonElement
    await act(async () => { status.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); status.click() })
    await eventually(() => expect(document.querySelectorAll('[data-menu-portal]').length).toBe(2))
    const heading = [...panel.querySelectorAll('*')].find((item) => item.children.length === 0 && item.textContent === '担当') as HTMLElement
    await act(async () => heading.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(filter.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="dialog"][aria-label="絞り込み"]')?.querySelector('button[aria-label="対応状況で絞り込む"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('[data-menu-portal]').length).toBe(1)
  })

  it('保存した検索内の操作メニューは親を閉じずに操作できる', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = host.querySelector('button[aria-label="保存した検索"]') as HTMLButtonElement
    await act(async () => button.click())
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    const menuButton = document.querySelector('button[aria-label="未対応だけの操作"]') as HTMLButtonElement
    await act(async () => menuButton.click())
    await eventually(() => expect(document.querySelectorAll('[data-menu-portal]').length).toBe(2))
    // 押すのは開いた操作メニュー（いちばん上の面）。
    const portal = [...document.querySelectorAll('[data-menu-portal]')].at(-1)!
    expect(portal.querySelector('[role="menu"], [role="menuitem"], button')).not.toBeNull()
    await act(async () => portal.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })

  it('保存した検索の操作メニューを開いて外側を押すと上から1枚ずつ閉じる', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="保存した検索"]')!
    await act(async () => button.click())
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    const menuButton = document.querySelector<HTMLButtonElement>('button[aria-label="未対応だけの操作"]')!
    await act(async () => menuButton.click())
    await eventually(() => expect(document.querySelectorAll('[data-menu-portal]').length).toBe(2))
    const operation = [...document.querySelectorAll('button')].find((item) => item.textContent?.includes('保存した検索を削除する'))!
    expect(operation).toBeTruthy()
    await act(async () => operation.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(operation.isConnected).toBe(true)
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(menuButton.getAttribute('aria-expanded')).toBe('false')
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(button.getAttribute('aria-expanded')).toBe('false')
  })

  it('保存した検索を閉じて開き直すと、行の操作メニューは閉じた状態から始まる', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="保存した検索"]')!
    await act(async () => button.click())
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="未対応だけの操作"]')!.click())
    await eventually(() => expect(document.querySelectorAll('[data-menu-portal]').length).toBe(2))
    await act(async () => button.click())
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => button.click())
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    expect(document.querySelector('button[aria-label="未対応だけの操作"]')!.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('[data-menu-portal]').length).toBe(1)

    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="未対応だけの操作"]')!.click())
    await eventually(() => expect(document.querySelectorAll('[data-menu-portal]').length).toBe(2))
    await act(async () => document.dispatchEvent(new CustomEvent('overlay:modal-open', { detail: { owners: [] } })))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => button.click())
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    expect(document.querySelector('button[aria-label="未対応だけの操作"]')!.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('[data-menu-portal]').length).toBe(1)
  })

  it('3つの印は字なしのアイコンだけで吹き出しが付く（F12・オーナー指摘）', async () => {
    await act(async () => root.render(<ChatsPage />))
    for (const label of ['絞り込み', '保存した検索', '対応ルール']) {
      const button = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null
      expect(button).not.toBeNull()
      // 見える字は無い（アイコンだけ）。名前は読み上げ名と吹き出しで出す。
      expect(button!.textContent).toBe('')
      expect(button!.getAttribute('title')).toBe(label)
    }
  })

  it('絞り込み中だけ保存した検索に点が付く（ID33）', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = () => host.querySelector('button[aria-label^="保存した検索"]') as HTMLButtonElement
    const dots = () => [...button().querySelectorAll(':scope > span')].filter((span) => span.textContent === '')
    await eventually(() => expect(button()).not.toBeNull())
    expect(dots()).toHaveLength(0)
    expect(button().getAttribute('aria-label')).toBe('保存した検索')
    await act(async () => { typeSearch(host, '山田') })
    await eventually(() => expect(dots()).toHaveLength(1))
    // 点は目で見る印。読み上げには名前で絞り込み中を伝える。
    expect(button().getAttribute('aria-label')).toBe('保存した検索（絞り込み中）')
    await act(async () => { typeSearch(host, '') })
    await eventually(() => expect(dots()).toHaveLength(0))
  })

  it('注目の会話だけ行の右に星を表示し、行の説明でも注目と伝える', async () => {
    fixture.attention = true
    await act(async () => root.render(<ChatsPage />))
    await eventually(() => expect(host.querySelector('#chat-row-attention-chat-a')).not.toBeNull())
    const star = host.querySelector('#chat-row-attention-chat-a')!
    expect(star.getAttribute('aria-label')).toBe('注目')
    const row = star.closest('button')!
    expect(row.getAttribute('aria-describedby')?.split(' ')).toContain(star.id)
    expect(star.textContent).toBe('注目')
    expect(host.querySelector('#chat-row-attention-chat-b')).toBeNull()
  })

  it('保存の入口は1つで、上に保存したもの・下に今の条件の保存（ID33）', async () => {
    await act(async () => root.render(<ChatsPage />))
    const button = host.querySelector('button[aria-label="保存した検索"]') as HTMLButtonElement
    await eventually(() => expect(button).not.toBeNull())
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await eventually(() => expect(document.body.textContent).toContain('未対応だけ'))
    const save = [...document.body.querySelectorAll('button')].find((item) => item.textContent === '今の条件を保存する')
    expect(save).not.toBeUndefined()
    // 古い2つ目の入口の字は残らない。
    expect(host.textContent).not.toContain('現在の条件を保存する')
  })
})
