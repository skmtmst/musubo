// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestUnsavedAction } from '@/lib/unsaved-action'

const h = vi.hoisted(() => ({
  connection: vi.fn(), verify: vi.fn(), issue: vi.fn(), disconnect: vi.fn(), login: vi.fn(), refreshAccounts: vi.fn(), accounts: [],
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => h }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/lib/api', async (original) => ({ ...await original<object>(), api: { accountEmail: h } }))
import { ApiError } from '@/lib/api'
import MailConnect from './mail-connect'

const data = (status: string, extra: object = {}) => ({ success: true, data: { status, canReply: false, address: null, mailbox: null, forwardingConfirmation: null, ...extra } })
const forward = { address: 'inbox-fixture@example.org', mailbox: 'shop@example.org', connectionId: 'c-1', method: 'forward' }
const byLogin = { mailbox: 'shop@example.org', connectionId: 'c-1', method: 'login', provider: 'domain', canReply: true, replyFromName: '見本のお店' }
const open = (extra: Partial<Parameters<typeof MailConnect>[0]> = {}) => {
  const props = { accountId: 'store-a', canManage: true, lockedReason: '管理者へ依頼してください', onChanged: vi.fn(), onClose: vi.fn(), ...extra }
  render(<MailConnect {...props} />)
  return props
}
const button = (name: string) => screen.findByRole('button', { name })
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const fill = (id: string, value: string) => fireEvent.change(input(id), { target: { value } })
beforeEach(() => { vi.clearAllMocks(); h.connection.mockResolvedValue(data('disconnected')) })
afterEach(cleanup)

it('独自ドメインのアドレスとパスワードでつなぎ、つながったら返信の差出人を見せる', async () => {
  h.login.mockResolvedValue(data('connected', byLogin))
  const { onChanged } = open()
  fireEvent.click(await screen.findByRole('radio', { name: '独自ドメイン' }))
  fill('connect-mail-address', ' shop@example.org ')
  fireEvent.click(await button('つなぐ'))
  expect(await screen.findByText('パスワードを入力してください。')).toBeTruthy()
  expect(h.login).not.toHaveBeenCalled()
  fill('connect-mail-password', 'mihon-only')
  const connect = await button('つなぐ')
  fireEvent.click(connect); fireEvent.click(connect)
  expect(h.login).toHaveBeenCalledTimes(1)
  expect(h.login).toHaveBeenCalledWith('store-a', { provider: 'domain', address: 'shop@example.org', password: 'mihon-only' })
  expect(await screen.findByText('返信の差出人：見本のお店')).toBeTruthy()
  expect(input('connect-mail-password')).toBeNull()
  expect(onChanged).toHaveBeenCalled()
})

it('サーバーが見つからない時だけ、受信と送信のサーバー名を聞いて、もう一度つなぐ', async () => {
  h.login.mockRejectedValueOnce(new ApiError(422, 'x', 'SERVER_UNKNOWN')).mockResolvedValue(data('connected', byLogin))
  open()
  fireEvent.click(await screen.findByRole('radio', { name: '独自ドメイン' }))
  expect(input('connect-mail-imap')).toBeNull()
  fill('connect-mail-address', 'shop@example.org'); fill('connect-mail-password', 'mihon-only')
  fireEvent.click(await button('つなぐ'))
  expect(await screen.findByText(/メールのサーバーが見つかりませんでした/)).toBeTruthy()
  fill('connect-mail-imap', 'imap.example.org'); fill('connect-mail-smtp', 'smtp.example.org')
  fireEvent.click(await button('つなぐ'))
  await waitFor(() => expect(h.login).toHaveBeenLastCalledWith('store-a', expect.objectContaining({ imapHost: 'imap.example.org', smtpHost: 'smtp.example.org' })))
})

it('Gmail で断られたら、アプリパスワードを入れるように伝え、転送の逃げ道も出す', async () => {
  h.login.mockRejectedValue(new ApiError(422, 'x', 'LOGIN_REFUSED'))
  open()
  expect((await screen.findByRole('link', { name: /アプリパスワードの画面を開く/ })).getAttribute('href')).toBe('https://myaccount.google.com/apppasswords')
  fill('connect-mail-address', 'shop@gmail.com'); fill('connect-mail-password', 'mihon-only')
  fireEvent.click(await button('つなぐ'))
  expect(await screen.findByText(/上で作ったアプリパスワードを入れてください/)).toBeTruthy()
  fireEvent.click(await button('転送で受け取る（読むだけ）'))
  expect(input('connect-mailbox').value).toBe('shop@gmail.com')
})

it('Outlook は転送だけに進め、専用のアドレスを1回だけ出す', async () => {
  let finish!: (value: unknown) => void
  h.issue.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  open()
  fireEvent.click(await screen.findByRole('radio', { name: 'Outlook' }))
  expect(input('connect-mail-password')).toBeNull()
  fireEvent.click(await button('転送でつなぐ'))
  fill('connect-mailbox', 'shop@example.org')
  const next = await button('次へ')
  fireEvent.click(next); fireEvent.click(next)
  expect(h.issue).toHaveBeenCalledTimes(1)
  await act(async () => finish(data('setup', forward)))
  expect(await screen.findByText('inbox-fixture@example.org')).toBeTruthy()
})

it('転送の確認コードとメール別の手順を出し、確認メールを送れる', async () => {
  h.connection.mockResolvedValue(data('setup', { ...forward, forwardingConfirmation: '12345678' }))
  h.verify.mockResolvedValue(data('pending', forward))
  open()
  expect(await screen.findByText('12345678')).toBeTruthy()
  expect(screen.queryByDisplayValue('12345678')).toBeNull()
  expect(screen.queryByText('任意')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Yahoo!' }))
  expect(screen.getByText(/IMAP\/POP\/SMTP/)).toBeTruthy()
  fireEvent.click(await button('確認メールを送る'))
  expect(h.verify).toHaveBeenCalledWith('store-a')
  expect(await button('確認メールを送り直す')).toBeTruthy()
})

it.each([
  ['Gmail の確認コード', '34567891', '確認コードをコピー'],
  ['確認用の URL', 'https://mail-settings.example.com/verify?forward=inbox-fixture%40example.org&token=mihon-0001', '確認用の URLをコピー'],
])('%sは文字で出し、コピーするとその値そのものになる', async (_label, confirmation, name) => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  h.connection.mockResolvedValue(data('setup', { ...forward, forwardingConfirmation: confirmation }))
  open()
  const copy = await button(name)
  expect(screen.getByTitle(confirmation)).toBeTruthy()
  await act(async () => { fireEvent.click(copy) })
  expect(writeText).toHaveBeenCalledWith(confirmation)
})

it('入れなくなったら理由を出し、アドレスは変えずにパスワードだけ入れ直す', async () => {
  h.connection.mockResolvedValue(data('connected', { ...byLogin, issue: 'login_failed', canReply: false }))
  open()
  expect(await screen.findByText('お店のメールアドレス：shop@example.org')).toBeTruthy()
  expect(input('connect-mail-address')).toBeNull()
  expect(input('connect-mail-password')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /転送で/ })).toBeNull()
})

it('しばらく読めていない時は「つながりました」と見せず、入れ直しへ進める', async () => {
  h.connection.mockResolvedValue(data('connected', { ...byLogin, issue: 'unreachable' }))
  open()
  expect(await screen.findByText('しばらくお店のメールを読めていません')).toBeTruthy()
  expect(screen.queryByText(/メールとつながりました/)).toBeNull()
  fireEvent.click(await button('パスワードを入れ直す'))
  expect(input('connect-mail-password')).toBeTruthy()
})

it('解除は確かめてから、見ていた接続だけを解除する', async () => {
  h.connection.mockResolvedValue(data('connected', byLogin))
  h.disconnect.mockResolvedValue(data('revoked'))
  open()
  fireEvent.click(await button('連携を解除'))
  expect(screen.getByText(/預かったパスワードは消します/)).toBeTruthy()
  expect(h.disconnect).not.toHaveBeenCalled()
  fireEvent.click(await button('解除する'))
  await waitFor(() => expect(h.disconnect).toHaveBeenCalledWith('store-a', 'c-1'))
})

it('打ちかけのアドレスがある時だけ画面を離れる前に確かめ、続けるなら入力を残す', async () => {
  open()
  await button('つなぐ')
  const leave = vi.fn()
  act(() => requestUnsavedAction(leave))
  expect(leave).toHaveBeenCalledTimes(1)
  fill('connect-mail-address', 'shop@example.org')
  act(() => requestUnsavedAction(leave))
  expect(leave).toHaveBeenCalledTimes(1)
  fireEvent.click(await button('編集を続ける'))
  expect(input('connect-mail-address').value).toBe('shop@example.org')
  act(() => requestUnsavedAction(leave))
  fireEvent.click(await button('保存せずに移る'))
  expect(leave).toHaveBeenCalledTimes(2)
})

it('権限がない人には押せない形で理由を添え、アドレスは見せない', async () => {
  h.connection.mockResolvedValue(data('connected', byLogin))
  open({ canManage: false })
  expect(await screen.findByText('お店のメールアドレス：オーナーか管理者だけが見られます')).toBeTruthy()
  const stop = await button('連携を解除')
  expect(stop.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(stop)
  expect(screen.queryByText(/預かったパスワードは消します/)).toBeNull()
  cleanup()
  h.connection.mockResolvedValue(data('disconnected'))
  open({ canManage: false })
  await button('つなぐ')
  fill('connect-mail-address', 'shop@gmail.com'); fill('connect-mail-password', 'mihon-only')
  fireEvent.click(await button('つなぐ'))
  expect(h.login).not.toHaveBeenCalled()
})
