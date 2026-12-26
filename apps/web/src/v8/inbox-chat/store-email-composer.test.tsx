// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/lib/api'
import StoreEmailComposer, { fillCustomerName } from './store-email-composer'

vi.mock('@/components/chats/template-picker', () => ({ default: ({ open, onPick }: { open: boolean; onPick: (text: string) => void }) => open ? <button type="button" onClick={() => onPick('{{name}}さま、ありがとうございます。')}>見本のテンプレート</button> : null }))
const reply = { recipientEmail: 'customer@example.org', senderEmail: 'shop@example.org', fromName: '見本のお店', differsFromSender: false }
let scopes = 0
const setup = (extra: Partial<Parameters<typeof StoreEmailComposer>[0]> = {}) => {
  const onSent = vi.fn()
  const props = { accountId: 'A', threadId: 'T', scope: `scope-${++scopes}`, customerName: '見本', reply, onSent, ...extra }
  return { onSent, props, view: render(<StoreEmailComposer {...props} />) }
}
const box = () => screen.getByRole('textbox', { name: 'メールの返信を入力' }) as HTMLTextAreaElement
const sendButton = () => screen.getByRole('button', { name: /メールを送る|送信中/ })
const type = (value: string) => fireEvent.change(box(), { target: { value } })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('宛先と差出人を見せ、文を入れてから1回だけ送り、送れたら欄を空にする', async () => {
  let finish!: (value: { success: true; data: never }) => void
  const send = vi.spyOn(api.accountEmail, 'reply').mockImplementation(() => new Promise((resolve) => { finish = resolve as typeof finish }))
  const { onSent } = setup()
  expect(screen.getByText(/customer@example\.org/)).toBeTruthy()
  expect(screen.getByText(/shop@example\.org/)).toBeTruthy()
  fireEvent.click(sendButton())
  expect(send).not.toHaveBeenCalled()
  type(' お返事です ')
  fireEvent.click(sendButton()); fireEvent.click(sendButton())
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith('A', 'T', { text: 'お返事です', requestId: expect.any(String) })
  await act(async () => finish({ success: true, data: null as never }))
  expect(box().value).toBe('')
  expect(onSent).toHaveBeenCalledTimes(1)
})

it('届いたか分からない失敗では同じ印のまま押し直し、断られた時と文を変えた時は新しい印にする', async () => {
  const send = vi.spyOn(api.accountEmail, 'reply').mockRejectedValue(new Error('network'))
  setup()
  type('同じ文')
  fireEvent.click(sendButton())
  await screen.findByRole('alert')
  expect(box().value).toBe('同じ文')
  fireEvent.click(sendButton())
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  const id = (index: number) => send.mock.calls[index][2].requestId
  expect(id(1)).toBe(id(0))
  await screen.findByRole('alert')
  send.mockRejectedValueOnce(new ApiError(409, 'x', 'SENDING'))
  fireEvent.click(sendButton())
  expect(await screen.findByText(/まだ送っています/)).toBeTruthy()
  expect(box().value).toBe('同じ文')
  send.mockRejectedValue(new ApiError(409, 'refused'))
  fireEvent.click(sendButton())
  await waitFor(() => expect(send).toHaveBeenCalledTimes(4))
  expect(id(3)).toBe(id(0))
  await screen.findByRole('alert')
  fireEvent.click(sendButton())
  await waitFor(() => expect(send).toHaveBeenCalledTimes(5))
  expect(id(4)).not.toBe(id(0))
})

it('ほかの会話へ移って戻っても、書きかけと印を残す', () => {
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
