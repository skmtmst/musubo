// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const plans = vi.hoisted(() => ({ list: vi.fn(), grant: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', () => ({ bookingPassPlansApi: plans }))
const api = vi.hoisted(() => ({ operate: vi.fn(), grant: vi.fn() }))
vi.mock('@/lib/api/helpers/booking-entitlements', () => ({ bookingEntitlementsApi: api }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: async () => ({ success: true, data: [{ id: 'account-a', name: '確認用の店' }] }) }))
vi.mock('@/lib/use-running-version', () => ({ useRunningVersion: () => ({ detail: { deploy_env: 'staging' }, statusText: '' }) }))
import { EntitlementDialog } from './entitlements'

plans.list.mockResolvedValue({ data: { items: [], total: 0 } })
afterEach(() => { cleanup(); vi.clearAllMocks() })
const ticket = { id: 'ticket-1', name: 'カット券', kind: 'ticket', remaining: 5, expires_at: '2027-01-01T00:00:00.000Z', version: 3, status: 'active' }
const initial = { action: 'revoke', id: 'ticket-1' } as const
const props = { open: true, initial, accountId: 'account-a', friendId: 'friend-a', friendName: '確認用の友だち', items: [ticket] as never, onClose: () => {}, onDone: () => {} }

it('取消の窓に本人・アカウント・環境を表示する', async () => {
  render(<EntitlementDialog {...props} />)
  const dialog = await screen.findByRole('dialog', { name: '回数券を手で入れる' })
  expect(dialog.textContent).toContain('確認用の友だち')
  expect(dialog.textContent).toContain('LINEアカウント')
  expect(dialog.textContent).toContain('環境')
})

it('アカウントが変わったら古い窓から取り消さない', async () => {
  const view = render(<EntitlementDialog {...props} />)
  const dialog = await screen.findByRole('dialog', { name: '回数券を手で入れる' })
  fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '返金のため' } })
  view.rerender(<EntitlementDialog {...props} accountId="account-b" />)
  const stale = screen.queryByRole('dialog', { name: '回数券を手で入れる' })
  if (stale) fireEvent.click(within(stale).getByRole('button', { name: '取り消す' }))
  await waitFor(() => expect(api.operate).not.toHaveBeenCalled())
})

it('表示中に回数券の版が変わったら新しい版を使って取り消さない', async () => {
  const view = render(<EntitlementDialog {...props} />)
  const dialog = await screen.findByRole('dialog', { name: '回数券を手で入れる' })
  fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '返金のため' } })
  view.rerender(<EntitlementDialog {...props} items={[{ ...ticket, version: 4 }] as never} />)
  fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }))
  await waitFor(() => expect(api.operate.mock.calls.every(call => call[2].expectedVersion !== 4)).toBe(true))
})

it('確認したアカウントと版を指定して回数券を取り消す', async () => {
  api.operate.mockResolvedValue({ success: true })
  render(<EntitlementDialog {...props} />)
  const dialog = await screen.findByRole('dialog', { name: '回数券を手で入れる' })
  fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '返金のため' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }))
  await waitFor(() => expect(api.operate).toHaveBeenCalledWith('account-a', 'ticket-1', { action: 'revoke', expectedVersion: 3, reason: '返金のため' }, expect.any(String)))
})

it('アカウントを元に戻しても古い取消窓を復活させない', async () => {
  const view = render(<EntitlementDialog {...props} />)
  await screen.findByRole('dialog', { name: '回数券を手で入れる' })
  view.rerender(<EntitlementDialog {...props} accountId="account-b" />)
  view.rerender(<EntitlementDialog {...props} />)
  expect(screen.queryByRole('dialog', { name: '回数券を手で入れる' })).toBeNull()
})

it('販売中の券を選んで渡し、同じ再送だけ同じキーを使う', async () => {
 plans.list.mockResolvedValue({ data: { items: [{ id: 'plan-a', name: '店頭券', status: 'on_sale', kind: 'ticket', count: 10, validDays: 180, targetKind: 'store_checkout', menuIds: [] }], total: 1 } })
 plans.grant.mockRejectedValue(new Error('offline'))
 render(<EntitlementDialog {...props} initial={{ action: 'give', id: '__new__' }} />)
 const dialog = await screen.findByRole('dialog')
 await screen.findByText('渡した日から 180 日')
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '店頭購入' } })
 const button = within(dialog).getByRole('button', { name: '回数券を渡す' })
 fireEvent.click(button)
 await waitFor(() => expect(plans.grant).toHaveBeenCalledTimes(1))
 await screen.findByRole('alert')
 fireEvent.click(button)
 await waitFor(() => expect(plans.grant).toHaveBeenCalledTimes(2))
 expect(plans.grant.mock.calls[0]).toEqual(['account-a', 'plan-a', 'friend-a', '店頭購入', expect.any(String)])
 expect(plans.grant.mock.calls[1][4]).toBe(plans.grant.mock.calls[0][4])
 await screen.findByRole('alert')
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '紙から移行' } })
 fireEvent.click(button)
 await waitFor(() => expect(plans.grant).toHaveBeenCalledTimes(3))
 expect(plans.grant.mock.calls[2][4]).not.toBe(plans.grant.mock.calls[0][4])
})

it('閲覧のみでは付与窓を開かず送信しない', () => {
 render(<EntitlementDialog {...props} canEdit={false} initial={{ action: 'give', id: '__new__' }} />)
 expect(screen.queryByRole('dialog')).toBeNull()
 expect(plans.grant).not.toHaveBeenCalled()
})

it('別の付与窓では同じ入力にも別のキーを発行する', async () => {
 plans.list.mockResolvedValue({ data: { items: [{ id: 'plan-a', name: '券', status: 'on_sale', kind: 'ticket', count: 10, validDays: 180, menuIds: [] }], total: 1 } })
 plans.grant.mockRejectedValue(new Error('offline'))
 const initial = { action: 'give', id: '__new__' } as const
 const view = render(<EntitlementDialog {...props} initial={initial} />)
 async function submit() {
  const dialog = await screen.findByRole('dialog')
  await screen.findByText('渡した日から 180 日')
  fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '店頭購入' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '回数券を渡す' }))
  await screen.findByRole('alert')
 }
 await submit()
 view.rerender(<EntitlementDialog {...props} initial={initial} open={false} />)
 view.rerender(<EntitlementDialog {...props} initial={initial} />)
 await submit()
 expect(plans.grant.mock.calls).toHaveLength(2)
 expect(plans.grant.mock.calls[1][4]).not.toBe(plans.grant.mock.calls[0][4])
})

const salePlan = { id: 'plan-a', name: '店頭券', status: 'on_sale', kind: 'ticket', count: 10, validDays: 180, targetKind: 'store_checkout', menuIds: [] }

it('持っている券の回数を足す窓は、販売中の券があっても新しい券を渡さない', async () => {
 plans.list.mockResolvedValue({ data: { items: [salePlan], total: 1 } })
 api.operate.mockResolvedValue({ success: true })
 render(<EntitlementDialog {...props} initial={{ action: 'give', id: 'ticket-1' }} />)
 const dialog = await screen.findByRole('dialog')
 await waitFor(() => expect(within(dialog).queryByLabelText('販売中の券を読み込んでいます')).toBeNull())
 fireEvent.change(within(dialog).getByLabelText('回数'), { target: { value: '3' } })
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '買い足し' } })
 fireEvent.click(within(dialog).getByRole('button', { name: '回数券を渡す' }))
 await waitFor(() => expect(api.operate).toHaveBeenCalledWith('account-a', 'ticket-1', { action: 'adjust', expectedVersion: 3, reason: '買い足し', remaining: 8 }, expect.any(String)))
 expect(plans.grant).not.toHaveBeenCalled()
 expect(api.grant).not.toHaveBeenCalled()
})

it('販売中の券を読み込めなくても、持っている券には回数を足せる', async () => {
 plans.list.mockRejectedValue(new Error('offline'))
 api.operate.mockResolvedValue({ success: true })
 render(<EntitlementDialog {...props} initial={{ action: 'give', id: 'ticket-1' }} />)
 const dialog = await screen.findByRole('dialog')
 await within(dialog).findByText('販売中の券を読み込めませんでした')
 fireEvent.change(within(dialog).getByLabelText('回数'), { target: { value: '1' } })
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '買い足し' } })
 fireEvent.click(within(dialog).getByRole('button', { name: '回数券を渡す' }))
 await waitFor(() => expect(api.operate).toHaveBeenCalledTimes(1))
})

it('販売中の券がそろうまで手で入れる欄を出さず、渡すこともできない', async () => {
 let finish: (value: unknown) => void = () => {}
 plans.list.mockReturnValue(new Promise((resolve) => { finish = resolve }))
 render(<EntitlementDialog {...props} initial={{ action: 'give', id: '__new__' }} />)
 const dialog = await screen.findByRole('dialog')
 expect(within(dialog).getByLabelText('販売中の券を読み込んでいます')).toBeTruthy()
 for (const label of ['回数券の名前', '回数', '期限', '理由']) expect(within(dialog).queryByLabelText(label)).toBeNull()
 fireEvent.click(within(dialog).getByRole('button', { name: '回数券を渡す' }))
 finish({ data: { items: [salePlan], total: 1 } })
 await screen.findByText('渡した日から 180 日')
 expect(within(dialog).getByLabelText('理由')).toBeTruthy()
 expect(api.grant).not.toHaveBeenCalled()
 expect(plans.grant).not.toHaveBeenCalled()
})

it('読み込めずに手で入れ始めた内容は、読み直しても販売中の券に替わらない', async () => {
 plans.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { items: [salePlan], total: 1 } })
 render(<EntitlementDialog {...props} initial={{ action: 'give', id: '__new__' }} />)
 const dialog = await screen.findByRole('dialog')
 await within(dialog).findByText('販売中の券を読み込めませんでした')
 fireEvent.change(within(dialog).getByLabelText('回数券の名前'), { target: { value: '紙の3回券' } })
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '紙の引き継ぎ' } })
 fireEvent.click(within(dialog).getByRole('button', { name: /読み込む|試す/ }))
 await waitFor(() => expect(plans.list).toHaveBeenCalledTimes(2))
 await waitFor(() => expect((within(dialog).getByLabelText('回数券の名前') as HTMLInputElement).value).toBe('紙の3回券'))
 expect(within(dialog).queryByText('渡した日から 180 日')).toBeNull()
 fireEvent.click(within(dialog).getByRole('button', { name: '回数券を渡す' }))
 expect(plans.grant).not.toHaveBeenCalled()
})

it.each([
 ['別の券を読んだ', () => Promise.resolve({ data: { items: [{ ...salePlan, id: 'plan-old', name: '1回目の券', validDays: 30 }], total: 1 } })],
 ['0件', () => Promise.resolve({ data: { items: [], total: 0 } })],
 ['読み込みに失敗', () => Promise.reject(new Error('offline'))],
])('窓をもう一度開くと、読み込んだ販売中の券を選ぶ（1回目：%s）', async (_label, first) => {
 let finish: (value: unknown) => void = () => {}
 plans.list.mockImplementationOnce(first).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
 plans.grant.mockResolvedValue({ success: true })
 const initial = { action: 'give', id: '__new__' } as const
 const view = render(<EntitlementDialog {...props} initial={initial} />)
 await waitFor(() => expect(screen.queryByLabelText('販売中の券を読み込んでいます')).toBeNull())
 view.rerender(<EntitlementDialog {...props} initial={initial} open={false} />)
 view.rerender(<EntitlementDialog {...props} initial={initial} />)
 const dialog = await screen.findByRole('dialog')
 expect(within(dialog).getByLabelText('販売中の券を読み込んでいます')).toBeTruthy()
 expect(within(dialog).queryByLabelText('理由')).toBeNull()
 finish({ data: { items: [salePlan], total: 1 } })
 await within(dialog).findByText('渡した日から 180 日')
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '店頭購入' } })
 fireEvent.click(within(dialog).getByRole('button', { name: '回数券を渡す' }))
 await waitFor(() => expect(plans.grant).toHaveBeenCalledWith('account-a', 'plan-a', 'friend-a', '店頭購入', expect.any(String)))
})

it('券を選んだ後に残りを直すへ切り替えると、持っている券を対象にする', async () => {
 plans.list.mockResolvedValue({ data: { items: [salePlan], total: 1 } })
 api.operate.mockResolvedValue({ success: true })
 render(<EntitlementDialog {...props} initial={{ action: 'give', id: '__new__' }} />)
 const dialog = await screen.findByRole('dialog')
 await screen.findByText('渡した日から 180 日')
 fireEvent.click(within(dialog).getByRole('radio', { name: /残りを直す/ }))
 fireEvent.change(within(dialog).getByLabelText('回数'), { target: { value: '2' } })
 fireEvent.change(within(dialog).getByLabelText('理由'), { target: { value: '数え違い' } })
 fireEvent.click(within(dialog).getByRole('button', { name: '残りを編集する' }))
 await waitFor(() => expect(api.operate).toHaveBeenCalledWith('account-a', 'ticket-1', { action: 'adjust', expectedVersion: 3, reason: '数え違い', remaining: 2 }, expect.any(String)))
 expect(plans.grant).not.toHaveBeenCalled()
})
