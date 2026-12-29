// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const list = vi.hoisted(() => vi.fn())
vi.mock('./login-api', () => ({ loginApi: { list } }))
import { ApiError } from '@/lib/api'
import AiConnectGuideDialog from './guide-dialog'

const row = (id: string, ready = true) => ({ id, name: 'Claude', accounts: [{ id: 'acc-1', name: '見本の店' }], expiresAt: '2027-03-01T00:00:00.000Z', lastUsedAt: null, status: 'active', version: 1, ready })
const answer = (...data: unknown[]) => list.mockResolvedValue({ success: true, data })
const tick = (ms = 4_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const connected = () => screen.queryByText('Claude とつながりました')
const view = (onConnected = vi.fn()) => {
  render(<AiConnectGuideDialog open url="https://api.example.test/mcp" accountId="acc-1" onConnected={onConnected} onMakeKey={vi.fn()} onClose={vi.fn()} />)
  return onConnected
}
beforeEach(() => { vi.useFakeTimers(); list.mockReset() })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('案内を開いたまま、AI の方でつながると、押さなくても「つながりました」に変わる', async () => {
  answer()
  const onConnected = view()
  await tick(0)
  answer(row('new', false))
  await tick()
  expect(connected()).toBeNull()
  answer(row('new'))
  await tick()
  expect(connected()).not.toBeNull()
  expect(onConnected).toHaveBeenCalledTimes(1)
  const calls = list.mock.calls.length
  await tick(20_000)
  expect(list).toHaveBeenCalledTimes(calls)
})

it('前からあった接続では変わらない。読めない時も案内を消さず、次でまた確かめる', async () => {
  answer(row('old'))
  view()
  await tick(0)
  await tick()
  expect(connected()).toBeNull()
  list.mockRejectedValueOnce(new Error('offline'))
  await tick()
  expect(screen.getByText('つながると、この画面に自動で出ます')).toBeTruthy()
  answer(row('old'), row('new'))
  await tick(8_000)
  expect(connected()).not.toBeNull()
})

it('読めないまま続く時は、間を延ばし、5回でやめたと知らせる', async () => {
  list.mockRejectedValue(new Error('offline'))
  view()
  await tick(0)
  await tick(600_000)
  expect(list).toHaveBeenCalledTimes(5)
  expect(screen.getByText('自動の確認を止めました。つないだ後に、この窓を開き直してください')).toBeTruthy()
})

it('権限が無い時は、1回でやめる', async () => {
  list.mockRejectedValue(new ApiError(403, 'x', 'forbidden'))
  view()
  await tick(60_000)
  expect(list).toHaveBeenCalledTimes(1)
})

it('パソコンのアプリは、どのアプリか分からないので名前を決めつけない', async () => {
  answer()
  view()
  await tick(0)
  answer({ ...row('new'), name: 'パソコンの AI アプリ' })
  await tick()
  expect(screen.getByText('AI とつながりました')).toBeTruthy()
})
