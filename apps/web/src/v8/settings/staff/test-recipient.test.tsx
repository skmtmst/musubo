// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ recipients: vi.fn(), users: vi.fn(), update: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, accountSettings: { ...actual.api.accountSettings, getTestRecipients: net.recipients, getTestRecipientLoginUsers: net.users, updateTestRecipients: net.update } } }
})
vi.mock('@/components/shared/friend-picker-field', () => ({ default: ({ onChange }: { onChange: (id: string) => void }) => <button onClick={() => onChange('picked')}>見本の友だちを選ぶ</button> }))

import { useTestRecipient } from './test-recipient'

function Screen({ accountId = 'acc', enabled = true, guide = false }: { accountId?: string; enabled?: boolean; guide?: boolean }) {
  const test = useTestRecipient({ accountId, enabled, guide, me: { id: 'me', name: '見本 太郎' } })
  return <>{test.notice}{['me', 'other'].flatMap((id) => test.menuItem({ id, name: id === 'me' ? '見本 太郎' : '見本 花子' }, () => {}).map((item) => <button key={id} data-staff={id} disabled={item.disabled} onClick={item.onSelect}>{item.label}</button>))}{test.dialog}</>
}
const menu = (id: string) => document.querySelector<HTMLButtonElement>(`[data-staff="${id}"]`)!
const people = (...ids: string[]) => ids.map((id) => ({ id, displayName: id, pictureUrl: null }))

beforeEach(() => {
  net.recipients.mockReset().mockResolvedValue({ success: true, confirmationRevision: 4, data: people('friend-other'), staffFriends: { other: 'friend-other' } })
  net.users.mockReset().mockResolvedValue({ success: true, data: [{ id: 'friend-me', staffId: 'me', staffName: '見本 太郎', displayName: '太郎', pictureUrl: null, sameAccount: true }] })
  net.update.mockReset().mockResolvedValue({ success: true })
})
afterEach(cleanup)

it('LINEが分かる人は1回で入り、ほかの人の登録を残す', async () => {
  render(<Screen />)
  await waitFor(() => expect(menu('me').disabled).toBe(false))
  expect(menu('me').textContent).toBe('テスト送信先にする')
  expect(menu('other').textContent).toBe('テスト送信先から外す')
  await act(async () => { fireEvent.click(menu('me')) })
  expect(net.update).toHaveBeenCalledWith('acc', ['friend-other', 'friend-me'], { staffId: 'me', friendId: 'friend-me' }, 4)
})

it('外す時は、その人だけを外す', async () => {
  net.recipients.mockResolvedValue({ success: true, confirmationRevision: 4, data: people('friend-other', 'friend-me'), staffFriends: { other: 'friend-other' } })
  render(<Screen />)
  await waitFor(() => expect(menu('other').disabled).toBe(false))
  await act(async () => { fireEvent.click(menu('other')) })
  expect(net.update).toHaveBeenCalledWith('acc', ['friend-me'], undefined, 4)
})

it('LINEが分からない人は、本人の友だちを選ぶまで登録しない', async () => {
  net.users.mockResolvedValue({ success: true, data: [] })
  render(<Screen />)
  await waitFor(() => expect(menu('me').disabled).toBe(false))
  await act(async () => { fireEvent.click(menu('me')) })
  expect(net.update).not.toHaveBeenCalled()
  const submit = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === 'テスト送信先にする')!
  expect(submit().disabled).toBe(true)
  fireEvent.click(screen.getByText('見本の友だちを選ぶ'))
  await act(async () => { fireEvent.click(submit()) })
  expect(net.update).toHaveBeenCalledWith('acc', ['friend-other', 'picked'], { staffId: 'me', friendId: 'picked' }, 4)
})

it('案内は、誰も登録していない時と、窓から来た時だけ出す', async () => {
  const view = render(<Screen />)
  await waitFor(() => expect(menu('me').disabled).toBe(false))
  expect(screen.queryByText('自分を登録する')).toBeNull()
  view.rerender(<Screen guide />)
  expect(screen.getByText('自分を登録する')).toBeTruthy()
  cleanup()
  net.recipients.mockResolvedValue({ success: true, confirmationRevision: 4, data: [], staffFriends: {} })
  render(<Screen />)
  expect(await screen.findByText(/テスト送信先がまだ登録されていません/)).toBeTruthy()
})

it('変えられない人には、読み込みも項目も出さない', () => {
  render(<Screen enabled={false} guide />)
  expect(menu('me')).toBeNull()
  expect(net.recipients).not.toHaveBeenCalled()
})

it('友だちから選んだ人は、もう一度入れる時に選び直せる', async () => {
  net.recipients.mockResolvedValue({ success: true, confirmationRevision: 4, data: [], staffFriends: { other: 'wrong-person' } })
  render(<Screen />)
  await waitFor(() => expect(menu('other').disabled).toBe(false))
  await act(async () => { fireEvent.click(menu('other')) })
  expect(net.update).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('見本の友だちを選ぶ'))
  await act(async () => { fireEvent.click([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === 'テスト送信先にする')!) })
  expect(net.update).toHaveBeenCalledWith('acc', ['picked'], { staffId: 'other', friendId: 'picked' }, 4)
})

it('ユーザーと結び付いていない登録も、窓から来た時に外せる', async () => {
  net.recipients.mockResolvedValue({ success: true, confirmationRevision: 4, data: people('friend-me', 'old'), staffFriends: {} })
  render(<Screen guide />)
  const remove = await screen.findByText('oldさんを外す')
  await act(async () => { fireEvent.click(remove) })
  expect(net.update).toHaveBeenCalledWith('acc', ['friend-me'], undefined, 4)
})

it('ブロックした人と、止めた人の登録は、いつでも見えて外せる', async () => {
  net.recipients.mockResolvedValue({ success: true, confirmationRevision: 4, data: people('friend-me', 'friend-left'), unreachable: [{ id: 'friend-blocked', displayName: '届かない' }], leftFriendIds: ['friend-left'], staffFriends: { gone: 'friend-left' } })
  render(<Screen />)
  expect(await screen.findByText(/ブロックしているため、テストが届かない人/)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByText('friend-leftさんを外す')) })
  expect(net.update).toHaveBeenLastCalledWith('acc', ['friend-me', 'friend-blocked'], undefined, 4)
  await act(async () => { fireEvent.click(screen.getByText('届かないさんを外す')) })
  expect(net.update).toHaveBeenLastCalledWith('acc', ['friend-me', 'friend-left'], undefined, 4)
})

it('自分がブロックしている時は、受け取れるとは言わない', async () => {
  net.recipients.mockResolvedValue({ success: true, confirmationRevision: 4, data: [], unreachable: [{ id: 'friend-me', displayName: '太郎' }], staffFriends: {} })
  render(<Screen guide />)
  expect(await screen.findByText('太郎さんを外す')).toBeTruthy()
  expect(screen.queryByText(/自分のLINEで受け取れます/)).toBeNull()
})
