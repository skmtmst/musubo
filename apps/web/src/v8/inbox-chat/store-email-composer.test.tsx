// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/lib/api'
import StoreEmailComposer, { fillCustomerName } from './store-email-composer'
import { editStoreEmailReply, resendStoreEmailReply, useStoreEmailDraft } from './use-store-email-draft'

vi.mock('@/components/chats/template-picker', () => ({ default: ({ open, onPick }: { open: boolean; onPick: (text: string) => void }) => open ? <button type="button" onClick={() => onPick('{{name}}さま、ありがとうございます。')}>見本のテンプレート</button> : null }))
const reply = { recipientEmail: 'customer@example.org', senderEmail: 'shop@example.org', fromName: '見本のお店', differsFromSender: false }
let scopes = 0
const setup = (extra: Partial<Parameters<typeof StoreEmailComposer>[0]> = {}) => {
  const props = { accountId: 'A', threadId: 'T', scope: `scope-${++scopes}`, customerName: '見本', reply, ...extra }
  return { props, view: render(<StoreEmailComposer {...props} />), draft: renderHook(() => useStoreEmailDraft(props.scope)[0]).result }
}
const box = () => screen.getByRole('textbox', { name: 'メールの返信を入力' }) as HTMLTextAreaElement
const sendButton = () => screen.getByRole('button', { name: 'メールを送る' })
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const ok = (messageId = 'm1') => ({ success: true as const, data: { messageId, sendStatus: 'sent' as const } })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

it('宛先と差出人を見せ、押すとすぐ欄を空にして1回だけ送る', async () => {
  const send = vi.spyOn(api.accountEmail, 'reply').mockResolvedValue(ok())
  const { draft } = setup()
  expect(screen.getByText(/customer@example\.org/)).toBeTruthy()
  expect(screen.getByText(/shop@example\.org/)).toBeTruthy()
  fireEvent.click(sendButton())
  expect(send).not.toHaveBeenCalled()
  type(' お返事です ')
  fireEvent.click(sendButton()); fireEvent.click(sendButton())
  expect(box().value).toBe('')
  expect(draft.current.replies).toMatchObject([{ text: 'お返事です', status: 'sending' }])
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith('A', 'T', { text: 'お返事です', requestId: expect.any(String) })
  await waitFor(() => expect(draft.current.replies).toMatchObject([{ status: 'sent', messageId: 'm1' }]))
})

it('通信が切れた時と、まだ送っている時は、同じ印で確かめ直し、2通にしない', async () => {
  vi.useFakeTimers()
  const send = vi.spyOn(api.accountEmail, 'reply').mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new ApiError(409, 'x', 'SENDING')).mockResolvedValue(ok())
  const { draft } = setup()
  type('同じ文')
  fireEvent.click(sendButton())
  await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
  expect(draft.current.replies[0].status).toBe('sending')
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
  expect(draft.current.replies[0].status).toBe('sent')
  expect(new Set(send.mock.calls.map((call) => call[2].requestId)).size).toBe(1)
  expect(send).toHaveBeenCalledTimes(3)
})

it('結果が分からないままなら、書き直しをさせず、同じ印で送り直せる', async () => {
  vi.useFakeTimers()
  const send = vi.spyOn(api.accountEmail, 'reply').mockRejectedValue(new Error('network'))
  const { draft, props } = setup()
  type('同じ文')
  fireEvent.click(sendButton())
  await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
  expect(draft.current.replies[0]).toMatchObject({ status: 'failed', uncertain: true })
  expect(screen.getByRole('alert').textContent).toContain('同じ返信は2通届きません')
  send.mockResolvedValue(ok())
  await act(async () => { resendStoreEmailReply(props, draft.current.replies[0]); await vi.advanceTimersByTimeAsync(1) })
  expect(draft.current.replies[0].status).toBe('sent')
  expect(new Set(send.mock.calls.map((call) => call[2].requestId)).size).toBe(1)
})

it('断られた返信は理由を出し、文を入力欄に戻して直せる', async () => {
  vi.spyOn(api.accountEmail, 'reply').mockRejectedValue(new ApiError(429, 'x', 'DAILY_LIMIT'))
  const { draft, props } = setup()
  type('お返事です')
  fireEvent.click(sendButton())
  expect((await screen.findByRole('alert')).textContent).toContain('200通送りました')
  expect(draft.current.replies[0]).toMatchObject({ status: 'failed', uncertain: false })
  act(() => editStoreEmailReply(props.scope, draft.current.replies[0]))
  expect(box().value).toBe('お返事です')
  expect(draft.current.replies).toEqual([])
})

it('ほかの会話へ移って戻っても、書きかけを残す', () => {
  const { props, view } = setup()
  type('書きかけ')
  view.unmount()
  const other = render(<StoreEmailComposer {...props} scope="other" />)
  expect(box().value).toBe('')
  other.unmount()
  render(<StoreEmailComposer {...props} />)
  expect(box().value).toBe('書きかけ')
})

it('テンプレートの名前を置き換え、置き換えられない印が残っていたら送らない', async () => {
  const send = vi.spyOn(api.accountEmail, 'reply')
  setup()
  fireEvent.click(screen.getByRole('button', { name: 'テンプレートを選択' }))
  fireEvent.click(screen.getByRole('button', { name: '見本のテンプレート' }))
  expect(box().value).toBe('見本さま、ありがとうございます。')
  type('{{coupon}} をどうぞ')
  fireEvent.click(sendButton())
  expect((await screen.findByRole('alert')).textContent).toContain('「{{coupon}}」が残っています')
  expect(send).not.toHaveBeenCalled()
  expect(fillCustomerName('{{ name }}へ', null)).toBe('お客さまへ')
})

it('差出人と違う宛先は先に知らせ、権限がない人は押せない', () => {
  const send = vi.spyOn(api.accountEmail, 'reply')
  setup({ reply: { ...reply, recipientEmail: 'other@example.net', differsFromSender: true }, lockedReason: '閲覧のみです' })
  expect(screen.getByText(/差出人とは別のアドレス（other@example\.net）に返信します/)).toBeTruthy()
  expect(box().disabled).toBe(true)
  expect(sendButton().getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(sendButton())
  expect(send).not.toHaveBeenCalled()
})
