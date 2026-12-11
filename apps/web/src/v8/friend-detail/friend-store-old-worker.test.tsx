// @vitest-environment happy-dom
/*
 * 画面を先に配り、Worker がまだ所属店の口（GET /api/friends/:id/store）を持たない間の友だち詳細。
 * 口が無い時の 404（機械コードが FRIEND_NOT_FOUND でない・無い）で店を選んでいるなら、今までどおり本体を開く。
 * 口がある時の本物の 404（FRIEND_NOT_FOUND）は、見つからない案内のまま本体を開かない。
 */
import React, { act } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { responseApiError } from '@/lib/api/transport/errors'

const fx = vi.hoisted(() => ({
  selected: 'acc-a' as string | null,
  store: vi.fn(),
  get: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('id=f-1'),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/friends/detail',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'prefetch' && key !== 'replace')) }, children),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.selected,
    selectedAccount: fx.selected ? { id: fx.selected, name: '見本 本店' } : null,
    accounts: [{ id: 'acc-a', name: '見本 本店' }],
    loading: false,
    setSelectedAccountId: vi.fn(),
  }),
  useOptionalAccount: () => null,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const empty = async () => ({ success: true, data: {} })
  return {
    ...actual,
    fetchApi: async () => ({ success: true, data: { items: [], nextCursor: null } }),
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { role: 'owner', permissionKeys: [] } }) },
      featureSettings: { ...actual.api.featureSettings, visibility: async () => ({ success: true as const, data: { features: {} } }) },
      friends: {
        ...actual.api.friends,
        store: fx.store,
        get: fx.get,
        upcoming: async () => ({ success: true, data: { nextBooking: null, nextBookingError: false, nextAutoDelivery: null, nextAutoDeliveryError: false } }),
        mileage: async () => ({ success: true, data: { summary: { programId: 'p', programName: 'p', available: 0, pending: 0, lifetimeEarned: 0, spent: 0 }, history: [], insights: { accountCount: 1 }, connections: [] } }),
        richMenu: async () => ({ success: true, data: { name: null, isDefault: true } }),
        formSubmissions: empty,
      },
      friendFields: { ...actual.api.friendFields, forFriend: async () => ({ success: true, data: { items: [], hiddenPersonalCount: 0 } }) },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    },
  }
})

import FriendDetailV8 from './detail'

const FRIEND_NAME = '見本 友だち'
const notFound = (body: Record<string, unknown>) => responseApiError(new Response(null, { status: 404 }), JSON.stringify(body))
/** 口が無い Worker の 404（共通の形に整えた後・整える前）。 */
const ROUTE_MISSING = {
  normalized: { success: false, error: { code: 'NOT_FOUND', message: '対象が見つかりません。一覧から開き直してください。', requestId: 'req-1', fieldErrors: [] } },
  raw: { success: false, error: 'Not found' },
}
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }

beforeEach(() => {
  fx.selected = 'acc-a'
  fx.store.mockReset()
  fx.get.mockReset().mockImplementation(async (id: string) => ({
    success: true,
    data: { id, lineAccountId: 'acc-a', displayName: FRIEND_NAME, pictureUrl: null, createdAt: '2026-10-01T00:00:00.000Z', support: null, tags: [], memo: '', isFollowing: true, formSubmissions: [] },
  }))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('所属店の口がまだ無い Worker の時', () => {
  it.each(Object.entries(ROUTE_MISSING))('口が無い 404（%s）で店を選んでいるなら、今までどおり友だち詳細を開く', async (_shape, body) => {
    fx.store.mockRejectedValue(notFound(body))
    render(<FriendDetailV8 />)
    await flush()
    expect(fx.get).toHaveBeenCalledWith('f-1', { includeSubmissions: false })
    expect(screen.getByRole('heading', { level: 1, name: FRIEND_NAME })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'この友だちは見つかりません' })).toBeNull()
  })

  it('店を選んでいない時は、口が無い 404 でも友だちの中身を読まない', async () => {
    fx.selected = null
    fx.store.mockRejectedValue(notFound(ROUTE_MISSING.normalized))
    render(<FriendDetailV8 />)
    await flush()
    expect(fx.get).not.toHaveBeenCalled()
  })
})

describe('所属店の口がある Worker の本物の 404', () => {
  it.each([
    ['共通の形', { success: false, error: { code: 'FRIEND_NOT_FOUND', message: '友だちが見つかりません', requestId: 'req-2', fieldErrors: [] } }],
    ['機械コードだけ', { success: false, error: '友だちが見つかりません', code: 'FRIEND_NOT_FOUND' }],
  ])('FRIEND_NOT_FOUND（%s）は本体を開かず「見つかりません」のまま', async (_shape, body) => {
    fx.store.mockRejectedValue(notFound(body))
    render(<FriendDetailV8 />)
    await flush()
    expect(screen.getByRole('heading', { name: 'この友だちは見つかりません' })).toBeTruthy()
    expect(fx.get).not.toHaveBeenCalled()
  })
})
