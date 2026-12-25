// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import MailForwardDialog, { gmailFilterUrl } from './mail-forward-dialog'
import type { MediaVerification } from './media-verification-card'

const ADDRESS = 'r-mihon@r.example.test'
const verification = (status: MediaVerification['status'], url: string | null = 'https://mail-settings.google.com/mail/vf-mihon'): MediaVerification => ({
  id: 'v1', method: 'link', status, pin: null, url, requester: 'shop.mihon@gmail.com', receivedAt: '2026-12-24T07:00:00Z', expiresAt: null, startedAt: null, connectedAt: null,
})
type Props = Parameters<typeof MailForwardDialog>[0]
const handlers = () => ({ onIssue: vi.fn(), onRetry: vi.fn(), onRefresh: vi.fn(), onStart: vi.fn(), onClose: vi.fn(), onSaveStoreCode: vi.fn(async () => undefined) })
const view = (props: Partial<Props> = {}) => {
  const calls = handlers()
  const element = (next: Partial<Props>) => <MailForwardDialog open intake={{ status: 'ready', address: ADDRESS }} connected={false} issuing={false} {...calls} {...next} />
  const result = render(element(props))
  return { calls, update: (next: Partial<Props>) => result.rerender(element(next)) }
}
const steps = () => screen.getAllByRole('listitem').filter((item) => item.getAttribute('aria-current') === 'step').map((item) => item.querySelector('strong')?.parentElement?.textContent)
const writeText = vi.fn(async () => undefined)

beforeEach(() => { vi.useFakeTimers(); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } }) })
afterEach(() => { cleanup(); vi.useRealTimers(); writeText.mockClear() })

it('いま行う手順だけを開き、確認メール・確認中で次へ進む', () => {
  const { calls, update } = view()
  expect(steps()).toEqual(['Gmail に転送先を足す'])
  fireEvent.click(screen.getByRole('link', { name: /コピーして Gmail を開く/ }))
  expect(writeText).toHaveBeenCalledWith(ADDRESS)

  update({ verification: verification('waiting') })
  expect(steps()).toEqual(['転送を確認する'])
  expect(screen.getByText('shop.mihon@gmail.com')).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: /確認ページを開く/ }))
  expect(calls.onStart).toHaveBeenCalledWith('v1')

  update({ verification: verification('checking') })
  expect(steps()).toEqual(['転送を確認する確認中', '一休のメールだけを転送する', '届くか確かめる'])
  expect(screen.getByRole('link', { name: /確認ページをもう一度開く/ })).toBeTruthy()
  expect(screen.getByRole('link', { name: /もう一度 Gmail を開く/ }).getAttribute('href')).toBe(gmailFilterUrl('shop.mihon@gmail.com'))
})

it('期限切れは最初に戻り、転送先を足してある店は先へ進める', () => {
  const { update } = view({ verification: verification('expired', null) })
  expect(steps()).toEqual(['Gmail に転送先を足す'])
  expect(screen.getByText(/確認の期限が切れました/)).toBeTruthy()
  update({ verification: verification('checking', null) })
  expect(steps()).toEqual(['Gmail に転送先を足す'])
  expect(screen.getByText(/確認の期限が切れました/)).toBeTruthy()
  update({})
  fireEvent.click(screen.getByRole('button', { name: '転送先はもう足してある' }))
  expect(steps()).toEqual(['一休のメールだけを転送する', '届くか確かめる'])
})

it('アドレスの読み込み中と失敗では発行を出さない', () => {
  const { calls, update } = view({ intake: { status: 'loading' } })
  expect(screen.queryByRole('button', { name: '取り込みアドレスを発行する' })).toBeNull()
  update({ intake: { status: 'error' } })
  expect(screen.queryByRole('button', { name: '取り込みアドレスを発行する' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  expect(calls.onRetry).toHaveBeenCalledOnce()
  update({ intake: { status: 'none' } })
  fireEvent.click(screen.getByRole('button', { name: '取り込みアドレスを発行する' }))
  expect(calls.onIssue).toHaveBeenCalledOnce()
})

it('つながるまで読み直し、つながった後は止める', () => {
  const { calls, update } = view()
  vi.advanceTimersByTime(30_000)
  expect(calls.onRefresh).toHaveBeenCalledTimes(3)
  update({ connected: true, lastReceived: '12/24 17:00' })
  vi.advanceTimersByTime(30_000)
  expect(calls.onRefresh).toHaveBeenCalledTimes(3)
  expect(screen.getByText(/一休とつながりました/)).toBeTruthy()
  expect(screen.queryByText(/別の Gmail から/)).toBeNull()
  update({ connected: true, verification: verification('connected') })
  expect(screen.getByText(/別の Gmail から/)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: /確認ページを開く/ }))
  expect(calls.onStart).toHaveBeenCalledWith('v1')
  update({ connected: true, verification: { ...verification('connected'), startedAt: '2026-12-24T07:10:00Z' } })
  expect(screen.getByRole('link', { name: /確認ページをもう一度開く/ })).toBeTruthy()
})

it('Outlook とそのほかは、差出人と転送先を写せる', () => {
  view()
  for (const name of ['Outlook', 'ほか']) {
    fireEvent.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('button', { name: '一休の差出人をコピー' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '取り込みアドレスをコピー' })).toBeTruthy()
    expect(steps()).toEqual(['一休のメールだけを転送する', '届くか確かめる'])
  }
})

it('Yahoo!メールは転送させず、Gmail の手順へ案内する', () => {
  view()
  fireEvent.click(screen.getByRole('button', { name: 'Yahoo!' }))
  expect(screen.queryByRole('button', { name: '取り込みアドレスをコピー' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Gmail の手順へ進む' }))
  expect(steps()).toEqual(['Gmail に転送先を足す'])
})

it('つながった後は店舗番号を直せる。数字以外と同じ番号は保存できない', async () => {
  vi.useRealTimers()
  const { calls, update } = view({ connected: true, storeCode: '100001' })
  const field = screen.getByRole('textbox', { name: '一休の店舗番号' }) as HTMLInputElement
  const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
  expect(field.value).toBe('100001')
  expect(save.disabled).toBe(true)
  fireEvent.change(field, { target: { value: '10a' } })
  expect(save.disabled).toBe(true)
  fireEvent.change(field, { target: { value: '１００００２' } })
  fireEvent.click(save)
  expect(calls.onSaveStoreCode).toHaveBeenCalledWith('100002')
  expect(await screen.findByText('店舗番号を保存しました。')).toBeTruthy()
  update({ connected: true, storeCode: '100002' })
  expect(field.value).toBe('100002')
  calls.onSaveStoreCode.mockRejectedValueOnce(new Error('x'))
  fireEvent.change(field, { target: { value: '100003' } })
  fireEvent.click(save)
  expect(await screen.findByText(/保存できませんでした/)).toBeTruthy()
  expect(field.value).toBe('100003')
})

it('店舗番号を入れかけの間だけ、画面側へ伝える（保存・元に戻す・閉じるで消える）', async () => {
  vi.useRealTimers()
  const onEditingChange = vi.fn()
  const { update } = view({ connected: true, storeCode: '100001', onEditingChange })
  const field = screen.getByRole('textbox', { name: '一休の店舗番号' })
  expect(onEditingChange).toHaveBeenLastCalledWith(false)
  fireEvent.change(field, { target: { value: '100002' } })
  expect(onEditingChange).toHaveBeenLastCalledWith(true)
  fireEvent.change(field, { target: { value: '100001' } })
  expect(onEditingChange).toHaveBeenLastCalledWith(false)
  fireEvent.change(field, { target: { value: '100002' } })
  update({ open: false, connected: true, storeCode: '100001', onEditingChange })
  expect(onEditingChange).toHaveBeenLastCalledWith(false)
})
