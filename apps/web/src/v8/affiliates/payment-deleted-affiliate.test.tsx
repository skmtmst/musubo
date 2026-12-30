// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rememberStaffIdentity } from '@/lib/staff-identity-state'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'
import { forgetPayoutExportMemory } from './payout-export-memory'
import { currentSettlementPeriod, previousSettlementPeriod } from './display'

vi.mock('@/lib/session-snapshot', async (original) => ({
  ...await original<typeof import('@/lib/session-snapshot')>(),
  readSessionSnapshot: () => ({ stepUpMethod: 'password' }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
const toastSpy = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({
  ...await original<typeof import('@/components/shared/toast')>(),
  notifyToast: toastSpy,
}))

import PaymentTab from './payment'

const NOW = currentSettlementPeriod()
const PAST = previousSettlementPeriod(NOW.periodFrom)

const livePerson = {
  affiliateId: 'aff-live',
  affiliateName: '田中 太郎',
  code: 'tanaka01',
  amount: 5000,
  grossAmount: 5000,
  deduction: 0,
  conversionCount: 1,
  bankProfileRegistered: true,
  transferRequired: true,
}

const deletedPerson = {
  affiliateId: 'aff-del',
  affiliateName: '削除済みの紹介者',
  code: 'deleted-affiliate:aff-del',
  amount: 3000,
  grossAmount: 3000,
  deduction: 0,
  conversionCount: 1,
  bankProfileRegistered: false,
  transferRequired: true,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('支払い画面：削除済みの紹介者の表示と振込用CSV除外の整合', () => {
  const state = {
    closed: false,
    onlyDeleted: false,
    batchState: null as null | 'created' | 'exported',
    affiliateGetCalls: [] as string[],
  }

  beforeEach(() => {
    rememberStaffIdentity({ id: 'staff-a' } as Parameters<typeof rememberStaffIdentity>[0])
    flushListUrlState()
    window.history.replaceState(null, '', '/affiliates?tab=payment')
    Object.assign(state, { closed: false, onlyDeleted: false, batchState: null, affiliateGetCalls: [] })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(String(input))
      const p = url.pathname
      if (p === '/api/staff/me') return json({ success: true, data: { id: 'staff-a', role: 'owner' } })
      if (p === '/api/affiliate-payments') {
        const list = state.onlyDeleted
          ? [{ affiliateId: 'aff-del', affiliateName: '削除済みの紹介者', code: 'deleted-affiliate:aff-del', unsettledConversions: 1, unsettledReward: 3000, holdDays: 0 }]
          : [
              { affiliateId: 'aff-live', affiliateName: '田中 太郎', code: 'tanaka01', unsettledConversions: 1, unsettledReward: 5000, holdDays: 30 },
              { affiliateId: 'aff-del', affiliateName: '削除済みの紹介者', code: 'deleted-affiliate:aff-del', unsettledConversions: 1, unsettledReward: 3000, holdDays: 0 },
            ]
        return json({ success: true, data: list })
      }
      if (p === '/api/affiliate-settlements/preview') {
        const affiliates = state.onlyDeleted ? [deletedPerson] : [livePerson, deletedPerson]
        const totalAmount = affiliates.reduce((s, a) => s + a.amount, 0)
        return json({
          success: true,
          data: {
            lineAccountId: 'acc-1',
            ...NOW,
            currency: 'JPY',
            totalAmount,
            conversionCount: affiliates.length,
            affiliates,
            previewVersion: 'a'.repeat(64),
          },
        })
      }
      if (p === '/api/affiliate-settlements/current') {
        if (!state.closed) return json({ success: true, data: null })
        const affiliates = (state.onlyDeleted ? [deletedPerson] : [livePerson, deletedPerson]).map((a) => ({
          ...a,
          statementIssued: false,
        }))
        const totalAmount = affiliates.reduce((s, a) => s + a.amount, 0)
        const batch = state.batchState
          ? {
              id: 'batch-1',
              state: state.batchState,
              lineCount: 1,
              payeeCount: 1,
              version: state.batchState === 'created' ? 1 : 2,
              totalAmount: 5000,
              excludedDeletedCount: 1,
              excludedDeletedAmount: 3000,
            }
          : null
        return json({
          success: true,
          data: {
            settlementId: 'stl-now',
            state: 'closed',
            version: 1,
            closedAt: NOW.periodTo,
            totalAmount,
            conversionCount: affiliates.length,
            ...NOW,
            affiliates,
            batch,
          },
        })
      }
      if (p === '/api/affiliate-settlements/unpaid') {
        return json({
          success: true,
          data: {
            items: [
              {
                settlementId: 'stl-past',
                version: 1,
                ...PAST,
                totalAmount: 8000,
                payeeCount: 1,
                excludedDeletedCount: 1,
                excludedDeletedAmount: 3000,
              },
            ],
            hasMore: false,
          },
        })
      }
      if (p === '/api/affiliate-settlements') {
        state.closed = true
        const totalAmount = state.onlyDeleted ? 3000 : 8000
        return json({
          success: true,
          data: {
            kind: 'created',
            settlementId: 'stl-now',
            totalAmount,
            conversionCount: state.onlyDeleted ? 1 : 2,
            version: 1,
            closedAt: NOW.periodTo,
          },
        }, 201)
      }
      if (p === '/api/affiliate-payout-batches') {
        state.batchState = 'created'
        return json({
          success: true,
          data: {
            id: 'batch-1',
            lineAccountId: 'acc-1',
            settlementId: 'stl-now',
            totalAmount: 5000,
            currency: 'JPY',
            lineCount: 1,
            payeeCount: 1,
            excludedDeletedCount: 1,
            excludedDeletedAmount: 3000,
            state: 'created',
            bankFormat: 'zengin_csv',
            fileChecksum: null,
            version: 1,
            downloadExpiresAt: null,
            createdAt: NOW.periodTo,
          },
        }, 201)
      }
      if (p === '/api/affiliate-payments/aff-del/preview') {
        return json({
          success: true,
          data: {
            affiliateId: 'aff-del',
            affiliateName: '削除済みの紹介者',
            code: 'deleted-affiliate:aff-del',
            amount: 3000,
            conversionCount: 1,
            targetVersion: 'b'.repeat(64),
            periodFrom: NOW.periodFrom,
            periodTo: NOW.periodTo,
            closeDate: NOW.periodTo,
            paymentDate: null,
            bankDestination: null,
            transferRequired: true,
            breakdown: [{ offerName: '特別紹介案件', conversions: 1, unitReward: 3000, subtotal: 3000 }],
          },
        })
      }
      if (p.startsWith('/api/affiliates/')) {
        state.affiliateGetCalls.push(p)
        return json({ success: false, error: '見つかりません' }, 404)
      }
      if (p === '/api/auth/step-up') {
        return json({ success: true, data: { token: 'step-tok', purpose: 'affiliate.payout.export', expiresAt: 'x' } })
      }
      if (p.endsWith('/export')) {
        state.batchState = 'exported'
        return json({
          success: true,
          data: {
            id: 'batch-1',
            state: 'exported',
            version: 2,
            totalAmount: 5000,
            payeeCount: 1,
            excludedDeletedCount: 1,
            excludedDeletedAmount: 3000,
            downloadUrl: '/api/affiliate-payout-batches/batch-1/download?lineAccountId=acc-1&token=dl',
          },
        })
      }
      return json({ success: true, data: [] })
    }))
  })

  afterEach(() => {
    cleanup()
    forgetPayoutExportMemory()
    sessionStorage.clear()
    toastSpy.mockClear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const renderView = () =>
    render(
      <AffiliateShell.Provider
        value={{
          tab: 'payment',
          readonly: false,
          rolePending: false,
          narrow: false,
          accountId: 'acc-1',
          accountName: '本店LINE',
          counts: {},
          setCount: () => {},
          focusAffiliateId: null,
        } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}
      >
        <PaymentTab />
      </AffiliateShell.Provider>,
    )

  it('一覧・締め確認・CSV出力確認のすべてで削除済みの紹介者の額と理由を出し、画面の合計＝ファイルの合計＋外した額が一致する', async () => {
    renderView()

    // 1. 一覧に「削除済みの紹介者」・金額・口座情報を消去済み・手で精算が出る
    await screen.findByText('削除済みの紹介者')
    expect(screen.getByText('口座情報を消去済み')).toBeTruthy()
    expect(screen.getByText('自動では振り込めません')).toBeTruthy()
    expect(screen.getByText('手で精算')).toBeTruthy()

    // 「本人に登録をお願いしてください」（未登録扱い）には入らない
    expect(screen.queryByText(/本人に登録をお願いしてください/)).toBeNull()

    // 案内帯で理由と 画面の合計 ¥8,000 ＝ 振込用CSVの見込み ¥5,000 ＋ 手で精算 ¥3,000 が出る
    expect(
      screen.getByText(/口座の情報を消したため、自動では振り込めません。振込用CSVには入らないので、手で精算してください（画面の合計 ¥8,000 ＝ 振込用CSVの見込み ¥5,000 ＋ 手で精算 ¥3,000）/),
    ).toBeTruthy()

    // 2. 個別行クリック時も連絡先404を叩かず、手で精算する案内が出る
    fireEvent.click(screen.getByRole('button', { name: '削除済みの紹介者' }))
    const singleDialog = await screen.findByRole('dialog', { name: /削除済みの紹介者 への支払いを確定しますか/ })
    await within(singleDialog).findByText(/口座の情報を消したため、自動では振り込めません。手で精算してください。/)
    expect(state.affiliateGetCalls).toEqual([])
    fireEvent.click(within(singleDialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 3. 「期間を締める…」確認窓でも内訳（振込あり 1 人・手で精算 1 人）とCSV除外額が出る
    fireEvent.click(screen.getByRole('button', { name: /期間を締める/ }))
    const closeDialog = await screen.findByRole('dialog', { name: /を締めますか/ })
    expect(within(closeDialog).getByText('振込あり 1 人・手で精算 1 人')).toBeTruthy()
    expect(within(closeDialog).getByText(/振込用CSV（¥5,000）から外れるので、締めたあとに手で精算してください/)).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(closeDialog).getByRole('button', { name: '締める' }))
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 4. 「銀行用 CSV…」でファイルを作る時に「何件・いくらを外したか」と「締めの合計」が見える
    const csvBtn = await screen.findByRole('button', { name: /^銀行用 CSV/ })
    expect(csvBtn).toHaveProperty('disabled', false)
    fireEvent.click(csvBtn)

    const stepUpDialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
    expect(within(stepUpDialog).getByText('1 人・¥5,000')).toBeTruthy()
    expect(within(stepUpDialog).getByText('削除済みの紹介者 1 件・¥3,000')).toBeTruthy()
    expect(within(stepUpDialog).getByText('¥8,000')).toBeTruthy()
    expect(
      within(stepUpDialog).getByText(
        /削除済みの紹介者 1 件（¥3,000）は、口座の情報を消したため自動では振り込めません。振込用CSVから外しているので、手で精算してください。/,
      ),
    ).toBeTruthy()
  })

  it('締めた対象が削除済みの紹介者のみの時は、銀行用CSVボタンを無効化して手で精算する理由を示す', async () => {
    state.closed = true
    state.onlyDeleted = true
    renderView()

    await screen.findByText('削除済みの紹介者')
    const csvBtn = await screen.findByRole('button', { name: /^銀行用 CSV/ })
    expect(csvBtn).toHaveProperty('disabled', true)
    expect(csvBtn.getAttribute('title')).toContain('口座の情報を消したため')
    expect(screen.getByText(/削除済みの紹介者のみのため、銀行用CSVはありません（手で精算してください）/)).toBeTruthy()
  })
})
