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
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))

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

it('読み込み失敗後に再確認して接続済みならInstagramタブへ切り替える', async () => {
  state.inboxStatus
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ success: true, data: { state: 'ready' } })
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'Instagram' }))
  fireEvent.click(await screen.findByRole('button', { name: '読み直す' }))
  await waitFor(() => expect(state.push).toHaveBeenCalledWith(expect.stringContaining('channel=instagram')))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('接続済みInstagramのURLでは実一覧のタブを保つ', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockResolvedValue({ success: true, data: { state: 'ready' } })
  render(<InboxChannelTabs />)
  await waitFor(() => expect(state.inboxStatus).toHaveBeenCalled())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(state.push).not.toHaveBeenCalled()
  expect(screen.getByRole('tab', { name: 'Instagram' }).getAttribute('aria-selected')).toBe('true')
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

it('メールタブは専用画面で接続を確認するため、アカウント一覧の失敗で移動を止めない', () => {
  state.error = 'offline'
  render(<InboxChannelTabs />)
  fireEvent.click(screen.getByRole('tab', { name: 'メール' }))
  expect(state.push).toHaveBeenCalledWith(expect.stringContaining('channel=email'))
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

it('旧いメール有効フラグでは未接続と決めず、専用APIで確認する', () => {
  state.query = 'channel=email'
  state.account.emailInboxEnabled = false
  render(<InboxChannelTabs />)
  expect(screen.getByRole('tab', { name: 'メール' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByText('メールの接続状態を読み込めませんでした。')).toBeNull()
})


it('DM権限不足を知らせ、接続確認へ進める', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockResolvedValue({ success: true, data: { state: 'permission_required' } })
  render(<InboxChannelTabs />)
  const button = await screen.findByRole('button', { name: 'Instagram の接続を確認する' })
  expect(button.closest('[role="status"], [role="alert"]')).not.toBeNull()
  fireEvent.click(button)
  expect(state.push).toHaveBeenCalledWith('/settings/sns#instagram')
})

it('権限拒否の応答でも通常の読込失敗にせず接続確認を案内する', async () => {
  state.query = 'channel=instagram'
  state.inboxStatus.mockRejectedValue({ status: 403 })
  render(<InboxChannelTabs />)
  expect(await screen.findByRole('button', { name: 'Instagram の接続を確認する' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '読み直す' })).toBeNull()
})
