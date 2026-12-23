// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const policyMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      mileage: {
        ...actual.api.mileage,
        adjustmentPolicy: policyMock,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import MileageAdjustDialog, { mileageAdjustmentErrorMessage } from '@/v8/mileage/adjust-dialog'

beforeEach(() => {
  policyMock.mockResolvedValue({
    success: true,
    data: { configured: false, approvalThreshold: null },
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('手動マイル調整の失敗案内', () => {
  it('入力不備だけはWorkerが返した直し方を表示する', () => {
    expect(mileageAdjustmentErrorMessage(new ApiError(400, '残高を超えて減らすことはできません')))
      .toBe('残高を超えて減らすことはできません')
  })

  it.each([
    [403, 'この操作の権限がありません。オーナーか管理者に頼んでください。'],
    [404, '対象の友だちまたはLINEアカウントを確認できませんでした。'],
    [405, 'この環境ではマイル変更を実行できません。'],
    [409, '同じ操作との競合を確認しました。画面を読み直してからやり直してください。'],
    [428, '確認手順が完了していません。画面を閉じずに、もう一度内容を確認してください。'],
  ])('HTTP %iを運用者向けの言葉へ置き換える', (status, expected) => {
    expect(mileageAdjustmentErrorMessage(new ApiError(status))).toBe(expected)
  })

  it('承認境界の未設定は設定できる人とできない人で案内を分ける', async () => {
    const baseProps = {
      open: true,
      accountId: 'account-a',
      friendId: 'friend-1',
      friendName: '山田花子',
      friendRank: null,
      currentBalance: 500,
      onCancel: vi.fn(),
      onCompleted: vi.fn(async () => {}),
    }

    const { rerender } = render(
      React.createElement(MileageAdjustDialog, { ...baseProps, canConfigurePolicy: true }),
    )
    const ownerDialog = await screen.findByRole('dialog', { name: 'マイルを手で増やす・減らす' })
    expect(await within(ownerDialog).findByRole('button', { name: '承認境界を保存する' })).toBeTruthy()
    fireEvent.change(within(ownerDialog).getByLabelText('詳しい理由'), { target: { value: '問い合わせ対応のため調整' } })
    fireEvent.click(within(ownerDialog).getByRole('button', { name: 'マイルを変更する' }))
    expect(await within(ownerDialog).findByText(/下の欄で承認境界を設定してください/)).toBeTruthy()

    rerender(React.createElement(MileageAdjustDialog, { ...baseProps, open: false, canConfigurePolicy: false }))
    rerender(React.createElement(MileageAdjustDialog, { ...baseProps, open: true, canConfigurePolicy: false }))
    const staffDialog = await screen.findByRole('dialog', { name: 'マイルを手で増やす・減らす' })
    await vi.waitFor(() => expect(policyMock).toHaveBeenCalledTimes(2))
    expect(within(staffDialog).queryByRole('button', { name: '承認境界を保存する' })).toBeNull()
    fireEvent.change(within(staffDialog).getByLabelText('詳しい理由'), { target: { value: '問い合わせ対応のため調整' } })
    fireEvent.click(within(staffDialog).getByRole('button', { name: 'マイルを変更する' }))
    expect(await within(staffDialog).findByText(/オーナーへ設定を依頼してください/)).toBeTruthy()
  })

  it('サーバー内部の文と通信エラーをそのまま表示しない', () => {
    expect(mileageAdjustmentErrorMessage(new ApiError(500, 'Internal server error')))
      .toBe('マイルを変更できませんでした。時間をおいてもう一度お試しください。')
    expect(mileageAdjustmentErrorMessage(new Error('Failed to fetch')))
      .toBe('通信に失敗しました。接続を確認してもう一度お試しください。')
    expect(mileageAdjustmentErrorMessage(null)).toBe('通信に失敗しました。接続を確認してもう一度お試しください。')
  })
})
