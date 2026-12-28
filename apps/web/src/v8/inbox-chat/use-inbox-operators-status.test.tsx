// @vitest-environment happy-dom
/*
 * 受信箱の担当者の一覧は、読み込みの状態（読み込み中・使える・失敗）を返し、
 * 失敗の後に読み直すと一覧を取り直す。アカウントを切り替えたら前の一覧を残さない。
 */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, fetchApi } from '@/lib/api'
import { useInboxStats } from './use-inbox-stats'

vi.mock('@/lib/api', () => ({
  api: { chats: { quickCounts: vi.fn() }, chatStats: { get: vi.fn() } },
  fetchApi: vi.fn(),
}))
const options = { selectedAccountId: 'account-a', statusFilter: 'all' as const, debouncedNameQuery: '', assigneeFilter: 'all', unreadOnly: false, channel: 'line' as const }
const operatorCalls = () => vi.mocked(fetchApi).mock.calls.filter(([path]) => String(path).startsWith('/api/operators'))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.mocked(api.chats.quickCounts).mockResolvedValue({ success: true, data: { all: 0, reply: 0, overdue: 0 } })
  vi.mocked(api.chatStats.get).mockResolvedValue({ success: true, data: { assigneeUnread: [] } } as Awaited<ReturnType<typeof api.chatStats.get>>)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.mocked(fetchApi).mockReset() })

it('担当者の一覧を読めない時は失敗を返し、読み直すと取り直して使える状態になる', async () => {
  vi.mocked(fetchApi).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ success: true, data: [{ id: 'op-k', name: 'Kenta' }] })
  const view = renderHook(() => useInboxStats(options))
  expect(view.result.current.operatorsStatus).toBe('loading')
  await act(async () => {})
  expect(view.result.current.operatorsStatus).toBe('error')
  await act(async () => { view.result.current.retryOperators() })
  await act(async () => {})
  expect(operatorCalls()).toHaveLength(2)
  expect(view.result.current.operatorsStatus).toBe('ready')
  expect(view.result.current.operators).toEqual([{ id: 'op-k', name: 'Kenta' }])
})

it('成功の形で返らない時も失敗を返す', async () => {
  vi.mocked(fetchApi).mockResolvedValue({ success: false, error: 'forbidden' })
  const view = renderHook(() => useInboxStats(options))
  await act(async () => {})
  expect(view.result.current.operatorsStatus).toBe('error')
})

it('アカウントを切り替えたら、前の一覧を残さず読み込み中に戻る', async () => {
  vi.mocked(fetchApi).mockResolvedValueOnce({ success: true, data: [{ id: 'op-k', name: 'Kenta' }] }).mockReturnValue(new Promise(() => {}))
  const view = renderHook(({ account }) => useInboxStats({ ...options, selectedAccountId: account }), { initialProps: { account: 'account-a' } })
  await act(async () => {})
  expect(view.result.current.operatorsStatus).toBe('ready')
  view.rerender({ account: 'account-b' })
  expect(view.result.current.operatorsStatus).toBe('loading')
  expect(view.result.current.operators).toEqual([])
})
