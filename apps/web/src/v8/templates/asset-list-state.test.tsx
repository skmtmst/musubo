// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  role: 'staff' as 'owner' | 'admin' | 'staff' | 'viewer',
  listAssets: vi.fn(),
  listFolders: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => fx.role }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcastMessageAssets: {
        ...actual.api.broadcastMessageAssets,
        list: fx.listAssets,
        folders: { ...actual.api.broadcastMessageAssets.folders, list: fx.listFolders },
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import AssetTemplatesList from './asset-list'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.role = 'staff'
  fx.listFolders.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
})

describe('テンプレート素材一覧の失敗案内と再読み込み制御', () => {
  it.each([
    { role: 'owner' as const, expected: 'この操作の権限がありません。権限や対象範囲を確認してください。' },
    { role: 'admin' as const, expected: 'この操作の権限がありません。オーナーに頼んでください。' },
    { role: 'staff' as const, expected: 'この操作の権限がありません。オーナーか管理者に頼んでください。' },
    { role: 'viewer' as const, expected: 'この操作の権限がありません。オーナーか管理者に頼んでください。' },
  ])('403では役割 $role に応じた権限不足の案内を表示する', async ({ role, expected }) => {
    fx.role = role
    fx.listAssets.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(
      <AssetTemplatesList
        kind="coupon"
        accountId="acc-1"
        tabs={null}
        canMutate={role === 'owner' || role === 'admin'}
        onChanged={vi.fn()}
        query=""
        setQuery={vi.fn()}
      />,
    )
    expect(await screen.findByText(expected)).toBeTruthy()
  })

  it('403にサーバー理由コード（TENANT_SUSPENDED）がある場合は理由コードを優先する', async () => {
    fx.role = 'owner'
    fx.listAssets.mockRejectedValueOnce(new ApiError(403, 'Tenant is suspended', 'TENANT_SUSPENDED'))
    render(
      <AssetTemplatesList
        kind="coupon"
        accountId="acc-1"
        tabs={null}
        canMutate
        onChanged={vi.fn()}
        query=""
        setQuery={vi.fn()}
      />,
    )
    expect(await screen.findByText('契約先の利用が停止されています。運営にお問い合わせください。')).toBeTruthy()
  })

  it('429では待ち時間を案内し、再読み込み連打で要求を1回に抑える', async () => {
    const pending = deferred<{ success: true; data: [] }>()
    fx.listAssets
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 45))
      .mockReturnValueOnce(pending.promise)

    render(
      <AssetTemplatesList
        kind="coupon"
        accountId="acc-1"
        tabs={null}
        canMutate
        onChanged={vi.fn()}
        query=""
        setQuery={vi.fn()}
      />,
    )
    expect(await screen.findByText(/45秒ほど待ってから/)).toBeTruthy()

    const retry = screen.getByRole('button', { name: 'もう一度読み込む' })
    const before = fx.listAssets.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.listAssets).toHaveBeenCalledTimes(before + 1)

    await act(async () => { pending.resolve({ success: true, data: [] }) })
    expect(await screen.findByText('まだクーポンがありません')).toBeTruthy()
  })
})
