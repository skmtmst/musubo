// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
const apiMock = vi.hoisted(() => ({ list: vi.fn(async () => ({ success: true as boolean, data: [{ id: 'rule-1', priority: 6, lineAccountId: 'account-a' }] })), createDraft: vi.fn(), saveDraft: vi.fn(), conflicts: vi.fn(), publishDraft: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: { autoReplies: apiMock }, describeSaveFailure: () => '保存失敗' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
import QuickCreate from './quick-create'
const created = vi.fn()
beforeEach(() => {
  verifiedStaffRole('owner'); forgetSessionSnapshot()
  document.documentElement.dataset.theme = 'v8'
  vi.clearAllMocks()
  apiMock.createDraft.mockResolvedValue({ success: true, data: { autoReplyId: 'draft-1', versionNumber: 1 } })
  apiMock.saveDraft.mockResolvedValue({ success: true, data: { autoReplyId: 'draft-1', versionNumber: 2 } })
  apiMock.conflicts.mockResolvedValue({ success: true, data: { conflicts: [{ autoReplyId: 'rule-1', name: '既存ルール' }] } })
  apiMock.publishDraft.mockResolvedValue({ success: true })
})
afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot() })
async function typed() {
  render(<QuickCreate accountId="account-1" onClose={vi.fn()} onCreated={created} />)
  fireEvent.change(screen.getByLabelText('追加する言葉'), { target: { value: '営業時間' } })
  fireEvent.keyDown(screen.getByLabelText('追加する言葉'), { key: 'Enter' })
  fireEvent.change(screen.getByLabelText('返す文'), { target: { value: '10時からです' } })
}
async function save() { await act(async () => { fireEvent.click(screen.getByRole('button', { name: '有効にして保存' })) }) }
it('有効にできなかった後に返信を変えたら、最新の下書きを保存してから有効にする', async () => {
  apiMock.publishDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await typed()
  await save()
  expect(created).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('返す文'), { target: { value: '11時からです' } })
  await save()
  expect(apiMock.saveDraft).toHaveBeenCalledWith('draft-1', expect.objectContaining({ responseContent: '11時からです', expectedVersion: 1 }))
  expect(apiMock.publishDraft).toHaveBeenCalledTimes(2)
  expect(created).toHaveBeenCalledTimes(1)
})
it('ほかのルールと重なっていても1回で有効にし、重なる相手を知らせる', async () => {
  apiMock.conflicts.mockResolvedValue({ success: true, data: { conflicts: [{ autoReplyId: 'rule-2', name: '別ルール' }] } })
  await typed()
  await save()
  expect(apiMock.publishDraft).toHaveBeenCalledTimes(1)
  expect(apiMock.publishDraft).toHaveBeenCalledWith('draft-1', { acknowledgedConflictIds: ['rule-2'] }, expect.any(String))
  expect(created).toHaveBeenCalledTimes(1)
})
it('重なりを読めなくても、有効にするのは止めない', async () => {
  apiMock.conflicts.mockRejectedValueOnce(new Error('確認できません'))
  await typed()
  await save()
  expect(apiMock.publishDraft).toHaveBeenCalledTimes(1)
  expect(created).toHaveBeenCalledTimes(1)
})

it('書きかけでアカウントを切り替えると確認まで止まる', async () => {
  await typed()
  const change = vi.fn()
  const { requestUnsavedAction } = await import('@/lib/unsaved-action')
  act(() => requestUnsavedAction(change))
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect(change).not.toHaveBeenCalled()
})
it('アカウントを切り替えても作成中の対象は元のアカウントを示す', () => {
  const view = render(<QuickCreate accountId="account-1" onClose={vi.fn()} onCreated={created} />)
  view.rerender(<QuickCreate accountId="account-2" onClose={vi.fn()} onCreated={created} />)
  const dialog = screen.getByRole('dialog')
  expect(dialog.querySelector('[title="account-1"]')).toBeTruthy()
  expect(dialog.querySelector('[title="account-2"]')).toBeNull()
})
it('日本語の変換を確定する Enter では言葉を札にしない（変換が終わった Enter で札にする）', () => {
  render(<QuickCreate accountId="account-1" onClose={vi.fn()} onCreated={created} />)
  const input = screen.getByLabelText('追加する言葉') as HTMLInputElement
  fireEvent.change(input, { target: { value: 'えいぎょう' } })
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(screen.queryByRole('button', { name: '「えいぎょう」を外す' })).toBeNull()
  expect(input.value).toBe('えいぎょう')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByRole('button', { name: '「えいぎょう」を外す' })).toBeTruthy()
})

it('保存ボタンを続けて押しても下書き作成は1回で、失敗後は入力を残してやり直せる', async () => {
  let reject!: (reason: Error) => void
  apiMock.createDraft.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  render(<QuickCreate accountId="account-1" onClose={vi.fn()} onCreated={created} />)
  fireEvent.change(screen.getByLabelText('追加する言葉'), { target: { value: '営業時間' } })
  fireEvent.keyDown(screen.getByLabelText('追加する言葉'), { key: 'Enter' })
  fireEvent.change(screen.getByLabelText('返す文'), { target: { value: '10時からです' } })
  const button = screen.getByRole('button', { name: '有効にして保存' }) as HTMLButtonElement
  await act(async () => { button.click(); button.click() })
  expect(apiMock.createDraft).toHaveBeenCalledTimes(1)
  expect(apiMock.publishDraft).not.toHaveBeenCalled()
  expect(button.disabled).toBe(true)
  await act(async () => { reject(new TypeError('Failed to fetch')) })
  expect((screen.getByLabelText('返す文') as HTMLTextAreaElement).value).toBe('10時からです')
  expect(button.disabled).toBe(false)
  await save()
  expect(apiMock.createDraft).toHaveBeenCalledTimes(2)
  expect(apiMock.publishDraft).toHaveBeenCalledTimes(1)
})

it('必須の言葉と返す文が不足しても押せ、押すと保存できませんと赤枠を出して保存を止める', async () => {
  render(<QuickCreate accountId="account-1" onClose={vi.fn()} onCreated={created} />)
  const button = screen.getByRole('button', { name: '有効にして保存' }) as HTMLButtonElement
  expect(button.disabled).toBe(false)
  await save()
  expect(screen.getByText('保存できません。反応する言葉・返す文を入れてください。')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('追加する言葉'), { target: { value: '営業時間' } })
  fireEvent.keyDown(screen.getByLabelText('追加する言葉'), { key: 'Enter' })
  expect(button.disabled).toBe(false)
  expect(screen.getByText('保存できません。返す文を入れてください。')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('返す文'), { target: { value: '10時からです' } })
  expect(screen.queryByText(/保存できません。/)).toBeNull()
  expect(apiMock.createDraft).not.toHaveBeenCalled()
})

it('新しいルールはお店の並びのいちばん下の順番で作り、並びを読めない間は作らない', async () => {
  apiMock.list.mockResolvedValueOnce({ success: false, data: [] })
  await typed()
  await save()
  expect(apiMock.createDraft).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeTruthy()
  await save()
  expect(apiMock.list).toHaveBeenLastCalledWith({ accountId: 'account-1' })
  expect(apiMock.createDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ priority: 7 }), expect.any(String))
})
