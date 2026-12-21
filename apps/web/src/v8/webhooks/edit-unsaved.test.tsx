// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/webhooks/edit',
  useSearchParams: () => new URLSearchParams('id=wh-1'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))

const detailMock = vi.fn()
const updateMock = vi.fn()
vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  api: {
    webhooks: {
      outgoing: {
        detail: (...args: unknown[]) => detailMock(...args),
        update: (...args: unknown[]) => updateMock(...args),
      },
    },
  },
}))

import EditWebhookPage from './edit'

afterEach(() => { cleanup(); detailMock.mockReset(); updateMock.mockReset() })

describe('送信Webhook編集の未保存確認', () => {
  it('読み込み後に名前を変更するとキャンセルとリンク移動で確認が出る', async () => {
    detailMock.mockResolvedValue({
      success: true,
      data: { id: 'wh-1', name: '注文通知', url: 'https://example.com/hook', eventTypes: ['*'], maxRetries: 3 },
    })

    render(
      <>
        <a href="/tags">別画面リンク</a>
        <EditWebhookPage />
      </>,
    )

    const nameInput = await screen.findByLabelText(/名前/) as HTMLInputElement
    await waitFor(() => expect(nameInput.value).toBe('注文通知'))

    fireEvent.change(nameInput, { target: { value: '注文通知（更新）' } })

    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByRole('link', { name: '別画面リンク' }))
    expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
    expect(nameInput.value).toBe('注文通知（更新）')
  })
})
