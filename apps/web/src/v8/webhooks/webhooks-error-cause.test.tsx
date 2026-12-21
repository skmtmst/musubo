// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  outgoingList: vi.fn(),
  incomingList: vi.fn(),
  interactionsList: vi.fn(),
  foldersList: vi.fn(),
  apiTokensList: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店A' }] }) }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('./write-access', () => ({
  useWebhookWriteAccess: () => ({ allowed: true, known: true, reason: undefined }),
  canManageWebhooksNow: () => true,
  captureWebhookWriteAccess: () => () => true,
}))
vi.mock('@/v8/mcp-connect/public/section/index', () => ({ McpConnectionsSection: () => null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: fx.foldersList },
      webhooks: {
        ...actual.api.webhooks,
        outgoing: { ...actual.api.webhooks.outgoing, list: fx.outgoingList },
        incoming: { ...actual.api.webhooks.incoming, list: fx.incomingList },
        interactions: { ...actual.api.webhooks.interactions, list: fx.interactionsList },
        apiTokens: { ...actual.api.webhooks.apiTokens, list: fx.apiTokensList },
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import WebhooksOutgoingV8 from './outgoing'
import WebhooksIncomingV8 from './incoming'
import WebhooksApiTokensV8 from './api-tokens'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.foldersList.mockResolvedValue({ success: true, data: [] })
  fx.interactionsList.mockResolvedValue({ success: true, data: { summary: { total: 0, delivered: 0, failed: 0, pending: 0 } } })
  fx.outgoingList.mockResolvedValue({ success: true, data: [] })
  fx.incomingList.mockResolvedValue({ success: true, data: [] })
  fx.apiTokensList.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
})

describe('外部連携各タブの429案内と再読み込み制御', () => {
  it('こちらから送る一覧は429で待ち時間を案内し、再読み込み連打を1回に抑える', async () => {
    const pending = deferred<{ success: true; data: [] }>()
    fx.outgoingList
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 18))
      .mockReturnValueOnce(pending.promise)

    render(<WebhooksOutgoingV8 />)
    expect(await screen.findByText(/18秒ほど待ってから/)).toBeTruthy()

    const retry = screen.getByRole('button', { name: 'もう一度読み込む' })
    const before = fx.outgoingList.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.outgoingList).toHaveBeenCalledTimes(before + 1)

    await act(async () => { pending.resolve({ success: true, data: [] }) })
    expect(await screen.findByText('まだ送り先がありません')).toBeTruthy()
  })

  it('こちらで受け取る一覧は429で待ち時間を案内する', async () => {
    fx.incomingList.mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 28))
    render(<WebhooksIncomingV8 />)
    expect(await screen.findByText(/28秒ほど待ってから/)).toBeTruthy()
  })

  it('API接続の鍵一覧は429で待ち時間を案内し、再読み込み連打を1回に抑える', async () => {
    const pending = deferred<{ success: true; data: [] }>()
    fx.apiTokensList
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 33))
      .mockReturnValueOnce(pending.promise)

    render(<WebhooksApiTokensV8 />)
    expect(await screen.findByText(/33秒ほど待ってから/)).toBeTruthy()

    const retry = screen.getByRole('button', { name: 'もう一度読み込む' })
    const before = fx.apiTokensList.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.apiTokensList).toHaveBeenCalledTimes(before + 1)

    await act(async () => { pending.resolve({ success: true, data: [] }) })
    expect(await screen.findByText('まだ API 接続の鍵がありません')).toBeTruthy()
  })
})
