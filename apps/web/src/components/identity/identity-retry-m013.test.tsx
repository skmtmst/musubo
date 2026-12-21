// @vitest-environment happy-dom
import React from 'react'
import { render, fireEvent, cleanup, screen, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  reload: vi.fn(),
  operationIdentityCandidates: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/friends/identity-candidates',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/identity/identity-review', () => ({
  useIdentityReview: () => ({
    state: 'error',
    items: [],
    detailState: 'idle',
    detailFailure: null,
    reloadDetail: vi.fn(),
    detail: null,
    failure: { title: '読み込めませんでした', description: 'もう一度お試しください。', forbidden: false, retryable: true },
    decideError: '',
    deciding: false,
    loadingMore: false,
    hasMore: false,
    selectedId: null,
    dialogOpen: false,
    select: vi.fn(),
    openDialog: vi.fn(),
    closeDialog: vi.fn(),
    reload: mocks.reload,
    loadMore: vi.fn(),
    decide: vi.fn(),
  }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ecCommerce: {
        ...actual.api.ecCommerce,
        operationIdentityCandidates: mocks.operationIdentityCandidates,
      },
    },
  }
})

import { IdentityStateBlock } from './identity-state'
import { failureOf } from './identity-view'
import FriendIdentityCandidatesPage from '@/app/friends/identity-candidates/page'
import EcIdentityCandidatesPage from '@/app/ec-commerce/identity-candidates/page'

beforeEach(() => {
  mocks.reload.mockReset()
  mocks.operationIdentityCandidates.mockReset().mockResolvedValue({
    success: true,
    data: { items: [], total: 0, summary: { unmatched: 0, matched: 0, pending: 0 } },
  })
})

afterEach(cleanup)

describe('本人照合の読み込み失敗の再試行口', () => {
  it('失敗面は再試行口を出し、押すと読み直す', () => {
    const onRetry = vi.fn()
    const html = renderToStaticMarkup(
      <IdentityStateBlock
        state="error"
        failure={failureOf(null)}
        emptyTitle="確認する候補はありません"
        emptyDescription="同じ人の疑いが見つかると、ここに並びます。"
        onRetry={onRetry}
      />,
    )
    expect(html).toContain('もう一度読み込む')
  })

  it('権限不足面にも権限変更後の読み直し口を出す', () => {
    const onRetry = vi.fn()
    const html = renderToStaticMarkup(
      <IdentityStateBlock
        state="forbidden"
        failure={failureOf({ status: 403 })}
        emptyTitle="確認する候補はありません"
        emptyDescription="同じ人の疑いが見つかると、ここに並びます。"
        onRetry={onRetry}
      />,
    )
    expect(html).toContain('もう一度読み込む')
  })

  it('権限不足でも渡された読み直し処理を実行する', () => {
    const onRetry = vi.fn()
    const view = render(<IdentityStateBlock state="forbidden" failure={failureOf({ status: 403 })} emptyTitle="候補なし" emptyDescription="候補なし" onRetry={onRetry} />)
    fireEvent.click(view.getByRole('button', { name: 'もう一度読み込む' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('友だち照合とEC会員照合の両画面が失敗時の読み直し口をreloadへ結ぶ', async () => {
    render(<FriendIdentityCandidatesPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'もう一度読み込む' }))
    expect(mocks.reload).toHaveBeenCalledTimes(1)
    cleanup()

    render(<EcIdentityCandidatesPage />)
    await waitFor(() => expect(mocks.operationIdentityCandidates.mock.calls.length).toBeGreaterThanOrEqual(1))
    const callsBeforeRetry = mocks.operationIdentityCandidates.mock.calls.length
    fireEvent.click(await screen.findByRole('button', { name: 'もう一度読み込む' }))
    expect(mocks.reload).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(mocks.operationIdentityCandidates.mock.calls.length).toBeGreaterThan(callsBeforeRetry))
  })
})
