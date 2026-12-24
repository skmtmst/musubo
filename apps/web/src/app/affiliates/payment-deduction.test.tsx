// @vitest-environment happy-dom
/*
 * R287/R288: 支払い画面の再開と差し引き表示。
 * - R287: 締め済みがあれば開き直しで明細・CSVの続きに戻る（再開口の配線）。
 * - R288: 行に「元の報酬−差し引き」を出し、繰り越しの帯で方針を示す。
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AffiliateShell } from '@/v8/affiliates/frame'
import PaymentTab from '@/v8/affiliates/payment'

const fixture = vi.hoisted(() => ({
  previewImpl: null as null | (() => Promise<unknown>),
  currentImpl: null as null | (() => Promise<unknown>),
}))

const PREVIEW = {
  lineAccountId: 'acc-1',
  periodFrom: '2026-09-01T00:00:00.000Z',
  periodTo: '2026-09-30T23:59:59.999Z',
  currency: 'JPY',
  totalAmount: 700,
  conversionCount: 1,
  affiliates: [{
    affiliateId: 'aff-1',
    affiliateName: '田中',
    code: 'tanaka',
    amount: 700,
    grossAmount: 1000,
    deduction: 300,
    conversionCount: 1,
    bankProfileRegistered: true,
  }],
  excludedZeroAmount: { count: 0, rows: [] },
  carriedOver: { count: 0, amount: 0 },
  totalDeduction: 300,
  carriedDeduction: { count: 1, amount: 100 },
  previewVersion: 'version-1',
}

const RESUMED = {
  settlementId: 'settlement-1',
  state: 'closed',
  version: 1,
  closedAt: '2026-09-30T10:00:00.000Z',
  totalAmount: 700,
  conversionCount: 1,
  periodFrom: '2026-09-01T00:00:00.000Z',
  periodTo: '2026-09-30T23:59:59.999Z',
  affiliates: [{
    affiliateId: 'aff-1',
    affiliateName: '田中',
    code: 'tanaka',
    amount: 700,
    conversionCount: 1,
    statementIssued: false,
    bankProfileRegistered: true,
  }],
  batch: null,
}

vi.mock('@/lib/api', () => ({
  api: {
    affiliates: {
      settlementPreview: () => fixture.previewImpl!(),
      paymentSummaries: () => Promise.resolve({ success: true, data: [] }),
      settlementCurrent: () => fixture.currentImpl!(),
    },
  },
}))

function AffiliatePaymentTab({ accountId }: { accountId: string }) {
  return <AffiliateShell.Provider value={{ tab: 'payment', readonly: false, narrow: false, accountId, counts: {}, setCount: () => {}, focusAffiliateId: null }}><PaymentTab /></AffiliateShell.Provider>
}

afterEach(() => {
  cleanup()
})

describe('R287 締め後に開き直しても明細・CSVを再開できる', () => {
  test('締め済みがあれば明細・CSVが押せ、再開の帯が出る', async () => {
    fixture.previewImpl = () => Promise.resolve({
      success: true,
      data: { ...PREVIEW, totalAmount: 0, conversionCount: 0, affiliates: [] },
    })
    fixture.currentImpl = () => Promise.resolve({ success: true, data: RESUMED })
    render(<AffiliatePaymentTab accountId="acc-1" />)
    await waitFor(() => {
      expect(screen.getByText(/締めた記録を読み出しました/)).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: '支払明細をまとめて出す' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /銀行用 CSV/ })).toBeTruthy()
  })
})

describe('R288 支払い画面の差し引き表示', () => {
  test('行に元の報酬と差し引きを分け、繰り越しの帯を出す', async () => {
    fixture.previewImpl = () => Promise.resolve({ success: true, data: PREVIEW })
    fixture.currentImpl = () => Promise.resolve({ success: true, data: null })
    render(<AffiliatePaymentTab accountId="acc-1" />)
    await waitFor(() => {
      expect(screen.getByText('今回 払う額')).toBeTruthy()
    })
    expect(within(await screen.findByRole('row', { name: /田中/ })).getByText('¥700')).toBeTruthy()
    expect(screen.getByText(/元の報酬 ¥1,000 − 取消 ¥300/)).toBeTruthy()
    expect(screen.getByText(/締めたあとに取り消された分 ¥300 を差し引いています/)).toBeTruthy()
    expect(screen.getByText(/今回引ききれない ¥100 は次回へ繰り越し/)).toBeTruthy()
  })

  test('認め直された分を返す時は、行と知らせに返す額を出す', async () => {
    fixture.previewImpl = () => Promise.resolve({ success: true, data: { ...PREVIEW, totalAmount: 1000, totalReturned: 300, carriedDeduction: { count: 0, amount: 0 }, affiliates: [{ ...PREVIEW.affiliates[0], amount: 1000, returned: 300 }] } })
    fixture.currentImpl = () => Promise.resolve({ success: true, data: null })
    render(<AffiliatePaymentTab accountId="acc-1" />)
    expect(await screen.findByText('元の報酬 ¥1,000 − 取消 ¥300 ＋ 返す分 ¥300')).toBeTruthy()
    expect(screen.getByText('前に差し引いたあとで認め直された分 ¥300 を、今回の支払いで返します。')).toBeTruthy()
  })
})

describe('差し引きなどで0円になった人', () => {
  const zero = { ...PREVIEW.affiliates[0]!, affiliateId: 'aff-0', affiliateName: '鈴木', amount: 0, grossAmount: 0, returned: 300, conversionCount: 0, bankProfileRegistered: false, transferRequired: false }
  const paid = { ...PREVIEW.affiliates[0]!, transferRequired: true }

  test('口座の登録を求めず、振込ありとなしの人数を分ける', async () => {
    fixture.previewImpl = () => Promise.resolve({ success: true, data: { ...PREVIEW, affiliates: [paid, zero] } })
    fixture.currentImpl = () => Promise.resolve({ success: true, data: null })
    render(<AffiliatePaymentTab accountId="acc-1" />)
    const row = within(await screen.findByRole('row', { name: /鈴木/ }))
    expect(row.getByText('振込なし')).toBeTruthy()
    expect(row.queryByText('振込先待ち')).toBeNull()
    expect(screen.getByText('振込あり 1 人・振込なし 1 人')).toBeTruthy()
    expect(row.getByText('今回は登録不要')).toBeTruthy()
    expect(screen.queryByText(/振込先が登録されていない人が/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /期間を締める/ }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText('振込あり 1 人・振込なし 1 人')).toBeTruthy()
    expect(dialog.queryByText(/振込先が未登録の人が/)).toBeNull()
  })

  test('振込がある人の口座が無い時は、その人だけを知らせる', async () => {
    fixture.previewImpl = () => Promise.resolve({ success: true, data: { ...PREVIEW, affiliates: [{ ...paid, bankProfileRegistered: false }, zero] } })
    fixture.currentImpl = () => Promise.resolve({ success: true, data: null })
    render(<AffiliatePaymentTab accountId="acc-1" />)
    expect(await screen.findByText(/振込先が登録されていない人が 1 人います（田中）/)).toBeTruthy()
  })

  test.each([[[zero], true], [[zero, paid], false]])('全員が0円の時だけ、銀行用CSVを押せない形にする', async (affiliates, locked) => {
    fixture.previewImpl = () => Promise.resolve({ success: true, data: { ...PREVIEW, totalAmount: 0, conversionCount: 0, affiliates: [] } })
    fixture.currentImpl = () => Promise.resolve({ success: true, data: { ...RESUMED, affiliates: affiliates.map((item) => ({ ...item, statementIssued: false })) } })
    render(<AffiliatePaymentTab accountId="acc-1" />)
    await screen.findByText(/締めた記録を読み出しました/)
    expect((screen.getByRole('button', { name: /銀行用 CSV/ }) as HTMLButtonElement).disabled).toBe(locked)
    expect(screen.queryByText(/振り込む相手はいません。明細は出せます。/) !== null).toBe(locked)
  })
})
