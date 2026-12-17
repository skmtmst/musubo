// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    update: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/settings/accounts/detail',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: {
        ...actual.api.lineAccounts,
        update: (...args: unknown[]) => fx.update(...args),
      },
    },
  }
})

import { EditDialog } from './dialogs'
import type { AccountDetailView } from './view'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeAccount = (id: string, name: string): AccountDetailView => ({
  id,
  name,
  channelId: `ch-${id}`,
  isActive: true,
  isDefault: false,
  timezone: 'Asia/Tokyo',
  loginChannelId: null,
  liffId: null,
  ogSiteName: null,
  ogDefaultDescription: null,
  ogDefaultImageUrl: null,
  friendCapacity: null,
  capacityWarnAt: null,
  iconUrl: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  stats: { friendCount: 10 },
} as unknown as AccountDetailView)

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('アカウント詳細ダイアログの対象切替時のロック保持と完了照合', () => {
  it('アカウントAの登録内容保存中にアカウントBの編集窓へ切り替えるとAの完了でBの窓を閉じず、Aへ戻しても通信完了まで二重送信しない', async () => {
    const holdA = deferred<{ success: boolean }>()
    fx.update.mockReturnValue(holdA.promise)
    const accA = makeAccount('acc-a', 'A店アカウント')
    const accB = makeAccount('acc-b', 'B店アカウント')
    const onClose = vi.fn()
    const onSaved = vi.fn()

    const view = render(<EditDialog account={accA} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    fireEvent.change(screen.getByLabelText(/アカウント名/), { target: { value: 'A店アカウント改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    view.rerender(<EditDialog account={accB} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    expect(screen.getByDisplayValue('B店アカウント')).toBeTruthy()

    view.rerender(<EditDialog account={accA} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    fireEvent.change(screen.getByLabelText(/アカウント名/), { target: { value: 'A店アカウント改2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(fx.update).toHaveBeenCalledTimes(1)

    view.rerender(<EditDialog account={accB} canEditTimezone onClose={onClose} onSaved={onSaved} />)
    onClose.mockClear()
    onSaved.mockClear()

    await act(async () => {
      holdA.resolve({ success: true })
      await Promise.resolve()
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('B店アカウント')).toBeTruthy()
  })
})
