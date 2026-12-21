// @vitest-environment happy-dom
import { confirmConnectionInput } from '@/test-utils/line-connection-input'
import { precheckChoice } from '@/test-utils/precheck-choice'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity, readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import AccountRegisterV8 from './register'
import { DRAFT_KEY, LOGIN_ACKS, WEBHOOK_ACKS } from './logic'
import { registrationStorageKey } from './registration-storage'

const calls = vi.hoisted(() => ({ me: vi.fn(), connect: vi.fn(), check: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { staff: { me: calls.me }, lineAccounts: { connect: calls.connect, connectCheck: calls.check } } }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/hq/notice-line-register-dialog', () => ({ default: () => null }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: vi.fn() } }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

const connection = {
  steps: [1, 2, 3, 4, 5].map(order => ({ order, state: 'passed', message: '確認済み' })),
  basicId: '@fixture', pictureUrl: null, displayName: '試験公式',
  verification: { tokenOk: true, loginOk: true, sameProvider: true, followerTotal: 3,
    webhook: { expectedUrl: 'https://worker.test/webhook/1234567890', registeredUrl: 'https://worker.test/webhook/1234567890', active: true, testPassed: true } },
  followerImport: { capability: 'available', phase: 'not_started' }, remainingActions: [],
}
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); vi.clearAllMocks()
  verifiedStaffRole('owner')
  act(() => rememberStaffIdentity({ ...readStaffIdentity()!, id: 'owner-a', tenantId: 'tenant-a' }))
  calls.me.mockImplementation(() => new Promise(() => {}))
  calls.check.mockResolvedValue({ success: true, data: connection })
  // 実際の登録や後続の取り込みを呼ばない。
  calls.connect.mockResolvedValue({ success: false, error: '試験では登録しません。' })
})
afterEach(() => {
  cleanup(); forgetStaffIdentity(); vi.restoreAllMocks()
})

function savedChoice(value: boolean, explicit = false) {
  const key = registrationStorageKey(DRAFT_KEY, readStaffIdentity())!
  localStorage.setItem(key, JSON.stringify({ step: 3, sub: 1, connectionStepsVersion: 4,
    precheckAt: 'done', precheck: { q1: 'yes', q2: value ? 'no' : 'yes', q4: 'no' },
    channelId: '1234567890', importFriends: value, importFriendsExplicit: explicit }))
  return key
}

function returnToPrecheck() {
  if (screen.queryByRole('region', { name: '接続を確かめました' })) {
    fireEvent.click(screen.getByRole('button', { name: '戻る', exact: true }))
  }
  // Pen A07 H64CY：LINE接続の下には［戻る］を置かない。事前確認へは上の手順の「事前確認」で戻る。
  fireEvent.click(within(screen.getByRole('navigation', { name: '登録の進捗' })).getByRole('button', { name: /事前確認/ }))
}

async function confirmation(answer: boolean, restored?: boolean, explicit = false) {
  if (restored !== undefined) savedChoice(restored, explicit)
  render(<AccountRegisterV8 />)
  if (screen.queryByRole('button', { name: '接続を確かめる' })) returnToPrecheck()
  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', answer ? 'はい' : 'いいえ'))
  if (answer) {
    fireEvent.click(screen.getByRole('checkbox', { name: '認証済みアカウントです' }))
  }
  fireEvent.click(precheckChoice('q4', 'いいえ'))
  fireEvent.click(screen.getByRole('button', { name: 'LINE接続へ進む' }))
  function fill(id: string, value: string) { fireEvent.change(document.getElementById(id)!, { target: { value } }) }
  const next = confirmConnectionInput
  fill('v8-channel-id', '1234567890'); fill('v8-channel-secret', 'a'.repeat(32)); next()
  fill('v8-provider-id', '2000000001'); next()
  WEBHOOK_ACKS.forEach(ack => fireEvent.click(screen.getByRole('checkbox', { name: ack.label }))); next()
  fill('v8-login-channel-id', '2000000002'); fill('v8-login-channel-secret', 'b'.repeat(32))
  LOGIN_ACKS.forEach(ack => fireEvent.click(screen.getByRole('checkbox', { name: ack.label }))); next()
  return () => JSON.parse(localStorage.getItem(registrationStorageKey(DRAFT_KEY, readStaffIdentity())!)!).importFriends as boolean
}

async function showAccountConfirmation() {
  fireEvent.click(screen.getByRole('button', { name: '接続を確かめる' }))
  await screen.findByRole('heading', { name: 'このアカウントを登録します' }, { timeout: 6000 })
  return screen.getByRole('button', { name: '友だちの引き継ぎを変更する' })
}

it('登録前の接続情報がある間はページを離れる前に確認する', async () => {
  await confirmation(false)
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
})

it.each([undefined, true])('引き継ぎを断った回答は、接続確認でも未選択になる（保存値 %s）', async restored => {
  const choice = await confirmation(false, restored)
  expect(choice()).toBe(false)
  expect(calls.check).not.toHaveBeenCalled(); expect(calls.connect).not.toHaveBeenCalled()
})

it('引き継ぐ回答は、保存済みのオフより優先する', async () => {
  expect((await confirmation(true, false))()).toBe(true)
})

it('本人が手で選んだ値は、事前確認に戻って答え直しても変えない', async () => {
  expect((await confirmation(false, true, true))()).toBe(true)
})

it('以前の確認画面まで進んだ下書きの選択も、答え直しで失わない', async () => {
  const key = savedChoice(true)
  const draft = JSON.parse(localStorage.getItem(key)!)
  delete draft.importFriendsExplicit
  localStorage.setItem(key, JSON.stringify(draft))
  expect((await confirmation(false))()).toBe(true)
})

it('画面で手動オフにして戻り、事前確認を変えてもオフのまま', async () => {
  const choice = await confirmation(true)
  const change = await showAccountConfirmation()
  fireEvent.click(change)
  expect(choice()).toBe(false)
  const key = registrationStorageKey(DRAFT_KEY, readStaffIdentity())!
  expect(JSON.parse(localStorage.getItem(key)!).importFriendsExplicit).toBe(true)
  returnToPrecheck()
  // 事前確認は答えた質問が残っているので、その場で答え直せる。
  fireEvent.click(precheckChoice('q2', 'いいえ'))
  fireEvent.click(precheckChoice('q2', 'はい'))
  expect(JSON.parse(localStorage.getItem(key)!).importFriends).toBe(false)
})

it.each([false, true])('事前の選択を接続確認へ送り、確認後の選択 %s で登録する', async finalChoice => {
  const choice = await confirmation(!finalChoice)
  const change = await showAccountConfirmation()
  expect(calls.check).toHaveBeenCalledWith(expect.objectContaining({ importFriends: !finalChoice }))
  fireEvent.click(change)
  expect(choice()).toBe(finalChoice)
  fireEvent.click(screen.getByRole('button', { name: 'このアカウントを登録する' }))
  await waitFor(() => expect(calls.connect).toHaveBeenCalledWith(expect.objectContaining({ importFriends: finalChoice }), undefined))
  expect(calls.connect).toHaveBeenCalledTimes(1)
})

it.each([false, true])('再訪時は最終選択 %s を保ち、新しくQ2に答えた時だけ変える', async saved => {
  const key = savedChoice(saved)
  render(<AccountRegisterV8 />)
  const stored = () => JSON.parse(localStorage.getItem(key)!)
  await waitFor(() => expect(stored().step).toBe(2))
  expect(stored().importFriends).toBe(saved)
  returnToPrecheck()
  fireEvent.click(precheckChoice('q1', 'はい'))
  expect(stored().importFriends).toBe(saved)
  fireEvent.click(precheckChoice('q2', saved ? 'いいえ' : 'はい'))
  await waitFor(() => expect(stored().importFriends).toBe(!saved))
  expect(calls.check).not.toHaveBeenCalled(); expect(calls.connect).not.toHaveBeenCalled()
})
