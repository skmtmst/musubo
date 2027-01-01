// @vitest-environment happy-dom
/*
 * 成果承認のまとめて操作における店舗切替時の保護・通信中の切替通知・
 * 要確認（返金・取り消し・重複）成果の除外と理由表示を検証する。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const toastSpy = vi.hoisted(() => vi.fn())

const state = vi.hoisted(() => {
  const item = (
    shop: 'a' | 'b',
    overrides: Partial<{
      eventId: string
      friendName: string
      affiliateName: string
      orderNumber: string
      duplicateFlag: boolean
      sameOrderDuplicate: boolean
      orderStatus: 'current' | 'refunded' | 'cancelled' | null
      approvalStatus: 'pending' | 'approved' | 'rejected'
      rewardAmount: number | null
      value: number | null
    }> = {},
  ) => ({
    eventId: `ev-${shop}1`,
    friendName: shop === 'a' ? 'お客様A' : 'お客様B',
    affiliateName: shop === 'a' ? '紹介者A' : '紹介者B',
    affiliateId: `aff-${shop}`,
    offerName: '案件',
    conversionPointName: '購入',
    lineAccountId: `shop-${shop}`,
    lineAccountName: shop === 'a' ? '店A' : '店B',
    createdAt: '2026-10-01T00:00:00Z',
    approvalStatus: 'pending' as 'pending' | 'approved' | 'rejected',
    duplicateFlag: false,
    sameOrderDuplicate: false,
    orderStatus: null as 'current' | 'refunded' | 'cancelled' | null,
    rewardAmount: 1000 as number | null,
    value: 10000 as number | null,
    ...overrides,
  })
  return {
    account: 'shop-a' as string | null,
    shopAItems: [item('a')],
    shopBItems: [item('b')],
    truncatedA: false,
    send: vi.fn(),
    approveOne: vi.fn(),
    resendNotice: vi.fn(),
    item,
  }
})

vi.mock('@/components/shared/toast', async (original) => {
  const actual = await original<typeof import('@/components/shared/toast')>()
  return {
    ...actual,
    notifyToast: (...args: unknown[]) => toastSpy(...args),
  }
})

vi.mock('./frame', async (original) => ({
  ...(await original<typeof import('./frame')>()),
  useAffiliateShell: () => ({
    readonly: false,
    narrow: false,
    accountId: state.account,
    setCount: vi.fn(),
    focusAffiliateId: null,
  }),
}))

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      conversionApprovals: {
        ...actual.api.conversionApprovals,
        bulkDecide: state.send,
        approve: state.approveOne,
        resendNotice: state.resendNotice,
      },
      affiliates: {
        ...actual.api.affiliates,
        list: async () => ({ success: true, data: [] }),
      },
    },
  }
})

vi.mock('./display', async (original) => ({
  ...(await original<typeof import('./display')>()),
  listAllConversionApprovals: async (
    status: string,
    offset: number,
    options: { accountId?: string | null } = {},
  ) => ({
    items:
      options.accountId === 'shop-a'
        ? offset > 0
          ? []
          : state.shopAItems.filter((entry) => entry.approvalStatus === status)
        : options.accountId === 'shop-b'
          ? state.shopBItems.filter((entry) => entry.approvalStatus === status)
          : [],
    truncated: status === 'pending' && options.accountId === 'shop-a' && offset === 0 ? state.truncatedA : false,
  }),
}))

import ApprovalsTab from './approvals'
import { resetUnconfirmedBulk } from './unconfirmed-bulk'
import { FollowupLeftNote, hasFollowupLeft, resetFollowupLeft } from './followup-left'
import { ApiError } from '@/lib/api/transport/errors'

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=approvals')
  state.account = 'shop-a'
  state.shopAItems = [state.item('a')]
  state.shopBItems = [state.item('b')]
  state.truncatedA = false
  toastSpy.mockReset()
  state.approveOne.mockReset().mockResolvedValue({ success: true, data: { id: 'ev-a1', approvalStatus: 'approved' } })
  state.send.mockReset().mockResolvedValue({
    success: true,
    data: { succeeded: ['ev-a1'], conflicted: [], denied: [], reviewRequired: [], failed: [] },
  })
})

afterEach(() => { cleanup(); resetUnconfirmedBulk(); resetFollowupLeft() })

async function openWizardForShopA() {
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様Aの成果を選ぶ' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  await screen.findByRole('button', { name: /実行内容を確認/ })
}

function confirmDialogOrNull(): HTMLElement | null {
  const heading = screen.queryByText(/件を(認めますか|認めない)/)
  return heading ? heading.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') : null
}

it('店を切り替えなければ、選んだ成果を確定の押し口から送る', async () => {
  render(<ApprovalsTab />)
  await openWizardForShopA()
  fireEvent.click(screen.getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1))
  expect(state.send.mock.calls[0]?.[0]).toEqual([{ id: 'ev-a1', status: 'approved', expectedStatus: 'pending' }])
})

it('まとめて操作の窓を開いたまま店を切り替えたら、前の店の成果を認めない', async () => {
  const view = render(<ApprovalsTab />)
  await openWizardForShopA()

  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })

  expect(screen.queryByRole('button', { name: /実行内容を確認/ })).toBeNull()
  const proceed = screen.queryByRole('button', { name: /実行内容を確認/ })
  if (proceed) fireEvent.click(proceed)
  await act(async () => {})
  const dialog = confirmDialogOrNull()
  const confirm = dialog ? (within(dialog).queryByRole('button', { name: '認める' }) as HTMLButtonElement | null) : null
  if (confirm && !confirm.disabled) fireEvent.click(confirm)
  await act(async () => {})

  const sentIds = state.send.mock.calls.flatMap(([items]) => (items as Array<{ id: string }>).map((entry) => entry.id))
  expect(sentIds).not.toContain('ev-a1')
})

it('確認の窓やまとめて処理の結果が出ている時に店を切り替えたら、窓も結果も消す', async () => {
  state.send.mockResolvedValueOnce({
    success: true,
    data: {
      succeeded: [],
      conflicted: [{ id: 'ev-a1', currentStatus: 'approved' }],
      denied: [],
      reviewRequired: [],
      failed: [],
    },
  })

  const view = render(<ApprovalsTab />)
  await openWizardForShopA()
  fireEvent.click(screen.getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  await act(async () => {
    fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  })
  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: 'キャンセル' }))
  expect(await screen.findByRole('status', { name: 'まとめて処理の結果' })).toBeTruthy()

  // 結果表示中に店Bへ切り替えると結果パネルが消える
  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  expect(screen.queryByRole('status', { name: 'まとめて処理の結果' })).toBeNull()
})

it('確定の通信中に店を切り替えたら、返事が来ても今の店の画面は変えず知らせだけ出す', async () => {
  let resolveSend!: (value: unknown) => void
  state.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveSend = resolve
      }),
  )

  const view = render(<ApprovalsTab />)
  await openWizardForShopA()
  fireEvent.click(screen.getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1))
  expect(state.send).toHaveBeenCalledWith(
    [{ id: 'ev-a1', status: 'approved', expectedStatus: 'pending' }],
    { lineAccountId: 'shop-a' },
  )

  // 返事が来る前に店Bへ切り替える
  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  expect(confirmDialogOrNull()).toBeNull()

  await act(async () => {
    resolveSend({
      success: true,
      data: {
        succeeded: [],
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [{ id: 'ev-a1', error: '保存失敗' }],
      },
    })
  })

  // 店Bの画面には店Aの失敗結果やエラー帯を混ぜず、知らせだけを出す
  expect(screen.queryByRole('status', { name: 'まとめて処理の結果' })).toBeNull()
  expect(document.body.textContent).not.toContain('ev-a1')
  expect(toastSpy).toHaveBeenCalledTimes(1)
})

it('窓を開いた後に要確認（返金・重複）になった成果は対象から外して理由を出し、1件ずつの操作は変えない', async () => {
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a1', friendName: 'お客様A1' }),
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2' }),
  ]

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A2の成果を選ぶ' }))

  // 確認の窓を開いた状態でサーバーから ev-a2 が「注文は返金済み」の要確認で返った場合も理由を出して除外し、再試行にも入れない
  state.send.mockResolvedValueOnce({
    success: true,
    data: {
      succeeded: ['ev-a1'],
      conflicted: [],
      denied: [],
      reviewRequired: [{ id: 'ev-a2', reasons: ['注文は返金済み'] }],
      failed: [],
    },
  })
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2', orderStatus: 'refunded' }),
  ]

  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  await act(async () => {
    fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  })
  expect(within(confirmDialogOrNull()!).getByRole('alert').textContent).toContain('確認が必要')

  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: 'キャンセル' }))
  const result = await screen.findByRole('status', { name: 'まとめて処理の結果' })
  expect(result.textContent).toContain('お客様A2')
  expect(result.textContent).toContain('注文は返金済み')
  expect(within(result).queryByRole('button', { name: '残りを選び直して再試行' })).toBeNull()

  // 1件ずつの「認める」押し口は要確認の行でも従来どおり動く
  fireEvent.click(screen.getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.approveOne).toHaveBeenCalledWith('ev-a2', 'pending'))
})

it('確認窓を開いている間に一覧更新で要確認へ変わった成果は送信前に対象から外し、理由を窓に出す', async () => {
  state.truncatedA = true
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a1', friendName: 'お客様A1' }),
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2' }),
  ]

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A2の成果を選ぶ' }))

  // 「さらに読み込む」の通信を一旦待たせたまま確認窓を開き、確認窓が開いたあとに重複の相手が読み込まれる状況を再現
  let releaseMore!: (value: { items: typeof state.shopAItems; truncated: boolean }) => void
  const displayMod = await import('./display')
  vi.spyOn(displayMod, 'listAllConversionApprovals').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        releaseMore = resolve
      }),
  )

  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  // 裏の読込で ev-a2 が返金済みに更新された最新データが届く（既存IDの最新化）
  await act(async () => {
    releaseMore({
      items: [state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2', orderStatus: 'refunded' })],
      truncated: false,
    })
  })

  const dialog = confirmDialogOrNull()!
  expect(dialog.textContent).toContain('注文は返金済み')
  expect(dialog.textContent).toContain('お客様A2')

  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: '認める' }))
  })
  expect(state.send).toHaveBeenCalledWith(
    [{ id: 'ev-a1', status: 'approved', expectedStatus: 'pending' }],
    { lineAccountId: 'shop-a' },
  )
})

it('通信失敗・時間切れ・5xxでは「できませんでした」や「もう一度押すと」を出さず、結果を確認できない対象の名前と番号を分けて出し一覧の再読込を案内する', async () => {
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a1', friendName: 'お客様A1', orderNumber: 'ORD-101' }),
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2', orderNumber: 'ORD-102' }),
  ]
  state.send.mockRejectedValueOnce(new ApiError(502, 'Bad Gateway'))

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A2の成果を選ぶ' }))

  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  await act(async () => {
    fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  })

  const dialog = confirmDialogOrNull()!
  const alertText = within(dialog).getByRole('alert').textContent ?? ''
  expect(alertText).toContain('結果を確認できない')
  expect(alertText).not.toContain('済み 0 件')
  expect(alertText).not.toContain('失敗 0 件')
  expect(alertText).toContain('結果を確認できない 2 件')
  expect(alertText).not.toContain('していない 0 件')
  expect(alertText).toContain('お客様A1（ORD-101）')
  expect(alertText).toContain('お客様A2（ORD-102）')
  expect(alertText).toContain('一覧を読み直')
  expect(alertText).not.toContain('できませんでした')
  expect(alertText).not.toContain('もう一度押すと')
  expect(within(dialog).getByRole('button', { name: 'もう一度' }).hasAttribute('disabled')).toBe(true)

  fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
  const result = await screen.findByRole('status', { name: 'まとめて処理の結果' })
  const resultText = result.textContent ?? ''
  expect(resultText).not.toContain('済み 0 件')
  expect(resultText).not.toContain('失敗 0 件')
  expect(resultText).toContain('結果を確認できない 2 件')
  expect(resultText).not.toContain('していない 0 件')
  expect(resultText).toContain('結果を確認できない：お客様A1（ORD-101）')
  expect(resultText).toContain('結果を確認できない：お客様A2（ORD-102）')
  expect(resultText).not.toContain('できませんでした')
  expect(within(result).queryByRole('button', { name: '残りを選び直して再試行' })).toBeNull()
  expect(within(result).getByRole('button', { name: '一覧を読み直す' })).toBeTruthy()
})

it('分割送信の途中で通信失敗や時間切れが起きたら残りの束を送らずに止め、済み・失敗・確認できない・していないの4分類で出す', async () => {
  state.shopAItems = Array.from({ length: 205 }, (_, index) =>
    state.item('a', {
      eventId: `ev-a${index + 1}`,
      friendName: `お客様A${index + 1}`,
      orderNumber: `ORD-${index + 1}`,
    }),
  )
  state.send
    .mockResolvedValueOnce({
      success: true,
      data: {
        succeeded: Array.from({ length: 98 }, (_, index) => `ev-a${index + 1}`),
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [
          { id: 'ev-a99', error: '案件の動作が未完です' },
          { id: 'ev-a100', error: '案件の動作が未完です' },
        ],
      },
    })
    .mockRejectedValueOnce(new Error('通信できませんでした。接続を確かめて、もう一度お試しください。'))

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /すべてを選択する/ }))
  await waitFor(() => expect(bar.textContent).toContain('205件を選択中'))
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  await act(async () => {
    fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  })

  // 2束目の通信不明で直ちに止まり、3束目（残り5件）は送信しない
  expect(state.send).toHaveBeenCalledTimes(2)

  const dialog = confirmDialogOrNull()!
  const alertText = within(dialog).getByRole('alert').textContent ?? ''
  expect(alertText).toContain('済み 98 件')
  expect(alertText).toContain('失敗 2 件')
  expect(alertText).toContain('結果を確認できない 100 件')
  expect(alertText).toContain('していない 5 件')
  expect(alertText).toContain('お客様A101（ORD-101）')
  expect(alertText).not.toContain('できませんでした')
  expect(alertText).not.toContain('もう一度押すと')

  fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
  const result = await screen.findByRole('status', { name: 'まとめて処理の結果' })
  const resultText = result.textContent ?? ''
  expect(resultText).toContain('済み 98 件')
  expect(resultText).toContain('失敗 2 件')
  expect(resultText).toContain('結果を確認できない 100 件')
  expect(resultText).toContain('していない 5 件')
  expect(resultText).toContain('結果を確認できない：お客様A101（ORD-101）')
  expect(resultText).toContain('していない')
  expect(resultText).toContain('お客様A201（ORD-201）')
  expect(within(result).queryByRole('button', { name: '残りを選び直して再試行' })).toBeNull()
})

it('分割送信の途中で店を切り替えたら次の束を送らずに止め、4分類の件数を知らせに出す', async () => {
  state.shopAItems = Array.from({ length: 102 }, (_, index) =>
    state.item('a', {
      eventId: `ev-a${index + 1}`,
      friendName: `お客様A${index + 1}`,
    }),
  )
  let resolveFirstBatch!: (value: unknown) => void
  state.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirstBatch = resolve
      }),
  )

  const view = render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /すべてを選択する/ }))
  await waitFor(() => expect(bar.textContent).toContain('102件を選択中'))
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1))

  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })

  await act(async () => {
    resolveFirstBatch({
      success: true,
      data: {
        succeeded: Array.from({ length: 99 }, (_, index) => `ev-a${index + 1}`),
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [{ id: 'ev-a100', error: '保存失敗' }],
      },
    })
  })

  // 2束目（残り2件）は送らず、4分類の件数を知らせに出す
  expect(state.send).toHaveBeenCalledTimes(1)
  expect(toastSpy).toHaveBeenCalledTimes(1)
  const toastText = String(toastSpy.mock.calls[0]?.[0] ?? '')
  expect(toastText).toContain('済み 99 件')
  expect(toastText).toContain('失敗 1 件')
  expect(toastText).not.toContain('結果を確認できない 0 件')
  expect(toastText).toContain('していない 2 件')
})

it('分割送信の途中で店Aから店Bへ切り替えて店Aへ戻しても、閉じた窓の残りの束は送らない', async () => {
  state.shopAItems = Array.from({ length: 102 }, (_, index) =>
    state.item('a', {
      eventId: `ev-a${index + 1}`,
      friendName: `お客様A${index + 1}`,
    }),
  )
  let resolveFirstBatch!: (value: unknown) => void
  state.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirstBatch = resolve
      }),
  )

  const view = render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /すべてを選択する/ }))
  await waitFor(() => expect(bar.textContent).toContain('102件を選択中'))
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1))

  // 店A → 店B → 店A と往復させる
  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  state.account = 'shop-a'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様A1の成果の操作' })
  expect(confirmDialogOrNull()).toBeNull()

  await act(async () => {
    resolveFirstBatch({
      success: true,
      data: {
        succeeded: Array.from({ length: 100 }, (_, index) => `ev-a${index + 1}`),
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [],
      },
    })
  })

  // 世代番号が進んでいるため、元の店Aに戻っていても2束目（残り2件）は送らない
  expect(state.send).toHaveBeenCalledTimes(1)
  expect(toastSpy).toHaveBeenCalledTimes(1)
  const toastText = String(toastSpy.mock.calls[0]?.[0] ?? '')
  expect(toastText).toContain('済み 100 件')
  expect(toastText).toContain('していない 2 件')
  expect(toastText).toContain('一覧を読み直します')
})

it('報酬未確定の成果では手順窓と確認窓の両方で売上の額を報酬と混ぜず、成果の金額と承認時に決まる旨を出す', async () => {
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a1', friendName: 'お客様A1', rewardAmount: null, value: 10000 }),
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2', rewardAmount: null, value: 10000 }),
  ]

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A2の成果を選ぶ' }))

  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))

  const wizard = await screen.findByRole('dialog')
  expect(wizard.textContent).toContain('成果の金額 ¥20,000')
  expect(wizard.textContent).toContain('報酬は認めた時に決まります')
  expect(wizard.textContent).not.toContain('報酬 ¥20,000')

  fireEvent.click(within(wizard).getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  const confirm = confirmDialogOrNull()!
  expect(confirm.textContent).toContain('成果の金額 ¥20,000')
  expect(confirm.textContent).toContain('報酬は認めた時に決まります')
  expect(confirm.textContent).not.toContain('報酬 ¥20,000')
})

it('1件の「認めない」窓を開いた後に裏の再読込で承認済みへ変わったら、押せなくして他の判断が入った案内を出す', async () => {
  let resolvePreviousBulk!: (value: unknown) => void
  state.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePreviousBulk = resolve
      }),
  )

  const view = render(<ApprovalsTab />)
  await openWizardForShopA()
  fireEvent.click(screen.getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1))

  // 店A → 店B → 店A と戻し、まだ前の通信が返る前に行メニューから「認めない（却下）」の窓を開く
  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  state.account = 'shop-a'
  view.rerender(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('button', { name: 'お客様Aの成果の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '認めない（却下）' }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  // 前の承認通信が完了して一覧が再読込され、ev-a1 が approved に変わる
  state.shopAItems = [state.item('a', { eventId: 'ev-a1', approvalStatus: 'approved' })]
  await act(async () => {
    resolvePreviousBulk({
      success: true,
      data: { succeeded: ['ev-a1'], conflicted: [], denied: [], reviewRequired: [], failed: [] },
    })
  })

  const rejectDialog = confirmDialogOrNull()!
  await waitFor(() => expect(rejectDialog.textContent).toContain('ほかの判断が入りました。閉じて確かめてください'))
  const rejectBtn = within(rejectDialog).getByRole('button', { name: '認めない（却下）' }) as HTMLButtonElement
  expect(rejectBtn.disabled).toBe(true)

  fireEvent.click(rejectBtn)
  await act(async () => {})
  // 最初の1回以外、却下の送信は一切行われない
  expect(state.send).toHaveBeenCalledTimes(1)
})

it('1件ずつの「認める」で通信失敗または503が起きた時は「失敗しました」と断定せず、結果を確認できない旨を出して一覧を読み直す', async () => {
  state.approveOne.mockRejectedValueOnce(new ApiError(503, 'Service Unavailable'))

  render(<ApprovalsTab />)
  const approveBtn = await screen.findByRole('button', { name: '認める' })
  // サーバー側では承認済みになっていたケース
  state.shopAItems = [state.item('a', { eventId: 'ev-a1', approvalStatus: 'approved' })]

  await act(async () => {
    fireEvent.click(approveBtn)
  })

  await waitFor(() => expect(document.body.textContent).toContain('結果を確認できません'))
  expect(document.body.textContent).toContain('一覧を読み直しました')
  expect(document.body.textContent).not.toContain('承認・却下に失敗しました')
  // 一覧が読み直され、承認待ちの一覧からは消えている
  await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'お客様Aの成果を選ぶ' })).toBeNull())
})

it('1件ずつの「認める」が503で、続く一覧の読み直しも失敗した時は「読み直しました」を出さず再読込ボタンを出す', async () => {
  state.approveOne.mockRejectedValueOnce(new ApiError(503, 'Service Unavailable'))

  render(<ApprovalsTab />)
  const approveBtn = await screen.findByRole('button', { name: '認める' })

  // 承認直後のバックグラウンド再読込（3ステータス分）を失敗させる
  const displayMod = await import('./display')
  const listSpy = vi
    .spyOn(displayMod, 'listAllConversionApprovals')
    .mockRejectedValueOnce(new Error('通信できませんでした'))
    .mockRejectedValueOnce(new Error('通信できませんでした'))
    .mockRejectedValueOnce(new Error('通信できませんでした'))

  await act(async () => {
    fireEvent.click(approveBtn)
  })

  await waitFor(() => expect(document.body.textContent).toContain('結果を確認できません'))
  expect(document.body.textContent).toContain('一覧も読み直せませんでした')
  expect(document.body.textContent).not.toContain('一覧を読み直しました')
  expect(document.body.textContent).not.toContain('承認・却下に失敗しました')

  // 通信が回復した後に「一覧を読み直す」を押せば最新状態へ更新され、警告も消える
  listSpy.mockRestore()
  state.shopAItems = [state.item('a', { eventId: 'ev-a1', approvalStatus: 'approved' })]
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '一覧を読み直す' }))
  })
  await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'お客様Aの成果を選ぶ' })).toBeNull())
  expect(document.body.textContent).not.toContain('一覧も読み直せませんでした')
})

it('一部だけ失敗した後の確認窓では済んだ分を題と一覧から除き、「もう一度」でも済んだ分を再送しない', async () => {
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a1', friendName: 'お客様A1' }),
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2' }),
  ]
  state.send
    .mockResolvedValueOnce({
      success: true,
      data: {
        succeeded: ['ev-a1'],
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [{ id: 'ev-a2', error: '一時エラー' }],
      },
    })
    .mockResolvedValueOnce({
      success: true,
      data: {
        succeeded: ['ev-a2'],
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [],
      },
    })

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A2の成果を選ぶ' }))

  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  await act(async () => {
    fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  })

  const afterPartial = confirmDialogOrNull()!
  expect(afterPartial.textContent).toContain('選んだ1 件を認めますか')
  expect(afterPartial.textContent).not.toContain('お客様A1／')
  expect(afterPartial.textContent).toContain('お客様A2／')

  await act(async () => {
    fireEvent.click(within(afterPartial).getByRole('button', { name: 'もう一度' }))
  })

  expect(state.send).toHaveBeenCalledTimes(2)
  expect(state.send.mock.calls[1]?.[0]).toEqual([
    { id: 'ev-a2', status: 'approved', expectedStatus: 'pending' },
  ])
})

it('100件を超える分割送信の途中で画面を離れたら残りの束を送らず、途中停止の4分類を知らせに出す', async () => {
  state.shopAItems = Array.from({ length: 103 }, (_, index) =>
    state.item('a', {
      eventId: `ev-a${index + 1}`,
      friendName: `お客様A${index + 1}`,
    }),
  )
  let resolveFirstBatch!: (value: unknown) => void
  state.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirstBatch = resolve
      }),
  )

  const view = render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /すべてを選択する/ }))
  await waitFor(() => expect(bar.textContent).toContain('103件を選択中'))
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' }))
  await waitFor(() => expect(state.send).toHaveBeenCalledTimes(1))

  // 1束目の応答待ちの間に別の画面へ移動してアンマウントされる
  view.unmount()

  await act(async () => {
    resolveFirstBatch({
      success: true,
      data: {
        succeeded: Array.from({ length: 100 }, (_, index) => `ev-a${index + 1}`),
        conflicted: [],
        denied: [],
        reviewRequired: [],
        failed: [],
      },
    })
  })

  expect(state.send).toHaveBeenCalledTimes(1)
  expect(toastSpy).toHaveBeenCalledTimes(1)
  const toastText = String(toastSpy.mock.calls[0]?.[0] ?? '')
  expect(toastText).toContain('済み 100 件')
  expect(toastText).toContain('していない 3 件')
})

it('確認窓を開いている間にすでに承認済みへ変わった成果は一括送信の対象から外し、承認待ちの成果だけを送る', async () => {
  state.truncatedA = true
  state.shopAItems = [
    state.item('a', { eventId: 'ev-a1', friendName: 'お客様A1' }),
    state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2' }),
  ]

  render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A1の成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様A2の成果を選ぶ' }))

  let releaseMore!: (value: { items: typeof state.shopAItems; truncated: boolean }) => void
  const displayMod = await import('./display')
  vi.spyOn(displayMod, 'listAllConversionApprovals').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        releaseMore = resolve
      }),
  )

  fireEvent.click(screen.getByRole('button', { name: 'さらに読み込む' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())

  // 裏の読込で ev-a2 が承認済み（approved）へ更新された最新データが届く
  await act(async () => {
    releaseMore({
      items: [state.item('a', { eventId: 'ev-a2', friendName: 'お客様A2', approvalStatus: 'approved' })],
      truncated: false,
    })
  })

  const dialog = confirmDialogOrNull()!
  expect(dialog.textContent).toContain('選んだ1 件を認めますか')
  expect(dialog.textContent).not.toContain('お客様A2／')

  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: '認める' }))
  })
  expect(state.send).toHaveBeenCalledWith(
    [{ id: 'ev-a1', status: 'approved', expectedStatus: 'pending' }],
    { lineAccountId: 'shop-a' },
  )
})

const heldNote = /前の操作で結果を確認できない成果 1 件：お客様A/

async function leaveAUnknown() {
  state.shopAItems = [state.item('a'), { ...state.item('a'), eventId: 'ev-c1', friendName: 'お客様C' }]
  state.send.mockRejectedValueOnce(new ApiError(503, 'Service Unavailable'))
  const view = render(<ApprovalsTab />)
  await openWizardForShopA()
  fireEvent.click(screen.getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  await act(async () => { fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' })) })
  fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: 'キャンセル' }))
  await screen.findByRole('status', { name: 'まとめて処理の結果' })
  expect(screen.queryByText(heldNote)).toBeNull()
  return view
}

it('承認できたか確認できない成果の知らせは、結果の欄を閉じても次の操作が成功しても残り、一覧で承認済みと分かると消える', async () => {
  await leaveAUnknown()
  fireEvent.click(within(screen.getByRole('status', { name: 'まとめて処理の結果' })).getByRole('button', { name: '閉じる' }))
  expect(screen.getByText(heldNote)).toBeTruthy()

  state.send.mockResolvedValueOnce({ success: true, data: { succeeded: ['ev-c1'], conflicted: [], denied: [], reviewRequired: [], failed: [] } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'お客様Cの成果を選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: /操作を選択する/ }))
  fireEvent.click(await screen.findByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  await act(async () => { fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' })) })
  await waitFor(() => expect(confirmDialogOrNull()).toBeNull())
  expect(await screen.findByText(heldNote)).toBeTruthy()

  state.shopAItems = state.shopAItems.map((entry) => ({ ...entry, approvalStatus: 'approved' as never }))
  fireEvent.click(screen.getByRole('button', { name: '一覧を読み直す' }))
  await waitFor(() => expect(screen.queryByText(heldNote)).toBeNull())
})

it('承認できたか確認できない成果の知らせは店ごとに残り、［確かめました］で消える', async () => {
  const view = await leaveAUnknown()
  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  expect(screen.queryByText(heldNote)).toBeNull()
  state.account = 'shop-a'
  view.rerender(<ApprovalsTab />)
  expect(await screen.findByText(heldNote)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '確かめました' }))
  expect(screen.queryByText(heldNote)).toBeNull()
})

async function approveOneUnknown(item = state.item('a')) {
  state.shopAItems = [item, { ...state.item('a'), eventId: 'ev-c1', friendName: 'お客様C' }]
  state.approveOne.mockRejectedValueOnce(new ApiError(503, 'Service Unavailable'))
  const view = render(<ApprovalsTab />)
  const row = (await screen.findByRole('button', { name: 'お客様Aの成果の操作' })).closest('tr')!
  await act(async () => { fireEvent.click(within(row).getByRole('button', { name: '認める' })) })
  await screen.findByText(/お客様A の成果は、結果を確認できません。一覧を読み直しましたので/)
  return view
}
async function approveC() {
  const row = screen.getByRole('button', { name: 'お客様Cの成果の操作' }).closest('tr')!
  await act(async () => { fireEvent.click(within(row).getByRole('button', { name: '認める' })) })
}

it('1件ずつの「認める」で確認できない成果の知らせも、次の1件を認めても店を替えて戻っても残り、一覧で承認済みと分かると消える', async () => {
  const view = await approveOneUnknown()
  expect(screen.queryByText(heldNote)).toBeNull()
  await approveC()
  expect(await screen.findByText(heldNote)).toBeTruthy()
  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  expect(screen.queryByText(heldNote)).toBeNull()
  state.account = 'shop-a'
  view.rerender(<ApprovalsTab />)
  expect(await screen.findByText(heldNote)).toBeTruthy()
  state.shopAItems = state.shopAItems.map((entry) => ({ ...entry, approvalStatus: 'approved' as never }))
  fireEvent.click(screen.getByRole('button', { name: '一覧を読み直す' }))
  await waitFor(() => expect(screen.queryByText(heldNote)).toBeNull())
})

it('1件ずつの「認める」の知らせは［確かめました］で消え、次の操作の後にも出ない', async () => {
  await approveOneUnknown()
  fireEvent.click(screen.getByRole('button', { name: '確かめました' }))
  expect(screen.queryByText(/結果を確認できません/)).toBeNull()
  await approveC()
  expect(screen.queryByText(heldNote)).toBeNull()
})

it('1件ずつの「認める」が届いていた時は、次の操作の後に知らせを残さない', async () => {
  state.approveOne.mockImplementationOnce(async () => {
    state.shopAItems = state.shopAItems.map((entry) => (entry.eventId === 'ev-a1' ? { ...entry, approvalStatus: 'approved' as never } : entry))
    throw new ApiError(503, 'Service Unavailable')
  })
  state.shopAItems = [state.item('a'), { ...state.item('a'), eventId: 'ev-c1', friendName: 'お客様C' }]
  render(<ApprovalsTab />)
  const row = (await screen.findByRole('button', { name: 'お客様Aの成果の操作' })).closest('tr')!
  await act(async () => { fireEvent.click(within(row).getByRole('button', { name: '認める' })) })
  await screen.findByText(/結果を確認できません。一覧を読み直しましたので/)
  await approveC()
  expect(screen.queryByText(heldNote)).toBeNull()
})

async function bulkApproveAC(data: Record<string, unknown>) {
  state.shopAItems = [state.item('a'), { ...state.item('a'), eventId: 'ev-c1', friendName: 'お客様C' }]
  state.send.mockResolvedValueOnce({ success: true, data: { succeeded: [], conflicted: [], denied: [], reviewRequired: [], failed: [], ...data } })
  const view = render(<ApprovalsTab />)
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様Cの成果を選ぶ' }))
  await openWizardForShopA()
  fireEvent.click(screen.getByRole('button', { name: /実行内容を確認/ }))
  await waitFor(() => expect(confirmDialogOrNull()).not.toBeNull())
  await act(async () => { fireEvent.click(within(confirmDialogOrNull()!).getByRole('button', { name: '認める' })) })
  return view
}
const leftNote = /お客様C の成果：承認は保存しました/

it('まとめて認めて後の処理だけが残った成果は、失敗に数えず、店ごとの知らせからやり直せる', async () => {
  const view = await bulkApproveAC({ succeeded: ['ev-a1'], failed: [{ id: 'ev-c1', error: '承認は保存しました。後の処理が終わっていません。', decision: 'saved' }] })
  await waitFor(() => expect(confirmDialogOrNull()).toBeNull())
  const result = await screen.findByRole('status', { name: 'まとめて処理の結果' })
  expect(result.textContent).toContain('成功 2 件')
  expect(result.textContent).not.toContain('失敗')
  expect(screen.getByText(leftNote)).toBeTruthy()

  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  expect(screen.queryByText(leftNote)).toBeNull()
  state.account = 'shop-a'
  view.rerender(<ApprovalsTab />)
  await screen.findByText(leftNote)

  state.approveOne.mockResolvedValueOnce({ success: true, data: { id: 'ev-c1', approvalStatus: 'approved' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' })) })
  expect(state.approveOne).toHaveBeenCalledWith('ev-c1', 'approved')
  await waitFor(() => expect(screen.queryByText(leftNote)).toBeNull())
})

it('まとめて認めて知らせだけが残った成果は、返された承認の版を添えて、知らせだけを送り直す', async () => {
  await bulkApproveAC({ succeeded: ['ev-a1'], failed: [{ id: 'ev-c1', error: '承認は保存しました。LINEの知らせは、まだ送れていません。', decision: 'saved', left: 'notice', approvedAt: 'T1' }] })
  await screen.findByText(leftNote)
  state.approveOne.mockClear()
  state.resendNotice.mockResolvedValueOnce({ success: true, data: { id: 'ev-c1', approvalStatus: 'approved' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' })) })
  expect(state.resendNotice).toHaveBeenCalledWith('ev-c1', 'T1')
  expect(state.approveOne).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByText(leftNote)).toBeNull())
})

it('まとめて認めて知らせが届いたか分からない成果は、成功に数えたうえで、確かめる場所を伝える', async () => {
  await bulkApproveAC({ succeeded: ['ev-a1', 'ev-c1'], noticeUnknown: ['ev-c1'] })
  expect((await screen.findByRole('status', { name: 'まとめて処理の結果' })).textContent).toContain('成功 2 件')
  expect(toastSpy).toHaveBeenCalledWith(expect.stringMatching(/^1 件は、LINEの知らせが届いたか分かりません。支払いの画面で/), { tone: 'error' })
})

it('残りのやり直しの途中で店を替えたら、前の店の次の成果は送らず、戻ると続きからやり直せる', async () => {
  const saved = (id: string) => ({ id, error: '承認は保存しました。後の処理が終わっていません。', decision: 'saved' })
  const view = await bulkApproveAC({ succeeded: [], failed: [saved('ev-a1'), saved('ev-c1')] })
  const redo = await screen.findByRole('button', { name: '残りの処理をやり直す' })
  let answer!: (value: unknown) => void
  state.approveOne.mockClear()
  state.approveOne.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  await act(async () => { fireEvent.click(redo) })
  expect(state.approveOne).toHaveBeenCalledTimes(1)
  const first = state.approveOne.mock.calls[0]![0] as string

  state.account = 'shop-b'
  view.rerender(<ApprovalsTab />)
  await screen.findByRole('button', { name: 'お客様Bの成果の操作' })
  await act(async () => { answer({ success: true, data: { id: first, approvalStatus: 'approved' } }); await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(state.approveOne).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: '残りの処理をやり直す' })).toBeNull()

  state.account = 'shop-a'
  view.rerender(<ApprovalsTab />)
  const again = await screen.findByRole('button', { name: '残りの処理をやり直す' })
  const other = first === 'ev-a1' ? 'ev-c1' : 'ev-a1'
  await act(async () => { fireEvent.click(again) })
  expect(state.approveOne.mock.calls.slice(1)).toEqual([[other, 'approved']])
})

it('替えた先の店にも残りがある時、前の店のやり直しの「処理中」を持ち込まず、前の店の続きも送らない', async () => {
  const left = (id: string) => ({ id, label: id, action: 'approved' as const, message: '承認は保存しました。' })
  const settledA = vi.fn()
  let answer!: (value: unknown) => void
  state.approveOne.mockClear()
  state.approveOne.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  const view = render(<FollowupLeftNote accountId="shop-a" items={[left('ev-a1'), left('ev-a2')]} onSettled={settledA} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '残りの処理をやり直す' })) })
  view.rerender(<FollowupLeftNote accountId="shop-b" items={[left('ev-b1')]} onSettled={() => {}} />)
  expect(screen.getByRole('button', { name: '残りの処理をやり直す' })).toHaveProperty('disabled', false)
  await act(async () => { answer({ success: true, data: { id: 'ev-a1', approvalStatus: 'approved' } }); await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(state.approveOne).toHaveBeenCalledTimes(1)
  expect(settledA).not.toHaveBeenCalled()
})

it('まとめて認めて保存できたか分からない成果は、失敗ではなく結果を確認できない成果に入れる', async () => {
  await bulkApproveAC({ succeeded: ['ev-a1'], failed: [{ id: 'ev-c1', error: '結果を確認できませんでした', decision: 'unknown' }] })
  const alertText = within(confirmDialogOrNull()!).getByRole('alert').textContent ?? ''
  expect(alertText).toContain('結果を確認できない 1 件：お客様C')
  expect(alertText).not.toContain('失敗 1 件')
})

it('後の処理が残っている行だけに、やり直しの操作を出す', async () => {
  const rowOf = (id: string, name: string, over: object) => ({ ...state.item('a'), eventId: id, friendName: name, approvalStatus: 'approved' as const, ...over })
  state.shopAItems = [
    rowOf('ev-1', '終わり', { rewardAmount: 0 }),
    rowOf('ev-2', '記録なし', { rewardAmount: null }),
    rowOf('ev-3', '取り消しのまま', { rewardEntryStatus: 'reversed' }),
    rowOf('ev-4', '却下で確定が残る', { approvalStatus: 'rejected', rewardEntryStatus: 'settled' }),
    rowOf('ev-5', '却下で終わり', { approvalStatus: 'rejected', rewardEntryStatus: 'reversed' }),
  ]
  expect(state.shopAItems.map((entry) => hasFollowupLeft(entry as never))).toEqual([false, true, true, true, false])
})
