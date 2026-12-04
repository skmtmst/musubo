// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InboxChannelTabs } from './inbox-channel-tabs'

const state = vi.hoisted(() => ({
  push: vi.fn(),
  inboxStatus: vi.fn(),
  query: '',
  error: null as string | null,
  account: { id: 'a', emailInboxEnabled: false },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: state.push }),
  useSearchParams: () => new URLSearchParams(state.query),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'a',
    selectedAccount: state.account,
    loading: false,
    error: state.error,
    refreshAccounts: vi.fn(),
  }),
}))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: (role: string) => role === 'owner' }))
vi.mock('@/lib/api', () => ({ api: { instagram: { inboxStatus: state.inboxStatus } } }))

beforeEach(() => {
  state.push.mockReset()
  state.inboxStatus.mockReset()
  state.query = ''
  state.error = null
  state.account.emailInboxEnabled = false
})
afterEach(cleanup)

it('URL条件を残してLINEへ切り替える', () => {
  state.query = 'sort=latest'
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'LINE' }))
  expect(state.push).toHaveBeenCalledWith(expect.stringContaining('sort=latest&channel=line'))
})

it('未接続のInstagramは設定画面へ飛ばずInstagramタブへ切り替える', async () => {
  state.query = 'sort=latest'
  state.inboxStatus.mockResolvedValue({ success: true, data: { state: 'disconnected' } })
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'Instagram' }))
  await waitFor(() => expect(state.push).toHaveBeenCalledWith(expect.stringContaining('sort=latest&channel=instagram')))
  expect(state.push).not.toHaveBeenCalledWith('/settings/sns')
})

it('読み込み失敗後に確認できたら Instagram へ切り替える', async () => {
  state.inboxStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: true, data: { state: 'ready' } })
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'Instagram' }))
  fireEvent.click(await screen.findByRole('button', { name: '読み直す' }))
  await waitFor(() => expect(state.push).toHaveBeenCalledWith(expect.stringContaining('channel=instagram')))
})

it('接続済み Instagram の URL では一覧を表示する', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockResolvedValue({ success: true, data: { state: 'ready' } })
  render(<InboxChannelTabs />)
  await waitFor(() => expect(state.inboxStatus).toHaveBeenCalled())
  expect(screen.getByRole('tab', { name: 'Instagram' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('DM 権限がない場合も読める会話を開き、権限の不足を伝える', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockResolvedValue({ success: true, data: { state: 'permission_required' } })
  render(<InboxChannelTabs />)
  expect(await screen.findByText(/DM 権限がありません/)).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Instagram' }).getAttribute('aria-selected')).toBe('true')
})

it('不正な応答を未接続と決めつけず、読み直しを出す', async () => {
  state.inboxStatus.mockResolvedValue({ success: true, data: {} })
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'Instagram' }))
  expect(await screen.findByRole('button', { name: '読み直す' })).toBeTruthy()
  expect(state.push).not.toHaveBeenCalled()
})

it('接続済みメールは会話の一覧へ切り替える', () => {
  state.account.emailInboxEnabled = true
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'メール' }))
  expect(state.push).toHaveBeenCalledWith(expect.stringContaining('channel=email'))
})

it('未接続メールは設定画面へ飛ばずメールタブへ切り替える', () => {
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'メール' }))
  expect(state.push).toHaveBeenCalledWith(expect.stringContaining('channel=email'))
  expect(state.push).not.toHaveBeenCalledWith('/settings/sns')
})

it('メールの取得失敗では設定へ移らず読み直しを出す', () => {
  state.error = 'offline'
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'メール' }))
  expect(screen.getByRole('button', { name: '読み直す' })).toBeTruthy()
  expect(state.push).not.toHaveBeenCalled()
})

it('URLから選択中の媒体を復元する', () => {
  state.query = 'channel=line&sort=latest'
  render(<InboxChannelTabs />)
  expect(screen.getByRole('tab', { name: 'LINE' }).getAttribute('aria-selected')).toBe('true')
})

it('InstagramのURLでも接続確認に失敗すれば読み直しを出す', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockRejectedValue(new Error('offline'))
  render(<InboxChannelTabs />)
  expect(await screen.findByRole('button', { name: '読み直す' })).toBeTruthy()
  expect(state.push).not.toHaveBeenCalled()
})

it('未接続InstagramのURLではInstagramタブを選択状態にし、移動しない', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockResolvedValue({ success: true, data: { state: 'disconnected' } })
  render(<InboxChannelTabs />)
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Instagram' }).getAttribute('aria-selected')).toBe('true'))
  expect(state.push).not.toHaveBeenCalled()
})

it('未接続メールのURLではメールタブを選択状態にし、移動しない', () => {
  state.query = 'channel=email'
  render(<InboxChannelTabs />)
  expect(screen.getByRole('tab', { name: 'メール' }).getAttribute('aria-selected')).toBe('true')
  expect(state.push).not.toHaveBeenCalled()
})

it('メールの取得失敗から媒体を戻すと古いエラー案内が消える', async () => {
  state.query = 'channel=email'
  state.error = 'offline'
  const view = render(<InboxChannelTabs />)
  const notice = await screen.findByText('メールの接続状態を読み込めませんでした。')
  expect(notice.closest('[data-notice-stack]')).not.toBeNull()
  state.query = 'channel=line'
  state.error = null
  view.rerender(<InboxChannelTabs />)
  await waitFor(() => expect(screen.queryByText('メールの接続状態を読み込めませんでした。')).toBeNull())
  expect(view.container.querySelector('[data-notice-stack]')).toBeNull()
})
