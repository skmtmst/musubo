// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { accountEmailFixtures } from '@line-crm/shared'
import { ApiError, api } from '@/lib/api'
import StoreEmailThread from './store-email-thread'
import { INBOX_READ_REFRESH_EVENT } from '@/lib/events'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<object>(), useStaffRole: () => 'owner' }))
vi.mock('@/components/chats/template-picker', () => ({ default: () => null }))
const fixture = accountEmailFixtures('A')
afterEach(() => { cleanup(); forgetSessionSnapshot(); vi.restoreAllMocks() })
it('店の本文を開いた後だけ既読にし、転送で受け取る店には返信欄の代わりに理由とつなぎ方を出す', async () => {
  vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: fixture.thread })
  const read = vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByText(fixture.thread.messages[0].body_text)).toBeTruthy()
  await waitFor(() => expect(read).toHaveBeenCalledWith('A', fixture.thread.thread.id))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('button', { name: 'メールを送る' })).toBeNull()
  expect(screen.getByText('転送で受け取っているため、ここからは返信できません。')).toBeTruthy()
  expect(screen.getByRole('link', { name: '返信もできるようにする' }).getAttribute('href')).toBe('/settings/connections?open=mail')
})
it('返信を受け付けない相手には理由だけを出し、入れなくなった店にはつなぎ直しを出す', async () => {
  vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const thread = vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: { ...fixture.thread, replyBlocked: 'no_reply' } })
  const view = render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByText('このメールは、返信を受け付けていないアドレスから届いています。')).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
  view.unmount()
  thread.mockResolvedValue({ success: true, data: { ...fixture.thread, replyBlocked: 'login_failed' } })
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByText('お店のメールに入れなくなったため、いまは返信できません。')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'つなぎ直す' })).toBeTruthy()
})
it('返信できる店では返信欄を出し、送った返信に担当者と送れたかを出す', async () => {
  vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const sent = { ...fixture.thread.messages[0], id: 'reply-1', direction: 'outgoing' as const, body_text: 'お返事の本文', attachments: [], sent_by_staff_name: '見本の担当', send_status: 'unknown' as const }
  vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: { ...fixture.thread, canReply: true, reply: { recipientEmail: 'customer@example.org', senderEmail: 'shop@example.org', fromName: '見本のお店', differsFromSender: false }, messages: [...fixture.thread.messages, sent] } })
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByRole('textbox', { name: 'メールの返信を入力' })).toBeTruthy()
  expect(screen.getByText('お返事の本文')).toBeTruthy()
  expect(screen.getByText(/見本の担当/)).toBeTruthy()
  expect(screen.getByText(/届いたか不明/)).toBeTruthy()
})
it('押した返信をすぐ会話に「送信中」で並べ、送れたら会話の1通に変わる。送れなければ、その吹き出しから送り直せる', async () => {
  vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const open = { ...fixture.thread, canReply: true, reply: { recipientEmail: 'customer@example.org', senderEmail: 'shop@example.org', fromName: '見本のお店', differsFromSender: false } }
  const thread = vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: open })
  const send = vi.spyOn(api.accountEmail, 'reply').mockRejectedValueOnce(new ApiError(503, 'x', 'NOT_SENT'))
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'すぐ並ぶ返信' } })
  fireEvent.click(screen.getByRole('button', { name: 'メールを送る' }))
  expect(screen.getByText('すぐ並ぶ返信')).toBeTruthy()
  expect(screen.getByText('送信中…')).toBeTruthy()
  expect(await screen.findByText('送れませんでした')).toBeTruthy()
  const sent = { ...fixture.thread.messages[0], id: 'reply-9', direction: 'outgoing' as const, body_text: 'すぐ並ぶ返信', attachments: [], sent_by_staff_name: '見本の担当', send_status: 'sent' as const }
  thread.mockResolvedValue({ success: true, data: { ...open, messages: [...open.messages, sent] } })
  send.mockResolvedValue({ success: true, data: { messageId: 'reply-9', sendStatus: 'sent' } })
  fireEvent.click(screen.getByRole('button', { name: 'もう一度送る' }))
  expect(await screen.findByText('見本の担当 が送信')).toBeTruthy()
  expect(screen.getAllByText('すぐ並ぶ返信')).toHaveLength(1)
  expect(send.mock.calls[0][2]).toEqual(send.mock.calls[1][2])
})
it('直接IDで他店や古い接続の本文が返っても表示も既読保存もしない', async () => {
  vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: { ...fixture.thread, connectionId: 'old' } })
  const read = vi.spyOn(api.accountEmail, 'markRead')
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  await screen.findByText('メールの会話を読み込めませんでした。')
  expect(screen.queryByText(fixture.thread.messages[0].body_text)).toBeNull()
  expect(read).not.toHaveBeenCalled()
})
it('店を切り替えた後の遅い本文を表示しない', async () => {
  let late!: (v: unknown) => void
  const second = accountEmailFixtures('B')
  vi.spyOn(api.accountEmail, 'thread').mockImplementationOnce(() => new Promise(resolve => { late = resolve as typeof late }))
    .mockResolvedValue({ success: true, data: { ...second.thread, messages: [{ ...second.thread.messages[0], body_text: 'Bの本文' }] } })
  vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const view = render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  view.rerender(<StoreEmailThread item={second.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  await screen.findByText('Bの本文')
  await act(async () => late({ success: true, data: fixture.thread }))
  expect(screen.queryByText(fixture.thread.messages[0].body_text)).toBeNull()
})
it('代理ログイン中は添付の取得と既読の更新を行わない', async () => {
  rememberSessionSnapshot({ impersonation: { id: 'proxy', mode: 'write' } as never, unfamiliarAt: null, stepUpMethod: 'none' })
  vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: fixture.thread })
  const read = vi.spyOn(api.accountEmail, 'markRead')
  const download = vi.spyOn(api.accountEmail, 'viewAttachment')
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: /お問い合わせ.pdf を見る/ }))
  expect(download).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled()
})
it('開いたまま新着が届いたら追加済み履歴を保って本文を取り直し、表示後に既読を更新する', async () => {
  const initialItem = { ...fixture.inbox.items[0], lastMessageAt: '2026-12-12T01:00:00.000Z', revision: 1 }
  const firstMessage = { ...fixture.thread.messages[0], id: 'mail-1', body_text: '最初のメール本文', created_at: '2026-12-12T01:00:00.000Z' }
  const olderMessage = { ...fixture.thread.messages[0], id: 'mail-0', body_text: '過去のメール本文', created_at: '2026-12-11T23:00:00.000Z', attachments: [] }
  const arrivalMessage = { ...fixture.thread.messages[0], id: 'mail-2', body_text: '新着のメール本文', created_at: '2026-12-12T02:00:00.000Z', attachments: [] }
  let releaseArrival!: (value: Awaited<ReturnType<typeof api.accountEmail.thread>>) => void
  const thread = vi.spyOn(api.accountEmail, 'thread')
    .mockResolvedValueOnce({
      success: true,
      data: { ...fixture.thread, thread: { ...fixture.thread.thread, revision: 1 }, messages: [firstMessage], hasMoreOlder: true, oldestCursor: 'cursor-1' },
    })
    .mockResolvedValueOnce({
      success: true,
      data: { ...fixture.thread, thread: { ...fixture.thread.thread, revision: 1 }, messages: [olderMessage], hasMoreOlder: false, oldestCursor: null },
    })
    .mockImplementationOnce(() => new Promise(resolve => { releaseArrival = resolve }))
  const read = vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const onRead = vi.fn()
  const refreshed = vi.fn()
  window.addEventListener(INBOX_READ_REFRESH_EVENT, refreshed)
  try {
    const view = render(<StoreEmailThread item={initialItem} onRead={onRead} onBack={() => {}} />)
    expect(await screen.findByText('最初のメール本文')).toBeTruthy()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    expect(onRead).toHaveBeenCalledTimes(1)
    expect(refreshed).toHaveBeenCalledTimes(1)

    // 同じ時刻・同じ版の再描画では本文も既読も取り直さない
    view.rerender(<StoreEmailThread item={{ ...initialItem, isUnread: false }} onRead={onRead} onBack={() => {}} />)
    await act(async () => { await Promise.resolve() })
    expect(thread).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)

    // 追加ページ（過去の履歴）を読み込んでも最新の受信が変わらなければ既読は送り直さない
    fireEvent.click(screen.getByRole('button', { name: '前のメールを読み込む' }))
    expect(await screen.findByText('過去のメール本文')).toBeTruthy()
    expect(thread).toHaveBeenNthCalledWith(2, 'A', fixture.thread.thread.id, { before: 'cursor-1' })
    expect(screen.queryByRole('button', { name: '前のメールを読み込む' })).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)

    // 新着で時刻と版が進んだら取り直す。本文が届いて表示されるまでは2回目の既読を送らない
    view.rerender(<StoreEmailThread item={{ ...initialItem, lastMessageAt: '2026-12-12T02:00:00.000Z', revision: 2 }} onRead={onRead} onBack={() => {}} />)
    await waitFor(() => expect(thread).toHaveBeenCalledTimes(3))
    expect(read).toHaveBeenCalledTimes(1)

    await act(async () => {
      releaseArrival({
        success: true,
        data: {
          ...fixture.thread,
          thread: { ...fixture.thread.thread, revision: 2 },
          messages: [firstMessage, arrivalMessage],
          hasMoreOlder: true,
          oldestCursor: 'cursor-page1-reset',
        },
      })
    })
    expect(await screen.findByText('新着のメール本文')).toBeTruthy()
    expect(screen.getByText('過去のメール本文')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '前のメールを読み込む' })).toBeNull()
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(onRead).toHaveBeenCalledTimes(2)
    expect(refreshed).toHaveBeenCalledTimes(2)
  } finally {
    window.removeEventListener(INBOX_READ_REFRESH_EVENT, refreshed)
  }
})
it('同じ会話で版だけ進んだ新着も取り直し、遅れて届いた古い応答は捨てる', async () => {
  const initialItem = { ...fixture.inbox.items[0], lastMessageAt: '2026-12-12T01:00:00.000Z', revision: 1 }
  let releaseStale!: (value: Awaited<ReturnType<typeof api.accountEmail.thread>>) => void
  const thread = vi.spyOn(api.accountEmail, 'thread')
    .mockResolvedValueOnce({
      success: true,
      data: { ...fixture.thread, thread: { ...fixture.thread.thread, revision: 1 }, messages: [{ ...fixture.thread.messages[0], id: 'm1', body_text: '1通目', created_at: '2026-12-12T01:00:00.000Z' }] },
    })
    .mockImplementationOnce(() => new Promise(resolve => { releaseStale = resolve }))
    .mockResolvedValueOnce({
      success: true,
      data: { ...fixture.thread, thread: { ...fixture.thread.thread, revision: 3 }, messages: [{ ...fixture.thread.messages[0], id: 'm1', body_text: '1通目', created_at: '2026-12-12T01:00:00.000Z' }, { ...fixture.thread.messages[0], id: 'm3', body_text: '最新の3通目', created_at: '2026-12-12T01:02:00.000Z' }] },
    })
  const read = vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const view = render(<StoreEmailThread item={initialItem} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByText('1通目')).toBeTruthy()
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1))

  view.rerender(<StoreEmailThread item={{ ...initialItem, revision: 2 }} onRead={() => {}} onBack={() => {}} />)
  await waitFor(() => expect(thread).toHaveBeenCalledTimes(2))

  view.rerender(<StoreEmailThread item={{ ...initialItem, lastMessageAt: '2026-12-12T01:02:00.000Z', revision: 3 }} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByText('最新の3通目')).toBeTruthy()
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2))

  await act(async () => {
    releaseStale({
      success: true,
      data: { ...fixture.thread, thread: { ...fixture.thread.thread, revision: 2 }, messages: [{ ...fixture.thread.messages[0], id: 'm2-stale', body_text: '遅れた古い応答', created_at: '2026-12-12T01:01:00.000Z' }] },
    })
  })
  expect(screen.getByText('最新の3通目')).toBeTruthy()
  expect(screen.queryByText('遅れた古い応答')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})
it('対応状況を変えられる。ほかの人が先に変えていたら、上書きせずに読み直す', async () => {
  vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  const thread = vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: fixture.thread })
  const update = vi.spyOn(api.accountEmail, 'updateStatus').mockResolvedValueOnce({ success: true, data: { status: 'resolved', revision: 9 } })
  const changed = vi.fn()
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={changed} onBack={() => {}} />)
  await screen.findByText(fixture.thread.messages[0].body_text)
  await waitFor(() => expect(changed).toHaveBeenCalled())
  const pick = async (label: string) => {
    fireEvent.click(screen.getByLabelText(/^対応状況を変更する/))
    await act(async () => { fireEvent.click((await screen.findAllByRole('option')).find((option) => option.textContent?.includes(label))!.querySelector('button')!) })
  }
  const calls = changed.mock.calls.length
  await pick('対応済み')
  expect(update).toHaveBeenCalledWith('A', fixture.thread.thread.id, 'resolved', fixture.thread.thread.revision)
  expect(changed.mock.calls.length).toBeGreaterThan(calls)
  update.mockRejectedValueOnce(new ApiError(409, '新しいメールか変更が届いています。読み直してください'))
  const loads = thread.mock.calls.length
  await pick('対応中')
  expect(update).toHaveBeenLastCalledWith('A', fixture.thread.thread.id, 'in_progress', 9)
  expect(thread.mock.calls.length).toBeGreaterThan(loads)
  // 読み直しもできない時に、変わっていない状態を「変わった」と見せない。
  thread.mockResolvedValue({ success: true, data: fixture.thread })
  update.mockRejectedValueOnce(new Error('offline')); thread.mockRejectedValue(new Error('offline'))
  const shown = screen.getByLabelText(/^対応状況を変更する/).textContent
  await pick('保留')
  expect(screen.getByLabelText(/^対応状況を変更する/).textContent).toBe(shown)
})
