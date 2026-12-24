// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearAdminSession } from '@/lib/admin-session'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'screen-account', accounts: [] }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }) }))

import ActionEditor from './action-editor'
import { scenarioReferenceData } from './scenario-reference-data'
import { useActionOptions } from '@/components/auto-replies/inline-action-list'

/*
  候補を出す画面が実際に読むどの通信も、「もう一度」を押すと取得中の古い便を使わず新しく取りに行く。
  画面に新しい読み口を足して捨てる道に入れ忘れると、その道だけ2回目の通信が出ずに落ちる。
*/
type Call = { round: number; method: string; path: string }
const calls: Call[] = []
let round = 1
let failFirst = ''
const pathOf = (input: unknown) => new URL(String(input instanceof Request ? input.url : input), 'http://localhost').pathname
const net = vi.fn((input: unknown, init?: RequestInit) => {
  const path = pathOf(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  calls.push({ round, method, path })
  if (round === 1 && path === failFirst) { failFirst = ''; return Promise.resolve(new Response(JSON.stringify({ success: false, error: 'offline' }))) }
  if (round === 1) return new Promise<Response>(() => {})
  return Promise.resolve(new Response(JSON.stringify({ success: true, data: [] })))
})
const firstRoundGets = () => [...new Set(calls.filter(c => c.round === 1 && c.method === 'GET').map(c => c.path))]
const secondRoundGets = () => new Set(calls.filter(c => c.round === 2 && c.method === 'GET').map(c => c.path))

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearAdminSession()
  clearApiReadCache()
  scenarioReferenceData.forgetLookups('screen-account')
  localStorage.setItem('lh_csrf', 'login-a')
  calls.length = 0
  round = 1
  failFirst = ''
  net.mockClear()
  vi.stubGlobal('fetch', net)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('自動応答の候補は、取得中の便があっても［もう一度読み込む］で全部の読み口を新しく取りに行く', async () => {
  const { result } = renderHook(useActionOptions)
  await waitFor(() => expect(firstRoundGets().length).toBeGreaterThanOrEqual(9))
  round = 2
  act(() => result.current.retryTargets?.())
  await waitFor(() => expect(result.current.targetsLoading).toBe(false))
  const again = secondRoundGets()
  expect(firstRoundGets().filter(path => !again.has(path))).toEqual([])
})

it('シナリオの処理の候補は、1つが読めず残りが取得中でも［もう一度試す］で全部の読み口を新しく取りに行く', async () => {
  failFirst = '/api/tags'
  await act(async () => { render(<ActionEditor scenarioId="sc-1" hook="scenario_completed" title="あと" onClose={() => {}} />) })
  const retry = await screen.findByRole('button', { name: 'もう一度試す' })
  const before = firstRoundGets()
  expect(before.length).toBeGreaterThanOrEqual(8)
  round = 2
  await act(async () => { fireEvent.click(retry) })
  await waitFor(() => {
    const again = secondRoundGets()
    expect(before.filter(path => !again.has(path))).toEqual([])
  })
})
