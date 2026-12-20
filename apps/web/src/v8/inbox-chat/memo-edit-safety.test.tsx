// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatDetail } from '@/lib/api'
import { SaveErrorField, SaveErrorScope } from '@/components/shared/save-form-errors'
import { useInboxActions } from './use-inbox-actions'
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
afterEach(cleanup)
it('メモの保存失敗を欄へ返し、入力内容と未保存状態を保つ', async () => {
  const { verifiedStaffRole } = await import('@/test-utils/verified-staff-role')
  const { api } = await import('@/lib/api')
  verifiedStaffRole('owner')
  const update = vi.spyOn(api.chats, 'update').mockRejectedValue({ status: 422, fields: { notes: 'メモを短くしてください' } })
  function Editor() {
    const actions = useInboxActions({ selectedAccountId: 'A', selectedChatId: 'chat', chatDetail: { id: 'chat', notes: '', revision: 1 } as ChatDetail, setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() })
    return <SaveErrorScope errors={actions.saveErrors}>
      <SaveErrorField names={['notes']}><textarea aria-label="内部メモ" value={actions.memoDraft} onChange={event => actions.setMemoDraft(event.target.value)} /></SaveErrorField>
      <button onClick={() => void actions.handleSaveMemo()}>保存</button>
      <output>{actions.hasUnsavedMemos ? '未保存' : '保存済み'}</output>
    </SaveErrorScope>
  }
  try {
    render(<Editor />)
    const input = screen.getByRole('textbox', { name: '内部メモ' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '残すメモ' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    const reason = await screen.findByText('メモを短くしてください')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toContain(reason.id)
    expect(input.value).toBe('残すメモ')
    expect(screen.getByText('未保存')).toBeTruthy()
    expect(update).toHaveBeenCalledWith('chat', { notes: '残すメモ', revision: 1 })
    fireEvent.change(input, { target: { value: '短いメモ' } })
    expect(screen.queryByText('メモを短くしてください')).toBeNull()
  } finally {
    verifiedStaffRole(null)
    vi.restoreAllMocks()
  }
})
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

it('返信や担当変更だけで版が進んだ場合は、下書きを保って新しい版を使う', () => {
  const { result, rerender } = renderHook(({ revision }) => useInboxActions({ selectedAccountId: 'A', chatDetail: { id: 'chat', notes: '同じメモ', revision } as ChatDetail, selectedChatId: 'chat', setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), { initialProps: { revision: 1 } })
  act(() => result.current.setMemoDraft('編集しているメモ'))
  rerender({ revision: 2 })
  expect(result.current.memoDraft).toBe('編集しているメモ')
  expect(result.current.memoRevision).toBe(2)
  expect(result.current.memoConflictNotes).toBeNull()
})

it('別会話へ移った後の保存失敗も対象名を知らせ、下書きを保持する', async () => {
  const { verifiedStaffRole } = await import('@/test-utils/verified-staff-role')
  const { api } = await import('@/lib/api')
  const toast = await import('@/components/shared/toast')
  verifiedStaffRole('owner')
  const failed = vi.spyOn(toast, 'notifyToast').mockImplementation(() => () => {})
  let reject!: (reason: Error) => void
  const update = vi.spyOn(api.chats, 'update').mockImplementation(() => new Promise((_, fail) => { reject = fail }))
  const { result, rerender } = renderHook(({ chat }) => useInboxActions({ selectedAccountId: 'A', chatDetail: { id: chat, friendName: chat, notes: '', revision: 1 } as ChatDetail, selectedChatId: chat, setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), { initialProps: { chat: '保存元' } })
  act(() => result.current.setMemoDraft('残しておく下書き'))
  act(() => { void result.current.handleSaveMemo() })
  expect(update).toHaveBeenCalledTimes(1)
  rerender({ chat: '別の会話' })
  await act(async () => reject(new Error('通信できませんでした')))
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('「保存元」の社内メモを保存できませんでした'), { tone: 'error' })
  rerender({ chat: '保存元' })
  expect(result.current.memoDraft).toBe('残しておく下書き')
  verifiedStaffRole(null)
  vi.restoreAllMocks()
})

it('確認窓を開いた後に更新が届いた場合は、未確認の新しい版で上書きしない', async () => {
  const { verifiedStaffRole } = await import('@/test-utils/verified-staff-role')
  const { api } = await import('@/lib/api')
  verifiedStaffRole('owner')
  const update = vi.spyOn(api.chats, 'update').mockResolvedValue({ success: true, data: { notes: '下書き', revision: 4 } } as never)
  const { result, rerender } = renderHook(({ notes, revision }) => useInboxActions({ selectedAccountId: 'A', chatDetail: { id: 'chat', notes, revision } as ChatDetail, selectedChatId: 'chat', setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }), { initialProps: { notes: '元のメモ', revision: 1 } })
  act(() => result.current.setMemoDraft('下書き'))
  rerender({ notes: '確認したメモ', revision: 2 })
  const confirmed = { notes: '確認したメモ', revision: 2, draft: '下書き' }
  rerender({ notes: '確認後に更新されたメモ', revision: 3 })
  await act(async () => result.current.handleSaveMemo(confirmed))
  expect(update).not.toHaveBeenCalled()
  expect(result.current.memoError).toContain('もう一度確認してください')
  expect(result.current.memoDraft).toBe('下書き')
  await act(async () => result.current.handleSaveMemo({ notes: '確認後に更新されたメモ', revision: 3, draft: '下書き' }))
  expect(update).toHaveBeenCalledWith('chat', { notes: '下書き', revision: 3 })
  verifiedStaffRole(null)
  vi.restoreAllMocks()
})


it('メモの保存失敗は親の欄エラーへ渡し、書きかけを残す', async () => {
  const { verifiedStaffRole } = await import('@/test-utils/verified-staff-role')
  const { api } = await import('@/lib/api')
  verifiedStaffRole('owner')
  const reason = new Error('保存できませんでした')
  vi.spyOn(api.chats, 'update').mockRejectedValue(reason)
  const capture = vi.fn().mockReturnValue(true)
  const { result } = renderHook(() => useInboxActions({ selectedAccountId: 'A', selectedChatId: 'chat', chatDetail: { id: 'chat', notes: '', revision: 1 } as ChatDetail, saveErrors: { capture }, setChatDetail: vi.fn(), setChats: vi.fn(), loadChatDetail: vi.fn(), loadChats: vi.fn(), setError: vi.fn() }))
  act(() => result.current.setMemoDraft('残しておくメモ'))
  await act(async () => result.current.handleSaveMemo())
  expect(capture).toHaveBeenCalledWith(reason)
  expect(result.current.memoDraft).toBe('残しておくメモ')
  expect(result.current.memoError).toBe('内部メモを保存できませんでした。時間をおいて、もう一度お試しください。')
  verifiedStaffRole(null)
  vi.restoreAllMocks()
})
