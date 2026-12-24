// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  del: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: { ...actual.api.media, delete: fx.del },
    },
  }
})
vi.mock('@/components/shared/toast', () => ({ notifyToast: fx.toast, notifySaved: fx.toast }))

import { renderHook } from '@testing-library/react'
import { useBulkRunner } from '@/components/shared/bulk-runner'
import { deleteMediaSelection } from '@/v8/contents/list-bulk-delete'

beforeEach(() => {
  fx.del.mockReset()
  fx.toast.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('まとめて削除の結果まとめと確認方式', () => {
  it('一部失敗時に成功数と失敗したファイル名を1つの文へまとめ、ブラウザconfirmを呼ばない', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    fx.del
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValueOnce(new Error('409 in use'))

    const setError = vi.fn()
    const setBulkBusy = vi.fn()
    const setBulkConfirm = vi.fn()
    const setBulkProgress = vi.fn()
    const setSelected = vi.fn()
    const load = vi.fn().mockResolvedValue(undefined)
    const loadKpis = vi.fn().mockResolvedValue(undefined)

    const items = [
      { id: 'm-1', filename: 'ok-photo.png' },
      { id: 'm-2', filename: 'used-banner.png' },
    ] as never as Array<{ id: string; filename: string }>
    /* 選ばれていて消せる札を候補にした、共通の実行の仕組み。 */
    const runner = renderHook(() => useBulkRunner({ getId: (item: { id: string }) => item.id, live: items, scope: 'acc-1', allowed: true })).result.current
    await deleteMediaSelection(
      {
        items: items as never,
        runner: runner as never,
        selectionItems: [],
        latestAccountRef: { current: 'acc-1' },
        selectedAccountId: 'acc-1',
        saveErrors: { capture: vi.fn() } as never,
        setBulkBusy,
        setBulkConfirm,
        setBulkProgress,
        setError,
        setSelected,
        load,
        loadKpis,
        isCurrent: () => true,
      },
      ['m-1', 'm-2'],
    )

    expect(confirmSpy).not.toHaveBeenCalled()
    expect(fx.del).toHaveBeenCalledTimes(2)
    const lastError = setError.mock.calls.at(-1)?.[0] as string
    expect(lastError).toContain('1')
    expect(lastError).toContain('used-banner.png')
    expect(lastError).not.toBe('削除に失敗しました。通信を確かめて、もう一度お試しください。')
  })
})
