// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  igConnection: vi.fn(),
  igConnections: vi.fn(),
  igRefresh: vi.fn(),
  googleConnection: vi.fn(),
  googleConnections: vi.fn(),
  snsPorts: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/settings/sns',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, setSelectedAccountId: vi.fn(), accounts: [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '支店' }] }),
}))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'ready', data: { style: 'salon' } }) }))
vi.mock('@/lib/use-running-version', () => ({ useRunningVersion: () => ({ detail: { deploy_env: 'staging' }, statusText: '稼働版を確認' }) }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: vi.fn(async () => ({ success: true, data: [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '支店' }] })) }))
vi.mock('@/lib/restaurant-google-api', () => ({
  restaurantGoogleApi: {
    connection: (...args: unknown[]) => fx.googleConnection(...args),
    connections: (...args: unknown[]) => fx.googleConnections(...args),
    connectStart: vi.fn(),
    disconnect: vi.fn(),
  },
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      accountEmail: {
        ...actual.api.accountEmail,
        connection: vi.fn(async () => ({ success: true, data: { status: 'disconnected', connectionId: null, address: null, mailbox: null, forwardingConfirmation: null, issue: null, checkedAt: null, canReply: false } })),
      },
      instagram: {
        ...actual.api.instagram,
        connection: (...args: unknown[]) => fx.igConnection(...args),
        connections: (...args: unknown[]) => fx.igConnections(...args),
        refresh: (...args: unknown[]) => fx.igRefresh(...args),
      },
      snsConnections: {
        ...actual.api.snsConnections,
        get: (...args: unknown[]) => fx.snsPorts(...args),
      },
    },
  }
})

import SnsSettingsPage from './sns'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  const connected = {
    id: 'igc-1',
    pageId: 'page-1',
    instagramId: 'ig-1',
    pageName: '然カフェ',
    username: 'nen_cafe',
    expiresAt: '2026-12-31T00:00:00.000Z',
    dataAccessExpiresAt: null,
    version: 3,
    syncedAt: '2026-10-07T01:00:00.000Z',
  }
  fx.googleConnection.mockResolvedValue({
    success: true,
    store: { id: 'store-1', name: '本店', lineAccountId: 'acc-1' },
    connection: { status: 'disconnected', locationTitle: null },
    candidates: [],
    summary: { unrepliedCount: 0, draftCount: 0, attentionCount: 0, newCount: 0, storedCount: 0, postsAttentionCount: 0, syncStale: false },
    writeEnabled: true,
    oauthConfigured: true,
    aiAvailable: false,
    permissions: { canManageConnection: true, canPublishReply: true },
  })
  fx.googleConnections.mockResolvedValue({ connections: [] })
  fx.igConnection.mockImplementation(async (accountId: string) => ({
    success: true,
    data: accountId === 'acc-2'
      ? { state: 'disconnected', replyEnabled: false }
      : { state: 'connected', replyEnabled: false, connection: connected },
  }))
  fx.igConnections.mockImplementation(async (accountId: string) => ({
    success: true,
    data: { connections: accountId === 'acc-2' ? [] : [connected] },
  }))
  fx.snsPorts.mockResolvedValue({ success: false, error: 'not_found' })
})

afterEach(() => {
  cleanup()
})

describe('SNS連携の店切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('Instagram接続確認の通信中に店を切り替えて元の店へ戻しても通信完了まで同じ店へ二重送信しない', async () => {
    const holdRefresh = deferred<{ success: boolean }>()
    fx.igRefresh.mockReturnValue(holdRefresh.promise)

    const view = render(<SnsSettingsPage />)
    const checkBtn = await screen.findByRole('button', { name: /接続を確かめる/ })
    fireEvent.click(checkBtn)
    await waitFor(() => expect(fx.igRefresh).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<SnsSettingsPage />)
    await waitFor(() => expect(screen.queryByRole('button', { name: /接続を確かめる/ })).toBeNull())

    fx.accountId = 'acc-1'
    view.rerender(<SnsSettingsPage />)

    const checkBtnBack = await screen.findByRole('button', { name: /接続を確かめる/ })
    fireEvent.click(checkBtnBack)
    expect(fx.igRefresh).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdRefresh.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
