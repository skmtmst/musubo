// @vitest-environment happy-dom
/*
 * 支払い確定の確認窓（NEXT-22 / NEXT-23）。
 *
 * 実物の React をマウントして操作する。ソース文字列の検査では次が固定できない。
 *   - 明細作成とLINE通知が1つのチェックで、ON/OFFがマウス操作と見た目・実状態で一致すること
 *   - プレビューが返さない却下件数を固定値で見せないこと
 *   - 無反応の「直す」が無く、本人への依頼導線だけが出ること
 *   - チェックを外して確定すると明細・通知の口を呼ばないこと
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'

const fixture = vi.hoisted(() => ({
  previewImpl: null as null | (() => Promise<unknown>),
  settlementPreviewImpl: null as null | (() => Promise<unknown>),
  recordsImpl: null as null | ((key?: string | null) => Promise<unknown>),
  getImpl: null as null | (() => Promise<unknown>),
  confirmImpl: null as null | (() => Promise<unknown>),
  statementImpl: null as null | (() => Promise<unknown>),
  confirmCalls: 0,
  confirmKeys: [] as string[],
  confirmVersions: [] as (string | undefined)[],
  statementCalls: 0,
}))

vi.mock('@/lib/api', () => ({
  api: {
    affiliates: {
      paymentPreview: () => fixture.previewImpl!(),
      settlementPreview: () => fixture.settlementPreviewImpl!(),
      settlementRecords: (_id: string, _accountId: string, key?: string | null) => fixture.recordsImpl!(key),
      get: () => fixture.getImpl!(),
      confirmPayment: (_id: string, body: { idempotencyKey: string; targetVersion?: string }) => {
        fixture.confirmCalls += 1
        fixture.confirmKeys.push(body.idempotencyKey)
        fixture.confirmVersions.push(body.targetVersion)
        return fixture.confirmImpl!()
      },
      createStatement: () => {
        fixture.statementCalls += 1
        return fixture.statementImpl!()
      },
    },
  },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) =>
    <a href={href} {...props}>{children}</a>,
}))

const { AffiliatePaymentConfirmDialog } = await import('@/v8/affiliates/dialogs')
const { forgetPaymentConfirmMemory, replacePaymentConfirm } = await import('@/v8/affiliates/payment-confirm-memory')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PREVIEW = {
  affiliateId: 'aff-1',
  affiliateName: '紹介者いち',
  code: 'ABC123',
  amount: 1000,
  conversionCount: 1,
  periodFrom: '2026-09-01T00:00:00.000Z',
  periodTo: '2026-09-30T23:59:59.999Z',
  closeDate: null,
  paymentDate: '2026-09-30',
  bankDestination: null,
  breakdown: [{ offerName: '案件A', conversions: 1, unitReward: 1000, subtotal: 1000 }],
  targetVersion: 'v1',
}

function renderDialog(settlement: { bankProfileRegistered: boolean } | null) {
  const confirmed = vi.fn()
  render(
    <AffiliatePaymentConfirmDialog
      target={{ id: 'aff-1', name: '紹介者いち' }}
      accountId="acc-1"
      settlement={settlement as never}
      periodTo={PREVIEW.periodTo}
      onClose={() => {}}
      onConfirmed={confirmed}
      onShowSettled={() => {}}
    />,
  )
  return { confirmed }
}

beforeEach(() => {
  verifiedStaffRole('owner')
  fixture.confirmCalls = 0
  fixture.confirmKeys = []
  fixture.confirmVersions = []
  fixture.statementCalls = 0
  fixture.previewImpl = async () => ({ success: true, data: PREVIEW })
  fixture.settlementPreviewImpl = async () => ({
    success: true,
    data: { carriedDeduction: { amount: 0 }, affiliates: [{ affiliateId: 'aff-1', deduction: 0, grossAmount: 1000 }] },
  })
  fixture.recordsImpl = async () => ({ success: true, data: { items: [], truncated: false } })
  fixture.getImpl = async () => ({
    success: true,
    data: { id: 'aff-1', name: '紹介者いち', friendId: 'fr-1', email: 'partner@example.com' },
  })
  fixture.confirmImpl = async () => ({
    success: true,
    data: { kind: 'created', settlementId: 'set-1', amount: 1000, conversionCount: 1, closedAt: '2026-09-20T00:00:00.000Z' },
  })
  fixture.statementImpl = async () => ({ success: true, data: { id: 'st-1' } })
})

afterEach(() => {
  verifiedStaffRole(null)
  cleanup()
  sessionStorage.clear()
  forgetPaymentConfirmMemory()
})

describe('NEXT-22: 明細作成とLINE通知のチェック', () => {
  test('窓を開いたままアカウントが変わったら、元に戻っても確定できない', async () => {
    const props = { settlement: null, periodTo: PREVIEW.periodTo, onClose: vi.fn(), onConfirmed: vi.fn(), onShowSettled: vi.fn() }
    const view = render(<AffiliatePaymentConfirmDialog {...props} accountId="acc-1" target={{ id: 'aff-1', name: '紹介者いち' }} />)
    await screen.findByRole('checkbox')
    view.rerender(<AffiliatePaymentConfirmDialog {...props} accountId="acc-2" target={{ id: 'aff-1', name: '紹介者いち' }} />)
    view.rerender(<AffiliatePaymentConfirmDialog {...props} accountId="acc-1" target={{ id: 'aff-1', name: '紹介者いち' }} />)
    expect(screen.getByText('アカウントが変わりました。窓を閉じて選び直してください')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /もう一度/ })).toBeNull()
    expect(screen.queryByText(/読み直してから確定/)).toBeNull()
    expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
    expect(fixture.confirmCalls).toBe(0)
  })
  test('窓を開いたまま対象オブジェクトが作り直されても鍵を保ち、連打しても一度だけ確定する', async () => {
    const props = { accountId: 'acc-1', settlement: null, periodTo: PREVIEW.periodTo, onClose: vi.fn(), onConfirmed: vi.fn(), onShowSettled: vi.fn() }
    let release!: (value: unknown) => void
    const paidKeys = new Set<string>()
    fixture.confirmImpl = () => {
      paidKeys.add(fixture.confirmKeys[fixture.confirmKeys.length - 1])
      return new Promise(resolve => { release = resolve })
    }
    const view = render(<AffiliatePaymentConfirmDialog {...props} target={{ id: 'aff-1', name: '紹介者いち' }} />)
    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)
    const first = screen.getByRole('button', { name: /で確定する/ })
    fireEvent.click(first)
    view.rerender(<AffiliatePaymentConfirmDialog {...props} target={{ id: 'aff-1', name: '紹介者いち' }} />)
    await act(async () => { release({ success: false, error: 'retry' }) })
    const retry = await screen.findByRole('button', { name: /で確定する/ })
    await act(async () => { fireEvent.click(retry); fireEvent.click(retry) })
    expect(fixture.confirmCalls).toBe(2)
    expect(fixture.confirmKeys).toHaveLength(2)
    expect(fixture.confirmKeys[0]).toBeTruthy()
    expect(fixture.confirmKeys[1]).toBe(fixture.confirmKeys[0])
    expect(paidKeys.size).toBe(1)
    await act(async () => { release({ success: false, error: 'retry' }) })
  })
  test('チェックは1つだけで、ON/OFFが操作・実状態で一致する', async () => {
    renderDialog({ bankProfileRegistered: true })
    // m21u: 素の input＋飾りアイコンを共通の Checkbox へ置き換えた。
    // 見た目は共通部品が実状態に連動させるので、ここでは名前・個数・実状態だけ見る。
    const checkbox = await screen.findByRole('checkbox', { name: '支払明細を作成して、この方のLINEに知らせる' })
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    // 既定はON。
    expect((checkbox as HTMLInputElement).checked).toBe(true)
    await act(async () => {
      fireEvent.click(checkbox)
    })
    expect((checkbox as HTMLInputElement).checked).toBe(false)
    await act(async () => {
      fireEvent.click(checkbox)
    })
    expect((checkbox as HTMLInputElement).checked).toBe(true)
  })

  test('チェックを外して確定すると、明細・通知の口を呼ばない', async () => {
    const { confirmed } = renderDialog({ bankProfileRegistered: true })
    const checkbox = await screen.findByRole('checkbox')
    await act(async () => {
      fireEvent.click(checkbox)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /で確定する/ }))
    })
    await waitFor(() => expect(confirmed).toHaveBeenCalled())
    expect(fixture.confirmCalls).toBe(1)
    expect(fixture.statementCalls).toBe(0)
  })

  test('チェックを付けて確定すると、明細とLINE通知の口を1回呼ぶ', async () => {
    const { confirmed } = renderDialog({ bankProfileRegistered: true })
    await screen.findByRole('checkbox')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /で確定する/ }))
    })
    await waitFor(() => expect(fixture.statementCalls).toBe(1))
    expect(fixture.confirmCalls).toBe(1)
    expect(confirmed).toHaveBeenCalled()
  })
})

describe('見ていた対象だけを確定する', () => {
  const conflict = (code: string) => Object.assign(new Error('409'), { name: 'ApiError', status: 409, code })
  const press = async (name: RegExp) => { const button = await screen.findByRole('button', { name }); await act(async () => { fireEvent.click(button) }) }

  test('対象が変わったと断られたら読み直し、鍵はそのまま新しい版で送る', async () => {
    renderDialog({ bankProfileRegistered: true })
    await screen.findByRole('checkbox')
    fixture.confirmImpl = async () => { throw conflict('SETTLEMENT_CHANGED') }
    fixture.previewImpl = async () => ({ success: true, data: { ...PREVIEW, amount: 2500, conversionCount: 2, targetVersion: 'v2' } })
    await press(/1,000 で確定する/)
    expect(await screen.findByText(/今回の送信では確定していません/)).toBeTruthy()
    expect(fixture.confirmCalls).toBe(1)
    expect(fixture.statementCalls).toBe(0)
    await press(/2,500 で確定する/)
    expect(fixture.confirmVersions).toEqual(['v1', 'v2'])
    expect(fixture.confirmKeys[1]).toBe(fixture.confirmKeys[0])
  })

  test('対象の版が返らない時は確定させず、読み直しを案内する', async () => {
    fixture.previewImpl = async () => ({ success: true, data: { ...PREVIEW, targetVersion: undefined } })
    renderDialog({ bankProfileRegistered: true })
    expect(await screen.findByText('確定する内容を読み込めませんでした')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
  })

  test('すでに確定済みだった時は、済んでいた額と件数を見せ、明細と知らせは出さない', async () => {
    fixture.confirmImpl = async () => ({ success: true, data: { kind: 'duplicate', settlementId: 'set-0', amount: 3000, conversionCount: 3, closedAt: '2026-09-19T00:00:00.000Z', targetVersion: 'v0' } })
    const { confirmed } = renderDialog({ bankProfileRegistered: true })
    await screen.findByRole('checkbox')
    fixture.previewImpl = async () => ({ success: true, data: { ...PREVIEW, amount: 0, conversionCount: 0 } })
    await press(/で確定する/)
    expect(await screen.findByText(/すでに確定済みでした（.*3,000・3件/)).toBeTruthy()
    expect(screen.queryByText(/確定しますか/)).toBeNull()
    expect(fixture.statementCalls).toBe(0)
    expect(confirmed).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
  })

  test('確定の後に明細だけ失敗したら、確定は送らず、明細と知らせだけをやり直せる', async () => {
    renderDialog({ bankProfileRegistered: true })
    fixture.statementImpl = async () => { throw Object.assign(new Error('statement'), { name: 'ApiError', status: 422 }) }
    await press(/で確定する/)
    expect(await screen.findByText(/支払明細とLINE通知を作れませんでした/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
    await press(/明細とLINEの知らせだけをやり直す/)
    expect(fixture.statementCalls).toBe(2)
    expect(fixture.confirmCalls).toBe(1)
  })
})

describe('NEXT-23: 精算確認の内訳と振込先', () => {
  test('プレビューが返さない却下件数・除外金額を固定値で出さない', async () => {
    renderDialog({ bankProfileRegistered: true })
    await screen.findByRole('checkbox')
    expect(screen.queryByText(/却下した\d+件/)).toBeNull()
    expect(screen.queryByText(/（却下した.*は入れていません）/)).toBeNull()
  })

  test('無反応の「直す」は無く、本人への依頼導線が出る', async () => {
    renderDialog({ bankProfileRegistered: false })
    await screen.findByRole('checkbox')
    expect(screen.queryByRole('button', { name: '直す' })).toBeNull()
    const link = await screen.findByRole('link', { name: '本人にLINEで依頼する' })
    expect(link.getAttribute('href')).toBe('/chats?friend=fr-1')
  })

  test('友だちと結び付いていない紹介者は連絡先で依頼し、手段が無ければ飾りのボタンを置かない', async () => {
    fixture.getImpl = async () => ({
      success: true,
      data: { id: 'aff-1', name: '紹介者いち', friendId: null, email: 'partner@example.com' },
    })
    renderDialog({ bankProfileRegistered: false })
    const mail = await screen.findByRole('link', { name: 'メールで依頼する' })
    expect(mail.getAttribute('href')).toContain('mailto:partner@example.com')
    cleanup()
    fixture.getImpl = async () => ({
      success: true,
      data: { id: 'aff-1', name: '紹介者いち', friendId: null, email: null },
    })
    renderDialog({ bankProfileRegistered: false })
    await screen.findByRole('checkbox')
    expect(screen.queryByRole('link', { name: /依頼する/ })).toBeNull()
    expect(screen.getByText(/連絡先がありません/)).toBeTruthy()
  })

  test('精算内訳の形が欠けた成功応答でも落ちずに表示失敗を案内し、確定ボタンを出さない', async () => {
    fixture.previewImpl = async () => ({ success: true, data: { items: [], total: 0 } })
    renderDialog({ bankProfileRegistered: true })
    expect(await screen.findByText('確定する内容を読み込めませんでした')).toBeTruthy()
    expect(screen.getByText('金額を0とは扱いません。読み直してから確定してください。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
    expect(fixture.confirmCalls).toBe(0)
  })

  test('取り消し分の注意・確かめ直しの知らせ・担当者ロックが重なっても、2列配置と下部固定の案内で明細選択とCSV注記を保ち二重送信を防ぐ', async () => {
    verifiedStaffRole('staff')
    fixture.settlementPreviewImpl = async () => ({
      success: true,
      data: {
        carriedDeduction: { amount: 0 },
        affiliates: [{ affiliateId: 'aff-1', deduction: 2000, grossAmount: 30000 }],
      },
    })
    replacePaymentConfirm('acc-1', 'aff-1', null, {
      key: 'held-key-1',
      operation: 'held-op-1',
      statementKey: 'held-st-1',
      name: '紹介者いち',
      version: 'v0',
      choices: { v0: false, v1: false },
      unsure: true,
    })

    const { confirmed } = renderDialog({ bankProfileRegistered: true })
    const dialog = await screen.findByRole('dialog')
    const checkbox = await screen.findByRole('checkbox', { name: '支払明細を作成して、この方のLINEに知らせる' })

    // ①振込用CSVに入らない注記はスクロール本文の外（下部操作帯のleading枠）に固定される
    const body = dialog.querySelector('[data-window-body]') as HTMLElement
    const footerLeading = dialog.querySelector('[data-window-actions] [data-dialog-action-leading]') as HTMLElement
    expect(footerLeading).not.toBeNull()
    expect(footerLeading.textContent).toContain('振込そのものはここでは行いません。1件ずつ確定した分は、振込用CSVに入りません。')
    expect(body.textContent).not.toContain('1件ずつ確定した分は、振込用CSVに入りません。')

    // ②対象・内訳（左列）と取り消し注意・明細チェック欄（右列）が2列に分かれて同時に描画される
    const summaryCol = body.querySelector('[data-dialog-column="summary"]') as HTMLElement
    const contentCol = body.querySelector('[data-dialog-column="content"]') as HTMLElement
    expect(summaryCol).not.toBeNull()
    expect(contentCol).not.toBeNull()
    expect(summaryCol.textContent).toContain('案件A')
    expect(contentCol.textContent).toContain('取り消し分 ¥2,000 は、この確定では差し引かれません。')
    expect(contentCol.contains(checkbox)).toBe(true)
    expect(body.textContent).toContain('先に送った確定の記録は、まだ見つかりません')

    // 控えの選択（OFF）を引き継いで固定し、担当者権限では確定ボタンを押しても送信されない
    expect((checkbox as HTMLInputElement).checked).toBe(false)
    expect((checkbox as HTMLInputElement).disabled).toBe(true)
    const confirmBtn = screen.getByRole('button', { name: /1,000 で確定する/ })
    expect(confirmBtn.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(confirmBtn)
    expect(fixture.confirmCalls).toBe(0)

    // 「確定できたか確かめる」で記録が見つかれば、再送信せずに確定済み表示へ進む
    fixture.recordsImpl = async (key) => ({
      success: true,
      data: {
        truncated: false,
        items: [{
          settlementId: 'set-held',
          amount: 1000,
          conversionCount: 1,
          closedAt: '2026-09-20T00:00:00.000Z',
          kind: 'single',
          version: 1,
          targetVersion: 'v0',
          matchesKey: key === 'held-key-1',
          statement: null,
          statementIssuable: true,
        }],
      },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '確定できたか確かめる' }))
    })
    await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/すでに確定済みでした/)).toBeTruthy()
    expect(fixture.confirmCalls).toBe(0)
  })
})
