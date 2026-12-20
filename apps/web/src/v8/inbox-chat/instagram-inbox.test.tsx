// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { api } from '@/lib/api'
import type { InstagramInboxConversation } from '@line-crm/shared'
import { useInstagramInbox } from './use-instagram-inbox'
const row = (account: string, id = 'customer'): InstagramInboxConversation => ({ id, channel: 'instagram', lineAccountId: account, instagramId: 'business', instagramUsername: null, friendId: id, friendName: '見本', lastMessageContent: 'こんにちは', lastMessageAt: '2026-12-12T01:00:00.000Z', lastMessageDirection: 'incoming', isUnread: true })
afterEach(() => { cleanup(); vi.restoreAllMocks() })
it('別店の行を拒否し、店変更後に遅れて届いた一覧を表示しない', async () => {
  let complete!: (v: unknown) => void
  vi.spyOn(api.instagram, 'inbox').mockImplementationOnce(() => new Promise(resolve => { complete = resolve as typeof complete }))
    .mockResolvedValue({ success: true, data: { conversations: [row('B'), row('A', 'foreign')], total: 1, nextCursor: null } })
  const hook = renderHook(({ account }) => useInstagramInbox(account), { initialProps: { account: 'A' } })
  await waitFor(() => expect(complete).toBeTypeOf('function'))
  hook.rerender({ account: 'B' })
  expect(hook.result.current.rows).toEqual([])
  await waitFor(() => expect(hook.result.current.rows).toEqual([row('B')]))
  await act(async () => complete({ success: true, data: { conversations: [row('A')], total: 1, nextCursor: null } }))
  expect(hook.result.current.rows[0].lineAccountId).toBe('B')
})
it('追加ページを重ねても既存の行を失わず、同じ会話を増やさない', async () => {
  const first = row('A', 'first'), second = row('A', 'second')
  const list = vi.spyOn(api.instagram, 'inbox').mockResolvedValueOnce({ success: true, data: { conversations: [first], total: 2, nextCursor: 'cursor' } })
    .mockResolvedValue({ success: true, data: { conversations: [first, second], total: 2, nextCursor: null } })
  const hook = renderHook(() => useInstagramInbox('A'))
  await waitFor(() => expect(hook.result.current.hasMore).toBe(true))
  await act(async () => { await hook.result.current.more() })
  expect(hook.result.current.rows).toEqual([first, second])
  expect(list).toHaveBeenLastCalledWith('A', 'cursor')
  expect(hook.result.current.hasMore).toBe(false)
})
it('読取失敗を0件にせず、再読込で回復する', async () => {
  vi.spyOn(api.instagram, 'inbox').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ success: true, data: { conversations: [], total: 0, nextCursor: null } })
  const hook = renderHook(() => useInstagramInbox('A'))
  await waitFor(() => expect(hook.result.current.error).toContain('件数は分かりません'))
  expect(hook.result.current.total).toBeNull()
  await act(async () => { await hook.result.current.reload() })
  expect(hook.result.current.error).toBe('')
  expect(hook.result.current.total).toBe(0)
})

it('2ページ目の会話を開いた後の既読更新でも会話と続きの位置を保持する', async () => {
  const first = row('A', 'first'), second = row('A', 'second')
  vi.spyOn(api.instagram, 'inbox').mockResolvedValueOnce({ success: true, data: { conversations: [first], total: 2, nextCursor: 'page2' } })
    .mockResolvedValueOnce({ success: true, data: { conversations: [second], total: 2, nextCursor: null } })
    .mockResolvedValue({ success: true, data: { conversations: [first], total: 2, nextCursor: 'page2' } })
  const hook = renderHook(() => useInstagramInbox('A'))
  await waitFor(() => expect(hook.result.current.hasMore).toBe(true))
  await act(async () => { await hook.result.current.more() })
  await act(async () => { await hook.result.current.reload() })
  expect(hook.result.current.rows.map(row => row.friendId)).toEqual(['first', 'second'])
  expect(hook.result.current.hasMore).toBe(false)
})
