// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  rules: vi.fn(),
  sends: vi.fn(),
  save: vi.fn(),
}))

vi.mock('@/components/shared/preparing-dialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/preparing-dialog')>()),
  usePreparingDialog: () => ({ open: vi.fn(), dialog: null }),
}))
vi.mock('@/components/shared/toast', () => ({ notifySaved: vi.fn(), notifyToast: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', () => ({
  ecAutoLineApi: {
    rules: (...args: unknown[]) => fx.rules(...args),
    sends: (...args: unknown[]) => fx.sends(...args),
    save: (...args: unknown[]) => fx.save(...args),
  },
}))

import EcAutoLine from './auto-line'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleRules = [
  { kind: 'cart' as const, enabled: true, waitMinutes: 60, version: 3, messages: [], testMode: true },
]

beforeEach(() => {
  vi.clearAllMocks()
  fx.sends.mockResolvedValue({ success: true, data: { total: 5, items: [] } })
})

afterEach(() => {
  cleanup()
})

describe('自動LINEのアカウント切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('店Aから店Bへ切り替えて読み込み中の間は店Aの表を残さず、店Aへ戻してもオフ通信が終わるまで二重送信しない', async () => {
    const holdSaveA = deferred<{ success: boolean }>()
    const holdLoadB = deferred<{ success: boolean; data: typeof sampleRules }>()
    fx.rules.mockImplementation((accountId: string) => {
      if (accountId === 'acc-a') return Promise.resolve({ success: true, data: sampleRules })
      return holdLoadB.promise
    })
    fx.save.mockReturnValue(holdSaveA.promise)

    const view = render(<EcAutoLine accountId="acc-a" canEdit />)
    const toggleA = await screen.findByRole('switch', { name: 'カゴ落ちの自動の LINE' })
    fireEvent.click(toggleA)
    await waitFor(() => expect(fx.save).toHaveBeenCalledTimes(1))

    view.rerender(<EcAutoLine accountId="acc-b" canEdit />)
    expect(screen.queryByRole('switch', { name: 'カゴ落ちの自動の LINE' })).toBeNull()

    view.rerender(<EcAutoLine accountId="acc-a" canEdit />)
    const toggleAgain = await screen.findByRole('switch', { name: 'カゴ落ちの自動の LINE' })
    fireEvent.click(toggleAgain)
    expect(fx.save).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdLoadB.resolve({ success: true, data: sampleRules })
      holdSaveA.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
