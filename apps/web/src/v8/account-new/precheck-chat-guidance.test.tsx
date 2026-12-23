// @vitest-environment happy-dom
import { precheckChoice } from '@/test-utils/precheck-choice'
import { act } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity, readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import AccountRegisterV8 from './register'

const calls = vi.hoisted(() => ({ me: vi.fn(), connect: vi.fn(), check: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { staff: { me: calls.me }, lineAccounts: { connect: calls.connect, connectCheck: calls.check } } }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { get: vi.fn() } }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/hq/notice-line-register-dialog', () => ({ default: () => null }))
vi.mock('./resume-style', () => ({ default: () => null }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); vi.clearAllMocks(); verifiedStaffRole('owner')
  act(() => rememberStaffIdentity({ ...readStaffIdentity()!, id: 'owner-a', tenantId: 'tenant-a' }))
  calls.me.mockImplementation(() => new Promise(() => {}))
})
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.restoreAllMocks() })

it.each([false, true])('友だちの引き継ぎが %s でも、自動返信をオフにする案内を出し、チャット停止を求めない', inherit => {
  render(<AccountRegisterV8 />)
  fireEvent.click(precheckChoice('q1', 'はい'))
  fireEvent.click(precheckChoice('q2', inherit ? 'はい' : 'いいえ'))
  if (inherit) {
    fireEvent.click(screen.getByRole('checkbox', { name: '認証済みアカウントです' }))
  }
  fireEvent.click(precheckChoice('q4', 'いいえ'))
  const guidance = screen.getByRole('heading', { name: 'つなぐ前に知っておくこと' }).parentElement!
  expect(within(guidance).getByText('LINE側の「あいさつメッセージ」と「応答メッセージ」はオフにします。')).toBeTruthy()
  expect(guidance.textContent).not.toMatch(/チャット.{0,5}(?:オフ|停止)/)
  expect(calls.check).not.toHaveBeenCalled(); expect(calls.connect).not.toHaveBeenCalled()
})
