// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import StepReceipt from './step-receipt'

vi.mock('@/lib/qr-image', () => ({ qrToDataURL: async () => 'data:image/png;base64,iVBORw0KGgo=' }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('登録したLINEの受信確認', () => {
  it('1分を過ぎても友だち追加を案内し、届いたら確認済みになる', async () => {
    vi.useFakeTimers()
    const retry = vi.fn()
    const view = render(<StepReceipt status="waiting" name="試験用アカウント" basicId="@fixture" onRetry={retry} />)
    expect(screen.getByText('受信を待っています')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999) })
    expect(screen.queryByRole('button', { name: 'もう一度確かめる' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(screen.getByText('まだ届いていません')).toBeTruthy()
    expect(screen.getByRole('img', { name: '友だち追加のQRコード' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }))
    expect(retry).toHaveBeenCalledOnce()

    view.rerender(<StepReceipt status="confirmed" name="試験用アカウント" basicId="@fixture" onRetry={retry} />)
    expect(screen.getByText('受信できました')).toBeTruthy()
    expect(screen.getByText('3秒後に「使い方」へ進みます')).toBeTruthy()
    expect(screen.queryByRole('img', { name: '友だち追加のQRコード' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'もう一度確かめる' })).toBeNull()
  })
})
