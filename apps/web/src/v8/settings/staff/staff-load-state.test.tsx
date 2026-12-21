// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  staffList: vi.fn(),
  staffMe: vi.fn(),
  lineAccountsList: vi.fn(),
  accessUsers: vi.fn(),
  accessRoles: vi.fn(),
  sessionsList: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/staff',
}))
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店A' }], loading: false }) }))
vi.mock('@/components/shell/page-chrome', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/shell/page-chrome')>()
  return { ...actual, usePageTitle: () => undefined, usePageCrumbs: () => undefined }
})
vi.mock('./self-security', () => ({ default: () => <div>自分の二段階認証</div> }))
vi.mock('./trusted-logins', () => ({ default: () => <div>信頼済みの端末</div> }))
vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    loadStaffIdentity: () => fx.staffMe(),
    canManageRole: () => true,
    useStaffRole: () => 'owner',
    useStaffIdentity: () => ({ id: 'me-1', role: 'owner', name: 'オーナー', email: 'owner@example.com' }),
  }
})
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, list: fx.staffList },
      lineAccounts: { ...actual.api.lineAccounts, list: fx.lineAccountsList },
      access: { ...actual.api.access, users: fx.accessUsers, roles: fx.accessRoles },
      sessions: { ...actual.api.sessions, list: fx.sessionsList },
    },
  }
})

import { ApiError } from '@/lib/api'
import StaffV8 from './staff'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.staffMe.mockResolvedValue({ success: true, data: { id: 'me-1', role: 'owner' } })
  fx.lineAccountsList.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '店A' }] })
  fx.accessUsers.mockResolvedValue({ success: true, data: { items: [], pagination: { total: 0 }, summary: { active: 0, invited: 0, expiredInvitations: 0, unused90Days: 0, mfaEnabled: 0, mfaRate: null, roleCounts: { administrator: 0, operations: 0, reception: 0, view_only: 0, custom: 0 } } } })
  fx.accessRoles.mockResolvedValue({ success: true, data: { items: [] } })
  fx.sessionsList.mockResolvedValue({ success: true, data: { sessions: [] } })
})

afterEach(() => {
  cleanup()
})

describe('スタッフ一覧の読み込み表示・429案内・再読み込み制御', () => {
  it('読み込み中に共通表示を出し、429で待ち時間を案内して再読み込み連打を1回に抑える', async () => {
    const pending = deferred<{ success: true; data: [] }>()
    fx.staffList
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 22))
      .mockReturnValueOnce(pending.promise)

    const { container } = render(<StaffV8 />)
    expect(await screen.findByText(/22秒ほど待ってから/)).toBeTruthy()

    const retry = screen.getByRole('button', { name: 'もう一度読み込む' })
    const before = fx.staffList.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.staffList).toHaveBeenCalledTimes(before + 1)
    expect(container.querySelector('[data-list-state="loading"]')).not.toBeNull()

    await act(async () => { pending.resolve({ success: true, data: [] }) })
    expect(await screen.findByText(/条件に合うログインユーザーはいません/)).toBeTruthy()
  })

  it('403ではオーナー本人に自分への依頼を出さず、理由コードがある場合はそれを優先する', async () => {
    fx.staffList.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(<StaffV8 />)
    expect(await screen.findByText('この操作の権限がありません。権限や対象範囲を確認してください。')).toBeTruthy()
    cleanup()

    fx.staffList.mockRejectedValueOnce(new ApiError(403, 'Tenant is suspended', 'TENANT_SUSPENDED'))
    render(<StaffV8 />)
    expect(await screen.findByText('契約先の利用が停止されています。運営にお問い合わせください。')).toBeTruthy()
  })
})
