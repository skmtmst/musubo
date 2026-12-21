// @vitest-environment happy-dom
/*
 * プールの削除確認とアカウント外し確認の動作を実描画で確かめる。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  poolsList: vi.fn(),
  deletePool: vi.fn(),
  accountsList: vi.fn(),
  removeAccount: vi.fn(),
  lineAccountsList: vi.fn(),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/pools-availability', () => ({ isPoolsFeatureAvailable: async () => true }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      pools: {
        ...actual.api.pools,
        list: fx.poolsList,
        delete: fx.deletePool,
        accounts: {
          ...actual.api.pools.accounts,
          list: fx.accountsList,
          remove: fx.removeAccount,
        },
      },
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: fx.lineAccountsList,
      },
    },
  }
})

import PoolsV8 from '@/v8/settings/pools/pools'

const POOLS = [
  { id: 'p-main', name: '既定プール', slug: 'main', isMain: true, updatedAt: '2026-10-01T00:00:00Z', confirmationRevision: 1 },
  { id: 'p-sub', name: '渋谷プール', slug: 'shibuya', isMain: false, updatedAt: '2026-10-01T00:00:00Z', confirmationRevision: 4 },
]

beforeEach(() => {
  vi.clearAllMocks()
  fx.poolsList.mockResolvedValue({ success: true, data: POOLS })
  fx.lineAccountsList.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '渋谷店' }] })
  fx.accountsList.mockImplementation(async (poolId: string) => ({
    success: true,
    data: poolId === 'p-sub' ? [{ id: 'm-2', lineAccountId: 'acc-2' }] : [{ id: 'm-1', lineAccountId: 'acc-1' }],
  }))
  fx.deletePool.mockResolvedValue({ success: true })
  fx.removeAccount.mockResolvedValue({ success: true })
})

afterEach(cleanup)

describe('プールの削除確認', () => {
  it('既定のプールには削除メニューを出さない', async () => {
    render(React.createElement(PoolsV8))
    fireEvent.click(await screen.findByRole('button', { name: '既定プールの操作' }))
    expect(screen.getByRole('menuitem', { name: '編集する' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '削除する' })).toBeNull()
  })

  it('確認窓で止まる公開URLと残る記録を示し、ブラウザのconfirmやalertを使わない', async () => {
    const confirmSpy = vi.fn()
    const alertSpy = vi.fn()
    vi.stubGlobal('confirm', confirmSpy)
    vi.stubGlobal('alert', alertSpy)
    try {
      render(React.createElement(PoolsV8))
      fireEvent.click(await screen.findByRole('button', { name: '渋谷プールの操作' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
      const dialog = await screen.findByRole('alertdialog')
      await waitFor(() => expect(dialog.textContent).toContain('渋谷店'))
      expect(dialog.textContent).toContain('「渋谷プール」を削除しますか？')
      expect(dialog.textContent).toContain('公開URL')
      expect(dialog.textContent).toContain('/pool/shibuya は使えなくなり')
      expect(dialog.textContent).toContain('所属していたLINEアカウントと、これまでの流入の記録は残ります。')
      expect(dialog.textContent).toContain('この操作は取り消せません。')
      expect(within(dialog).getByRole('button', { name: '削除する' })).toBeTruthy()
      expect(confirmSpy).not.toHaveBeenCalled()
      expect(alertSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('プール削除の失敗時は窓を閉じず運用の言葉で示し、一覧を作り直さない', async () => {
    fx.deletePool.mockResolvedValueOnce({ success: false, error: 'raw_db_error_500' })
    render(React.createElement(PoolsV8))
    fireEvent.click(await screen.findByRole('button', { name: '渋谷プールの操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(dialog.textContent).toContain('渋谷店'))
    const beforeListCalls = fx.poolsList.mock.calls.length
    fireEvent.click(within(dialog).getByRole('button', { name: '削除する' }))
    await waitFor(() => expect(dialog.textContent).toContain('このプールを削除できませんでした。状態を読み直してから、もう一度お試しください。'))
    expect(dialog.textContent).not.toContain('raw_db_error_500')
    expect(screen.getByRole('alertdialog')).toBe(dialog)
    expect(fx.poolsList).toHaveBeenCalledTimes(beforeListCalls)
  })

  it('プール削除の処理中は二度押しを受け付けず、窓を閉じられない', async () => {
    let finish!: (value: unknown) => void
    fx.deletePool.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    render(React.createElement(PoolsV8))
    fireEvent.click(await screen.findByRole('button', { name: '渋谷プールの操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '削除する' }))
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(dialog.textContent).toContain('渋谷店'))
    const submit = within(dialog).getByRole('button', { name: '削除する' }) as HTMLButtonElement
    fireEvent.click(submit)
    await waitFor(() => expect(fx.deletePool).toHaveBeenCalledTimes(1))
    fireEvent.click(submit)
    expect(fx.deletePool).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBe(dialog)
    await act(async () => { finish({ success: true }); await Promise.resolve() })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })
})

describe('プールからアカウントを外す確認', () => {
  it('外すボタンは非破壊の確認窓を開くだけで、その場では外さない', async () => {
    render(React.createElement(PoolsV8))
    fireEvent.click((await screen.findAllByRole('button', { name: '外す' }))[0])
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('同じアカウントを入れ直せます。')
    expect(dialog.textContent).toContain('アカウント自体と、これまでの流入の記録は残ります。')
    expect(within(dialog).getByRole('button', { name: '外す' })).toBeTruthy()
    expect(fx.removeAccount).not.toHaveBeenCalled()
  })

  it('外す処理中は二度押しを受け付けず、失敗時は窓内に運用の言葉を出して一覧を読み直さない', async () => {
    let finish!: (value: unknown) => void
    fx.removeAccount.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    render(React.createElement(PoolsV8))
    fireEvent.click((await screen.findAllByRole('button', { name: '外す' }))[0])
    const dialog = screen.getByRole('dialog')
    const beforeAccountsCalls = fx.accountsList.mock.calls.length
    const confirm = within(dialog).getByRole('button', { name: '外す' }) as HTMLButtonElement
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(fx.removeAccount).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBe(dialog)
    await act(async () => { finish({ success: false, error: 'internal_remove_err' }); await Promise.resolve() })
    await waitFor(() => expect(dialog.textContent).toContain('このアカウントをプールから外せませんでした。状態を読み直してから、もう一度お試しください。'))
    expect(dialog.textContent).not.toContain('internal_remove_err')
    expect(fx.accountsList).toHaveBeenCalledTimes(beforeAccountsCalls)
  })
})
