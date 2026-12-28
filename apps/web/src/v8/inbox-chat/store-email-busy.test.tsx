// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { accountEmailFixtures } from '@line-crm/shared'
import { api } from '@/lib/api'
import StoreEmailThread from './store-email-thread'
import InstagramConversation from './instagram-conversation'
import type { InstagramThread } from './use-instagram-thread'
import type { InstagramInboxConversation } from '@line-crm/shared'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<object>(), useStaffRole: () => 'owner' }))

const fixture = accountEmailFixtures('A')

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  cleanup()
  forgetSessionSnapshot()
  vi.restoreAllMocks()
})

it('店舗メールの添付は、保存している間は「取り寄せています…」を出し、連打を防ぎ、失敗したら理由を出して元の表示へ戻る', async () => {
  const [message] = fixture.thread.messages
  const file = { ...message!.attachments![0]!, access: 'save' as const }
  vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: { ...fixture.thread, messages: [{ ...message!, attachments: [file] }] } })
  vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const pending = deferred<void>()
  const download = vi.spyOn(api.accountEmail, 'downloadAttachment').mockReturnValueOnce(pending.promise)

  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  const saveBtn = (await screen.findByRole('button', { name: /お問い合わせ.pdf を保存する/ })) as HTMLButtonElement

  fireEvent.click(saveBtn)
  fireEvent.click(saveBtn)

  expect(download).toHaveBeenCalledTimes(1)
  expect(saveBtn.disabled).toBe(true)
  expect(saveBtn.textContent).toContain('取り寄せています…')

  await act(async () => {
    pending.reject(new Error('network'))
  })

  expect(await screen.findByText(/取り寄せられませんでした/)).toBeTruthy()
  expect(saveBtn.textContent).not.toContain('取り寄せています…')
  expect(saveBtn.disabled).toBe(false)
})

it('Instagram会話の読込失敗時「もう一度読み込む」も通信中にスピナーを出し、連打を防ぎ、完了で戻る', async () => {
  const retryPending = deferred<void>()
  const reload = vi.fn(() => retryPending.promise)
  const chat = {
    id: 'ig-1',
    lineAccountId: 'A',
    instagramId: 'ig-acc',
    friendId: 'sender-1',
    friendName: '佐藤 美咲',
    lastMessageContent: 'こんにちは',
    lastMessageAt: '2026-10-04T05:00:00Z',
    isUnread: false,
  } as InstagramInboxConversation
  const thread = {
    detail: null,
    loadFailed: true,
    reload,
    text: '',
    setText: vi.fn(),
    sending: false,
    sendError: '',
    sendOutcomeUnconfirmed: false,
    send: vi.fn(),
    canEdit: true,
    canManage: true,
    readError: '',
    retryRead: vi.fn(),
    canConfirmSent: false,
    canSend: false,
    lockedReason: undefined,
    blockedReason: '',
    deadline: null,
    now: Date.now(),
    pending: null,
    resolveSent: vi.fn(),
    resolving: false,
    resolveError: '',
    clearResolveError: vi.fn(),
  } as unknown as InstagramThread

  render(<InstagramConversation chat={chat} thread={thread} onBack={() => {}} />)
  const retryBtn = screen.getByRole('button', { name: 'もう一度読み込む' }) as HTMLButtonElement

  fireEvent.click(retryBtn)
  fireEvent.click(retryBtn)

  expect(reload).toHaveBeenCalledTimes(1)
  expect(retryBtn.getAttribute('aria-busy')).toBe('true')
  expect(retryBtn.textContent).toContain('読み込んでいます…')

  await act(async () => {
    retryPending.resolve()
  })

  await waitFor(() => expect(retryBtn.getAttribute('aria-busy')).toBeNull())
  expect(retryBtn.textContent).toBe('もう一度読み込む')
})
