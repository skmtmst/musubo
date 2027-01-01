// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/ops/members',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/v8/settings/staff', () => ({ SelfSecurity: () => null }))
vi.mock('@/components/ops/notice-line-account-card', () => ({ default: () => null }))

import OpsShell from '@/components/ops/ops-shell'
import { rememberSessionSnapshot } from '@/lib/session-snapshot'
import { api } from '@/lib/api'
import OpsMembersV8 from './members'

const MEMBER = { staffId: 'stf-1', name: '運営 太郎', email: 'taro@example.com', isActive: true, activationState: 'active', totpEnabled: true, lastLoginAt: null }
const calls: Array<{ path: string; method: string; token: string | null }> = []
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls.length = 0
  document.documentElement.dataset.theme = 'v8'
  rememberSessionSnapshot({ impersonation: null, unfamiliarAt: null, stepUpMethod: 'totp' })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(String(input), 'http://127.0.0.1').pathname
    const method = init?.method ?? 'GET'
    const token = new Headers(init?.headers).get('X-Step-Up-Token')
    calls.push({ path, method, token })
    if (path === '/api/auth/session') return json(200, { success: true, data: { id: 'stf-1', platformAdmin: true } })
    if (path === '/api/ops/me') return json(200, { success: true, data: { id: 'stf-1', readOnly: false } })
    if (path === '/api/auth/step-up') return json(201, { success: true, data: { token: 'grant', purpose: 'staff.permissions.change', expiresAt: '' } })
    if (path === '/api/ops/members' && method === 'POST') {
      return token === 'grant' ? json(201, { success: true, data: { staffId: 'stf-9', activationState: 'awaiting_totp' } })
        : json(401, { success: false, error: 'この操作の前に、もう一度本人確認してください', code: 'STEP_UP_REQUIRED' })
    }
    return json(200, { success: true, data: [MEMBER], summary: {} })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const posts = () => calls.filter((call) => call.path === '/api/ops/members' && call.method === 'POST')
const invite = async () => {
  render(<OpsShell><OpsMembersV8 /></OpsShell>)
  await screen.findAllByText(/運営 太郎/)
  fireEvent.click(screen.getByRole('button', { name: /招待する/ }))
  fireEvent.change(screen.getByLabelText('招待する人のメールアドレス'), { target: { value: 'new@example.com' } })
  fireEvent.click(screen.getByRole('button', { name: '招待メールを送る' }))
  return screen.findByRole('dialog', { name: /認証アプリで本人確認/ })
}

it('招待で本人確認を求められたら、窓を出し、済んだらそのまま招待する', async () => {
  const prompt = await invite()
  fireEvent.change(within(prompt).getByLabelText('1桁目'), { target: { value: '123456' } })
  expect(await screen.findByText(/new@example.com に招待メールを送りました/)).toBeTruthy()
  expect(posts().map((call) => call.token)).toEqual([null, 'grant'])
})

it('本人確認の窓を閉じたら、招待はせず、通信のせいではない理由を出す', async () => {
  const prompt = await invite()
  fireEvent.click(within(prompt).getAllByRole('button')[0]!)
  expect((await screen.findAllByText(/本人確認が済んでいないので、まだ実行していません/)).length).toBeGreaterThan(0)
  expect(screen.queryByText(/通信を確かめて/)).toBeNull()
  expect(posts()).toHaveLength(1)

  // もう一度開いた招待の窓には、失敗の文を残さない。
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'キャンセル' }))
  fireEvent.click(await screen.findByRole('button', { name: /招待する/ }))
  expect(screen.queryByText(/本人確認が済んでいないので/)).toBeNull()
})

it.each([
  ['代理ログインを始める', '/api/ops/impersonation/start', () => api.ops.impersonation.start('tenant-1')],
  ['書き込みに切り替える', '/api/ops/impersonation/write', () => api.ops.impersonation.write('理由', 'session-1')],
  ['個人情報を表示する', '/api/ops/impersonation/pii-reveal', () => api.ops.impersonation.revealPii('理由', 'session-1')],
  ['招待メールを送り直す', '/api/staff/stf-2/resend-invite', () => api.staff.resendInvite('stf-2')],
] as const)('%s時も、本人確認の窓を出してから続ける', async (action, path, run) => {
  const original = fetch
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (new URL(String(input), 'http://127.0.0.1').pathname !== path) return original(input, init)
    const token = new Headers(init?.headers).get('X-Step-Up-Token')
    calls.push({ path, method: init?.method ?? 'GET', token })
    return token === 'grant' ? json(200, { success: true, data: {} }) : json(401, { success: false, error: 'もう一度本人確認してください', code: 'STEP_UP_REQUIRED' })
  }))
  render(<OpsShell><p>運営の画面</p></OpsShell>)
  await screen.findByText('運営の画面')
  const done = run()
  const prompt = await screen.findByRole('dialog', { name: /認証アプリで本人確認/ })
  expect(prompt.textContent).toContain(action)
  fireEvent.change(within(prompt).getByLabelText('1桁目'), { target: { value: '123456' } })
  await expect(done).resolves.toMatchObject({ success: true })
  expect(calls.filter((call) => call.path === path).map((call) => call.token)).toEqual([null, 'grant'])
})
