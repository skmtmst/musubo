// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const s = vi.hoisted(() => ({ account: 'a', create: vi.fn(), list: vi.fn(), platforms: vi.fn(), cancel: vi.fn(), importCost: vi.fn() }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: s.account }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async original => { const actual = await original<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api,
 adPlatforms: { ...actual.api.adPlatforms, list: s.platforms, importCost: s.importCost },
 adCosts: { ...actual.api.adCosts, create: s.create, list: s.list, cancel: s.cancel },
 entryRoutes: { list: async () => ({ success: true, data: [] }) },
} } })
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({status:'ready',enabled:()=>true}) }))
vi.mock('@/components/layout/merged-tabs', async original => ({ ...await original<typeof import('@/components/layout/merged-tabs')>(), useMergedTab: () => 'ads' }))
let capturedCancel: (() => void) | undefined
vi.mock('@/components/shared/row-actions',async original=>{const actual=await original<typeof import('@/components/shared/row-actions')>();return {...actual,RowMenu:(props:React.ComponentProps<typeof actual.RowMenu>)=>{capturedCancel=props.items.find(item=>item.id==='cancel')?.onSelect;return <actual.RowMenu {...props}/>}}})
import Page from '@/app/inflow-links/page'
import Ads from './ads'
function Host() { return <Page /> }
function deferred() { let resolve!: (v: unknown) => void; let reject!: (e: Error) => void; const promise = new Promise((a,b) => { resolve=a; reject=b }); return { promise, resolve, reject } }
async function fill() {
 fireEvent.click(await screen.findByRole('button', { name: '費用を手で入れる' }))
 fireEvent.change(screen.getByLabelText('流入元の名前'), { target: { value: '看板' } })
 fireEvent.click(screen.getByLabelText('費用の日付')); fireEvent.click(await screen.findByRole('button', { name: '今日', exact: true })); fireEvent.click(screen.getByRole('button', { name: '確定', exact: true }))
 fireEvent.change(screen.getByLabelText('費用（円）'), { target: { value: '30000' } })
}
const save = () => screen.getByRole('button', { name: /^(記録する|処理中…)$/ })
beforeEach(() => { s.account='a'; s.create.mockReset(); s.cancel.mockReset(); s.importCost.mockReset(); s.platforms.mockReset().mockResolvedValue({success:true,data:[]}); s.list.mockReset().mockResolvedValue({success:true,data:{rows:[{sourceLabel:'看板',adPlatformId:null,entryRouteId:null,source:'manual',totals:[{currency:'JPY',amountMinor:30000}],friendAdds:null,costPerFriendMinor:null,lastImportedAt:null}],platforms:[],manualEntries:[]}}) })
afterEach(cleanup)
it('実物の費用表を描き、保存中の回る印と同じ費用の二重送信を確かめる', async () => {
 const d=deferred(); s.create.mockReturnValue(d.promise); render(<Host />); await fill()
 expect(within(screen.getByRole('table')).getByText('看板')).toBeTruthy()
 const button=save(); await act(async()=>{ fireEvent.click(button); fireEvent.click(button) })
 expect(screen.getByRole('button',{name:'処理中…'}).getAttribute('aria-busy')).toBe('true')
 expect(s.create).toHaveBeenCalledTimes(1)
 expect(s.create).toHaveBeenCalledWith({lineAccountId:'a',sourceLabel:'看板',entryRouteId:undefined,day:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),amountMinor:30000,currency:'JPY'})
 await act(async()=>d.resolve({success:true}))
})
it('A→B→Aの作り直しでも通信が終わるまで同じ費用を送らない', async () => {
 const d=deferred(); s.create.mockReturnValue(d.promise); const v=render(<Host />); await fill(); await act(async()=>{ fireEvent.click(save()) })
 s.account='b'; v.rerender(<Host />); s.account='a'; v.rerender(<Host />); await fill(); expect(save().hasAttribute('disabled')).toBe(true); await act(async()=>{ fireEvent.click(save()) })
 expect(s.create).toHaveBeenCalledTimes(1)
 await act(async()=>d.resolve({success:true})); await act(async()=>{ fireEvent.click(save()) }); expect(s.create).toHaveBeenCalledTimes(2)
})
it('古い店の成功が新しい店の窓を閉じず読み直さない', async () => {
 const d=deferred(); s.create.mockReturnValue(d.promise); const v=render(<Ads />); await fill(); await act(async()=>{ fireEvent.click(save()) })
 s.account='b'; v.rerender(<Ads />); await act(async()=>{})
 if (!screen.queryByRole('dialog',{name:'広告費を手で入れる'})) await fill()
 const calls=s.list.mock.calls.length
 await act(async()=>d.resolve({success:true}))
 expect(screen.getByRole('dialog',{name:'広告費を手で入れる'})).toBeTruthy(); expect(s.list).toHaveBeenCalledTimes(calls)
})
it('保存成功後に窓を開き直して次の登録ができる', async () => {
 s.create.mockResolvedValue({success:true}); render(<Host />); await fill(); await act(async()=>{ fireEvent.click(save()) })
 await fill(); expect(save().hasAttribute('disabled')).toBe(false); await act(async()=>{ fireEvent.click(save()) }); expect(s.create).toHaveBeenCalledTimes(2)
})
it.each(['response','throw'])('失敗(%s)してもボタンが戻り再試行できる', async kind => {
 const d=deferred(); s.create.mockReturnValueOnce(d.promise).mockResolvedValue({success:true}); render(<Host />); await fill(); await act(async()=>{ fireEvent.click(save()) })
 await act(async()=>kind==='throw'?d.reject(new Error('offline')):d.resolve({success:false,error:'失敗'}))
 expect(save().hasAttribute('disabled')).toBe(false); await act(async()=>{ fireEvent.click(save()) }); expect(s.create).toHaveBeenCalledTimes(2)
})

 it.each(['cancel','import'] as const)('%sも店の作り直しを越えてロックし、古い完了で読み直さない', async operation => {
 const d=deferred(), write=operation==='cancel'?s.cancel:s.importCost
 write.mockReturnValueOnce(d.promise).mockResolvedValue({success:true})
 if(operation==='import')s.platforms.mockResolvedValue({success:true,data:[{id:'google1',name:'google',isActive:true,config:{}}]})
 else s.list.mockResolvedValue({success:true,data:{rows:[],platforms:[],manualEntries:[{id:'cost1',lineAccountId:'a',sourceLabel:'看板',day:'2026-12-18',amountMinor:30000,currency:'JPY',entryRouteId:null,cancelledAt:null,cancelReason:null,createdAt:'2026-12-18T00:00:00Z'}]}})
 const v=render(<Host />)
 const press=async()=>{
  if(operation==='import')fireEvent.click(await screen.findByRole('button',{name:/^(広告の状態を再読み込み|取り込んでいます…)$/}))
  else {fireEvent.click(await screen.findByRole('button',{name:/看板の操作/}));fireEvent.click(screen.getByRole('menuitem',{name:'取り消す'}));fireEvent.change(screen.getByLabelText('取り消す理由'),{target:{value:'試験の取り消し'}});await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/^(取り消す|処理中…)$/}))})}
 }
 await press();expect(write).toHaveBeenCalledTimes(1)
 s.account='b';v.rerender(<Host />);s.account='a';v.rerender(<Host />);await press();expect(screen.getByRole('button',{name:operation==='import'?'取り込んでいます…':'処理中…'}).hasAttribute('disabled')).toBe(true);expect(write).toHaveBeenCalledTimes(1)
 const calls=s.list.mock.calls.length
 await act(async()=>d.resolve({success:true}));expect(s.list).toHaveBeenCalledTimes(calls)
 if(operation==='cancel'){expect(screen.getByRole('dialog',{name:'この費用を取り消す'})).toBeTruthy();await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/^(取り消す|処理中…)$/}))})}
 else await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/^(広告の状態を再読み込み|取り込んでいます…)$/}))})
 expect(write).toHaveBeenCalledTimes(2)
 if(operation==='cancel')expect(write).toHaveBeenLastCalledWith('cost1','試験の取り消し')
 else expect(write).toHaveBeenLastCalledWith('google1')
})

it('keyなしの店切替では前の店の取り込み失敗を消す',async()=>{
 s.platforms.mockResolvedValue({success:true,data:[{id:'google1',name:'google',isActive:true,config:{}}]});s.importCost.mockResolvedValue({success:false,error:'前の店の取り込み失敗'})
 const v=render(<Ads/>);const button=await screen.findByRole('button',{name:'広告の状態を再読み込み'});await act(async()=>{fireEvent.click(button)})
 expect(screen.getByText('前の店の取り込み失敗')).toBeTruthy();s.account='b';v.rerender(<Ads/>);await act(async()=>{})
 expect(screen.queryByText('前の店の取り込み失敗')).toBeNull()
})

it('keyなしの店切替では古い対象についての通知を消す',async()=>{
 s.list.mockResolvedValue({success:true,data:{rows:[],platforms:[],manualEntries:[{id:'cost1',lineAccountId:'a',sourceLabel:'看板',day:'2026-12-18',amountMinor:30000,currency:'JPY',entryRouteId:null,cancelledAt:null,cancelReason:null,createdAt:'2026-12-18T00:00:00Z'}]}})
 const v=render(<Ads/>);await screen.findByRole('button',{name:/看板の操作/});const old=capturedCancel!
 s.account='b';v.rerender(<Ads/>);await act(async()=>old());expect(screen.getByText('アカウントが変わりました。費用を選び直してください。')).toBeTruthy()
 s.account='a';v.rerender(<Ads/>);await act(async()=>{});expect(screen.queryByText('アカウントが変わりました。費用を選び直してください。')).toBeNull()
})
