// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION_LABELS } from '@/v8/settings/staff/permission-labels'

const mocks = vi.hoisted(() => ({
  createStaff: vi.fn(),
  staffList: vi.fn(),
  lineAccounts: vi.fn(),
  staffMe: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/staff/new',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: mocks.lineAccounts },
      staff: { ...actual.api.staff, create: mocks.createStaff, list: mocks.staffList, me: mocks.staffMe },
    },
  }
})

import StaffNewPage from './new/page'

beforeEach(() => {
  mocks.lineAccounts.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店', isActive: true }] })
  mocks.staffList.mockResolvedValue({ success: true, data: [] })
  mocks.staffMe.mockResolvedValue({ success: true, data: { id: 'owner-1', role: 'owner' } })
  mocks.createStaff.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ログインユーザーの形式チェックと権限表示名正本', () => {
  it('追加画面は不正なメールアドレスを送信前に形式チェックで止める', async () => {
    render(React.createElement(StaffNewPage))
    const nameInput = await screen.findByLabelText(/名前|氏名/)
    fireEvent.change(nameInput, { target: { value: '新規スタッフ' } })
    const emailInput = screen.getByLabelText(/メールアドレス/)
    fireEvent.change(emailInput, { target: { value: 'invalid-email' } })
    fireEvent.click(screen.getByRole('button', { name: '招待メールを送る' }))
    expect(await screen.findByText('正しいメールアドレスを入力してください')).toBeTruthy()
    expect(mocks.createStaff).not.toHaveBeenCalled()
  })

  it('権限の表示名正本が操作権限・一斉配信キーを含む35件を持つ', () => {
    expect(PERMISSION_LABELS['conversion.approval.edit']).toBe('成果を承認・却下する')
    expect(PERMISSION_LABELS['broadcast.definition.edit']).toBe('一斉配信の下書き作成・編集')
    expect(PERMISSION_LABELS['broadcast.test.send']).toBe('一斉配信のテスト送信')
    expect(PERMISSION_LABELS['broadcast.definition.publish']).toBe('一斉配信の予約・送信')
    expect(PERMISSION_LABELS['broadcast.job.stop']).toBe('一斉配信の緊急停止')
    expect(PERMISSION_LABELS['broadcast.job.retry']).toBe('一斉配信の失敗再送')
    expect(PERMISSION_LABELS['broadcast.result.export']).toBe('一斉配信の結果書き出し')
    expect(Object.keys(PERMISSION_LABELS).length).toBe(35)
  })
})
