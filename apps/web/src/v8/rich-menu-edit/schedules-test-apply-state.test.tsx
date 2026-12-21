// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  testApplyState: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      richMenuGroups: {
        ...actual.api.richMenuGroups,
        listSchedules: fx.listSchedules,
        testApplyState: fx.testApplyState,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import RichMenuSchedules from './schedules'
import RichMenuTestApply from './test-apply'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('リッチメニュー補助ダイアログの読み込み表示と再試行制御', () => {
  it('公開予約の一覧は読み込み中に共通表示を出し、429の待ち時間案内と再試行連打防止を行う', async () => {
    const first = deferred<{ success: true; data: [] }>()
    const second = deferred<{ success: true; data: [] }>()
    fx.listSchedules
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 30))
      .mockReturnValueOnce(second.promise)

    render(<RichMenuSchedules groupId="g-1" canOperate restoreMenus={[]} />)
    fireEvent.click(screen.getByRole('button', { name: '公開予約の一覧' }))
    const dialog = await screen.findByRole('dialog', { name: '公開予約の一覧' })

    expect(await within(dialog).findByText(/30秒ほど待ってから/)).toBeTruthy()
    const retry = within(dialog).getByRole('button', { name: '再試行' })
    const before = fx.listSchedules.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.listSchedules).toHaveBeenCalledTimes(before + 1)
    expect(dialog.querySelector('[data-list-state="loading"]')).not.toBeNull()

    await act(async () => { second.resolve({ success: true, data: [] }) })
    expect(await within(dialog).findByText(/まだ公開予約はありません/)).toBeTruthy()
    expect(first).toBeTruthy()
  })

  it('テスト適用状態は読み込み中に共通表示を出し、429の待ち時間案内と再試行連打防止を行う', async () => {
    const second = deferred<{ success: true; data: { linked: false; linkGuidance: string; destination: null; active: null; recent: [] } }>()
    fx.testApplyState
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 35))
      .mockReturnValueOnce(second.promise)

    render(<RichMenuTestApply groupId="g-1" accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: '自分のLINEで試す' }))
    const dialog = await screen.findByRole('dialog', { name: '自分のLINEで試す' })

    expect(await within(dialog).findByText(/35秒ほど待ってから/)).toBeTruthy()
    const retry = within(dialog).getByRole('button', { name: '再試行' })
    const before = fx.testApplyState.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.testApplyState).toHaveBeenCalledTimes(before + 1)
    expect(dialog.querySelector('[data-list-state="loading"]')).not.toBeNull()

    await act(async () => {
      second.resolve({
        success: true,
        data: { linked: false, linkGuidance: 'LINE連携が必要です。', destination: null, active: null, recent: [] },
      })
    })
    expect(await within(dialog).findByText('LINE連携が必要です。')).toBeTruthy()
  })
})
