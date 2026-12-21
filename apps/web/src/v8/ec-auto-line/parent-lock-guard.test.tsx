// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    rules: vi.fn(),
    sends: vi.fn(),
    save: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/ec-commerce',
  useSearchParams: () => new URLSearchParams('tab=auto-line'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async (original) => ({
  ...(await original<typeof import('@/components/shell/page-chrome')>()),
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', async (original) => {
  const actual = await original<typeof import('@/lib/api/helpers/gap3')>()
  return {
    ...actual,
    ecAutoLineApi: {
      ...actual.ecAutoLineApi,
      rules: (...args: unknown[]) => fx.rules(...args),
      sends: (...args: unknown[]) => fx.sends(...args),
      save: (...args: unknown[]) => fx.save(...args),
    },
  }
})

import EcCommerceScreen from '@/v8/settings/ec-commerce/screen'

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
  vi.clearAllMocks()
  fx.rules.mockResolvedValue({
    success: true,
    data: [
      { kind: 'cart', enabled: true, waitMinutes: 60, messages: [], version: 1 },
      { kind: 'browse', enabled: false, waitMinutes: 180, messages: [], version: 1 },
      { kind: 'restock', enabled: false, waitMinutes: 0, messages: [], version: 1 },
    ],
  })
  fx.sends.mockResolvedValue({ success: true, data: { total: 0, items: [] } })
})

afterEach(() => {
  cleanup()
})

describe('EcCommerceScreen 親タブ切替境界をまたぐ EcAutoLine のロック保持', () => {
  it('自動の LINE タブでオフ保存の通信中に別タブへ切り替えて戻っても ecAutoLineApi.save を2回呼ばない', async () => {
    const holdSave = deferred<{ success: boolean }>()
    fx.save.mockReturnValue(holdSave.promise)

    const view = render(<EcCommerceScreen tab="auto-line" renderConnector={() => null} />)
    const switches = await screen.findAllByRole('switch')
    fireEvent.click(switches[0])
    await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))

    // 別タブ（connector）へ切り替えて EcAutoLine をアンマウントし、再度 auto-line タブへ戻す
    view.rerender(<EcCommerceScreen tab="connector" renderConnector={() => <div data-testid="connector" />} />)
    expect(screen.getByTestId('connector')).toBeTruthy()

    view.rerender(<EcCommerceScreen tab="auto-line" renderConnector={() => null} />)
    const switches2 = await screen.findAllByRole('switch')
    fireEvent.click(switches2[0])
    expect(fx.save).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
