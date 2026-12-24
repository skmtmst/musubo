// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createStaff: vi.fn(),
  push: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acct-shibuya',
    selectedAccount: { id: 'acct-shibuya', name: '渋谷店' },
    loading: false,
  }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, create: mocks.createStaff },
    },
  }
})

import NewStaffPage from './page'

beforeEach(() => {
  mocks.createStaff.mockResolvedValue({ success: true, data: { id: 'staff-new-1' } })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('店舗側のユーザー追加', () => {
  it('担当範囲は選択中の店舗だけと示し、店舗選択や配下権限の欄を出さず、254文字上限とメール形式を検査する', async () => {
    const { container } = render(React.createElement(NewStaffPage))
    expect(screen.getByText('担当範囲は渋谷店のみです。')).toBeTruthy()
    expect(container.textContent).not.toContain('最初に表示するLINEアカウント')
    expect(container.textContent).not.toContain('この店舗より下のアカウントにも権限を付ける')

    const emailInput = screen.getByLabelText(/メールアドレス/) as HTMLInputElement
    expect(emailInput.maxLength).toBe(254)

    fireEvent.change(screen.getByLabelText(/名前/), { target: { value: '田中太郎' } })
    fireEvent.change(emailInput, { target: { value: 'invalid-email' } })
    fireEvent.click(screen.getByRole('button', { name: '招待メールを送る' }))

    expect((await screen.findAllByText('正しいメールアドレスを入力してください')).length).toBeGreaterThan(0)
    expect(mocks.createStaff).not.toHaveBeenCalled()
  })

  it('正しい入力を送信すると、選択中の店舗だけを担当範囲として送る', async () => {
    render(React.createElement(NewStaffPage))
    fireEvent.change(screen.getByLabelText(/名前/), { target: { value: '田中太郎' } })
    fireEvent.change(screen.getByLabelText(/メールアドレス/), { target: { value: 'tanaka@example.com' } })
    fireEvent.click(screen.getByRole('radio', { name: /管理者/ }))
    fireEvent.click(screen.getByRole('button', { name: '招待メールを送る' }))

    await waitFor(() => expect(mocks.createStaff).toHaveBeenCalledTimes(1))
    expect(mocks.createStaff.mock.calls[0][0]).toMatchObject({
      name: '田中太郎',
      email: 'tanaka@example.com',
      role: 'admin',
      accountScope: 'accounts',
      scopedLineAccountIds: ['acct-shibuya'],
      assignedLineAccountId: 'acct-shibuya',
      canAccessDescendantAccounts: false,
    })
  })
})
