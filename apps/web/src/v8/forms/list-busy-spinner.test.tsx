// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const fetchApi = vi.hoisted(() => vi.fn())
const listFolders = vi.hoisted(() => vi.fn())
const listStats = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const api = (actual as unknown as { api: Record<string, object> }).api
  return {
    ...actual,
    fetchApi,
    api: { ...api, folders: { ...api.folders, list: listFolders }, listStats: { get: listStats } },
  }
})
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', liffId: 'liff-a' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => verifiedStaffRole('owner') }
})
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))

import FormsListV8 from './list'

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
  fetchApi.mockReset().mockResolvedValue({
    success: true,
    data: [],
    pagination: { page: 1, limit: 20, total: 0, unfiledTotal: 0 },
  })
  listFolders.mockReset().mockRejectedValueOnce(new Error('フォルダ取得失敗'))
  listStats.mockReset().mockResolvedValue({ success: true, data: {} })
  push.mockReset()
})

afterEach(cleanup)

describe('回答フォーム一覧のボタン処理中スピナー', () => {
  it('フォルダ取得失敗帯の「もう一度」を押すと処理中スピナー（「読み込んでいます…」）が出て、完了後に消える', async () => {
    render(<FormsListV8 />)
    const retryBtn = await screen.findByRole('button', { name: 'もう一度' })

    const hold = deferred<{ success: boolean; data: never[] }>()
    listFolders.mockReturnValueOnce(hold.promise)

    fireEvent.click(retryBtn)
    fireEvent.click(retryBtn)

    expect(listFolders).toHaveBeenCalledTimes(2)
    expect(retryBtn.getAttribute('aria-busy')).toBe('true')
    expect(retryBtn.textContent).toContain('読み込んでいます…')

    await act(async () => {
      hold.resolve({ success: true, data: [] })
      await hold.promise
    })

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'もう一度' })).toBeNull()
    })
  })
})
