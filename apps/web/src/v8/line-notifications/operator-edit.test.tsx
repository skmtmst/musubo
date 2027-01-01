
import { screen } from '@testing-library/react';
import React, { act } from 'react'
import { fireEvent } from '@testing-library/react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { OPERATOR_EVENT_OPTIONS } from '@/v8/line-notifications/operator-event-options'
import { EVENT_OPTIONS, operatorChannels, operatorMailPreview } from './operator-words'
import OperatorEditV8 from './operator-edit'
import { pickEntities } from '@/components/shared/entity-picker-test-helpers'
// @vitest-environment happy-dom

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

/*
 * ★V8 運用者へのお知らせを なおす（板 ）・作るの動き。
 * - ?id= で開くと、保存ずみの名前で題が「「〇〇」を編集する」になり、選んでいない人も並ぶ
 * - 受け取るスタッフは、選ぶ・外すで「選択 N人」が変わる
 * - きっかけの写しは正本（v8/line-notifications/operator-event-options.ts）と同じ
 */
const search = { value: 'id=rule-9' }
const selectedAccount = vi.hoisted(() => ({ id: 'account-a' }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/line-notifications/operator/new',
  useSearchParams: () => new URLSearchParams(search.value),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: selectedAccount.id, selectedAccount: null, loading: false }),
}))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined }))

const recipients = {
  items: [
    { id: 'a', name: '見本 18', lineLinked: true, emailVerified: true, emailUnavailableReason: null, channels: { line: false, email: true, dashboard: true }, canReceive: true },
    { id: 'b', name: '見本 139', lineLinked: false, emailVerified: false, emailUnavailableReason: 'メールが無いため届きません', channels: { line: false, email: false, dashboard: true }, canReceive: true },
    { id: 'c', name: '見本 118', lineLinked: true, emailVerified: true, emailUnavailableReason: null, channels: { line: false, email: true, dashboard: true }, canReceive: true },
  ],
  summary: { staff: 3, canReceive: 3, line: 0, email: 2, dashboard: 3, unavailable: 0 },
}
const rule = {
  id: 'rule-9', name: '新しい予約が入りました', eventType: 'booking_created', version: 3,
  conditions: { recipientIds: ['a', 'b'], importance: 'important', dedupeMinutes: 10 },
  channels: ['dashboard', 'line', 'email'],
}
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

let root: Root | null = null
let host: HTMLDivElement | null = null
const store = new Map<string, string>()

beforeEach(() => {
  selectedAccount.id = 'account-a'
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) }, clear: () => store.clear() },
  })
  store.set('lh_staff_role', 'admin')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/api/staff/me')) return json({ success: true, data: { role: 'admin' } })
    if (url.includes('recipients-preview')) return json({ success: true, data: recipients })
    if (url.includes('/api/notifications/teams')) return json({ success: true, data: [] })
    if (url.includes('/operator-rules/rule-9')) return json({ success: true, data: rule })
    if (url.includes('/operator-rules/rule-new')) return json({ success: true, data: { ...rule, id: 'rule-new', version: 2 } })
    if (url.includes('/operator-rules') && (init?.method ?? 'GET') === 'POST') return json({ success: true, data: { ...rule, id: 'rule-new', version: 1 } })
    if (url.endsWith('/api/staff')) return json({ success: true, data: [{ id: 'a', name: '見本 18', role: 'admin' }, { id: 'b', name: '見本 139', role: 'staff' }] })
    return json({ success: false, error: 'not mocked' })
  }))
})

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  store.clear()
  search.value = 'id=rule-9'
  vi.unstubAllGlobals()
})

async function render() {
  await act(async () => { root?.render(<OperatorEditV8 />) })
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

describe('運用者へのお知らせを なおす（hiBO8）', () => {
  test('保存ずみの名前で題を出し、選んでいない人も並べて数を数える', async () => {
    await render()
    expect(host?.querySelector('[data-design-node="hiBO8"]')).not.toBeNull()
    expect(host?.querySelector('[data-template-region="heading"] h1')?.textContent).toBe('「新しい予約が入りました」を編集する')
    fireEvent.click(screen.getByRole('button', { name: '受け取るスタッフ' }))
    const rows = screen.getAllByRole('checkbox').filter((node) => node.closest('[role="dialog"]')).filter((node) => ['見本 18', '見本 139', '見本 118'].includes(node.getAttribute('aria-label') ?? '')).map((node) => node.closest('label')?.textContent ?? '')
    expect(rows.length).toBe(3)
    expect(document.body.textContent).toContain('見本 139')
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(host?.textContent).toContain('選択 2 人／メールで受け取れる 1 人／管理画面で受け取れる 2 人')
    // 見本は届くメールの件名と本文。
    expect(host?.textContent).toContain('件名：【運用者へのお知らせ】新しい予約が入りました')
    expect(host?.textContent).not.toContain('LINE')
  })

  test('作るときは題が「運用者へのお知らせを作る」で、全員を選んでおく', async () => {
    search.value = ''
    await render()
    expect(host?.querySelector('[data-design-node="gjUz3"]')).not.toBeNull()
    expect(host?.querySelector('[data-template-region="heading"] h1')?.textContent).toBe('運用者へのお知らせを作る')
    expect(host?.textContent).toContain('選択 3 人／メールで受け取れる 2 人')
    /* 受け取る人の下の案内は、公開の条件を利用者の言葉で出す（エラーの出方の説明を出さない）。 */
    expect(host?.textContent).toContain('公開するには、受け取る人を1人以上選んでください。')
    expect(host?.textContent).not.toContain('と出て、公開できません')
  })
})

test('狭い板の案内は開閉しても入力内容を保つ', async () => {
  await render()
  const toggle = Array.from(host?.querySelectorAll<HTMLButtonElement>('button[aria-controls][aria-expanded]') ?? []).find((b) => b.textContent?.trim() === '公開前の案内を開閉する')
  expect(toggle?.getAttribute('aria-expanded')).toBe('false')
  const aside = document.getElementById(toggle!.getAttribute('aria-controls')!)
  await act(async () => { toggle?.click() })
  expect(toggle?.getAttribute('aria-expanded')).toBe('true')
  expect(aside?.hasAttribute('data-expanded')).toBe(true)
  expect(aside?.textContent).toContain('自分にテストを送る')
  await act(async () => { toggle?.click() })
  expect(aside?.hasAttribute('data-expanded')).toBe(false)
  expect(host?.querySelector<HTMLInputElement>('#operator-name')?.value).toBe(rule.name)
})

test('設定の目次はほかの設定画面と同じ部品で包み、狭い板ではたためる', async () => {
  await render()
  const nav = host?.querySelector('nav[aria-label="この設定の目次"]')
  expect(nav).not.toBeNull()
  expect(nav?.querySelector('button[aria-haspopup="dialog"]')?.textContent).toContain('設定内の移動')
})

describe('欄で知らせて移る', () => {
  test('名前を消して下書きを保存すると、口を呼ばず名前の欄が赤くなり理由が出て、そこへ移る', async () => {
    await render()
    const name = host!.querySelector('#operator-name') as HTMLInputElement
    await act(async () => { fireEvent.change(name, { target: { value: '' } }) })
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    fetchMock.mockClear()
    const save = Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.trim() === '下書きを保存する')!
    await act(async () => { save.click() })
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(fetchMock.mock.calls.some(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET')).toBe(false)
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(host!.querySelector('#operator-name-error')?.textContent).toBe('お知らせの名前を入力してください。')
    expect(document.activeElement).toBe(name)
  })
})

describe('公開は確かめの窓を出さずに1回で行う（C05）', () => {
  test('［運用者へのお知らせを公開］を押すと、窓を出さずに下書きを保存して公開を1回だけ呼ぶ', async () => {
    const mock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    const original = mock.getMockImplementation()!
    const publishCalls: string[] = []
    mock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/publish')) { publishCalls.push(String(input)); return Promise.resolve(json({ success: true, data: { ...rule, version: 4 } })) }
      return original(input, init)
    })
    await render()
    const publish = [...host!.querySelectorAll('button')].find(b => b.textContent?.includes('運用者へのお知らせを公開'))!
    await act(async () => { publish.click(); for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)) })
    expect(document.body.querySelector('[data-design-node="sDXNy"]')).toBeNull()
    expect(document.body.textContent).not.toContain('このお知らせを公開しますか？')
    expect(publishCalls).toHaveLength(1)
    expect(publishCalls[0]).toContain('rule-9')
  })
  test('公開している間はボタンが押せず、続けて押しても公開は1回だけ', async () => {
    const mock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    const original = mock.getMockImplementation()!
    let resolve!: (value: Response) => void
    let publishCalls = 0
    mock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/publish')) { publishCalls++; return new Promise<Response>(r => { resolve = r }) }
      return original(input, init)
    })
    await render()
    const find = () => [...host!.querySelectorAll('button')].find(b => b.textContent?.includes('運用者へのお知らせを公開') || b.textContent?.includes('公開中') || b.getAttribute('aria-busy') === 'true')!
    await act(async () => { find().click(); for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)) })
    await act(async () => { find().click(); for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)) })
    expect(publishCalls).toBe(1)
    await act(async () => resolve(json({ success: true, data: { ...rule, version: 4 } })))
  })
  test('受け取る人が0人なら公開を呼ばず、理由を赤字で出す', async () => {
    const mock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    const original = mock.getMockImplementation()!
    let publishCalls = 0
    mock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/publish')) { publishCalls++; return Promise.resolve(json({ success: true, data: rule })) }
      if (url.includes('/operator-rules/rule-9')) return Promise.resolve(json({ success: true, data: { ...rule, conditions: { ...rule.conditions, recipientIds: [] } } }))
      return original(input, init)
    })
    await render()
    const publish = [...host!.querySelectorAll('button')].find(b => b.textContent?.includes('運用者へのお知らせを公開'))!
    await act(async () => { publish.click(); for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)) })
    expect(publishCalls).toBe(0)
    expect(document.body.textContent).toContain('受け取る人を1人以上選んでください。')
  })
})

test('きっかけの写しは正本と同じ（ずれると公開しても届かない）', () => {
  expect(EVENT_OPTIONS).toEqual(OPERATOR_EVENT_OPTIONS)
  for (const option of EVENT_OPTIONS) expect(operatorMailPreview('見本', option.value).body).not.toContain('管理画面で内容を確認してください。')
})

test('名前が空の保存は止め、理由を欄に一度だけ出して欄へ移る', async () => {
  const previousFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes('/operator-rules/rule-9') && (init?.method ?? 'GET') === 'GET'
      ? Promise.resolve(json({ success: true, data: { ...rule, name: '' } }))
      : previousFetch(input, init)))
  await render()
  await act(async () => {
    const save = [...host!.querySelectorAll('button')].find(button => button.textContent === '下書きを保存する')!
    save.click()
  })
  const input = host!.querySelector<HTMLInputElement>('#operator-name')!
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(document.activeElement).toBe(input)
  expect([...host!.querySelectorAll('[role="alert"]')].filter(node => node.textContent === 'お知らせの名前を入力してください。')).toHaveLength(1)
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
})

test('宛先をすべて解除した保存は止め、欄の理由と赤枠を出す', async () => {
  await render()
  await pickEntities('受け取るスタッフ', ['見本 18', '見本 139'])
  await act(async () => {
    [...host!.querySelectorAll('button')].find(button => button.textContent === '下書きを保存する')!.click()
  })
  const field = host!.querySelector('#operator-recipient-team')!
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(document.activeElement).toBe(field)
  expect([...host!.querySelectorAll('[role="alert"]')].filter(node => node.textContent === '受け取るスタッフを1人以上選んでください。')).toHaveLength(1)
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
})

test('送る時間を切り替えると、案内もその送信条件へ切り替わる', async () => {
  await render()
  const oldHint = '営業時間外のものは翌朝 10:00 にまとめて送ります。'
  expect(host?.textContent).not.toContain(oldHint)
  expect(host?.textContent).not.toContain('営業時間外のお知らせは、Googleビジネスの営業時間になってから送ります。')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送る時間' })) })
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: '営業時間だけ' }).querySelector('button')!) })
  expect(host?.textContent).toContain('営業時間外のお知らせは、Googleビジネスの営業時間になってから送ります。')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送る時間' })) })
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: '翌朝にまとめる' }).querySelector('button')!) })
  expect(host?.textContent).not.toContain('営業時間外のお知らせは、Googleビジネスの営業時間になってから送ります。')
  expect(host?.textContent).toContain('翌朝の、設定されたおまとめ時刻に送ります。')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送る時間' })) })
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'いつでも' }).querySelector('button')!) })
  expect(host?.textContent).not.toContain('翌朝の、設定されたおまとめ時刻に送ります。')
  expect((globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(([input, init]) => {
    const path = new URL(String(input), 'http://worker.test').pathname
    return (path.endsWith('/operator-rules') || path.endsWith('/operator-rules/rule-9'))
      && ((init as RequestInit | undefined)?.method ?? 'GET') !== 'GET'
  })).toBe(false)
})

test('チーム一覧が不正なときは読み直しを案内する', async () => {
  const previousFetch = globalThis.fetch
  let calls = 0
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => String(input).includes('/api/notifications/teams')
    ? Promise.resolve(json({ success: true, data: ++calls === 1 ? {} : [] })) : previousFetch(input, init))
  await render()
  expect(host?.textContent).toContain('チームを読み込めませんでした')
  await act(async () => { screen.getByRole('button', { name: 'チームをもう一度読み込む' }).click() })
  expect(host?.textContent).not.toContain('チームを読み込めませんでした')
  expect(calls).toBe(2)
})

test('受け取る人の一覧が不正なときは空と見せずに読み直せる', async () => {
  const previousFetch = globalThis.fetch
  let calls = 0
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => String(input).includes('recipients-preview')
    ? Promise.resolve(json({ success: true, data: ++calls === 1 ? { items: null } : recipients })) : previousFetch(input, init))
  await render()
  expect(host?.textContent).toContain('受け取る人を読み込めませんでした')
  expect(host?.textContent).not.toContain('受け取る人がいません')
  await act(async () => { screen.getByRole('button', { name: 'もう一度読み込む' }).click() })
  expect(host?.textContent).not.toContain('受け取る人を読み込めませんでした')
  expect(calls).toBe(2)
})

describe('お店の人へは管理画面とメールで届ける', () => {
  const written = (method: string) => vi.mocked(fetch).mock.calls
    .filter(([input, init]) => String(input).includes('/operator-rules') && !String(input).includes('recipients-preview') && init?.method === method)
    .map(([, init]) => JSON.parse(String(init?.body)) as { channels: string[] })
  const withRule = (channels: string[], conditions: Record<string, unknown> = {}) => {
    const previous = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) => String(input).includes('/operator-rules/rule-9') && (init?.method ?? 'GET') === 'GET'
      ? Promise.resolve(json({ success: true, data: { ...rule, channels, conditions: { ...rule.conditions, ...conditions } } }))
      : previous(input, init))
  }
  const save = async (label: string) => {
    await act(async () => { [...host!.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!.click() })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }

  test('新しいお知らせは管理画面とメールで保存し、受け取る人もその届け方で調べる', async () => {
    search.value = ''
    await render()
    const preview = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes('recipients-preview'))!
    expect(JSON.parse(String(preview[1]?.body)).channels).toEqual(['dashboard', 'email'])
    await save('下書きを保存')
    expect(written('POST').map(body => body.channels)).toEqual([['dashboard', 'email']])
  })

  test.each([
    [['dashboard', 'line'], ['dashboard', 'email']],
    [['line'], ['dashboard', 'email']],
    [['dashboard', 'line', 'email'], ['dashboard', 'email']],
    [['dashboard', 'line', 'push'], ['dashboard', 'email', 'push']],
    [['dashboard'], ['dashboard']],
  ])('保存ずみの届け方 %j は %j で保存する', async (saved, expected) => {
    expect(operatorChannels(saved)).toEqual(expected)
    withRule(saved)
    await render()
    await save('下書きを保存する')
    expect(written('PATCH').map(body => body.channels)).toEqual([expected])
  })

  test('メールが届かない人は、名前と理由を出し、管理画面には出ることも伝える', async () => {
    await render()
    expect(host?.textContent).toContain('メールが届かない人が 1 人います。管理画面のお知らせには出ます。')
    expect(host?.textContent).toContain('見本 139：メールが無いため届きません')
    fireEvent.click(screen.getByRole('button', { name: '受け取るスタッフ' }))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('メールが無いため届きません')
  })

  test('チームを選んでスタッフの箱が無いときも、メールが届かない人を出す', async () => {
    const previous = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) => String(input).includes('/api/notifications/teams')
      ? Promise.resolve(json({ success: true, data: [{ id: 'team-1', name: '中目黒店', staffIds: ['a', 'b'], version: 1 }] }))
      : previous(input, init))
    search.value = ''
    await render()
    expect(screen.queryByRole('button', { name: '受け取るスタッフ' })).toBeNull()
    expect(host?.textContent).toContain('見本 139：メールが無いため届きません')
  })

  test('全員にメールが届くときと、管理画面だけのお知らせには、届かない人の帯を出さない', async () => {
    withRule(['dashboard', 'line'], { recipientIds: ['a', 'c'] })
    await render()
    expect(host?.textContent).not.toContain('メールが届かない人が')
    act(() => root?.unmount())
    root = createRoot(host!)
    withRule(['dashboard'])
    await render()
    expect(host?.textContent).toContain('管理画面のお知らせに出します。メールは送りません。')
    expect(host?.textContent).not.toContain('メールが届かない人が')
    expect(host?.textContent).not.toContain('件名：')
  })

  test.each([
    [{ accepted: 2, excluded: 0, failed: 0, pending: 0 }, '自分へのテスト送信を受け付けました。'],
    [{ accepted: 1, excluded: 0, failed: 0, pending: 1 }, '管理画面には出しました。メールはまだ送れておらず、自動でもう一度送ります。'],
    [{ accepted: 1, excluded: 0, failed: 0, pending: 0 }, '自分へのテスト送信を受け付けました。'],
    [{ accepted: 1, excluded: 1, failed: 0, pending: 0 }, '管理画面には出しましたが、メールは届きません。'],
    [{ accepted: 1, excluded: 0, failed: 1, pending: 0 }, '管理画面には出しましたが、メールは届きません。'],
    [{ accepted: 0, excluded: 1, failed: 0, pending: 0 }, '受け取れる通知方法がありません。'],
  ])('テスト送信の結果 %j を、届いた範囲のとおりに伝える', async (result, text) => {
    const previous = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/test') || String(input).includes('/test?')
      ? Promise.resolve(json({ success: true, data: { ...result, duplicate: 0 } }))
      : previous(input, init))
    await render()
    await save('自分にテストを送る')
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    expect(host?.textContent).toContain(text)
  })
})
