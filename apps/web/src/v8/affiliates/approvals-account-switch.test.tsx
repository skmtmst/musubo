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
      duplicateFlag: boolean
      sameOrderDuplicate: boolean
      orderStatus: 'current' | 'refunded' | 'cancelled' | null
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
    approvalStatus: 'pending' as const,
    duplicateFlag: false,
    sameOrderDuplicate: false,
    orderStatus: null as 'current' | 'refunded' | 'cancelled' | null,
    rewardAmount: 1000,
    value: 10000,
    ...overrides,
  })
  return {
    account: 'shop-a' as string | null,
    shopAItems: [item('a')],
    shopBItems: [item('b')],
    truncatedA: false,
    send: vi.fn(),
    approveOne: vi.fn(),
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
      status === 'pending' && options.accountId === 'shop-a'
        ? offset > 0
          ? []
          : state.shopAItems
        : status === 'pending' && options.accountId === 'shop-b'
          ? state.shopBItems
          : [],
    truncated: status === 'pending' && options.accountId === 'shop-a' && offset === 0 ? state.truncatedA : false,
  }),
}))

import ApprovalsTab from './approvals'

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

afterEach(() => cleanup())

async function openWizardForShopA() {
  fireEvent.click(await screen.findByRole('checkbox', { name: 'お客様Aの成果を選ぶ' }))
  const bar = await screen.findByRole('region', { name: '選択中のまとめ操作' })
  fireEvent.click(within(bar).getByRole('button', { name: /操作を選択する/ }))
  await screen.findByRole('button', { name: /実行内容を確認/ })
}

function confirmDialogOrNull(): HTMLElement | null {
  const heading = screen.queryByText(/件を認めますか/)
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
