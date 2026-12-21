// @vitest-environment happy-dom
/*
 * 監査 PKG110：閲覧のみの資産一覧で、読めなかったことを「まだありません」と言わない。
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '@/lib/api'

const fixture = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, list: fixture.list } } }
})
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))

import StaffAssetList from './staff-asset-list'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('閲覧のみの資産一覧（PKG110）', () => {
  it('読めなかったときは失敗と読み直しを出し、「まだありません」は出さない', async () => {
    fixture.list.mockRejectedValueOnce(new Error('down'))
    render(<StaffAssetList kind="coupon" />)
    await waitFor(() => expect(screen.getByText('クーポンを読み込めませんでした')).toBeTruthy())
    expect(screen.queryByText(/テンプレートがありません/)).toBeNull()
  })

  it('本当に0件なら「まだありません」（対照）', async () => {
    fixture.list.mockResolvedValueOnce({ success: true, data: [] })
    render(<StaffAssetList kind="coupon" />)
    await waitFor(() => expect(screen.getByText('まだクーポンテンプレートがありません。')).toBeTruthy())
  })

  it('読み込み中は共通の読み込み状態を出し、403では権限案内を出す', async () => {
    let rejectLoad!: (reason: unknown) => void
    fixture.list.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectLoad = reject }))
    const view = render(<StaffAssetList kind="coupon" />)
    expect(view.container.querySelector('[data-list-state="loading"]')).not.toBeNull()
    rejectLoad(new ApiError(403, 'forbidden', 'FORBIDDEN'))
    await waitFor(() => expect(screen.getByText(/権限がありません/)).toBeTruthy())
  })

  it('再読み込みを連続で押しても1回しか取得しない', async () => {
    let resolveRetry!: (value: { success: true; data: [] }) => void
    fixture.list
      .mockRejectedValueOnce(new Error('down'))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))
    render(<StaffAssetList kind="coupon" />)
    const retry = await screen.findByRole('button', { name: 'もう一度読み込む' })
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fixture.list).toHaveBeenCalledTimes(2)
    resolveRetry({ success: true, data: [] })
    await waitFor(() => expect(screen.getByText('まだクーポンテンプレートがありません。')).toBeTruthy())
  })
})
