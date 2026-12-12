// @vitest-environment happy-dom
/*
 * 友だちの所属店と、いま選んでいる店がちがう時の友だち詳細。
 * 所属店は友だちの中身を返さない口（GET /api/friends/:id/store）だけで確かめ、
 * 店がそろうまで友だちの中身の口（本体・次の予定・情報欄・マイル・リッチメニュー・回答・履歴）を1回も呼ばない。
 * ちがう店なら店舗未選択の案内と同じ白いカードで所属店を名指しし、切り替えると同じ画面をそのまま開く。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { responseApiError } from '@/lib/api/transport/errors'

const fx = vi.hoisted(() => ({
  params: new URLSearchParams('id=f-1'),
  selected: 'acc-b' as string | null,
  setSelectedAccountId: vi.fn(),
  titles: [] as string[],
  store: vi.fn(),
  content: {
    get: vi.fn(),
    upcoming: vi.fn(),
    mileage: vi.fn(),
    richMenu: vi.fn(),
    formSubmissions: vi.fn(),
    forFriend: vi.fn(),
  },
  fetchApi: vi.fn(),
  network: [] as string[],
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => fx.params,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/friends/detail',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'prefetch' && key !== 'replace')) }, children),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: (title: string) => { fx.titles.push(title) },
  usePageCrumbs: () => {},
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.selected,
    selectedAccount: fx.selected ? { id: fx.selected, name: fx.selected } : null,
    accounts: [
      { id: 'acc-a', name: 'honten', displayName: '見本 本店' },
      { id: 'acc-b', name: '見本 渋谷店' },
    ],
    loading: false,
    setSelectedAccountId: fx.setSelectedAccountId,
  }),
  useOptionalAccount: () => null,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: 'owner', permissionKeys: [] } }) },
      featureSettings: { ...actual.api.featureSettings, visibility: async () => ({ success: true as const, data: { features: {} } }) },
      friends: {
        ...actual.api.friends,
        store: fx.store,
        get: fx.content.get,
        upcoming: fx.content.upcoming,
        mileage: fx.content.mileage,
        richMenu: fx.content.richMenu,
        formSubmissions: fx.content.formSubmissions,
      },
      friendFields: { ...actual.api.friendFields, forFriend: fx.content.forFriend },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    },
  }
})

import FriendDetailV8 from './detail'

const FRIEND_NAME = '見本 友だち'
const friendBody = (id: string, lineAccountId = 'acc-a') => ({
  success: true,
  data: { id, lineAccountId, displayName: id === 'f-2' ? '見本 二人目' : FRIEND_NAME, pictureUrl: null, createdAt: '2026-10-01T00:00:00.000Z', support: null, tags: [], memo: '', isFollowing: true, formSubmissions: [] },
})
const storeOf = (lineAccountId: string, displayName: string) => ({ success: true, data: { lineAccountId, displayName } })
const failure = (status: number, body: Record<string, unknown>) => responseApiError(new Response(null, { status }), JSON.stringify(body))
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }

/** 友だちの中身の口の呼び出しの合計（所属店の口は数えない）。 */
const contentCalls = () => Object.values(fx.content).reduce((sum, spy) => sum + spy.mock.calls.length, 0)
  + fx.fetchApi.mock.calls.filter(([path]) => typeof path === 'string' && path.includes('/api/friends/')).length
  + fx.network.filter((url) => url.includes('/api/friends/') && !url.includes('/store')).length

beforeEach(() => {
  fx.params = new URLSearchParams('id=f-1')
  fx.selected = 'acc-b'
  fx.titles.length = 0
  fx.network.length = 0
  fx.setSelectedAccountId.mockReset()
  fx.store.mockReset().mockResolvedValue(storeOf('acc-a', '見本 本店'))
  fx.content.get.mockReset().mockImplementation(async (id: string) => friendBody(id))
  fx.content.upcoming.mockReset().mockResolvedValue({ success: true, data: { nextBooking: null, nextBookingError: false, nextAutoDelivery: null, nextAutoDeliveryError: false } })
  fx.content.mileage.mockReset().mockResolvedValue({ success: true, data: { summary: { programId: 'p', programName: 'p', available: 0, pending: 0, lifetimeEarned: 0, spent: 0 }, history: [], insights: { accountCount: 1 }, connections: [] } })
  fx.content.richMenu.mockReset().mockResolvedValue({ success: true, data: { name: null, isDefault: true } })
  fx.content.formSubmissions.mockReset().mockResolvedValue({ success: true, data: { items: [], total: 0, nextCursor: null } })
  fx.content.forFriend.mockReset().mockResolvedValue({ success: true, data: { items: [], hiddenPersonalCount: 0 } })
  fx.fetchApi.mockReset().mockResolvedValue({ success: true, data: { items: [], nextCursor: null } })
  // 差し替えていない口が実際の通信に出ても見落とさない。
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    fx.network.push(String(input instanceof Request ? input.url : input))
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('友だちの所属店と、いま選んでいる店がちがう時', () => {
  it('友だちの中身を読まずに所属店を名指しし、切り替えると同じ画面で中身を読む', async () => {
    const view = render(<FriendDetailV8 />)
    await flush()

    expect(screen.getByRole('heading', { name: 'この友だちは「見本 本店」の友だちです' })).toBeTruthy()
    expect(fx.store).toHaveBeenCalledTimes(1)
    expect(fx.store).toHaveBeenCalledWith('f-1')
    expect(contentCalls()).toBe(0)
    expect(document.body.textContent).not.toContain(FRIEND_NAME)
    expect(fx.titles).not.toContain(FRIEND_NAME)

    fireEvent.click(screen.getByRole('button', { name: '見本 本店 に切り替える' }))
    expect(fx.setSelectedAccountId).toHaveBeenCalledTimes(1)
    expect(fx.setSelectedAccountId).toHaveBeenCalledWith('acc-a')
    expect(contentCalls()).toBe(0)

    // 店を切り替え終えると、同じ URL のまま友だちの中身を読む。
    fx.selected = 'acc-a'
    view.rerender(<FriendDetailV8 />)
    await flush()
    expect(fx.content.get).toHaveBeenCalledWith('f-1', { includeSubmissions: false })
    expect(screen.queryByRole('heading', { name: 'この友だちは「見本 本店」の友だちです' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: FRIEND_NAME })).toBeTruthy()
  })

  it('見ている途中で店をちがう店へ替えると、その描き替えの時点で中身を消し、新しい店で中身を読まない', async () => {
    fx.selected = 'acc-a'
    const view = render(<FriendDetailV8 />)
    await flush()
    expect(screen.getByRole('heading', { level: 1, name: FRIEND_NAME })).toBeTruthy()
    const before = contentCalls()

    fx.selected = 'acc-b'
    act(() => { view.rerender(<FriendDetailV8 />) })
    // 応答を待たずに、古い店の中身は1回の描き替えで消えている。
    expect(document.body.textContent).not.toContain(FRIEND_NAME)
    expect(screen.getByRole('heading', { name: 'この友だちは「見本 本店」の友だちです' })).toBeTruthy()
    await flush()
    expect(contentCalls()).toBe(before)
  })

  it('別の友だちへ移る間は、前の友だちの中身を出さず、所属店を確かめてから読む', async () => {
    fx.selected = 'acc-a'
    const view = render(<FriendDetailV8 />)
    await flush()
    expect(screen.getByRole('heading', { level: 1, name: FRIEND_NAME })).toBeTruthy()

    const pending = deferred<unknown>()
    fx.store.mockImplementation((id: string) => (id === 'f-2' ? pending.promise : Promise.resolve(storeOf('acc-a', '見本 本店'))))
    fx.params = new URLSearchParams('id=f-2')
    act(() => { view.rerender(<FriendDetailV8 />) })
    expect(document.body.textContent).not.toContain(FRIEND_NAME)
    await flush()
    expect(fx.content.get).not.toHaveBeenCalledWith('f-2', expect.anything())

    await act(async () => { pending.resolve(storeOf('acc-a', '見本 本店')); await Promise.resolve() })
    await flush()
    expect(fx.content.get).toHaveBeenCalledWith('f-2', { includeSubmissions: false })
  })
})

describe('所属店が分からない・選べない時', () => {
  it.each([
    ['見つからない（不存在・閲覧外・所属店なしの 404）', () => fx.store.mockRejectedValue(failure(404, { success: false, error: '友だちが見つかりません', code: 'FRIEND_NOT_FOUND' }))],
    ['所属店が上のバーで選べない店', () => fx.store.mockResolvedValue(storeOf('acc-archived', '閉じた店'))],
  ])('%sは、中身を読まず「見つかりません」と友だち一覧への入口を出す', async (_name, arrange) => {
    arrange()
    render(<FriendDetailV8 />)
    await flush()
    expect(screen.getByRole('heading', { name: 'この友だちは見つかりません' })).toBeTruthy()
    expect(screen.getByText('店を選び直してください。')).toBeTruthy()
    expect(screen.getByRole('link', { name: '友だち一覧へ' }).getAttribute('href')).toBe('/friends')
    expect(screen.queryByRole('button', { name: /に切り替える$/ })).toBeNull()
    expect(contentCalls()).toBe(0)
  })

  it('所属店を確かめられない時は、中身を読まず読み直しを出す', async () => {
    fx.store.mockRejectedValueOnce(failure(500, { success: false, error: 'internal' })).mockResolvedValueOnce(storeOf('acc-a', '見本 本店'))
    render(<FriendDetailV8 />)
    await flush()
    expect(screen.queryByRole('heading', { name: /の友だちです$/ })).toBeNull()
    expect(contentCalls()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await flush()
    expect(fx.store).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('heading', { name: 'この友だちは「見本 本店」の友だちです' })).toBeTruthy()
    expect(contentCalls()).toBe(0)
  })
})

describe('所属店と選んでいる店が同じ時', () => {
  it('今までどおり友だちの中身を読み、案内を出さない', async () => {
    fx.selected = 'acc-a'
    render(<FriendDetailV8 />)
    await flush()
    expect(fx.store).toHaveBeenCalledTimes(1)
    expect(fx.content.get).toHaveBeenCalledWith('f-1', { includeSubmissions: false })
    expect(screen.getByRole('heading', { level: 1, name: FRIEND_NAME })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /の友だちです$|見つかりません/ })).toBeNull()
  })
})
