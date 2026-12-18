// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    accountId: 'acc-1',
    columns: vi.fn(),
    updateColumnMessage: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/nen-campaigns/columns',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, selectedAccount: { id: fx.accountId, name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        columns: (...args: unknown[]) => fx.columns(...args),
        updateColumnMessage: (...args: unknown[]) => fx.updateColumnMessage(...args),
      },
    },
  }
})

import ColumnIntros from './column-intros'
import NenColumnEditPage from '@/app/nen-campaigns/edit/page'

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
  fx.columns.mockImplementation(async (accountId: string) => ({
    success: true,
    data: [
      {
        id: 'col-1',
        slug: 'dog-food',
        title: accountId === 'acc-1' ? '春のごはん特集' : 'B店のコラム',
        introText: '最初の紹介文',
        publishedAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ],
  }))
})

afterEach(() => {
  cleanup()
})

describe('コラム紹介文の店切替アンマウント時の対象別ロック保持', () => {
  it('紹介文の保存通信中に店A→店B→店Aと切り替えて編集部品が張り直されても通信完了まで同じコラムへ二重保存しない', async () => {
    const holdSave = deferred<{ success: boolean; data: { updatedAt: string } }>()
    fx.updateColumnMessage.mockReturnValue(holdSave.promise)

    const view = render(<ColumnIntros />)
    await screen.findByText('春のごはん特集')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '新しい紹介文' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(fx.updateColumnMessage).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<ColumnIntros />)
    await screen.findByText('B店のコラム')

    fx.accountId = 'acc-1'
    view.rerender(<ColumnIntros />)
    await screen.findByText('春のごはん特集')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '新しい紹介文2' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    expect(fx.updateColumnMessage).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true, data: { updatedAt: '2026-10-02T00:00:00Z' } })
      await Promise.resolve()
    })
  })

  it('実際のルート入口 NenColumnEditPage（key=[selectedAccountId, columnId]）で店A→店B→店Aと切り替えても通信完了まで同じコラムへ二重保存しない', async () => {
    const holdSave = deferred<{ success: boolean; data: { updatedAt: string } }>()
    fx.updateColumnMessage.mockReturnValue(holdSave.promise)

    const view = render(<NenColumnEditPage />)
    await screen.findByText('春のごはん特集')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '新しい紹介文' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(fx.updateColumnMessage).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<NenColumnEditPage />)
    await screen.findByText('B店のコラム')

    fx.accountId = 'acc-1'
    view.rerender(<NenColumnEditPage />)
    await screen.findByText('春のごはん特集')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '新しい紹介文2' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    expect(fx.updateColumnMessage).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true, data: { updatedAt: '2026-10-02T00:00:00Z' } })
      await Promise.resolve()
    })
  })
})
