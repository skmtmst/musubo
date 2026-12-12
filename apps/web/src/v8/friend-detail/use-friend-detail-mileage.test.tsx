// @vitest-environment happy-dom
/*
 * マイルを使っていない店（機能オフ）と、マイルの取得失敗を分ける。
 * オフはサーバーの 403 FEATURE_DISABLED（featureId=mileage）だけ。ほかの 403・500・通信断は失敗のまま。
 */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { responseApiError } from '@/lib/api/transport/errors'

const net = vi.hoisted(() => ({ mileage: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  const empty = async () => ({ success: true, data: {} })
  return { ...actual, api: { ...actual.api,
    friends: { ...actual.api.friends, get: async (id: string) => ({ success: true, data: { id } }), upcoming: empty, mileage: net.mileage, richMenu: empty },
    friendFields: { ...actual.api.friendFields, forFriend: async () => ({ success: true, data: { items: [], hiddenPersonalCount: 0 } }) },
    folders: { list: async () => ({ success: true, data: [] }) },
  } }
})
import { useFriendDetail } from './use-friend-detail'

const failure = (status: number, body: Record<string, unknown>) => responseApiError(new Response(null, { status }), JSON.stringify(body))
const mileageOff = () => failure(403, { success: false, error: 'この機能は設定でオフになっています', code: 'FEATURE_DISABLED', featureId: 'mileage', reason: 'account_disabled' })
const wallet = (available: number) => ({ success: true, data: {
  summary: { programId: 'p', programName: 'p', available, pending: 0, lifetimeEarned: available, spent: 0 },
  history: [], insights: { accountCount: 1 }, connections: [],
} })
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() }) }
function mount(account = 'account-off') {
  return renderHook(({ id, account }) => useFriendDetail(id, account, 'timeline'), { initialProps: { id: 'A', account } })
}
beforeEach(() => { net.mileage.mockReset() })
afterEach(cleanup)

it('マイルの機能オフ（403 FEATURE_DISABLED・mileage）は失敗ではなく「使っていない」にする', async () => {
  net.mileage.mockRejectedValue(mileageOff())
  const view = mount(); await flush()
  expect(view.result.current.mileageStatus).toBe('disabled')
  expect(view.result.current.mileage).toBeNull()
})

it.each([
  ['権限の403（機械コードなし）', () => failure(403, { success: false, error: 'このLINEアカウントを操作する権限がありません' })],
  ['ほかの機能のオフ', () => failure(403, { success: false, code: 'FEATURE_DISABLED', featureId: 'tags' })],
  ['機能名のないオフ', () => failure(403, { success: false, code: 'FEATURE_DISABLED' })],
  ['依存する機能のオフ', () => failure(403, { success: false, code: 'FEATURE_DEPENDENCY_DISABLED', featureId: 'mileage' })],
  ['サーバーの失敗', () => failure(500, { success: false, code: 'FEATURE_DISABLED', featureId: 'mileage' })],
  ['通信断', () => new Error('通信できませんでした。接続を確かめて、もう一度お試しください。')],
])('%s は「使っていない」にせず、読み直せる失敗のまま', async (_name, make) => {
  net.mileage.mockRejectedValueOnce(make()).mockResolvedValueOnce(wallet(30))
  const view = mount(); await flush()
  expect(view.result.current.mileageStatus).toBe('error')
  await act(async () => { await view.result.current.loadMileage() })
  expect(view.result.current.mileageStatus).toBe('ready')
  expect(view.result.current.mileage?.available).toBe(30)
})

it('成功の形でない応答も失敗として残す', async () => {
  net.mileage.mockResolvedValue({ success: false, error: 'unknown' })
  const view = mount(); await flush()
  expect(view.result.current.mileageStatus).toBe('error')
})

it('店を切り替えた後に遅れて届いた前の店の「オフ」を、今の店へ混ぜない', async () => {
  const late = deferred<unknown>()
  net.mileage.mockImplementation(async (_id: string, options: { accountId?: string }) => {
    if (options.accountId === 'account-off') return late.promise
    return wallet(120)
  })
  const view = mount('account-off'); await flush()
  view.rerender({ id: 'A', account: 'account-on' }); await flush()
  expect(view.result.current.mileageStatus).toBe('ready')
  await act(async () => { late.reject(mileageOff()); await Promise.resolve() })
  await flush()
  expect(view.result.current.mileageStatus).toBe('ready')
  expect(view.result.current.mileage?.available).toBe(120)
})

it('友だちを切り替えた後に遅れて届いた前の人の「オフ」を、今の人へ混ぜない', async () => {
  const late = deferred<unknown>()
  net.mileage.mockImplementation(async (id: string) => (id === 'A' ? late.promise : wallet(8)))
  const view = mount('account-on'); await flush()
  view.rerender({ id: 'B', account: 'account-on' }); await flush()
  await act(async () => { late.reject(mileageOff()); await Promise.resolve() })
  await flush()
  expect(view.result.current.mileageStatus).toBe('ready')
  expect(view.result.current.mileage?.available).toBe(8)
})

it('機能をオンにした後の読み直しでは、使っていない表示から通常の表示へ戻る', async () => {
  let enabled = false
  net.mileage.mockImplementation(async () => { if (!enabled) throw mileageOff(); return wallet(45) })
  const view = mount('account-off'); await flush()
  expect(view.result.current.mileageStatus).toBe('disabled')
  enabled = true
  await act(async () => { await view.result.current.loadMileage() })
  expect(view.result.current.mileageStatus).toBe('ready')
  expect(view.result.current.mileage?.available).toBe(45)
  enabled = false
  view.rerender({ id: 'A', account: 'account-other' }); await flush()
  expect(view.result.current.mileageStatus).toBe('disabled')
  enabled = true
  view.rerender({ id: 'A', account: 'account-off' }); await flush()
  expect(view.result.current.mileageStatus).toBe('ready')
})
