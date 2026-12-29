// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
const f = vi.hoisted(() => ({ list:vi.fn(), current:vi.fn(), create:vi.fn() }))
vi.mock('@/lib/api', () => ({api:{affiliates:{unpaidSettlements:f.list,settlementCurrent:f.current,createPayoutBatch:f.create}}}))
vi.mock('./frame', () => ({ AFFILIATE_TABLE_LAYOUT: {} }))
vi.mock('./payment-dialogs', async original => ({...await original<typeof import('./payment-dialogs')>(), PayoutStepUpDialog: ({onExported}:{onExported:(url:string)=>void}) => <button onClick={()=>onExported('/download')}>確認して書き出す</button> }))
import ToastHost from '@/components/shared/toast'
import { ApiError } from '@/lib/api/transport/errors'
import { UnpaidSettlements } from './unpaid-settlements'
const aug = {settlementId:'aug',version:1,periodFrom:'2026-08-01',periodTo:'2026-08-31',totalAmount:1000,payeeCount:2,}
const sep = {...aug,settlementId:'sep',periodFrom:'2026-09-01',periodTo:'2026-09-30'}
beforeEach(()=> { vi.resetAllMocks(); f.list.mockResolvedValue({success:true,data:{items:[aug,sep],hasMore:false}}) })
afterEach(cleanup)
it('今月は重複させず、8月のCSVは8月の締めと版で準備し、出力後は再作成させない', async()=> {
 vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
 f.current.mockResolvedValue({success:true,data:{...aug,state:'closed',batch:null}})
 f.create.mockResolvedValue({success:true,data:{id:'b',state:'created',version:1,totalAmount:1000,lineCount:2}})
 render(<><UnpaidSettlements accountId="shop" currentSettlementId={sep.settlementId}/><ToastHost/></>)
 const button=await screen.findByRole('button',{name:'CSVを作る'})
 expect(screen.getAllByRole('button',{name:'CSVを作る'})).toHaveLength(1)
 fireEvent.click(button)
 await screen.findByRole('button',{name:'確認して書き出す'})
 expect(f.create).toHaveBeenCalledWith({lineAccountId:'shop',settlementId:'aug',expectedVersion:1,bankFormat:'zengin_csv'},expect.any(String))
 f.list.mockResolvedValue({success:true,data:{items:[sep],hasMore:false}})
 fireEvent.click(screen.getByRole('button',{name:'確認して書き出す'}))
 await waitFor(()=>expect(screen.queryByRole('button',{name:'CSVを作る'})).toBeNull())
 expect(screen.queryByRole('button',{name:'CSVを作る'})).toBeNull()
 await screen.findByText('銀行用CSVを書き出しました。ファイルは15分で期限切れになります。')
})
it('次の50件を読み、空ならまとまりを出さない', async()=> {
 f.list.mockResolvedValueOnce({success:true,data:{items:[aug],hasMore:true}})
 render(<UnpaidSettlements accountId="shop" currentSettlementId={sep.settlementId}/>)
 fireEvent.click(await screen.findByRole('button',{name:/次のページ/}))
 await waitFor(()=>expect(f.list).toHaveBeenCalledWith('shop',50))
})
it('読めなかった時は未払いなしにせず読み直せる', async()=> {
 f.list.mockRejectedValueOnce(new Error('offline'))
 render(<UnpaidSettlements accountId="shop" currentSettlementId={sep.settlementId}/>)
 fireEvent.click(await screen.findByRole('button',{name:'読み直す'}))
 await screen.findByRole('button',{name:'CSVを作る'})
})

it('未登録の人と対処を表示し、金額不一致も運営への案内にする', async()=> {
 f.current.mockResolvedValue({success:true,data:{...aug,state:'closed',batch:null,affiliates:[{affiliateId:'person',affiliateName:'田中 花子',transferRequired:true,bankProfileRegistered:false}]}})
 f.create.mockRejectedValueOnce(new ApiError(409,'未登録','PAYOUT_BANK_MISSING'))
 render(<UnpaidSettlements accountId="shop" currentSettlementId={sep.settlementId}/>)
 fireEvent.click(await screen.findByRole('button',{name:'CSVを作る'}))
 await screen.findByText(/田中 花子.*本人に振込先を登録してもらって/)
 f.create.mockRejectedValueOnce(new ApiError(409,'金額が合いません','PAYOUT_AMOUNT_MISMATCH'))
 fireEvent.click(screen.getByRole('button',{name:'CSVを作る'}))
 await screen.findByText(/締めの金額と振込データの金額が合いません.*運営へお問い合わせ/)
})
it('作成済みなら既存の準備へ案内し、0件ならカードを表示しない', async()=> {
 f.current.mockResolvedValue({success:true,data:{...aug,state:'closed',batch:null}})
 f.create.mockRejectedValue(new ApiError(409,'すでにあります','PAYOUT_BATCH_ALREADY_EXISTS',{batch:{id:'b',state:'created',version:1,lineCount:1,totalAmount:1000,payeeCount:1}}))
 const view=render(<UnpaidSettlements accountId="shop" currentSettlementId={sep.settlementId}/>)
 fireEvent.click(await screen.findByRole('button',{name:'CSVを作る'}))
 fireEvent.click(await screen.findByRole('button',{name:'すでにある振込データを開く'}))
 await screen.findByRole('button',{name:'確認して書き出す'})
 view.unmount()
 f.list.mockResolvedValue({success:true,data:{items:[],hasMore:false}})
 render(<UnpaidSettlements accountId="shop" currentSettlementId={sep.settlementId}/>)
 await waitFor(()=>expect(screen.queryByRole('region',{name:'まだ振り込んでいない締め'})).toBeNull())
})

it('今月の締めが読めるまでは重複する操作を出さず、期間ではなく番号で除外する', async () => {
 const view=render(<UnpaidSettlements accountId="shop" currentReady={false}/>)
 await waitFor(()=>expect(f.list).toHaveBeenCalled())
 expect(screen.queryByRole('button',{name:'CSVを作る'})).toBeNull()
 view.rerender(<UnpaidSettlements accountId="shop" currentReady currentSettlementId="別の締め"/>)
 await waitFor(()=>expect(screen.getAllByRole('button',{name:'CSVを作る'})).toHaveLength(2))
})

it('読み直すと振込先未登録の古い案内を消す', async () => {
 f.current.mockResolvedValue({success:true,data:{...aug,state:'closed',batch:null,affiliates:[{affiliateId:'person',affiliateName:'田中 花子',transferRequired:true,bankProfileRegistered:false}]}})
 f.create.mockRejectedValueOnce(new ApiError(409,'未登録','PAYOUT_BANK_MISSING'))
 render(<UnpaidSettlements accountId="shop" currentSettlementId="sep"/>)
 fireEvent.click(await screen.findByRole('button',{name:'CSVを作る'}))
 await screen.findByText(/本人に振込先を登録してもらって/)
 fireEvent.click(screen.getByRole('button',{name:'読み直す'}))
 await waitFor(()=>expect(screen.queryByText(/本人に振込先を登録してもらって/)).toBeNull())
})

it('最後のページの出力後に空になったら前のページへ戻す', async () => {
 f.list.mockResolvedValueOnce({success:true,data:{items:[sep],hasMore:true}})
  .mockResolvedValueOnce({success:true,data:{items:[aug],hasMore:false}})
  .mockResolvedValueOnce({success:true,data:{items:[],hasMore:false}})
  .mockResolvedValue({success:true,data:{items:[sep],hasMore:false}})
 f.current.mockResolvedValue({success:true,data:{...aug,state:'closed',batch:null}})
 f.create.mockResolvedValue({success:true,data:{id:'b',state:'created',version:1,totalAmount:1000,lineCount:2}})
 render(<UnpaidSettlements accountId="shop"/>)
 fireEvent.click(await screen.findByRole('button',{name:/次のページ/}))
 await waitFor(()=>expect(f.list).toHaveBeenLastCalledWith('shop',50))
 fireEvent.click(await screen.findByRole('button',{name:'CSVを作る'}))
 fireEvent.click(await screen.findByRole('button',{name:'確認して書き出す'}))
 await waitFor(()=>expect(f.list).toHaveBeenLastCalledWith('shop',0))
 await waitFor(()=>expect(screen.queryByRole('button',{name:/前のページ/})).toBeNull())
})
