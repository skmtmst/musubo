// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatDetail } from '@/lib/api'
import { useInboxActions } from './use-inbox-actions'
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
afterEach(cleanup)
it('メモ編集中の定期取得では下書きと編集開始時の版を保ち、保存時の競合を検出できる', () => {
  const { result } = renderHook(() => {
    const [detail, setDetail] = useState({ id: 'chat', notes: '元のメモ', revision: 1 } as ChatDetail)
    return { ...useInboxActions({ chatDetail: detail, selectedChatId: 'chat', setChatDetail: setDetail as never, setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), setDetail }
  })
  act(() => { result.current.setShowMemoEditor(true); result.current.setMemoDraft('まだ保存していないメモ') })
  act(() => result.current.setDetail({ id: 'chat', notes: '別の担当者が保存したメモ', revision: 2 } as ChatDetail))
  expect(result.current.memoDraft).toBe('まだ保存していないメモ')
  expect((result.current as typeof result.current & { memoRevision?: number }).memoRevision).toBe(1)
  expect(result.current.showMemoEditor).toBe(true)
  act(() => result.current.closeMemoEditor())
  expect(result.current.memoDraft).toBe('別の担当者が保存したメモ')
  expect((result.current as typeof result.current & { memoRevision?: number }).memoRevision).toBe(2)
})
it('メモは店と会話をまたいで混ざらず、別会話から戻っても未保存分を保持する', () => {
  const { result, rerender } = renderHook(({ account, chat }) => useInboxActions({ selectedAccountId: account, chatDetail: { id: chat, notes: '', revision: 1 } as ChatDetail, selectedChatId: chat, setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), { initialProps: { account: 'A', chat: 'one' } })
  act(() => result.current.setMemoDraft('店Aの会話oneのメモ'))
  rerender({ account: 'A', chat: 'two' })
  expect(result.current.memoDraft).toBe('')
  expect(result.current.hasUnsavedMemos).toBe(true)
  rerender({ account: 'B', chat: 'one' })
  expect(result.current.memoDraft).toBe('')
  rerender({ account: 'A', chat: 'one' })
  expect(result.current.memoDraft).toBe('店Aの会話oneのメモ')
})

it('保存中に別会話へ移っても、元の会話の保存成功を確定できる', () => {
  const { result, rerender } = renderHook(({ chat, notes, revision }) => useInboxActions({ selectedAccountId: 'A', chatDetail: { id: chat, notes, revision } as ChatDetail, selectedChatId: chat, setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), { initialProps: { chat: 'one', notes: '', revision: 1 } })
  act(() => result.current.setMemoDraft('保存したメモ'))
  rerender({ chat: 'two', notes: '', revision: 1 })
  act(() => result.current.acceptMemoSaved('A', 'one', '保存したメモ', 2))
  expect(result.current.hasUnsavedMemos).toBe(false)
  rerender({ chat: 'one', notes: '保存したメモ', revision: 2 })
  expect(result.current.memoDraft).toBe('保存したメモ')
  expect(result.current.memoRevision).toBe(2)
})
it('他者が同じ文を保存した時は未保存警告を解消し、別会話へ移っても復活させない', () => {
  const { result, rerender } = renderHook(({ chat, notes }) => useInboxActions({ selectedAccountId: 'A', chatDetail: { id: chat, notes, revision: 2 } as ChatDetail, selectedChatId: chat, setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), { initialProps: { chat: 'one', notes: '' } })
  act(() => result.current.setMemoDraft('同じメモ'))
  rerender({ chat: 'one', notes: '同じメモ' })
  expect(result.current.hasUnsavedMemos).toBe(false)
  rerender({ chat: 'two', notes: '' })
  expect(result.current.hasUnsavedMemos).toBe(false)
})
