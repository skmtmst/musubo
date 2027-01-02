// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity, readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'

const net = vi.hoisted(() => ({ list: vi.fn(async () => ({ success: true as boolean, data: [{ id: 'rule-1', priority: 6, lineAccountId: 'account-a' }] })), createDraft: vi.fn(), saveDraft: vi.fn(), conflicts: vi.fn(), publishDraft: vi.fn() }))
const auth = vi.hoisted(() => ({ me: vi.fn(() => new Promise(() => {})) }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, autoReplies: { ...actual.api.autoReplies, ...net }, staff: { ...actual.api.staff, me: auth.me } } }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }))
import QuickCreate from './quick-create'

const BOTH = '保存できません。反応する言葉・返す文を入れてください。'
const WORD = '保存できません。反応する言葉を入れてください。'
const REPLY = '保存できません。返す文を入れてください。'
const WORD_FIELD = '反応する言葉を1つ以上入れてください。'
const REPLY_FIELD = '返す文を入れてください。'
const made = { success: true, data: { autoReplyId: 'fixture-draft', versionNumber: 1 } }
const callbacks = { onClose: vi.fn(), onCreated: vi.fn() }
const word = () => screen.getByLabelText('追加する言葉') as HTMLInputElement
const reply = () => screen.getByLabelText('返す文') as HTMLTextAreaElement
const save = () => screen.getByRole('button', { name: '有効にして保存' }) as HTMLButtonElement
const missingLine = () => document.querySelector('[data-missing-input]')
const changeReply = (value: string) => fireEvent.change(reply(), { target: { value } })
function addWord(value = '営業時間') {
  fireEvent.change(word(), { target: { value } })
  fireEvent.keyDown(word(), { key: 'Enter' })
}
function pressableWithoutBanner() {
  expect(save().disabled).toBe(false)
  expect(save().dataset.variant).toBe('primary')
  expect(save().hasAttribute('data-permission-locked')).toBe(false)
  expect(missingLine()).toBeNull()
}
function noRequests() { for (const request of Object.values(net)) expect(request).not.toHaveBeenCalled() }
beforeEach(() => {
  verifiedStaffRole('owner'); forgetSessionSnapshot(); vi.clearAllMocks()
  document.documentElement.dataset.theme = 'v8'
  Element.prototype.scrollIntoView = vi.fn()
  net.createDraft.mockReset().mockResolvedValue(made)
  net.saveDraft.mockReset().mockResolvedValue({ success: true, data: { autoReplyId: 'fixture-draft', versionNumber: 2 } })
  net.conflicts.mockReset().mockResolvedValue({ success: true, data: { conflicts: [] } })
  net.publishDraft.mockReset().mockResolvedValue({ success: true })
})
afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot(); delete document.documentElement.dataset.theme })

it.each(['empty', 'spaces', 'only-word', 'only-reply', 'pending-spaces'])('%sの不足でも押せ、押すと保存できません＋赤枠＋最初の欄へ移り通信しない', async state => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  if (state === 'spaces') { addWord('　 '); changeReply('　 ') }
  if (state === 'only-word') addWord()
  if (state === 'only-reply' || state === 'pending-spaces') changeReply('10時からです')
  if (state === 'pending-spaces') fireEvent.change(word(), { target: { value: '　 ' } })
  pressableWithoutBanner()
  await act(async () => { fireEvent.click(save()) })
  const expectedReason = state === 'only-word' ? REPLY : state === 'only-reply' || state === 'pending-spaces' ? WORD : BOTH
  expect(missingLine()?.textContent).toBe(expectedReason)
  if (state === 'only-word') {
    expect(word().getAttribute('aria-invalid')).toBeNull()
    expect(reply().getAttribute('aria-invalid')).toBe('true')
    await act(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) })
    expect(document.activeElement).toBe(reply())
  } else {
    expect(word().getAttribute('aria-invalid')).toBe('true')
    expect(word().parentElement?.closest('[data-input-field]')?.getAttribute('data-invalid')).toBe('true')
    if (state !== 'only-reply' && state !== 'pending-spaces') expect(reply().getAttribute('aria-invalid')).toBe('true')
    await act(async () => { await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) })
    expect(document.activeElement).toBe(word())
  }
  noRequests()
  expect(callbacks.onClose).not.toHaveBeenCalled(); expect(callbacks.onCreated).not.toHaveBeenCalled()
})

it('押したあとに入力すると赤枠と保存できませんが消え、保存できる', async () => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  await act(async () => { fireEvent.click(save()) })
  expect(missingLine()?.textContent).toBe(BOTH)
  expect(word().getAttribute('aria-invalid')).toBe('true')
  expect(reply().getAttribute('aria-invalid')).toBe('true')

  addWord()
  expect(word().getAttribute('aria-invalid')).toBeNull()
  expect(screen.queryByText(WORD_FIELD)).toBeNull()
  expect(missingLine()?.textContent).toBe(REPLY)

  changeReply('10時からです')
  expect(reply().getAttribute('aria-invalid')).toBeNull()
  expect(screen.queryByText(REPLY_FIELD)).toBeNull()
  expect(missingLine()).toBeNull()

  await act(async () => { fireEvent.click(save()) })
  expect(net.createDraft).toHaveBeenCalledTimes(1)
  expect(net.publishDraft).toHaveBeenCalledTimes(1)
})

it('返信を先に入れた後の入力中の言葉を空扱いせず、IME確定・blur・既存保存の順を保つ', async () => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  changeReply('10時からです')
  await act(async () => { fireEvent.click(save()) })
  expect(missingLine()?.textContent).toBe(WORD)
  fireEvent.change(word(), { target: { value: ' 営業時間 ' } })
  expect(word().getAttribute('aria-invalid')).toBeNull()
  expect(missingLine()).toBeNull()
  fireEvent.keyDown(word(), { key: 'Enter', keyCode: 229 })
  expect(screen.queryByRole('button', { name: '「営業時間」を外す' })).toBeNull(); noRequests()
  fireEvent.blur(word())
  expect(word().value).toBe(''); expect(screen.getByRole('button', { name: '「営業時間」を外す' })).toBeTruthy()
  await act(async () => { fireEvent.click(save()) })
  expect(net.createDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword: '営業時間', keywords: [{ keyword: '営業時間', matchType: 'contains' }], responseContent: '10時からです', lineAccountId: 'fixture-account' }), expect.any(String))
  expect(net.conflicts).toHaveBeenCalledExactlyOnceWith('fixture-draft')
  expect(net.publishDraft).toHaveBeenCalledExactlyOnceWith('fixture-draft', { acknowledgedConflictIds: [] }, expect.any(String))
  expect(net.saveDraft).not.toHaveBeenCalled()
  expect(callbacks.onCreated).toHaveBeenCalledTimes(1); expect(callbacks.onClose).toHaveBeenCalledTimes(1)
})

it('入力中の言葉をEnterで札にしても、blurで重複させず有効のままにする', () => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  changeReply('10時からです'); addWord(); fireEvent.blur(word())
  expect(screen.getAllByRole('button', { name: '「営業時間」を外す' })).toHaveLength(1)
  expect(word().value).toBe(''); pressableWithoutBanner(); noRequests()
})

it('保存中は既存のbusyを保ち、入力不足の説明を重ねない', async () => {
  let resolve!: (value: typeof made) => void
  net.createDraft.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  render(<QuickCreate accountId="fixture-account" {...callbacks} />); addWord(); changeReply('10時からです')
  const button = save()
  await act(async () => { fireEvent.click(button) })
  expect(button.disabled).toBe(true)
  expect(missingLine()).toBeNull()
  expect(net.createDraft).toHaveBeenCalledTimes(1); expect(net.publishDraft).not.toHaveBeenCalled()
  await act(async () => { resolve(made) })
  expect(net.publishDraft).toHaveBeenCalledTimes(1)
})

it.each(['unknown', 'viewer', 'read-proxy'])('%sの既存理由を優先し、入力不足の理由を重ねない', async kind => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  await act(async () => { fireEvent.click(save()) })
  expect(missingLine()?.textContent).toBe(BOTH)
  act(() => {
    if (kind === 'unknown') forgetStaffIdentity()
    else if (kind === 'viewer') rememberStaffIdentity({ ...readStaffIdentity()!, role: 'viewer', permissionKeys: [] })
    else rememberSessionSnapshot({ impersonation: { id: 'fixture-proxy', tenantId: 'fixture-tenant', mode: 'read', piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
  })
  expect(missingLine()).toBeNull()
  if (kind === 'unknown') expect(save().disabled).toBe(true)
  else { expect(save().getAttribute('aria-disabled')).toBe('true'); expect(save().hasAttribute('data-permission-locked')).toBe(true) }
  await act(async () => { fireEvent.click(save()) }); noRequests()
})

it('アカウント切替後とアカウント未選択は既存の操作停止を保ち、保存できませんを重ねない', async () => {
  const { rerender } = render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  await act(async () => { fireEvent.click(save()) })
  expect(missingLine()?.textContent).toBe(BOTH)
  rerender(<QuickCreate accountId="another-fixture-account" {...callbacks} />)
  expect(save().disabled).toBe(true)
  expect(missingLine()).toBeNull()
  expect(screen.getByText('アカウントが切り替わりました。いったん閉じて作り直してください。')).toBeTruthy()
  await act(async () => { fireEvent.click(save()) }); noRequests()

  cleanup()
  verifiedStaffRole('owner')
  render(<QuickCreate accountId={null} {...callbacks} />)
  expect(save().disabled).toBe(true)
  expect(screen.getByText('上のバーでLINE公式アカウントを選んでください')).toBeTruthy()
  expect(missingLine()).toBeNull()
})

it('入力不足の1行は操作ボタンの並びの外にあり、ボタンは同じ組に置く', async () => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  await act(async () => { fireEvent.click(save()) })
  expect(save().parentElement!.contains(screen.getByText(BOTH))).toBe(false)
  expect(save().parentElement).toBe(screen.getByRole('button', { name: 'キャンセル' }).parentElement)
  changeReply('10時からです'); addWord()
  expect(screen.queryByText(BOTH)).toBeNull()
})

it('返す文の欄を離れたときは欄のエラーだけ出し、保存を押すまでは保存できませんを出さない', () => {
  render(<QuickCreate accountId="fixture-account" {...callbacks} />)
  addWord()
  fireEvent.blur(reply())
  expect(screen.getByRole('alert').textContent).toBe(REPLY_FIELD)
  expect(missingLine()).toBeNull()
})
