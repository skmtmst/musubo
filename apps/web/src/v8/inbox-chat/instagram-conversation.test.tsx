// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api, ApiError } from '@/lib/api'
import type { InstagramInboxConversation } from '@line-crm/shared'
import { rememberSessionSnapshot, forgetSessionSnapshot } from '@/lib/session-snapshot'
import * as readCache from '@/lib/api/transport/read-cache'
import { INBOX_READ_REFRESH_EVENT, UNANSWERED_REFRESH_EVENT } from '@/lib/events'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import type { StaffMember } from '@line-crm/shared'
import InstagramConversation from './instagram-conversation'
import { INSTAGRAM_REPLY_WINDOW_MS, instagramBlockedReason, instagramReplyDeadline, useInstagramThread } from './use-instagram-thread'

const nav = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: nav.push, replace: vi.fn() }), usePathname: () => '/chats', useSearchParams: () => new URLSearchParams() }))

const chat = { id: 'ig:1', friendId: 'customer', friendName: 'Instagramユーザー', lineAccountId: 'a1', instagramId: 'ig-1', channel: 'instagram', lastMessageAt: new Date().toISOString() } as InstagramInboxConversation
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString()
const incoming = (id: string, hours: number) => ({ id, direction: 'incoming' as const, content: 'こんにちは', createdAt: hoursAgo(hours) })
type Detail = Awaited<ReturnType<typeof api.instagram.conversation>>['data']

function Harness({ target = chat, role = 'owner', onChanged = () => {}, onRead }: { target?: InstagramInboxConversation | null; role?: string | null; onChanged?: () => void; onRead?: () => void }) {
  const thread = useInstagramThread(target, role, onChanged, onRead)
  return target ? <>
    <InstagramConversation chat={target} thread={thread} panel={{ open: false, onToggle: () => {} }} onBack={() => {}} />
  </> : null
}

function mockConversation(detail: Partial<Detail> & { messages: Detail['messages'] }) {
  return vi.spyOn(api.instagram, 'conversation').mockResolvedValue({ success: true, data: { replyState: 'ready', pendingReply: null, reconciliationWarning: null, lateEchoNotice: null, ...detail } as Detail })
}

beforeEach(() => { nav.push.mockReset(); forgetStaffIdentity() })
afterEach(() => { cleanup(); forgetSessionSnapshot(); forgetStaffIdentity(); vi.restoreAllMocks() })

describe('Instagram の会話を開いて返す', () => {
  it('会話と既読は接続先の Instagram を指定し、返信を1回送って入力を空にする', async () => {
    const conversation = mockConversation({ messages: [incoming('m1', 1)] })
    const read = vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const refresh = vi.fn()
    window.addEventListener(UNANSWERED_REFRESH_EVENT, refresh)
    render(<Harness />)
    expect(await screen.findByText('こんにちは')).toBeTruthy()
    expect(conversation).toHaveBeenCalledWith('a1', 'customer', 'ig-1')
    await waitFor(() => expect(read).toHaveBeenCalledWith('a1', 'customer', 'ig-1'))
    expect(screen.getByText(/^返信の期限 .*（あと2[23]時間）$/)).toBeTruthy()
    const box = screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '返信' } })
    const button = screen.getByRole('button', { name: '送る' })
    expect(button.getAttribute('data-variant')).toBe('primary')
    fireEvent.click(button)
    fireEvent.click(button)
    await waitFor(() => expect(box.value).toBe(''))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0].slice(0, 3)).toEqual(['a1', 'm1', '返信'])
    expect(refresh).toHaveBeenCalled()
    window.removeEventListener(UNANSWERED_REFRESH_EVENT, refresh)
  })

  it('送れなかった返信は同じ文なら同じ送信キーで送り直し、文を変えたら新しいキーにする', async () => {
    mockConversation({ messages: [incoming('m1', 1)] })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply').mockRejectedValue(new ApiError(400, '返信内容を確認してください'))
    render(<Harness />)
    await screen.findByText('こんにちは')
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '返信' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls[1][3]).toBe(send.mock.calls[0][3])
    await waitFor(() => expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '別の返信' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    expect(send.mock.calls[2][3]).not.toBe(send.mock.calls[0][3])
  })

  it('最後のお客さまのメッセージから24時間を過ぎたら理由を出し、送らない', async () => {
    mockConversation({ messages: [incoming('m1', 25)] })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText('最後のお客さまのメッセージから24時間を過ぎたため返信できません。')).toBeTruthy()
    expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).disabled).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('期限切れの会話を開いたまま新着が届いたら、本文と期限を読み直して既読も更新し返信できるようにする', async () => {
    const arrival = { id: 'm2', direction: 'incoming' as const, content: 'まだ間に合いますか', createdAt: hoursAgo(0) }
    const sent = { id: 'out-1', direction: 'outgoing' as const, content: '間に合います', createdAt: new Date().toISOString() }
    const conversation = vi.spyOn(api.instagram, 'conversation')
      .mockResolvedValueOnce({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [incoming('m1', 25)] } as Detail })
      .mockResolvedValueOnce({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [incoming('m1', 25), arrival] } as Detail })
      .mockResolvedValue({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [incoming('m1', 25), arrival, sent] } as Detail })
    const read = vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const stale = { ...chat, lastMessageAt: hoursAgo(25) }
    const { rerender } = render(<Harness target={stale} />)
    expect(await screen.findByText('最後のお客さまのメッセージから24時間を過ぎたため返信できません。')).toBeTruthy()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    // 一覧の定期更新で同じ行が返っただけ（時刻が同じ）なら読み直さない。
    rerender(<Harness target={{ ...stale }} />)
    await act(async () => { await Promise.resolve() })
    expect(conversation).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
    // 一覧の定期更新で最終受信の時刻が進んだ。新着を表示したら本人の既読も更新する。
    rerender(<Harness target={{ ...stale, lastMessageAt: hoursAgo(0) }} />)
    expect(await screen.findByText('まだ間に合いますか')).toBeTruthy()
    expect(conversation).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('最後のお客さまのメッセージから24時間を過ぎたため返信できません。')).toBeNull()
    expect(screen.getByText(/^返信の期限 .*（あと2[34]時間）$/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '間に合います' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0].slice(0, 3)).toEqual(['a1', 'm2', '間に合います'])
    // 送信済みメッセージが増えて本文を取り直しても、最後の受信IDは変わらないので既読を二重に送らない。
    await waitFor(() => expect(conversation).toHaveBeenCalledTimes(3))
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('同じ本文の定期取り直しでは既読を二重に送らず、新着時の保存失敗・再試行・店切替・閲覧のみを守る', async () => {
    const first = incoming('m1', 2)
    const second = { id: 'm2', direction: 'incoming' as const, content: '追加の質問です', createdAt: hoursAgo(1) }
    const otherShopMessage = { id: 'm-b1', direction: 'incoming' as const, content: '別店舗の問い合わせ', createdAt: hoursAgo(0) }
    const conversation = vi.spyOn(api.instagram, 'conversation')
      .mockResolvedValueOnce({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [first] } as Detail })
      .mockResolvedValueOnce({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [first] } as Detail })
      .mockResolvedValueOnce({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [first, second] } as Detail })
      .mockResolvedValue({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [otherShopMessage] } as Detail })
    let rejectLateRead!: (reason?: unknown) => void
    const read = vi.spyOn(api.instagram, 'markConversationRead')
      .mockResolvedValueOnce({ success: true, data: { messageId: 'sent', replayed: false } })
      .mockRejectedValueOnce(new Error('save failed'))
      .mockResolvedValueOnce({ success: true, data: { messageId: 'sent', replayed: false } })
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectLateRead = reject }))
      .mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const onRead = vi.fn()
    const refreshed = vi.fn()
    window.addEventListener(INBOX_READ_REFRESH_EVENT, refreshed)
    try {
      const baseTarget = { ...chat, lastMessageAt: hoursAgo(2) }
      const view = render(<Harness target={baseTarget} onRead={onRead} />)
      expect(await screen.findByText('こんにちは')).toBeTruthy()
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
      expect(onRead).toHaveBeenCalledTimes(1)
      expect(refreshed).toHaveBeenCalledTimes(1)

      // 定期取り直しで本文を取り直しても、最後の受信メッセージIDが同じ m1 なら既読は送らない
      view.rerender(<Harness target={{ ...baseTarget, lastMessageAt: hoursAgo(1.5) }} onRead={onRead} />)
      await waitFor(() => expect(conversation).toHaveBeenCalledTimes(2))
      expect(read).toHaveBeenCalledTimes(1)

      // 新着 m2 が表示された時に既読保存が失敗したら案内を出し、ボタンを押せば再試行できる
      view.rerender(<Harness target={{ ...baseTarget, lastMessageAt: hoursAgo(1) }} onRead={onRead} />)
      expect(await screen.findByText('追加の質問です')).toBeTruthy()
      expect(await screen.findByText('既読を保存できませんでした。もう一度お試しください。')).toBeTruthy()
      expect(onRead).toHaveBeenCalledTimes(1)
      expect(refreshed).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByRole('button', { name: '既読を保存する' }))
      await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
      await waitFor(() => expect(screen.queryByText('既読を保存できませんでした。もう一度お試しください。')).toBeNull())
      expect(onRead).toHaveBeenCalledTimes(2)
      expect(refreshed).toHaveBeenCalledTimes(2)

      // 閲覧のみに切り替わった状態でさらに新着が来ても既読を送らない
      const third = { id: 'm3', direction: 'incoming' as const, content: '閲覧のみ中の新着', createdAt: hoursAgo(0.5) }
      conversation.mockResolvedValueOnce({ success: true, data: { replyState: 'ready', pendingReply: null, messages: [first, second, third] } as Detail })
      view.rerender(<Harness target={{ ...baseTarget, lastMessageAt: hoursAgo(0.5) }} role="viewer" onRead={onRead} />)
      expect(await screen.findByText('閲覧のみ中の新着')).toBeTruthy()
      expect(read).toHaveBeenCalledTimes(3)

      // 書ける権限に戻れば m3 を既読にするが、途中で店を切り替えたら旧店の遅い失敗を持ち越さず新店を既読にする
      view.rerender(<Harness target={{ ...baseTarget, lastMessageAt: hoursAgo(0.5) }} role="owner" onRead={onRead} />)
      await waitFor(() => expect(read).toHaveBeenCalledTimes(4))
      view.rerender(<Harness target={{ ...chat, id: 'ig:shop-b', lineAccountId: 'b2', instagramId: 'ig-2', lastMessageAt: hoursAgo(0) }} role="owner" onRead={onRead} />)
      expect(await screen.findByText('別店舗の問い合わせ')).toBeTruthy()
      await waitFor(() => expect(read).toHaveBeenLastCalledWith('b2', 'customer', 'ig-2'))
      await act(async () => { rejectLateRead(new Error('late error from a1')) })
      expect(screen.queryByText('既読を保存できませんでした。もう一度お試しください。')).toBeNull()
    } finally {
      window.removeEventListener(INBOX_READ_REFRESH_EVENT, refreshed)
    }
  })

  it.each([
    ['disconnected', '接続が切れているため返信できません。Instagram の接続を確認してください。', '接続が切れています'],
    ['permission_required', 'DM の権限がありません。Instagram をつなぎ直してください。', 'DM の権限なし'],
  ] as const)('%s の理由を示し、返信を止めて設定へ案内する', async (replyState, reason) => {
    mockConversation({ messages: [incoming('m1', 1)], replyState })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText(reason)).toBeTruthy()
    expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '設定を開く' }))
    expect(nav.push).toHaveBeenCalledWith('/settings/sns#instagram')
  })

  it('閲覧のみの人は会話を読めるが、既読にも返信にもしない', async () => {
    mockConversation({ messages: [incoming('m1', 1)] })
    const read = vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness role="viewer" />)
    expect(await screen.findByText('こんにちは')).toBeTruthy()
    // 権限で押せないボタンは灰色のまま焦点を受け、理由を吹き出しで読ませる（共通の決まり）。
    const button = screen.getByRole('button', { name: '送る' }) as HTMLButtonElement
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('data-permission-locked')).toBe(true)
    expect(screen.getByText('閲覧のみのため変更できません。オーナーか管理者に頼んでください。')).toBeTruthy()
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).disabled).toBe(true)
    fireEvent.click(button)
    expect(send).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '設定を開く' })).toBeNull()
  })
})

describe('結果の分からない返信', () => {
  const pendingReply = { key: 'k1', content: '在庫はあります', canResolve: true }

  it('結果不明のときは再送できない理由を示し、未送信ボタンや残り時間は出さず二重送信を防ぐ', async () => {
    mockConversation({ messages: [incoming('m1', 1)], pendingReply })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true })
    const send = vi.spyOn(api.instagram, 'sendReply').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText(/届いたか確かめられないため再送できません/)).toBeTruthy()
    expect(screen.queryByText(/未送信の確定まで/)).toBeNull()
    expect(screen.queryByRole('button', { name: '未送信にする' })).toBeNull()
    expect(screen.getByRole('button', { name: '送信済みにする' })).toBeTruthy()
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).disabled).toBe(true)
    const sendButton = screen.getByRole('button', { name: '送る' }) as HTMLButtonElement
    expect(sendButton.disabled).toBe(true)
    fireEvent.click(sendButton)
    expect(send).not.toHaveBeenCalled()
  })

  it('接続切れでも結果待ちの会話から設定を開ける', async () => {
    mockConversation({ messages: [incoming('m1', 1)], replyState: 'disconnected', pendingReply })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText(/Instagram をつなぎ直すと照合できます。/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '設定を開く' }))
    expect(nav.push).toHaveBeenCalledWith('/settings/sns#instagram')
  })

  it('候補が複数の警告を閉じられる', async () => {
    mockConversation({ messages: [incoming('m1', 1)], reconciliationWarning: '送信通知の候補が複数あるため、Instagramで確かめてください。' })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText(/送信通知の候補が複数/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '通知を閉じる' }))
    expect(screen.queryByText(/送信通知の候補が複数/)).toBeNull()
  })

  it('後から送信済みと分かった知らせを閉じられる', async () => {
    mockConversation({ messages: [incoming('m1', 1)], lateEchoNotice: '未送信とした返信が実際には届いていました。' })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText('未送信とした返信が実際には届いていました。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '通知を閉じる' }))
    expect(screen.queryByText('未送信とした返信が実際には届いていました。')).toBeNull()
  })

  it('ある間は送らず、Instagram で確かめるよう知らせる', async () => {
    mockConversation({ messages: [incoming('m1', 1)], pendingReply: { ...pendingReply, canResolve: false } })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    expect(await screen.findByText('「在庫はあります」の送信結果が分かりません。届いたか確かめられないため再送できません。Instagram で送信結果を確認してください。')).toBeTruthy()
    expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '送信済みにする' })).toBeNull()
    expect(screen.getByRole('button', { name: '読み直す' })).toBeTruthy()
  })

  it('送信後に結果不明になったら再送を止め、送信済みを確定してから新しいキーで次の返信を送れる', async () => {
    const conversation = vi.spyOn(api.instagram, 'conversation')
      .mockResolvedValueOnce({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } })
      .mockResolvedValueOnce({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply } })
      .mockResolvedValue({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply')
      .mockRejectedValueOnce(new Error('送信結果を確認できません。Instagramで確認してください'))
      .mockResolvedValueOnce({})
    const resolve = vi.spyOn(api.instagram, 'resolveReply').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness />)
    await screen.findByText('こんにちは')
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '在庫はあります' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/届いたか確かめられないため再送できません/)).toBeTruthy()
    const lockedSend = screen.getByRole('button', { name: '送る' }) as HTMLButtonElement
    expect(lockedSend.disabled).toBe(true)
    fireEvent.click(lockedSend)
    expect(send).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '送信済みにする' }))
    expect(resolve).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog', { name: '送信済みにしますか？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '送信済みにする' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1))
    expect(resolve).toHaveBeenCalledWith('a1', 'customer', 'ig-1', 'k1', 'sent')
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).value).toBe('')
    await waitFor(() => expect(screen.queryByText(/の送信結果が分かりません/)).toBeNull())
    expect(conversation.mock.calls.length).toBeGreaterThanOrEqual(3)

    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '続いてご案内です' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls[1][3]).not.toBe(send.mock.calls[0][3])
  })

  it('送信後に結果不明かつ会話の再読込も失敗したときは、再読込に成功するまで送信をロックして再送を防ぎ、再読込成功後に最新状態を反映する', async () => {
    const conversation = vi.spyOn(api.instagram, 'conversation')
      .mockResolvedValueOnce({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } })
      .mockRejectedValueOnce(new Error('network error'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockResolvedValueOnce({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply } })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply')
      .mockRejectedValueOnce(new Error('送信結果を確認できません。Instagramで確認してください'))
    render(<Harness />)
    await screen.findByText('こんにちは')
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '在庫はあります' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    // 再読込が失敗しても古い会話情報で送信可能に戻さず、ロックと案内を維持する
    expect(await screen.findByText(/送信結果を確認できないため、会話を読み直して状態を確認するまで再送できません/)).toBeTruthy()
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).disabled).toBe(true)
    const lockedSend = screen.getByRole('button', { name: '送る' }) as HTMLButtonElement
    expect(lockedSend.disabled).toBe(true)
    fireEvent.click(lockedSend)
    expect(send).toHaveBeenCalledTimes(1)

    // 1回目の再読込も失敗 → 引き続きロックされたまま再送できない
    fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
    await waitFor(() => expect(conversation).toHaveBeenCalledTimes(3))
    expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    expect(send).toHaveBeenCalledTimes(1)

    // 2回目の再読込でサーバーの pendingReply を取得 → 通常の解決待ち状態へ移行し引き続き再送ロック
    fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
    await waitFor(() => expect(conversation).toHaveBeenCalledTimes(4))
    expect(await screen.findByText(/届いたか確かめられないため再送できません/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '送信済みにする' })).toBeTruthy()
    expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('送信前に始まった古い読込が送信失敗後に遅れて成功してもロックを解除せず、送信失敗後の読込が空でも送信結果が判明するまで再送できない', async () => {
    let resolveStaleLoad!: (value: Awaited<ReturnType<typeof api.instagram.conversation>>) => void
    const conversation = vi.spyOn(api.instagram, 'conversation')
      .mockResolvedValueOnce({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStaleLoad = resolve }))
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValue({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const send = vi.spyOn(api.instagram, 'sendReply')
      .mockRejectedValueOnce(new Error('送信結果を確認できません。Instagramで確認してください'))
      .mockResolvedValueOnce({})
    const initialTarget = { ...chat, lastMessageAt: hoursAgo(1) }
    const view = render(<Harness target={initialTarget} />)
    await screen.findByText('こんにちは')

    // 送信前に始まった読込（2回目）を保留したまま送信し、送信も直後の再読込（3回目）も失敗させる
    view.rerender(<Harness target={{ ...initialTarget, lastMessageAt: hoursAgo(0) }} />)
    await waitFor(() => expect(conversation).toHaveBeenCalledTimes(2))

    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '在庫はあります' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(conversation).toHaveBeenCalledTimes(3))
    expect(await screen.findByText(/送信結果を確認できないため、会話を読み直して状態を確認するまで再送できません/)).toBeTruthy()

    // 送信前に始まった古い読込（2回目）が未解決返信なしで遅れて成功してもロックを解かない
    await act(async () => {
      resolveStaleLoad({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } })
    })
    expect(screen.getByText(/送信結果を確認できないため、会話を読み直して状態を確認するまで再送できません/)).toBeTruthy()
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).disabled).toBe(true)
    const lockedSend = screen.getByRole('button', { name: '送る' }) as HTMLButtonElement
    expect(lockedSend.disabled).toBe(true)
    fireEvent.click(lockedSend)
    expect(send).toHaveBeenCalledTimes(1)

    // 空の応答だけでは「送っていない」という証拠にならない。新しい文へ変えても送れない。
    fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
    await waitFor(() => expect(conversation).toHaveBeenCalledTimes(4))
    expect((screen.getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '別の返信' } })
    fireEvent.click(screen.getByRole('button', { name: '送る' }))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('担当者は送信済みを確定できない', async () => {
    rememberStaffIdentity({ id: 'staff-1', name: '見本 担当者', role: 'staff', readOnly: false, permissionKeys: ['/chats'] } as StaffMember)
    mockConversation({ messages: [incoming('m1', 1)], pendingReply })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    render(<Harness role="staff" />)
    expect(await screen.findByText(/管理者に確定を頼んでください/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '送信済みにする' })).toBeNull()
    expect(screen.queryByRole('button', { name: '未送信にする' })).toBeNull()
  })

  it('閲覧のみの人には記録の操作を出さない', async () => {
    mockConversation({ messages: [incoming('m1', 1)], pendingReply })
    render(<Harness role="viewer" />)
    expect(await screen.findByText(/の送信結果が分かりません/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '送信済みにする' })).toBeNull()
    expect(screen.queryByRole('button', { name: '未送信にする' })).toBeNull()
  })
})

describe('相手を替えた時', () => {
  it('前の相手の入力と遅れて届いた応答を持ち越さない', async () => {
    let late!: (value: Awaited<ReturnType<typeof api.instagram.conversation>>) => void
    const conversation = vi.spyOn(api.instagram, 'conversation')
      .mockImplementationOnce(() => new Promise((done) => { late = done }))
      .mockResolvedValue({ success: true, data: { messages: [{ ...incoming('m2', 1), content: '別の相手' }], replyState: 'ready', pendingReply: null } })
    vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true, data: { messageId: 'sent', replayed: false } })
    const view = render(<Harness />)
    fireEvent.change(screen.getByLabelText('メッセージを入力'), { target: { value: '書きかけ' } })
    view.rerender(<Harness target={{ ...chat, id: 'ig:2', friendId: 'other' }} />)
    expect(await screen.findByText('別の相手')).toBeTruthy()
    await act(async () => { late({ success: true, data: { messages: [incoming('m1', 1)], replyState: 'ready', pendingReply: null } }) })
    expect(screen.queryByText('こんにちは')).toBeNull()
    expect((screen.getByLabelText('メッセージを入力') as HTMLTextAreaElement).value).toBe('')
    expect(conversation).toHaveBeenLastCalledWith('a1', 'other', 'ig-1')
  })
})

describe('返信の期限の物差し', () => {
  it('お客さまの最後のメッセージから24時間。ちょうど24時間で締める（Worker と同じ）', () => {
    const at = Date.parse('2026-11-24T00:00:00.000Z')
    const messages = [
      { id: 'a', direction: 'incoming' as const, content: '', createdAt: '2026-11-23T00:00:00.000Z' },
      { id: 'b', direction: 'incoming' as const, content: '', createdAt: '2026-11-24T00:00:00.000Z' },
      { id: 'c', direction: 'outgoing' as const, content: '', createdAt: '2026-11-24T05:00:00.000Z' },
    ]
    const deadline = instagramReplyDeadline(messages)
    expect(deadline).toBe(at + INSTAGRAM_REPLY_WINDOW_MS)
    const detail = { messages, replyState: 'ready' as const }
    expect(instagramBlockedReason(detail, deadline, at + INSTAGRAM_REPLY_WINDOW_MS - 1)).toBe('')
    expect(instagramBlockedReason(detail, deadline, at + INSTAGRAM_REPLY_WINDOW_MS)).toBe('最後のお客さまのメッセージから24時間を過ぎたため返信できません。')
    expect(instagramReplyDeadline(messages.filter((message) => message.direction === 'outgoing'))).toBeNull()
    expect(instagramBlockedReason({ messages: [], replyState: 'ready' }, null, at)).toBe('お客さまからのメッセージが無いため、まだ返信できません。')
  })
})

it.each(['read', 'write'] as const)('代理ログイン%sでは既読・返信・送信結果の確定を行わない', async mode => {
  rememberSessionSnapshot({ impersonation: { id: 'proxy', mode } as never, unfamiliarAt: null, stepUpMethod: 'none' })
  mockConversation({ messages: [incoming('m1', 1)], pendingReply: { key: 'key', content: '返信', canResolve: true } as Detail['pendingReply'] })
  const read = vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true })
  const send = vi.spyOn(api.instagram, 'sendReply')
  const resolve = vi.spyOn(api.instagram, 'resolveReply')
  render(<Harness />)
  await screen.findByText('こんにちは')
  fireEvent.click(screen.getByRole('button', { name: '送る' }))
  expect(screen.queryByRole('button', { name: '送信済みにする' })).toBeNull()
  expect(read).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled()
})
it('会話を読む前に同じ店の進行中GETキャッシュを失効させる', async () => {
  const invalidate = vi.spyOn(readCache, 'invalidateApiReads')
  mockConversation({ messages: [incoming('m1', 1)] })
  vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true })
  render(<Harness />)
  await screen.findByText('こんにちは')
  expect(invalidate).toHaveBeenCalledWith('/api/instagram/conversations', 'a1')
})

it('会話の見出しに送り主の @ユーザー名 とプロフィール写真を出し、写真が壊れた時はユーザー名の1文字目へ切り替える', async () => {
  mockConversation({
    messages: [incoming('m1', 1)],
    friendName: '@sakura_pet',
    friendPictureUrl: 'https://cdn.example.test/sakura.jpg',
  })
  vi.spyOn(api.instagram, 'markConversationRead').mockResolvedValue({ success: true })
  const { container } = render(
    <Harness target={{ ...chat, friendName: '@sakura_pet', friendPictureUrl: 'https://cdn.example.test/sakura.jpg' }} />,
  )
  expect(await screen.findByText('@sakura_pet')).toBeTruthy()
  const head = container.querySelector('[data-inbox-v8="conversation-head"]') as HTMLElement
  const avatar = head.querySelector('[data-avatar]') as HTMLElement
  expect(avatar.getAttribute('data-avatar')).toBe('image')
  const img = avatar.querySelector('img') as HTMLImageElement
  expect(img.getAttribute('src')).toBe('https://cdn.example.test/sakura.jpg')
  fireEvent.error(img)
  expect(avatar.getAttribute('data-avatar')).toBe('initials')
  expect(avatar.textContent).toBe('S')
})
