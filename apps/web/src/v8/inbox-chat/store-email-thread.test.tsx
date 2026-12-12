// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { accountEmailFixtures } from '@line-crm/shared'
import { api } from '@/lib/api'
import StoreEmailThread from './store-email-thread'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
const fixture = accountEmailFixtures('A')
afterEach(() => { cleanup(); forgetSessionSnapshot(); vi.restoreAllMocks() })
it('店の本文を開いた後だけ既読にし、受信専用で返信欄を作らない', async () => {
  vi.spyOn(api.accountEmail, 'thread').mockResolvedValue({ success: true, data: fixture.thread })
  const read = vi.spyOn(api.accountEmail, 'markRead').mockResolvedValue({ success: true, data: null })
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  expect(await screen.findByText(fixture.thread.messages[0].body_text)).toBeTruthy()
  await waitFor(() => expect(read).toHaveBeenCalledWith('A', fixture.thread.thread.id))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('button', { name: '送る' })).toBeNull()
  expect(screen.getByText(/店のメールは受信専用/)).toBeTruthy()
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
  const download = vi.spyOn(api.accountEmail, 'downloadAttachment')
  render(<StoreEmailThread item={fixture.inbox.items[0]} onRead={() => {}} onBack={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: /お問い合わせ.pdf を保存する/ }))
  expect(download).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled()
})
