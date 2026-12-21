// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  tenantsMe: vi.fn(),
  accountGet: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('./settings-nav', () => ({ default: () => null, useHqSettingsFolderNav: () => undefined }))
vi.mock('./company-contact', () => ({ default: () => null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      tenants: { ...actual.api.tenants, me: fx.tenantsMe },
      lineAccounts: { ...actual.api.lineAccounts, get: fx.accountGet },
    },
  }
})

import HqSettingsV8 from './settings'
import AdditionalLinePayment from './additional-line-payment'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountGet.mockResolvedValue({ success: true, data: { name: '店A', displayName: '店A' } })
})

afterEach(() => {
  cleanup()
})

describe('統括設定と追加決済の再確認ボタンの二重押し防止', () => {
  it('統括名の再読み込み連打で通信を1回に抑える', async () => {
    const pending = deferred<{ success: true; data: { name: string } }>()
    fx.tenantsMe
      .mockRejectedValueOnce(new Error('down'))
      .mockReturnValueOnce(pending.promise)

    render(<HqSettingsV8 />)
    const retry = await screen.findByRole('button', { name: 'もう一度読み込む' })
    const before = fx.tenantsMe.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.tenantsMe).toHaveBeenCalledTimes(before + 1)

    await act(async () => { pending.resolve({ success: true, data: { name: '株式会社テスト' } }) })
    expect(await screen.findByDisplayValue('株式会社テスト')).toBeTruthy()
  })

  it('LINE追加決済の状態再確認を連打しても1回だけ実行する', async () => {
    const pending = deferred<void>()
    const onRefresh = vi.fn().mockReturnValueOnce(pending.promise)
    render(
      <AdditionalLinePayment
        state="waiting"
        addition={{
          lineAccountId: 'acc-1',
          amountDueYen: 5500,
          paymentUrl: 'https://example.test/pay',
          expiresAt: '2026-12-10T00:00:00Z',
        } as never}
        onRefresh={onRefresh}
      />,
    )
    const button = screen.getByRole('button', { name: '状態を再確認' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: '状態を再確認' })).toBeNull()

    await act(async () => { pending.resolve(undefined) })
    expect(screen.getByRole('button', { name: '状態を再確認' })).toBeTruthy()
  })
})
