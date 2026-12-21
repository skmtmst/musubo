// @vitest-environment happy-dom
import { precheckChoice } from '@/test-utils/precheck-choice'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity, readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { ApiError } from '@/lib/api/transport/errors'
import AccountRegisterV8 from './register'
import { DRAFT_KEY } from './logic'
import { REGISTRATION_STYLE_KEY } from './use-registration-style'
import { registrationStorageKey } from './registration-storage'

const calls = vi.hoisted(() => ({ me: vi.fn(), connect: vi.fn(), check: vi.fn(), getStyle: vi.fn(), account: vi.fn(), receipt: vi.fn(), resume: vi.fn(), handover: vi.fn() }))
const push = vi.hoisted(() => vi.fn())
const onboardingAccess = vi.hoisted(() => vi.fn())
vi.mock('@/components/auth-guard', () => ({ useOnboardingAccess: onboardingAccess }))
vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  api: {
    staff: { me: calls.me },
    lineAccounts: { connect: calls.connect, connectCheck: calls.check, get: calls.account, registrationReceipt: calls.receipt, registrationResume: calls.resume, followerImportState: calls.handover },
  },
}))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: calls.getStyle } }))
vi.mock('next/navigation', async () => {
  const navigation = (await import('@/test-utils/navigation-mock')).navigationMock()
  const router = { ...navigation.useRouter(), push }
  return { ...navigation, useRouter: () => router }
})
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/hq/notice-line-register-dialog', () => ({ default: () => null }))

function identify(id = 'owner-a', tenantId = 'tenant-a') {
  const identity = { ...readStaffIdentity()!, id, tenantId }
  act(() => rememberStaffIdentity(identity))
  return identity
}
const draft = {
  step: 2, sub: 4, connectionStepsVersion: 4, precheckAt: 'done',
  precheck: { q1: 'yes', q2: 'no', q4: 'no' }, channelId: '123456789', providerId: '2000001',
  loginChannelId: '2000002',
}
const entrance = () => expect((precheckChoice('q1', 'はい') as HTMLInputElement).checked).toBe(false)

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); vi.clearAllMocks()
  onboardingAccess.mockReturnValue(false)
  verifiedStaffRole('owner'); identify()
  calls.me.mockImplementation(() => new Promise(() => {}))
  calls.account.mockResolvedValue({ success: true, data: { id: 'own-account', name: '接続待ちのアカウント', basicId: '@fixture' } })
  calls.getStyle.mockResolvedValue({ success: true, data: { style: 'standard', styleSelected: false, version: 0 } })
  calls.resume.mockResolvedValue({ success: false })
  calls.handover.mockResolvedValue({ success: true, data: { phase: 'not_started' } })
  calls.receipt.mockResolvedValue({ success: true, data: { status: 'waiting', receivedAt: null } })
})
afterEach(() => { cleanup(); clearToastsForTest(); forgetStaffIdentity(); vi.useRealTimers(); vi.restoreAllMocks() })

it('共通キーに途中の手順と作成済みIDが残っていても、新しい登録は最初の質問から始まる', () => {
  const legacy = JSON.stringify(draft)
  localStorage.setItem(DRAFT_KEY, legacy)
  sessionStorage.setItem(REGISTRATION_STYLE_KEY, 'foreign-account')
  render(<AccountRegisterV8 />)
  expect(screen.getByRole('heading', { level: 1, name: /^LINEについて\s?教えてください$/ })).toBeTruthy()
  entrance()
  expect(screen.queryByText(/保存した入力があります/)).toBeNull()
  expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()
  expect(localStorage.getItem(DRAFT_KEY)).toBe(legacy)
  expect(calls.getStyle).not.toHaveBeenCalled()
  expect(calls.connect).not.toHaveBeenCalled()
})

it.each([['owner-b', 'tenant-a'], ['owner-a', 'tenant-b']])('別の利用者・統括（%s / %s）の保存位置を引き継がない', (id, tenantId) => {
  const previous = { id, tenantId }
  localStorage.setItem(registrationStorageKey(DRAFT_KEY, previous)!, JSON.stringify(draft))
  sessionStorage.setItem(registrationStorageKey(REGISTRATION_STYLE_KEY, previous)!, 'foreign-account')
  render(<AccountRegisterV8 />)
  entrance()
  expect(screen.queryByText(/保存した入力があります/)).toBeNull()
})

it('本人の下書きの手順と入力値を復元し、秘密値を読み込まない', async () => {
  const key = registrationStorageKey(DRAFT_KEY, readStaffIdentity())!
  localStorage.setItem(key, JSON.stringify({ ...draft, channelSecret: 'old-secret', loginChannelSecret: 'old-login-secret' }))
  render(<AccountRegisterV8 />)
  expect((document.getElementById('v8-login-channel-id') as HTMLInputElement).value).toBe('2000002')
  expect((document.getElementById('v8-login-channel-secret') as HTMLInputElement).value).toBe('')
  fireEvent.change(document.getElementById('v8-login-channel-secret')!, { target: { value: 'new-secret' } })
  await waitFor(() => expect(JSON.parse(localStorage.getItem(key)!).channelId).toBe('123456789'))
  expect(localStorage.getItem(key)).not.toContain('secret')
  expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
})

it('以前の保存済みIDを読んでも受信を再確認して使い方の設定を開く', async () => {
  calls.receipt.mockResolvedValueOnce({ success: true, data: { status: 'confirmed' } })
  sessionStorage.setItem(registrationStorageKey(REGISTRATION_STYLE_KEY, readStaffIdentity())!, 'own-account')
  render(<AccountRegisterV8 />)
  expect(await screen.findByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
  expect(calls.receipt).toHaveBeenCalledWith('own-account')
  expect(calls.connect).not.toHaveBeenCalled()
})

it('アーカイブ済みの再開リンクは受信確認を停止し一覧への案内を出す', async () => {
  vi.useFakeTimers()
  calls.receipt.mockRejectedValueOnce(new ApiError(404))
  sessionStorage.setItem(registrationStorageKey(REGISTRATION_STYLE_KEY, readStaffIdentity())!, 'own-account')
  await act(async () => { render(<AccountRegisterV8 />) })
  expect(screen.getByText('登録を再開できませんでした')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'アカウント一覧へ' })).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(calls.receipt).toHaveBeenCalledTimes(1)
  expect(calls.account).not.toHaveBeenCalled()
})

it('受信待ちで読み直しても同じLINEを確認し、受信できたときだけ使い方の設定へ進む', async () => {
  vi.useFakeTimers()
  const key = registrationStorageKey(REGISTRATION_STYLE_KEY, readStaffIdentity())!
  sessionStorage.setItem(key, 'receipt:own-account')
  calls.receipt
    .mockRejectedValueOnce(new Error('通信が切れた'))
    .mockResolvedValueOnce({ success: true, data: { status: 'error', receivedAt: null } })
    .mockResolvedValueOnce({ success: true, data: { status: 'confirmed', receivedAt: '2026-11-22T11:00:00+09:00' } })

  await act(async () => { render(<AccountRegisterV8 />) })
  expect(screen.getByText('受信を確認できませんでした')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()
  expect(calls.receipt).toHaveBeenCalledExactlyOnceWith('own-account')

  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.getByText('受信を確認できませんでした')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()

  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.getByText('受信できました')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(2999) })
  expect(screen.queryByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(screen.getByRole('dialog', { name: '使い方のスタイルを選ぶ' })).toBeTruthy()
  expect(sessionStorage.getItem(key)).toBe('own-account')
  expect(calls.connect).not.toHaveBeenCalled()

  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(calls.receipt).toHaveBeenCalledTimes(3)
})

it('開いたまま本人が切り替わっても、前の入力や手順を画面に残さない', () => {
  const key = registrationStorageKey(DRAFT_KEY, readStaffIdentity())!
  localStorage.setItem(key, JSON.stringify(draft))
  render(<AccountRegisterV8 />)
  expect((document.getElementById('v8-login-channel-id') as HTMLInputElement).value).toBe('2000002')
  identify('owner-b')
  entrance()
  expect(screen.queryByText(/保存した入力があります/)).toBeNull()
  const current = JSON.parse(localStorage.getItem(registrationStorageKey(DRAFT_KEY, readStaffIdentity())!)!)
  expect(current.channelId).toBe('')
})

it('本人の権限を確認する前には保存位置を復元しない', () => {
  forgetStaffIdentity()
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
  render(<AccountRegisterV8 />)
  expect(screen.getByLabelText('読み込んでいます')).toBeTruthy()
  expect(screen.queryByRole('radio')).toBeNull()
  expect(calls.getStyle).not.toHaveBeenCalled()
})

it('統括IDが未確認の古い本人API応答では、端末の共通下書きを使わない', () => {
  act(() => rememberStaffIdentity({ ...readStaffIdentity()!, tenantId: undefined }))
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
  render(<AccountRegisterV8 />)
  entrance()
  expect(screen.queryByText(/保存した入力があります/)).toBeNull()
})

it('保存領域が使えなくても途中へ飛ばず、入口から操作できる', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked') })
  render(<AccountRegisterV8 />)
  entrance()
  expect(calls.connect).not.toHaveBeenCalled()
  expect(calls.getStyle).not.toHaveBeenCalled()
})

it('友だち引き継ぎの認証済み確認を外すと、確認し直して後続の質問に答えるまでLINE接続に進めない', () => {
  render(<AccountRegisterV8 />)
  const next = () => screen.getByRole<HTMLButtonElement>('button', { name: 'LINE接続へ進む' })
  const verified = () => screen.getByRole<HTMLInputElement>('checkbox', { name: '認証済みアカウントです' })
  const q4 = () => screen.queryByRole('group', { name: 'LINEの配信ツールを、ほかに使っていますか？' })
  const q5 = () => screen.queryByRole('group', { name: 'そのツールは、これからどうしますか？' })
  const guidance = () => screen.queryByRole('heading', { name: 'つなぐ前に知っておくこと' })

  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', 'はい'))
  expect(next().disabled).toBe(true)
  expect(q4()).toBeNull()
  fireEvent.click(verified())
  fireEvent.click(precheckChoice('q4', 'はい'))
  fireEvent.click(precheckChoice('q5', '両方使う'))
  expect(guidance()).toBeTruthy()
  expect(next().disabled).toBe(false)

  fireEvent.click(verified())
  expect(precheckChoice('q2', 'はい').checked).toBe(true)
  expect(verified().checked).toBe(false)
  expect(q4()).toBeNull()
  expect(q5()).toBeNull()
  expect(guidance()).toBeNull()
  expect(next().disabled).toBe(true)
  fireEvent.submit(next().form!)
  expect(document.getElementById('v8-channel-id')).toBeNull()

  fireEvent.click(verified())
  expect(precheckChoice('q4', 'はい').checked).toBe(false)
  expect(next().disabled).toBe(true)
  fireEvent.click(precheckChoice('q4', 'はい'))
  expect(precheckChoice('q5', '両方使う').checked).toBe(false)
  expect(next().disabled).toBe(true)
  fireEvent.click(precheckChoice('q5', '両方使う'))
  expect(next().disabled).toBe(false)
  fireEvent.click(next())
  expect(document.getElementById('v8-channel-id')).toBeTruthy()
  expect(calls.connect).not.toHaveBeenCalled()
})

it.each([
  [false, '/hq'],
  [true, '/hq/onboarding/line'],
] as const)('初回導入=%s の途中保存で %s へ戻り、同じ質問から再開できる', async (firstLine, destination) => {
  onboardingAccess.mockReturnValue(firstLine)
  const initial = render(<><AccountRegisterV8 /><ToastHost /></>)
  fireEvent.click(precheckChoice('q1', 'はい'))
  const identity = readStaffIdentity()!
  const key = registrationStorageKey(DRAFT_KEY, identity)!
  localStorage.removeItem(key)
  fireEvent.click(screen.getByRole('button', { name: '保存して閉じる' }))

  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ step: 1, precheck: { q1: 'yes' }, precheckAt: 'q2' })
  expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
  expect(await screen.findByText('保存しました')).toBeTruthy()
  expect(push).toHaveBeenCalledExactlyOnceWith(destination)

  initial.unmount()
  calls.me.mockResolvedValue({ success: true, data: identity })
  render(<AccountRegisterV8 />)
  await screen.findByRole('heading', { level: 1, name: /^LINEについて\s?教えてください$/ })
  expect(precheckChoice('q1', 'はい').checked).toBe(true)
  expect(precheckChoice('q2', 'はい').checked).toBe(false)
})

it('初回導入のLINE接続も下の帯から途中保存でき、秘密値を残さず再開画面に戻る', async () => {
  onboardingAccess.mockReturnValue(true)
  render(<AccountRegisterV8 />)
  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', 'いいえ'))
  fireEvent.click(precheckChoice('q4', 'いいえ'))
  fireEvent.click(screen.getByRole('button', { name: 'LINE接続へ進む' }))
  expect(screen.queryByRole('button', { name: '事前確認を変更する' })).toBeNull()
  const input = document.getElementById('v8-channel-id') as HTMLInputElement
  fireEvent.change(input, { target: { value: '1234567890' } })
  const secret = document.getElementById('v8-channel-secret') as HTMLInputElement
  fireEvent.change(secret, { target: { value: 'test-secret' } })
  const close = screen.getByRole('button', { name: '保存して閉じる' })
  // Pen A07 H64CY：LINE接続では、4つの入力の下（左の列）に［保存して閉じる］を置く。
  expect(close.closest('[data-connect-footer]')).toBeTruthy()
  const key = registrationStorageKey(DRAFT_KEY, readStaffIdentity())!
  localStorage.removeItem(key)
  const storageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: Object.create(window.localStorage, {
      setItem: { value() { throw new Error('storage blocked') } },
    }),
  })
  try {
    fireEvent.click(close)
  } finally {
    if (storageDescriptor) Object.defineProperty(window, 'localStorage', storageDescriptor)
    else Reflect.deleteProperty(window, 'localStorage')
  }
  expect(screen.getByText(/下書きを保存できませんでした/)).toBeTruthy()
  expect(secret.value).toBe('test-secret')
  expect(push).not.toHaveBeenCalled()

  fireEvent.click(close)
  expect(push).not.toHaveBeenCalled()
  const discard = await screen.findByRole('button', { name: '保存せずに移る' })
  fireEvent.click(discard)
  expect(push).toHaveBeenCalledExactlyOnceWith('/hq/onboarding/line')
  await waitFor(() => expect(JSON.parse(localStorage.getItem(key)!).channelId).toBe('1234567890'))
  expect(localStorage.getItem(key)).not.toContain('test-secret')
  expect(calls.connect).not.toHaveBeenCalled()
})
