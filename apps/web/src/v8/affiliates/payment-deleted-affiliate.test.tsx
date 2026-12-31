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
import { AffiliatePaymentConfirmDialog } from './dialogs'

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
    receipt: false, nameMode: 'owner', previewCalls:0,
    closed: false,
    onlyDeleted: false,
    batchState: null as null | 'created' | 'exported',
    batchVersion:1, exportVersions:[] as number[],
    payoutStatus: undefined as undefined | 'received' | 'paid' | 'failed',
    affiliateGetCalls: [] as string[],
  }

  beforeEach(() => {
    rememberStaffIdentity({ id: 'staff-a',role:'owner' } as Parameters<typeof rememberStaffIdentity>[0])
    flushListUrlState()
    window.history.replaceState(null, '', '/affiliates?tab=payment')
    Object.assign(state, { receipt:false, nameMode: "owner", previewCalls:0, closed: false, onlyDeleted: false, batchState: null, batchVersion:1, exportVersions:[], payoutStatus:undefined, affiliateGetCalls: [] })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    vi.stubGlobal('fetch', vi.fn(async (input: string, init?:RequestInit) => {
      const url = new URL(String(input))
      const p = url.pathname
      if (p === '/api/staff/me') return json({ success: true, data: { id: 'staff-a', role: state.nameMode === 'staff' ? 'staff' : 'owner' } })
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
          payoutStatus: a.affiliateId==='aff-del' ? state.payoutStatus : undefined,
        }))
        const totalAmount = affiliates.reduce((s, a) => s + a.amount, 0)
        const batch = state.batchState
          ? {
              id: 'batch-1',
              state: state.batchState,
              lineCount: 1,
              payeeCount: 1,
              version: state.batchVersion,
              totalAmount: state.payoutStatus ? state.onlyDeleted ? 3000 : 8000 : 5000,
              excludedDeletedCount: state.payoutStatus ? 0 : 1,
              excludedDeletedAmount: state.payoutStatus ? 0 : 3000,
              csvPayeeCount:state.onlyDeleted?0:1,csvAmount:state.onlyDeleted?0:5000,
              receivedDeletedCount:state.payoutStatus === 'received' ? 1 : 0,
              receivedDeletedAmount:state.payoutStatus === 'received' ? 3000 : 0,
              failedDeletedAmount:state.payoutStatus === 'failed' ? 3000 : 0,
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
        state.previewCalls++
        if (state.nameMode === 'staff') return json({success:false,error:'権限がありません'},403)
        return json({
          success: true,
          data: {
            affiliateId: 'aff-del',
            affiliateName: '削除済みの紹介者',
            code: 'deleted-affiliate:aff-del',
            amount: state.receipt ? 0 : 3000,
            retainedNameAccess: state.nameMode !== 'staff',
            retainedName: state.nameMode === 'none' ? null : '登録名 花子',
            conversionCount: state.receipt ? 0 : 1,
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
        const version=JSON.parse(String(init?.body)).expectedVersion;state.exportVersions.push(version);
        if(version!==state.batchVersion)return json({success:false,error:'版が変わっています',code:'VERSION_CONFLICT'},409);
        state.batchVersion+=1;
        state.batchState = 'exported'
        return json({
          success: true,
          data: {
            id: 'batch-1',
            state: 'exported',
            version: state.batchVersion,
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

  it('新しい報酬があっても登録名と振込確認額を先に出し、確定する額を区別する', async()=>{
    state.receipt = false
    renderView()
    fireEvent.click(await screen.findByRole('button',{name:'削除済みの紹介者',exact:true}))
    const dialog=await screen.findByRole('dialog')
    expect(await within(dialog).findByText('登録名 花子')).toBeTruthy()
    expect(within(dialog).getByText('この締めの額')).toBeTruthy()
    expect((within(dialog).getByRole('checkbox',{name:'支払明細を作成する'}) as HTMLInputElement).checked).toBe(true)
    expect(within(dialog).getByText('明細を作ります。LINEにはつながっていないため、お知らせは送りません')).toBeTruthy()
    expect(within(dialog).getByText('確定する額')).toBeTruthy()
  })

  it.each(['received','paid','failed'] as const)('控えの額の項目名は振込の確認が必要な時だけ切り替える %s',async status=>{
    state.receipt=true
    render(<AffiliatePaymentConfirmDialog target={{id:'aff-del',name:'削除済みの紹介者',amount:3000}} deletedPayoutStatus={status} accountId="acc-1" settlement={null} periodTo={null} onClose={()=>{}} onConfirmed={()=>{}} onShowSettled={()=>{}} />)
    const dialog=await screen.findByRole('dialog')
    await within(dialog).findByText('登録名 花子')
    expect(within(dialog).getByText(status==='received'?'振込の確認が要る額':'この締めの額')).toBeTruthy()
    expect(within(dialog).getByText('¥3,000')).toBeTruthy()
  })

  it('額が渡らない窓では不明な額をゼロと表示しない', async()=>{
    state.receipt=true
    render(<AffiliatePaymentConfirmDialog target={{id:'aff-del',name:'削除済みの紹介者'}} accountId="acc-1" settlement={null} periodTo={null} onClose={()=>{}} onConfirmed={()=>{}} onShowSettled={()=>{}} />)
    const dialog=await screen.findByRole('dialog')
    await within(dialog).findByText('登録名 花子')
    expect(within(dialog).queryByText('¥0')).toBeNull()
    expect(within(dialog).queryByText('この締めの額')).toBeNull()
    expect(within(dialog).queryByText('振込の確認が要る額')).toBeNull()
  })

  it.each(['owner','staff','none'])('削除済みの控えは今回の額と登録名を項目で表示し、×だけで閉じる %s', async nameMode=>{
    state.receipt=true; state.nameMode=nameMode;
    rememberStaffIdentity({id:'staff-a',role:nameMode==='staff'?'staff':'owner'} as Parameters<typeof rememberStaffIdentity>[0]);
    renderView();
    fireEvent.click(await screen.findByRole('button',{name:'削除済みの紹介者'}));
    const dialog=await screen.findByRole('dialog',{name:'削除済みの紹介者の支払い'});
    await within(dialog).findByText('振り込んだか確かめるための控えです。');
    expect(within(dialog).getByText('登録していた名前')).toBeTruthy();
    expect(await within(dialog).findByText(nameMode==='owner'?'登録名 花子':nameMode==='staff'?'オーナーか管理者が確かめられます':'名前は残っていません')).toBeTruthy();
    const amount=within(dialog).getByText('この締めの額').nextElementSibling;
    expect(amount?.textContent).toBe('¥3,000');
    if(nameMode==='staff')expect(state.previewCalls).toBe(0);
    expect(within(dialog).queryByText('確定できる報酬はありません')).toBeNull();
    expect(within(dialog).queryByText('確定すると、この金額で固定されます。')).toBeNull();
    expect(within(dialog).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button',{name:'閉じる'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('一覧・締め確認・CSV出力確認のすべてで削除済みの紹介者の額と理由を出し、画面の合計＝ファイルの合計＋除外額が一致する', async () => {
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

    // 4. 「銀行用 CSV…」でファイルを作る時に除外対象の件数・金額と「締めの合計」が見える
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
  it.each(['received','paid','failed'] as const)('受け取りと振込結果を分けて表示する %s',async status=>{
    state.closed=true;state.batchState='exported';state.payoutStatus=status;renderView();
    await screen.findByText('削除済みの紹介者');
    if(status==='received'){
      expect(screen.queryByText(/前に受け取ったCSVに入っています。振り込んだか確かめてください/)).toBeTruthy();
      expect(screen.queryByText('手で精算')).toBeNull();
    expect(screen.queryByText(/^振込あり.*手で精算/)).toBeNull();
      expect(screen.getByText('振込を確認')).toBeTruthy();
    }else if(status==='failed'){
      expect(screen.getByText(/振込ができていません。手で精算してください/)).toBeTruthy();
    }else{
      expect(screen.queryByText('手で精算')).toBeNull();
    expect(screen.queryByText(/^振込あり.*手で精算/)).toBeNull();
      expect(screen.queryByText(/振り込んだか確かめてください/)).toBeNull();
    }
    const recreate=screen.getByRole('button',{name:'銀行用 CSV を取り直す…'});expect(recreate.disabled).toBe(false);
    fireEvent.click(recreate);const dialog=await screen.findByRole('dialog',{name:'本人確認をしてください'});
    expect(within(dialog).queryByText('1 人・¥5,000')).toBeTruthy();
  })

  it('同じ画面で書き出した返事の版を使い、続けて取り直せる',async()=>{
    state.closed=true;state.batchState='created';renderView();
    await screen.findByText('削除済みの紹介者');
    for(let turn=0;turn<2;turn++){
      fireEvent.click(screen.getByRole('button',{name:turn===0?'銀行用 CSV の出力を再開…':'銀行用 CSV を取り直す…'}));
      const dialog=await screen.findByRole('dialog',{name:'本人確認をしてください'});
      fireEvent.change(within(dialog).getByLabelText('パスワード'),{target:{value:'fixture-password'}});
      fireEvent.click(within(dialog).getByRole('button',{name:'確認して書き出す'}));
      await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(state.exportVersions).toEqual([1,2]);
  })

  it.each(['received','paid','failed'] as const)('全員の口座がない時も振込結果を区別する %s',async status=>{
    state.closed=true;state.onlyDeleted=true;state.batchState='exported';state.payoutStatus=status;renderView();
    await screen.findByText('削除済みの紹介者');
    if(status==='failed')expect(screen.queryByText(/振込ができていません。手で精算してください/)).toBeTruthy();
    else {expect(screen.queryByText('手で精算')).toBeNull();expect(screen.queryByText(/^振込あり.*手で精算/)).toBeNull();}
    const button=screen.getByRole('button',{name:'銀行用 CSV を取り直す…'});
    expect(button.disabled).toBe(true);expect(button.title).toContain(status==='failed'?'手で精算':'前のCSVで振り込んだか確かめてください');
  })

})
