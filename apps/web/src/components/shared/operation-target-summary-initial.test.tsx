// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import OperationTargetSummary from './operation-target-summary'
import { clearAdminVersionCache, loadAdminVersionDetail } from '@/lib/admin-version-cache'

const state = vi.hoisted(() => ({
  accountCtx: null as null | {
    selectedAccountId: string | null
    selectedAccount: { id: string; name: string } | null
    accounts: Array<{ id: string; name: string }>
  },
  loadLineAccounts: vi.fn(),
}))

vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => state.accountCtx,
}))
vi.mock('@/lib/line-accounts-cache', () => ({
  loadLineAccounts: state.loadLineAccounts,
}))

beforeEach(() => {
  clearAdminVersionCache()
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://worker.example.test')
  state.accountCtx = null
  state.loadLineAccounts.mockReset().mockReturnValue(new Promise(() => {}))
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        version: '2.7.0',
        worker_hash: 'w',
        admin_hash: 'a',
        liff_hash: 'l',
        git_commit: 'abc123',
        deploy_env: 'staging',
        released_at: '2026-12-23T00:00:00Z',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('選択済みアカウントと取得済みの環境を初回描画からそのまま出し、確認中や名前を確認できませんを一瞬も出さない', async () => {
  await loadAdminVersionDetail()
  state.accountCtx = {
    selectedAccountId: 'acc-shed',
    selectedAccount: { id: 'acc-shed', name: 'THE SHED Bistro&Bar' },
    accounts: [
      { id: 'acc-other', name: '別の店' },
      { id: 'acc-shed', name: 'THE SHED Bistro&Bar' },
    ],
  }

  render(<OperationTargetSummary accounts={[{ id: 'acc-shed' }]} />)
  const region = within(screen.getByRole('region', { name: '操作の対象' }))

  expect(region.getByText('THE SHED Bistro&Bar')).toBeTruthy()
  expect(region.getByText('検証環境')).toBeTruthy()
  expect(region.queryByText('名前を確認できません')).toBeNull()
  expect(region.queryByText('確認中')).toBeNull()
  expect(state.loadLineAccounts).not.toHaveBeenCalled()
})

it('ID が一致しないときは別の選択中アカウントの名前で穴埋めしない', async () => {
  await loadAdminVersionDetail()
  state.accountCtx = {
    selectedAccountId: 'acc-other',
    selectedAccount: { id: 'acc-other', name: '別の店' },
    accounts: [{ id: 'acc-other', name: '別の店' }],
  }

  render(<OperationTargetSummary accounts={[{ id: 'acc-missing' }]} />)
  const region = within(screen.getByRole('region', { name: '操作の対象' }))

  expect(region.queryByText('別の店')).toBeNull()
  expect(region.getByText('名前を確認できません')).toBeTruthy()
})

it('選択中と一覧でアカウントの名前が違うときは一覧の名前を出し、選択中の名前を使うのは一覧に無いときだけ', async () => {
  await loadAdminVersionDetail()
  state.accountCtx = {
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: 'account-a' },
    accounts: [{ id: 'account-a', name: '本店' }],
  }
  render(<OperationTargetSummary accounts={[{ id: 'account-a' }]} />)
  const region = within(screen.getByRole('region', { name: '操作の対象' }))
  expect(region.getByText('本店')).toBeTruthy()
  expect(region.queryByText('account-a')).toBeNull()
  cleanup()

  state.accountCtx = {
    selectedAccountId: 'acc-new',
    selectedAccount: { id: 'acc-new', name: '新しい店' },
    accounts: [{ id: 'acc-other', name: '別の店' }],
  }
  render(<OperationTargetSummary accounts={[{ id: 'acc-new' }]} />)
  expect(within(screen.getByRole('region', { name: '操作の対象' })).getByText('新しい店')).toBeTruthy()
  expect(state.loadLineAccounts).not.toHaveBeenCalled()
})
