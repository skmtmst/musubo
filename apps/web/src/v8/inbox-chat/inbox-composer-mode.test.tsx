// @vitest-environment happy-dom
import { useState, type ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import InboxReplyComposer from './inbox-reply-composer'
vi.mock('@/components/chats/template-picker', () => ({ default: () => null }))
vi.mock('@/components/shared/sender-select', () => ({ default: () => <div>送り手：店の名前</div> }))
vi.mock('./schedule-dialog', () => ({ default: () => null }))
type Props = ComponentProps<typeof InboxReplyComposer>
const policy = vi.hoisted(() => ({ proxy: false }))
vi.mock('@/lib/ops-status-access', () => ({ useOpsStatusVisible: () => policy.proxy }))
const send = vi.fn(), saveMemo = vi.fn(), pickAttachment = vi.fn()
function Harness({ role = 'owner' }: { role?: string | null }) {
  const [memo, setMemo] = useState(false)
  const [text, setText] = useState('お客さまへの下書き')
  const [note, setNote] = useState('引き継ぎ用の下書き')
  const props = {
    staffRole: role, handlePickAttachment: pickAttachment, selectedChatId: 'chat', selectedAccountId: 'account', chatDetail: { id: 'chat', notes: '' },
    messageContent: text, messageLength: text.length, memoDraft: note, showMemoEditor: memo,
    setShowMemoEditor: setMemo, setMessageContent: setText, setMemoDraft: setNote,
    closeMemoEditor: () => setMemo(false), handleSaveMemo: saveMemo, handleSendMessage: send,
    handleKeyDown: send, scheduledSends: [], pendingImage: null, pendingAttachment: null, quotedMessage: null,
    tokenNames: {}, textareaRef: { current: null }, imageInputRef: { current: null }, memoPopoverRef: { current: null }, isComposingRef: { current: false },
    showTemplatePicker: false, setShowTemplatePicker: vi.fn(),
  } as unknown as Props
  return <InboxReplyComposer {...props} />
}
afterEach(() => { cleanup(); policy.proxy = false; vi.clearAllMocks() })
it('返信と社内メモは排他的に切り替わり、メモで送信ボタンも返信本文も出さない', () => {
  render(<Harness />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  expect(screen.queryByRole('textbox', { name: 'メッセージを入力' })).toBeNull()
  expect(screen.queryByRole('button', { name: '送信する' })).toBeNull()
  expect(screen.getByText('お客さまには届きません')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'メモを残す' })).toBeTruthy()
  expect(document.querySelector('[data-composer-mode="memo"]')).toBeTruthy()
})
it.each([false, true])('メモのEnter（Shift=%s）ではお客さまへの送信を呼ばない', shiftKey => {
  render(<Harness />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  fireEvent.keyDown(screen.getByRole('textbox', { name: '社内メモの本文' }), { key: 'Enter', shiftKey })
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'メモを残す' }))
  expect(saveMemo).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})
it('切り替えで返信と社内メモの下書きを混ぜず、どちらも保持する', () => {
  render(<Harness />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  fireEvent.change(screen.getByRole('textbox', { name: '社内メモの本文' }), { target: { value: '社内だけに残す文' } })
  fireEvent.click(screen.getByRole('tab', { name: 'お客さまへ返信', exact: true }))
  expect(screen.getByRole('textbox', { name: 'メッセージを入力' }).textContent).toContain('お客さまへの下書き')
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  expect((screen.getByRole('textbox', { name: '社内メモの本文' }) as HTMLTextAreaElement).value).toBe('社内だけに残す文')
})

it('メモへファイルを落としても返信用の添付を準備しない', () => {
  render(<Harness />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  fireEvent.drop(document.querySelector('[data-inbox-v4="composer"]')!, { dataTransfer: { types: ['Files'], files: [new File(['x'], 'memo.txt')] } })
  expect(pickAttachment).not.toHaveBeenCalled()
})
it.each(['viewer', null])('保存権限が無い%sにはメモ保存操作を押せない形にし、本文も閲覧だけにする', role => {
  render(<Harness role={role} />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  const save = screen.getByRole('button', { name: 'メモを残す' }) as HTMLButtonElement
  expect(role === null ? save.disabled : save.getAttribute('aria-disabled') === 'true').toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'メモを残す' }))
  expect(saveMemo).not.toHaveBeenCalled()
  expect((screen.getByRole('textbox', { name: '社内メモの本文' }) as HTMLTextAreaElement).readOnly).toBe(true)
})

it('代理ログイン中はメモを閲覧だけにして保存を拒否する', () => {
  policy.proxy = true
  render(<Harness />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  expect(screen.getByRole('button', { name: 'メモを残す' }).getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'メモを残す' }))
  expect(saveMemo).not.toHaveBeenCalled()
  expect((screen.getByRole('textbox', { name: '社内メモの本文' }) as HTMLTextAreaElement).readOnly).toBe(true)
})

it('未保存メモをキャンセルすると破棄確認が出て、編集を続けられる', () => {
  render(<Harness />)
  fireEvent.click(screen.getByRole('tab', { name: '社内メモ', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル', exact: true }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect((screen.getByRole('textbox', { name: '社内メモの本文' }) as HTMLTextAreaElement).value).toBe('引き継ぎ用の下書き')
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: '保存せずに閉じる' }))
  expect(screen.getByRole('textbox', { name: 'メッセージを入力' })).toBeTruthy()
})
