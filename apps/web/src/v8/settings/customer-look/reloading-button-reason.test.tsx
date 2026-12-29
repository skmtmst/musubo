// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

const mock = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { accountSettings: { getCustomerLook: mock.get, saveCustomerLook: mock.save } },
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'a', selectedAccount: { id: 'a', name: '店A' }, accounts: [{ id: 'a', name: '店A' }] }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => 'owner',
  canManageRole: (role: string) => ['owner', 'admin'].includes(role),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {}, useHideSettingsNav: () => {} }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/components/shared/customer-look-preview', () => ({
  default: ({ look }: { look: typeof DEFAULT_CUSTOMER_LOOK }) => <p>見本：{look.preset}</p>,
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: () => {} }))

import CustomerLookScreen from './screen'

beforeEach(() => {
  vi.resetAllMocks()
  verifiedStaffRole('owner')
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

describe('お客さまの画面のデザイン：最新デザインの読み直し中のボタン理由', () => {
  it('競合後の「最新を読み直す」通信中は、保存する・キャンセルの両方の共通ボタンへ読み直し中の理由を渡す', async () => {
    let resolveReload!: (value: { success: true; data: { look: typeof DEFAULT_CUSTOMER_LOOK; version: number } }) => void
    mock.get
      .mockResolvedValueOnce({ success: true, data: { look: DEFAULT_CUSTOMER_LOOK, version: 1 } })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveReload = resolve }))
    mock.save.mockRejectedValueOnce(new ApiError(409, 'ほかの人が先にデザインを保存しました'))

    render(<CustomerLookScreen />)
    await screen.findByText('見本：line')

    fireEvent.click(screen.getByRole('switch', { name: '満席の日・満席の時間を表示する' }))
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))

    const reloadButton = await screen.findByRole('button', { name: '最新を読み直す' })
    fireEvent.click(reloadButton)

    const saveButton = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
    const cancelButton = screen.getByRole('button', { name: 'キャンセル' }) as HTMLButtonElement
    await waitFor(() => {
      expect(saveButton.disabled).toBe(true)
      expect(cancelButton.disabled).toBe(true)
      expect(saveButton.getAttribute('aria-description')).toBe('最新のデザインを読み直しています')
      expect(saveButton.getAttribute('title')).toBe('最新のデザインを読み直しています')
      expect(cancelButton.getAttribute('aria-description')).toBe('最新のデザインを読み直しています')
      expect(cancelButton.getAttribute('title')).toBe('最新のデザインを読み直しています')
    })

    await act(async () => {
      resolveReload({ success: true, data: { look: DEFAULT_CUSTOMER_LOOK, version: 2 } })
    })
    await waitFor(() => expect(saveButton.disabled).toBe(false))
  })
})
