// @vitest-environment happy-dom
/*
 * V8 友だち追加URLを作る（src/v8/inflow-links/new/create.tsx）の動きの試験。BEHAVIOR.md の主な動きを守る。
 * ?name=・?ref= で入れて開ける・発行が 409 で返ると競合の帯・「違いを比べる」は違う項目だけの窓・
 * 「最新を取り込んで直す」で保存されている値を入力へ写す・発行の送る形。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const query = vi.hoisted(() => ({ value: '' }))
const push = vi.hoisted(() => vi.fn())

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/inflow-links/new',
  useSearchParams: () => new URLSearchParams(query.value),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '然-NEN-TEST' }, accounts: [], loading: false }),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/pools-availability', () => ({ isPoolsFeatureAvailable: async () => false }))

import InflowCreateV8 from './create'
import { scrollMotion } from '@/components/shared/overlay-utils'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const posted: Array<Record<string, unknown>> = []
/** 受付を始める時に送った中身。 */
const updated: Array<Record<string, unknown>> = []
let updateStatus = 200
let createStatus = 200
/** 先頭から順に使う発行の応答の状態。空なら createStatus。 */
const createStatuses: number[] = []
/** 発行の応答を差し替える（保留・通信の失敗など）。null なら状態の並びどおり。 */
let createHandler: ((body: Record<string, unknown>) => Promise<Response>) | null = null
/** 一覧の口が返す、この試験で作られたことにするリンク。 */
const listedRoutes: Array<Record<string, unknown>> = []
/** 一覧の口を失敗させる（作れたかを確かめられない時）。 */
let listFails = false

const saved = {
  id: 'er-1', refCode: 'summer-ig', genre: 'SNS', name: '夏のInstagram投稿', tagId: 'tag-vip', scenarioId: null, redirectUrl: null, poolId: null,
  introTemplateId: null, runAccountFriendAddScenarios: true, isActive: true, stoppedAt: null, stoppedReason: null,
  createdAt: '2026-08-02T00:00:00.000Z', updatedAt: '2026-08-25T00:12:00.000Z',
}

let root: Root
let host: HTMLDivElement

async function flush() {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => { await Promise.resolve() })
  }
}

async function mount() {
  await act(async () => { root.render(<InflowCreateV8 />) })
  await flush()
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  query.value = ''
  push.mockReset()
  posted.length = 0
  updated.length = 0
  updateStatus = 200
  createStatus = 200
  createStatuses.length = 0
  createHandler = null
  listedRoutes.length = 0
  listFails = false
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (method === 'POST' && url.pathname === '/api/entry-routes') {
      posted.push(JSON.parse(String(init?.body ?? '{}')))
      if (createHandler) return createHandler(posted.at(-1)!)
      const status = createStatuses.shift() ?? createStatus
      if (status === 409) return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
      const body = posted.at(-1)!
      return json({ success: true, data: { ...saved, id: 'er-new', name: body.name, refCode: body.refCode, isActive: body.isActive } })
    }
    if ((method === 'PUT' || method === 'PATCH') && url.pathname === '/api/entry-routes/er-new') {
      updated.push(JSON.parse(String(init?.body ?? '{}')))
      if (updateStatus !== 200) return json({ success: false, error: 'conflict' }, updateStatus)
      return json({ success: true, data: { ...saved, id: 'er-new', isActive: true } })
    }
    if (url.pathname === '/api/entry-routes') return listFails ? json({ success: false, error: 'unavailable' }, 503) : json({ success: true, data: [saved, ...listedRoutes] })
    if (url.pathname === '/api/broadcast-message-assets') return json({ success: true, data: [
      { id: 'coupon-1', kind: 'coupon', lineAccountId: 'account-a', name: '店頭10%オフ', publishedVersion: 1, payload: { description: '10%オフ', startsAt: '2026-01-01', endsAt: '2099-01-01' } },
      { id: 'coupon-draft', kind: 'coupon', lineAccountId: 'account-a', name: '未公開のクーポン', publishedVersion: 0, payload: { startsAt: '2026-01-01', endsAt: '2099-01-01' } },
      { id: 'coupon-other', kind: 'coupon', lineAccountId: 'other', name: '別のお店', publishedVersion: 1, payload: { startsAt: '2026-01-01', endsAt: '2099-01-01' } },
    ] })
    if (url.pathname === '/api/tags') return json({ success: true, data: [{ id: 'tag-vip', name: 'VIP', color: '#000', groupId: null }] })
    if (url.pathname === '/api/scenarios') return json({ success: true, data: { items: [], total: 0, limit: 200, sort: [] } })
    if (url.pathname === '/api/entry-route-genres') return json({ success: true, data: [{ name: 'SNS' }] })
    return json({ success: true, data: [] })
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.theme
})

describe('V8 友だち追加URLを作る', () => {
  it('新しいフォルダは選ぶ窓で名前を決め、リンクを発行する時だけ同じ口へ保存する', async () => {
    query.value = 'name=店頭POP&ref=shop-pop'
    await mount()
    fireEvent.click(screen.getByRole('button', { name: 'フォルダ', exact: true }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /新しいフォルダを作る/ }))
    await flush()
    fireEvent.change(screen.getByRole('textbox', { name: '新しいフォルダの名前' }), { target: { value: '店頭' } })
    fireEvent.click(screen.getByRole('button', { name: /作って選択する/ }))
    await flush()
    expect(posted).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ genre: '店頭', name: '店頭POP', lineAccountId: 'account-a' })
  })

  it('題の説明を開閉しても、入力を保ち発行しない', async () => {
    await mount()
    fireEvent.change(screen.getByLabelText('流入元の名前'), { target: { value: '説明を読んでいる途中の入口' } })
    const help = screen.getByRole('button', { name: '友だち追加URLを作るの説明' })
    await act(async () => { help.click() })
    expect(document.getElementById(help.getAttribute('aria-describedby')!)?.textContent).toContain('友だち追加の入口')
    await act(async () => { help.click() })
    expect(help.getAttribute('aria-expanded')).toBe('false')
    expect((screen.getByLabelText('流入元の名前') as HTMLInputElement).value).toBe('説明を読んでいる途中の入口')
    expect(posted).toHaveLength(0)
  })
  it('入力が不足すると最初の欄へ移り、欄ごとの理由を出し、発行しない', async () => {
    await mount()
    const scroll = vi.fn()
    const name = document.getElementById('ir-name') as HTMLInputElement
    name.scrollIntoView = scroll
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(name)
    expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: scrollMotion() })
    expect(name.getAttribute('aria-describedby')?.split(' ')).toContain(screen.getByText('リンク名を入力してください').id)
    expect(screen.getByText('保存できません。リンク名を入れてください。')).toBeTruthy()
    expect(posted).toHaveLength(0)
    fireEvent.change(name, { target: { value: 'autumn' } })
    await flush()
    expect(name.getAttribute('aria-invalid')).not.toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
  })

  it('?name=・?ref= で名前と見分けるための文字を入れて開き、見本の URL を出す', async () => {
    query.value = 'name=夏のInstagram投稿&ref=summer-ig'
    await mount()
    expect((document.getElementById('ir-name') as HTMLInputElement).value).toBe('夏のInstagram投稿')
    expect((document.getElementById('ir-ref') as HTMLInputElement).value).toBe('summer-ig')
    expect(screen.getByText(/\/r\/summer-ig$/)).toBeTruthy()
    expect(screen.getByText('発行するとできます')).toBeTruthy()
  })

  it('発行すると口へ送り、詳細へ進む', async () => {
    query.value = 'name=秋の店頭POP&ref=autumn-pop'
    await mount()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ name: '秋の店頭POP', refCode: 'autumn-pop', lineAccountId: 'account-a', isActive: true, tagId: null, poolId: null })
    // 発行した直後は QR コードと URL の窓を出し、閉じたら一覧へ戻る。
    expect(push).not.toHaveBeenCalled()
    const qr = screen.getByRole('dialog', { name: '秋の店頭POP の QR コード' })
    expect(within(qr).getAllByText(/\/r\/autumn-pop/).length).toBeGreaterThan(0)
    fireEvent.click(within(qr).getByRole('button', { name: '閉じる' }))
    expect(push).toHaveBeenCalledWith('/inflow-links?highlight=er-new')
  })

  async function publishStopped() {
    query.value = 'name=秋の店頭POP&ref=autumn-pop'
    await mount()
    fireEvent.click(screen.getByRole('switch', { name: '発行したらすぐ使えるようにする' }))
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    return screen.getByRole('dialog', { name: '公開オフで発行しました' })
  }

  it('公開オフで発行したら、URLと次の操作を出し、［受付を始める］でQRコードへ進む', async () => {
    const dialog = await publishStopped()
    expect((within(dialog).getByLabelText('発行したURL') as HTMLInputElement).value).toMatch(/\/r\/autumn-pop$/)
    expect(within(dialog).getByRole('button', { name: '発行したURLをコピー' })).toBeTruthy()
    // 読むだけの欄に「任意」は付けない。URLと［コピー］は 8px 空けて横に並べる。
    expect(within(dialog).queryByText('任意')).toBeNull()
    const row = within(dialog).getByLabelText('発行したURL').closest<HTMLElement>('[class*="issuedUrl"]')
    const css = readFileSync(resolve(__dirname, 'create.module.css'), 'utf8')
    expect(row).toBeTruthy()
    expect(css).toMatch(/\.issuedUrl \{[^}]*display: flex[^}]*gap: var\(--space-8\)/)
    fireEvent.click(within(dialog).getByRole('button', { name: '受付を始める' }))
    await flush()
    expect(updated).toEqual([{ isActive: true, expectedUpdatedAt: saved.updatedAt }])
    expect(screen.getByRole('dialog', { name: '秋の店頭POP の QR コード' })).toBeTruthy()
  })

  it('公開オフのまま［一覧へ］で戻れ、先に変えられていた時は上書きせず知らせる', async () => {
    updateStatus = 409
    const dialog = await publishStopped()
    fireEvent.click(within(dialog).getByRole('button', { name: '受付を始める' }))
    await flush()
    expect(within(dialog).getByText(/ほかの人が先にこのURLを変えています/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '一覧へ' }))
    expect(push).toHaveBeenCalledWith('/inflow-links?highlight=er-new')
  })

  it('409 で返ると競合の帯を出し、違いを比べる窓は違う項目だけを並べ、最新を取り込んで直すで入力へ写す', async () => {
    createStatus = 409
    query.value = 'name=夏のInstagram投稿&ref=summer-ig'
    await mount()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(push).not.toHaveBeenCalled()
    const band = screen.getByRole('alert')
    expect(band.textContent).toContain('「summer-ig」は')
    expect(screen.getByRole('button', { name: /比べてから保存/ })).toBeTruthy()
    fireEvent.click(within(band).getByRole('button', { name: /違いを比べる/ }))
    await flush()
    const dialog = screen.getByRole('dialog', { name: '違いを比べる' })
    const rows = Array.from(dialog.querySelectorAll('tbody th')).map((cell) => cell.textContent)
    expect(rows).toEqual(['フォルダ', 'この入口から来た人に届くもの'])
    expect(dialog.textContent).toContain('タグ「VIP」')
    fireEvent.click(within(dialog).getByRole('button', { name: /最新を取り込んで直す/ }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })
    await flush()
    expect(screen.queryByRole('dialog', { name: '違いを比べる' })).toBeNull()
    expect(screen.getByText('VIP')).toBeTruthy()
  })
  it('未選択では発行せず、窓で公開中のクーポンを選び相手も保存する', async () => {
    query.value = 'name=店頭POP&ref=summer-ig'
    await mount()
    fireEvent.click(screen.getByRole('switch', { name: 'クーポンを渡す' }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(0)
    expect(screen.getByText('渡すクーポンを選んでください')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '渡すクーポン' }))
    await flush()
    const dialog = screen.getByRole('dialog', { name: 'クーポンを選ぶ' })
    expect(dialog.textContent).not.toContain('未公開のクーポン')
    expect(dialog.textContent).not.toContain('別のお店')
    fireEvent.click(within(dialog).getByText('店頭10%オフ'))
    await flush()
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する', exact: true }))
    await flush()
    await flush()
    fireEvent.click(screen.getByRole('radio', { name: 'すでに友だちの人にも' }))
    await flush()
    // 人が決めた文字がほかのリンクで使われている。クーポンの選び方も比べる表に出る。
    createStatus = 409
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted[0]).toMatchObject({ couponEnabled: true, couponAssetId: 'coupon-1', couponAudience: 'all_friends' })
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: /違いを比べる/ }))
    await flush()
    const comparison = screen.getByRole('dialog', { name: '違いを比べる' })
    expect(comparison.textContent).toContain('店頭10%オフ / すでに友だちの人にも')
    expect(comparison.textContent).not.toContain('coupon-1')
    expect(comparison.textContent).not.toContain('all_friends')
  })

})

describe('発行は1回だけ', () => {
  const routeFor = (body: Record<string, unknown>) => ({ ...saved, ...body, id: 'er-made' })
  async function named(value: string) {
    query.value = `name=${encodeURIComponent(value)}`
    await mount()
  }

  it('続けて2回押しても、発行の口は1回だけ呼ぶ', async () => {
    let release!: () => void
    createHandler = (body) => new Promise((resolve) => { release = () => resolve(json({ success: true, data: routeFor(body) })) })
    await named('冬のキャンペーン')
    const publish = screen.getByRole('button', { name: /発行して URL を受け取る/ })
    act(() => { fireEvent.click(publish); fireEvent.click(publish) })
    await flush()
    expect(posted).toHaveLength(1)
    await act(async () => { release() })
    await flush()
    expect(posted).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: '冬のキャンペーン の QR コード' })).toBeTruthy()
  })

  it('応答が分からなくても作れていたら、そのリンクを出して2件目を作らない', async () => {
    createHandler = async (body) => { listedRoutes.push(routeFor(body)); throw new TypeError('Failed to fetch') }
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
    const dialog = screen.getByRole('dialog', { name: '冬のキャンペーン の QR コード' })
    expect(dialog.textContent).toContain(String(posted[0].refCode))
  })

  it('応答が分からず作れたかも確かめられない間は、もう一度押しても送らない', async () => {
    listFails = true
    let calls = 0
    createHandler = async () => {
      calls += 1
      if (calls === 1) throw new TypeError('Failed to fetch')
      return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
    }
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
    expect(host.textContent).toContain('発行できたかを確かめられませんでした')
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
  })

  it('応答が分からなくても、ほかの店の同じ名前・同じ文字のリンクは自分の物にしない', async () => {
    createHandler = async (body) => { listedRoutes.push({ ...routeFor(body), id: 'er-other', lineAccountId: 'account-other' }); throw new TypeError('Failed to fetch') }
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
    expect(host.textContent).not.toContain('友だち追加URLを発行しました')
  })

  it('同じ店でも、送った中身と違う同じ名前のリンクは自分の物にしない', async () => {
    let calls = 0
    createHandler = async (body) => {
      calls += 1
      if (calls === 1) throw new TypeError('Failed to fetch')
      listedRoutes.push({ ...routeFor(body), id: 'er-someone', tagId: 'tag-vip' })
      return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
    }
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
  })

  it('使用中と返った文字は、あとで同じ中身のリンクが一覧にあっても自分の物にしない', async () => {
    query.value = `name=${encodeURIComponent('冬のキャンペーン')}&ref=winter-shop`
    await mount()
    createHandler = async (body) => {
      if (!listedRoutes.length) listedRoutes.push({ ...routeFor(body), id: 'er-someone' })
      return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
    }
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    const ref = document.getElementById('ir-ref') as HTMLInputElement
    fireEvent.change(ref, { target: { value: 'winter-shop2' } })
    fireEvent.change(ref, { target: { value: 'winter-shop' } })
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted.map((body) => body.refCode)).toEqual(['winter-shop', 'winter-shop'])
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
  })

  it('応答が分からず一覧も読めない時は、発行できたかを確かめられなかったと伝える', async () => {
    listFails = true
    createHandler = async () => { throw new TypeError('Failed to fetch') }
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(host.textContent).toContain('発行できたかを確かめられませんでした')
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
  })

  it('応答の分からなかった末尾は、一覧に無いと確かめてから送り直し、使用中と返っても作り直さない', async () => {
    let calls = 0
    createHandler = async (body) => {
      calls += 1
      // 1回目は作れたのに応答が届かず、一覧にもまだ出ない。2回目は同じ文字なので使用中。
      if (calls === 1) throw new TypeError('Failed to fetch')
      listedRoutes.push(routeFor(body))
      return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
    }
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted.map((body) => body.refCode)).toEqual([posted[0].refCode, posted[0].refCode])
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
  })

  it('応答が分からない間に一覧が読めた時は、作れていたリンクを引き取り、送り直さない', async () => {
    let calls = 0
    let listBroken = true
    createHandler = async (body) => { calls += 1; listedRoutes.push(routeFor(body)); throw new TypeError('Failed to fetch') }
    const fixtureFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if ((init?.method ?? 'GET') === 'GET' && url.pathname === '/api/entry-routes' && listBroken) return json({ success: false, error: 'unavailable' }, 503)
      return fixtureFetch(input, init)
    })
    await named('冬のキャンペーン')
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(calls).toBe(1)
    listBroken = false
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(calls).toBe(1)
    expect(screen.getByRole('dialog', { name: '冬のキャンペーン の QR コード' })).toBeTruthy()
  })
})

it('分類候補の取得失敗を隠さず、入力を残して再取得する',async()=>{
 const fixtureFetch=globalThis.fetch
 let failed=true,reads=0
 vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
   if(new URL(String(input)).pathname==='/api/entry-route-genres'){reads++;if(failed)throw new Error('fixture failure')}
   return fixtureFetch(input,init)
 })
 await mount()
 expect(host.textContent).toContain('候補を読み込めませんでした')
 fireEvent.change(document.getElementById('ir-name')!,{target:{value:'入力を保持'}})
 failed=false
 await act(async()=>{(host.querySelector('[data-list-state="error"] button') as HTMLButtonElement).click()})
 await flush()
 expect(host.textContent).not.toContain('候補を読み込めませんでした')
 expect((document.getElementById('ir-name') as HTMLInputElement).value).toBe('入力を保持')
 expect(reads).toBe(2)
 expect(posted).toHaveLength(0)
})

describe('V8 友だち追加URLを作る：末尾の文字の自動と発行の直後', () => {
  const autoRef = /^line-[a-z0-9]{8}$/

  it('日本語の名前でも末尾の文字を自動で入れ、その文字で発行する', async () => {
    await mount()
    fireEvent.change(screen.getByLabelText('流入元の名前'), { target: { value: '冬の店頭ポスター' } })
    const ref = document.getElementById('ir-ref') as HTMLInputElement
    expect(ref.value).toMatch(autoRef)
    expect(screen.getByText(/自動で作りました。ほかと重なったら作り直して発行します。/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
    expect(posted[0].refCode).toBe(ref.value)
  })

  it('自動の文字が使用中なら作り直して発行し直し、発行した直後に QR と URL の窓を出す', async () => {
    createStatuses.push(409, 200)
    await mount()
    fireEvent.change(screen.getByLabelText('流入元の名前'), { target: { value: '冬の店頭ポスター' } })
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(2)
    expect(posted[0].refCode).toMatch(autoRef); expect(posted[1].refCode).toMatch(autoRef)
    expect(posted[1].refCode).not.toBe(posted[0].refCode)
    expect(screen.queryByRole('alert')).toBeNull()
    const qr = screen.getByRole('dialog', { name: '冬の店頭ポスター の QR コード' })
    expect(within(qr).getAllByText(new RegExp(`/r/${posted[1].refCode}`)).length).toBeGreaterThan(0)
    expect(within(qr).getByRole('button', { name: /コピー/ })).toBeTruthy()
    expect(push).not.toHaveBeenCalled()
  })

  it('人が決めた文字が使用中のときは勝手に作り直さず、競合の帯を出す', async () => {
    createStatus = 409
    query.value = 'name=夏のInstagram投稿&ref=summer-ig'
    await mount()
    fireEvent.click(screen.getByRole('button', { name: /発行して URL を受け取る/ }))
    await flush()
    expect(posted).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).toContain('「summer-ig」は')
    expect(screen.queryByRole('dialog', { name: /QR コード/ })).toBeNull()
  })
})

/*
 * 3回押しの組み合わせ：押すたびに「成功・通信の失敗（作れたが応答が届かない）・409（ほかの人が同じ中身で先に作った）・5xx（作れていない）」
 * と「一覧が読める・読めない」を選ぶ（8×8×8＝512通り）。どの組み合わせでも、自分の作ったリンクは1件まで、
 * 窓に出すのは自分の作ったリンクだけ。
 */
describe('発行の3回押しの組み合わせ', () => {
  type Outcome = 'success' | 'network' | '409' | '5xx'
  const outcomes: Outcome[] = ['success', 'network', '409', '5xx']
  const steps = outcomes.flatMap((outcome) => [[outcome, true], [outcome, false]] as Array<[Outcome, boolean]>)
  const plans = steps.flatMap((a) => steps.flatMap((b) => steps.map((c) => [a, b, c])))
  const label = (plan: Array<[Outcome, boolean]>) => plan.map(([outcome, listOk]) => `${outcome}/${listOk ? '一覧可' : '一覧不可'}`).join(' → ')

  it.each(plans.map((plan) => [label(plan), plan] as const))('%s', async (_name, plan) => {
    const mine = new Set<string>()
    let serial = 0
    let firstInPress = true
    let press = 0
    const routeOf = (body: Record<string, unknown>, id: string) => ({ ...saved, ...body, id })
    createHandler = async (body) => {
      const ref = String(body.refCode)
      const outcome: Outcome = firstInPress ? plan[press][0] : 'success'
      firstInPress = false
      // 5xx は作らずに失敗。通信の失敗は、作れても作れなくても応答が届かない。
      if (outcome === '5xx') return json({ success: false, error: 'unavailable' }, 503)
      const taken = listedRoutes.some((route) => route.refCode === ref)
      if (taken && outcome === 'network') throw new TypeError('Failed to fetch')
      if (taken) return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
      if (outcome === '409') {
        listedRoutes.push(routeOf(body, `er-foreign-${serial++}`))
        return json({ success: false, error: 'このrefコードは既に使われています' }, 409)
      }
      const id = `er-mine-${serial++}`
      mine.add(id)
      const route = routeOf(body, id)
      listedRoutes.push(route)
      if (outcome === 'network') throw new TypeError('Failed to fetch')
      return json({ success: true, data: route })
    }
    query.value = `name=${encodeURIComponent('冬のキャンペーン')}`
    await mount()
    for (press = 0; press < plan.length; press += 1) {
      firstInPress = true
      listFails = !plan[press][1]
      let button = screen.queryByRole('button', { name: /発行して URL を受け取る/ })
      if (!button) {
        // 使用中の帯が出ている：末尾を書き換えて戻し、もう一度押せる形にする。
        const ref = document.getElementById('ir-ref') as HTMLInputElement
        const value = ref.value
        fireEvent.change(ref, { target: { value: `${value}x` } })
        fireEvent.change(ref, { target: { value } })
        await flush()
        button = screen.queryByRole('button', { name: /発行して URL を受け取る/ })
      }
      if (!button) break
      fireEvent.click(button)
      await flush()
      if (screen.queryByRole('dialog', { name: /QR コード/ })) break
    }
    expect(mine.size).toBeLessThanOrEqual(1)
    const dialog = screen.queryByRole('dialog', { name: /QR コード/ })
    if (dialog) {
      const shown = listedRoutes.filter((route) => dialog.textContent?.includes(String(route.refCode)) && route.refCode !== saved.refCode)
      expect(shown.length).toBe(1)
      expect(mine.has(String(shown[0].id))).toBe(true)
    }
  })
})

it('見分けるための文字の欄に半角英数字・ハイフンの説明が最初から表示される', async () => {
  await mount()
  const refInput = document.getElementById('ir-ref') as HTMLInputElement
  expect(refInput).not.toBeNull()
  const field = refInput.closest('[class]')?.parentElement?.parentElement ?? host
  expect(field.textContent).toContain('半角英数字')
  expect(field.textContent).toContain('ハイフン')
})
