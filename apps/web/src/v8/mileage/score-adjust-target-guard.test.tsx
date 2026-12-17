// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    adjust: vi.fn(),
  }
})

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      actionScores: {
        ...actual.api.actionScores,
        adjust: (...args: unknown[]) => fx.adjust(...args),
      },
    },
  }
})

import { ScoreAdjustDialog } from './score'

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
})

afterEach(() => {
  cleanup()
})

describe('行動スコア調整窓のアンマウント・店切替時のロック保持と完了照合', () => {
  it('行動スコアの手動調整通信中に窓が張り直されても古い完了で新しい窓を閉じず、親側ロックで通信完了まで二重送信しない', async () => {
    const holdAdjust = deferred<{ success: boolean }>()
    fx.adjust.mockReturnValue(holdAdjust.promise)
    const onCancel = vi.fn()
    const onCompleted = vi.fn(async () => {})
    const sharedLocks = new Set<string>()

    function Host({ accountId, friendName }: { accountId: string; friendName: string }) {
      return (
        <ScoreAdjustDialog
          key={accountId}
          accountId={accountId}
          friendId="f-1"
          friendName={friendName}
          currentScore={50}
          highMin={80}
          normalMin={30}
          band="normal"
          onCancel={onCancel}
          onCompleted={onCompleted}
          inFlightAdjusts={sharedLocks}
        />
      )
    }

    const view = render(<Host accountId="acc-a" friendName="A店顧客" />)
    fireEvent.change(screen.getByLabelText(/理由/), { target: { value: '調整理由A' } })
    fireEvent.click(screen.getByRole('button', { name: /点減らす/ }))
    await waitFor(() => expect(fx.adjust).toHaveBeenCalledTimes(1))

    view.rerender(<Host accountId="acc-b" friendName="B店顧客" />)
    view.rerender(<Host accountId="acc-a" friendName="A店顧客" />)
    fireEvent.change(screen.getByLabelText(/理由/), { target: { value: '調整理由A2' } })
    fireEvent.click(screen.getByRole('button', { name: /点減らす/ }))
    expect(fx.adjust).toHaveBeenCalledTimes(1)

    view.rerender(<Host accountId="acc-b" friendName="B店顧客" />)
    onCancel.mockClear()
    onCompleted.mockClear()

    await act(async () => {
      holdAdjust.resolve({ success: true })
      await Promise.resolve()
    })

    expect(onCancel).not.toHaveBeenCalled()
    expect(onCompleted).not.toHaveBeenCalled()
  })
})
