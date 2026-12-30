// @vitest-environment happy-dom
import React from 'react'
import {afterEach,beforeEach,it,expect,vi} from 'vitest'
import {render,screen,fireEvent,cleanup,waitFor} from '@testing-library/react'
const f=vi.hoisted(()=>({summaries:vi.fn(),current:vi.fn(),create:vi.fn(),verify:vi.fn(),export:vi.fn(),readonly:false}))
vi.mock('./frame',async original=>({...await original<typeof import('./frame')>(),useAffiliateShell:()=>({readonly:f.readonly,narrow:false,accountId:'a'}),AffiliateFrame:({children,toolbar,actions,overlays}:{children:React.ReactNode;toolbar:React.ReactNode;actions:React.ReactNode;overlays:React.ReactNode})=><div>{actions}{toolbar}{children}{overlays}</div>}))
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(),usePathname:()=>'/affiliates',useRouter:()=>({replace:vi.fn(),push:vi.fn()})}))
vi.mock('@/components/shell/page-chrome',()=>({usePageTitle:()=>{},usePageCrumbs:()=>{}}))
vi.mock('@/lib/api',async original=>{const actual=await original<typeof import('@/lib/api')>();return {...actual,api:{...actual.api,affiliates:{...actual.api.affiliates,settlementPreview:async()=>({success:true,data:{affiliates:[],totalAmount:0,conversionCount:0}}),paymentSummaries:f.summaries,settlementCurrent:f.current,createPayoutBatch:f.create,payoutStepUp:f.verify,exportPayoutBatch:f.export}}}})
import PaymentTab from './payment'
import ToastHost from '@/components/shared/toast'
beforeEach(()=>{f.readonly=false;f.summaries.mockReset().mockResolvedValue({success:true,data:[]});f.current.mockReset().mockResolvedValue({success:true,data:null})})
afterEach(cleanup)
it('支払い一覧の壊れた返事を空の一覧にせず、読み直す',async()=>{
 f.summaries.mockResolvedValueOnce({success:true,data:null})
 render(<PaymentTab/>)
 await screen.findByText('支払いの集計を読み込めませんでした')
 expect(screen.queryByText('今回締められる報酬はありません')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:/もう一度/}))
 await screen.findByText('今回締められる報酬はありません')
 expect(f.summaries).toHaveBeenCalledTimes(2)
})
it.each(['summaries','current'] as const)('支払いの%s拒否を未処理なし・未締めとして扱わず読み直す',async(key)=>{
 f[key].mockRejectedValueOnce(new Error('fixture failure'))
 render(<PaymentTab/>)
 const error=await screen.findByText('支払いの集計を読み込めませんでした')
 expect(screen.queryByText('今回締められる報酬はありません')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:/もう一度/}))
 await screen.findByText('今回締められる報酬はありません')
 expect(f[key]).toHaveBeenCalledTimes(2)
 expect(screen.queryByText(error.textContent!)).toBeNull()
})

vi.mock('./payment-dialogs',async original=>({...await original<typeof import('./payment-dialogs')>(),SettlementCloseDialog:()=>null}))
vi.mock('@/lib/session-snapshot',()=>({readSessionSnapshot:()=>({stepUpMethod:'password'})}))
it('作成後に窓を閉じても、読み直しても同じ準備でCSVの確認を再開できる',async()=>{
 const batch={id:'batch-1',version:3,state:'created',lineCount:1,totalAmount:5000}
 f.verify.mockResolvedValue({success:true,data:{token:'fresh-token'}})
 f.export.mockResolvedValue({success:true,data:{downloadUrl:'/download'}})
 f.current.mockResolvedValue({success:true,data:{settlementId:'s1',version:1,affiliates:[],batch:null}})
 f.create.mockResolvedValue({success:true,data:batch})
 const view=render(<PaymentTab/>)
 await screen.findByText('今回締められる報酬はありません')
 fireEvent.click(screen.getByRole('button',{name:/銀行用 CSV/}))
 await screen.findByRole('dialog')
 fireEvent.click(screen.getByRole('button',{name:'やめる'}))
 fireEvent.click(screen.getByRole('button',{name:/CSV/}))
 await screen.findByRole('dialog')
 expect(f.create).toHaveBeenCalledTimes(1)
 view.unmount()
 f.current.mockResolvedValue({success:true,data:{settlementId:'s1',version:1,affiliates:[],batch}})
 render(<PaymentTab/>)
 await screen.findByText('今回締められる報酬はありません')
 const reopen=screen.getByRole('button',{name:/CSV/})
 expect((reopen as HTMLButtonElement).disabled).toBe(false)
 fireEvent.click(reopen)
 await screen.findByRole('dialog')
 expect(screen.getByRole('button',{name:'確認して書き出す'}).title).toContain('5,000')
 fireEvent.change(screen.getByLabelText('パスワード'),{target:{value:'fixture'}})
 fireEvent.click(screen.getByRole('button',{name:'確認して書き出す'}))
 await waitFor(()=>expect(f.export).toHaveBeenCalledWith('batch-1',{lineAccountId:'a',expectedVersion:3},'fresh-token',expect.any(String)))
 expect(f.create).toHaveBeenCalledTimes(1)
 await waitFor(()=>expect((screen.getByRole('button',{name:/CSV を取り直す/}) as HTMLButtonElement).disabled).toBe(false))
})

it('振り込む人がいない書き出しでは、ファイルを開かず「振込する人はいません」と知らせる',async()=>{
 const batch={id:'batch-1',version:3,state:'created',lineCount:1,totalAmount:0}
 f.verify.mockResolvedValue({success:true,data:{token:'fresh-token'}})
 f.export.mockResolvedValue({success:true,data:{downloadUrl:null}})
 f.current.mockResolvedValue({success:true,data:{settlementId:'s1',version:1,affiliates:[],batch}})
 const opened=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
 render(<><PaymentTab/><ToastHost/></>)
 await screen.findByText('今回締められる報酬はありません')
 fireEvent.click(screen.getByRole('button',{name:/CSV/}))
 await screen.findByRole('dialog')
 fireEvent.change(screen.getByLabelText('パスワード'),{target:{value:'fixture'}})
 fireEvent.click(screen.getByRole('button',{name:'確認して書き出す'}))
 await screen.findByText('振込する人はいません。銀行用のファイルはありません。')
 expect(opened).not.toHaveBeenCalled()
 opened.mockRestore()
})

/* 台帳の返事と同じ形。全員が0円の締めは、振込なしの人だけが並ぶ。 */
const zeroPerson={affiliateId:'aff-1',affiliateName:'山田太郎',code:'aff-1',amount:0,conversionCount:1,statementIssued:false,bankProfileRegistered:false,transferRequired:false}
const ledgerOf=(batch:object,affiliates:object[])=>({success:true,data:{settlementId:'s1',state:'closed',version:1,closedAt:'2026-10-31T15:00:00Z',totalAmount:0,conversionCount:1,periodFrom:'2026-10-01T00:00:00.000Z',periodTo:'2026-10-31T14:59:59.999Z',affiliates,batch}})
it.each(['exported','created'])('振り込む人が0人の振込データ（%s）は、画面を開き直しても、書き出しも受け取りも出さず、ファイルが無いと出す',async(state)=>{
 f.current.mockResolvedValue(ledgerOf({id:'batch-1',version:2,state,lineCount:3,payeeCount:0,totalAmount:0},[zeroPerson]))
 for(let visit=0;visit<2;visit+=1){
  const view=render(<PaymentTab/>)
  const button=await screen.findByRole('button',{name:'銀行用 CSV…'})
  await screen.findByText(/振込する人はいません。銀行用のファイルはありません。/)
  expect(button).toHaveProperty('disabled',true)
  expect(document.body.textContent).not.toMatch(/出力済み|受け取る|準備も作成済み/)
  view.unmount()
 }
})
it.each([
 ['人数が分からない',{lineCount:3,totalAmount:0}],
 ['0人なのに額がある',{lineCount:3,payeeCount:0,totalAmount:500}],
])('%s返事は、振り込む人がいないとは言わない',async(_name,counts)=>{
 f.current.mockResolvedValue(ledgerOf({id:'batch-1',version:2,state:'exported',...counts},[{...zeroPerson,amount:500,transferRequired:true}]))
 render(<PaymentTab/>)
 await screen.findByRole('button',{name:'銀行用 CSV を取り直す…'})
 expect(document.body.textContent).not.toContain('振込する人はいません')
})

it('閲覧のみの人は保護された再開情報を要求せず支払いの集計を読める',async()=>{
 f.readonly=true
 f.current.mockRejectedValue(new Error('protected'))
 render(<PaymentTab/>)
 await screen.findByText('今回締められる報酬はありません')
 expect(screen.queryByText('支払いの集計を読み込めませんでした')).toBeNull()
 expect(f.current).not.toHaveBeenCalled()
 expect(screen.queryByRole('button',{name:/銀行用 CSV/})).toBeNull()
})
