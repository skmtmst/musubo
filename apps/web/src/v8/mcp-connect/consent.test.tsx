// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { ApiError } from '@/lib/api'

const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const api = vi.hoisted(() => ({ request: vi.fn(), approve: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/ai-connect' }))
vi.mock('@/lib/staff-role', () => ({ useStaffIdentity: () => null, useStaffRole: () => role.value }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ accounts: [{ id: 'a', name: '渋谷店' }], selectedAccountId: 'a', loading: false }), useMaybeAccount: () => null }))
vi.mock('./login-api', () => ({ loginApi: api, MCP_STEP_UP: 'mcp.connection' }))
import AiConnectConsent from './consent'

const assign = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  role.value = verifiedStaffRole('owner')
  api.request.mockResolvedValue({ data: { app: 'Claude', host: 'claude.ai', desktop: false, denyUrl: 'https://claude.ai/cb?error=access_denied' } })
  api.approve.mockResolvedValue({ data: { redirectUrl: 'https://claude.ai/cb?code=1' } })
  vi.spyOn(window.location, 'assign').mockImplementation(assign)
})
afterEach(cleanup)

it('戻り先とできないことを見せ、つなぐと元のアプリへ返す', async () => {
  render(<AiConnectConsent />)
  await screen.findByText('claude.ai')
  expect(screen.getByText('保存・公開・送信・削除')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'つなぐ' }))
  await waitFor(() => expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?code=1'))
  expect(api.approve).toHaveBeenCalledWith('a', expect.any(String), 90, undefined)
  expect(await screen.findByText('Claude とつながりました')).toBeTruthy()
})

it('キャンセルすると、つながずに元のアプリへ返す', async () => {
  render(<AiConnectConsent />)
  fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }))
  expect(assign).toHaveBeenCalledWith('https://claude.ai/cb?error=access_denied')
  expect(api.approve).not.toHaveBeenCalled()
})

it.each(['admin', 'staff', 'viewer'] as const)('%s には、つなぐボタンを出さない', async (value) => {
  role.value = verifiedStaffRole(value)
  render(<AiConnectConsent />)
  expect(await screen.findByText('オーナーだけがつなげます')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'つなぐ' })).toBeNull()
})

it('知らないアプリからの求めは、つながない', async () => {
  api.request.mockRejectedValue(new ApiError(400, 'x', 'invalid_authorize_request'))
  render(<AiConnectConsent />)
  expect(await screen.findByText('つなげませんでした')).toBeTruthy()
})

it('パソコンの中へ戻る時は、自分で始めた時だけ進むよう注意する', async () => {
  api.request.mockResolvedValue({ data: { app: 'パソコンの AI アプリ', host: 'この端末の中（127.0.0.1:5000）', desktop: true, denyUrl: 'http://127.0.0.1:5000/callback?error=access_denied' } })
  render(<AiConnectConsent />)
  expect(await screen.findByText(/メールやチャットのリンクから来た時は、やめてください/)).toBeTruthy()
  expect(screen.getByText('この端末の中（127.0.0.1:5000）')).toBeTruthy()
})
