// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
const f = vi.hoisted(() => ({ list:vi.fn(), current:vi.fn(), create:vi.fn() }))
vi.mock('@/lib/api', () => ({api:{affiliates:{unpaidSettlements:f.list,settlementCurrent:f.current,createPayoutBatch:f.create}}}))
vi.mock('./payment-dialogs', () => ({ PayoutStepUpDialog: ({onExported}:{onExported:(url:null)=>void}) => <button onClick={()=>onExported(null)}>確認して書き出す</button> }))
import { UnpaidSettlements } from './unpaid-settlements'
const aug = {settlementId:'aug',version:1,periodFrom:'2026-08-01',periodTo:'2026-08-31',totalAmount:1000,payeeCount:2,csvExported:0}
const sep = {...aug,settlementId:'sep',periodFrom:'2026-09-01',periodTo:'2026-09-30'}
beforeEach(()=> { vi.resetAllMocks(); f.list.mockResolvedValue({success:true,data:{items:[aug,sep],hasMore:false}}) })
afterEach(cleanup)
it('今月は重複させず、8月のCSVは8月の締めと版で準備し、出力後は再作成させない', async()=> {
 f.current.mockResolvedValue({success:true,data:{...aug,state:'closed',batch:null}})
 f.create.mockResolvedValue({success:true,data:{id:'b',state:'created',version:1,totalAmount:1000,lineCount:2}})
 render(<UnpaidSettlements accountId="shop" period={sep}/>)
 const button=await screen.findByRole('button',{name:'CSVを作る'})
 expect(screen.getAllByRole('button',{name:'CSVを作る'})).toHaveLength(1)
 fireEvent.click(button)
 await screen.findByRole('button',{name:'確認して書き出す'})
 expect(f.create).toHaveBeenCalledWith({lineAccountId:'shop',settlementId:'aug',expectedVersion:1,bankFormat:'zengin_csv'},expect.any(String))
 f.list.mockResolvedValue({success:true,data:{items:[{...aug,csvExported:1},sep],hasMore:false}})
 fireEvent.click(screen.getByRole('button',{name:'確認して書き出す'}))
 await screen.findByText('CSV出力済み・支払い確認待ち')
 expect(screen.queryByRole('button',{name:'CSVを作る'})).toBeNull()
})
it('次の50件を読み、空ならまとまりを出さない', async()=> {
 f.list.mockResolvedValueOnce({success:true,data:{items:[aug],hasMore:true}})
 render(<UnpaidSettlements accountId="shop" period={sep}/>)
 fireEvent.click(await screen.findByRole('button',{name:'次の50件'}))
 await waitFor(()=>expect(f.list).toHaveBeenCalledWith('shop',50))
})
it('読めなかった時は未払いなしにせず読み直せる', async()=> {
 f.list.mockRejectedValueOnce(new Error('offline'))
 render(<UnpaidSettlements accountId="shop" period={sep}/>)
 fireEvent.click(await screen.findByRole('button',{name:'読み直す'}))
 await screen.findByRole('button',{name:'CSVを作る'})
})
