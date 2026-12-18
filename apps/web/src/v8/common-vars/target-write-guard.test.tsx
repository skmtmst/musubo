// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-a',
  listVars: vi.fn(),
  listFolders: vi.fn(),
  deleteImpact: vi.fn(),
  setStatus: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/contents/vars',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-a', name: '本店' }, { id: 'acc-b', name: '支店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => verifiedStaffRole('owner') }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: (...args: unknown[]) => fx.listFolders(...args) },
      commonVars: {
        ...actual.api.commonVars,
        list: (...args: unknown[]) => fx.listVars(...args),
        listExports: vi.fn(async () => ({ success: true, data: [] })),
        deleteImpact: (...args: unknown[]) => fx.deleteImpact(...args),
        setStatus: (...args: unknown[]) => fx.setStatus(...args),
      },
    },
  }
})

import CommonVarsListV8 from './list'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const varA = {
  id: 'var-1',
  lineAccountId: 'acc-a',
  varKey: 'shop_tel',
  name: '店舗電話番号',
  value: '03-0000-0000',
  folderId: null,
  status: 'active' as const,
  state: 'active' as const,
  usageCount: 1,
  validUntil: null,
  updatedAt: '2026-10-01T00:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-a'
  fx.listFolders.mockResolvedValue({ success: true, data: [] })
  fx.deleteImpact.mockResolvedValue({ success: true, data: { canDelete: true, items: [], source: { id: 'var-1', version: 1 } } })
})

afterEach(() => {
  cleanup()
})

describe('共通情報一覧の店切替時の旧一覧クリアと対象別ロック保持', () => {
  it('停止の通信中に店Bへ切り替えると読み込み中は店Aの行を残さず、店Aへ戻しても通信完了まで同じ共通情報へ二重送信しない', async () => {
    const holdStop = deferred<{ success: boolean }>()
    const holdListB = deferred<{ success: boolean; data: never[] }>()
    fx.listVars.mockImplementation((accountId: string) => {
      if (accountId === 'acc-a') return Promise.resolve({ success: true, data: [varA] })
      return holdListB.promise
    })
    fx.setStatus.mockReturnValue(holdStop.promise)

    const view = render(<CommonVarsListV8 />)
    const rowMenu = await screen.findByRole('button', { name: '共通情報「店舗電話番号」の操作' })
    fireEvent.click(rowMenu)
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))

    const stopDialog = await screen.findByRole('dialog')
    fireEvent.change(within(stopDialog).getByPlaceholderText('キャンペーンが終わったため'), { target: { value: '電話番号変更のため' } })
    fireEvent.click(within(stopDialog).getByRole('button', { name: '止める' }))
    await waitFor(() => expect(fx.setStatus).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-b'
    view.rerender(<CommonVarsListV8 />)
    expect(screen.queryByText('店舗電話番号')).toBeNull()

    fx.accountId = 'acc-a'
    view.rerender(<CommonVarsListV8 />)
    const rowMenuBack = await screen.findByRole('button', { name: '共通情報「店舗電話番号」の操作' })
    fireEvent.click(rowMenuBack)
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    const stopDialogBack = await screen.findByRole('dialog')
    fireEvent.change(within(stopDialogBack).getByPlaceholderText('キャンペーンが終わったため'), { target: { value: '電話番号変更のため' } })
    fireEvent.click(within(stopDialogBack).getByRole('button', { name: '止める' }))
    expect(fx.setStatus).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdListB.resolve({ success: true, data: [] })
      holdStop.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
