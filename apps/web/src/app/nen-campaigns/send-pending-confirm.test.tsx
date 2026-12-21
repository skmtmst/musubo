// @vitest-environment happy-dom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,it,expect,vi} from 'vitest'
const f=vi.hoisted(()=>({send:vi.fn(),overview:vi.fn()}))
vi.mock('next/navigation',async()=> (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome',()=>({usePageTitle:()=>{}}))
vi.mock('@/contexts/account-context',()=>({useAccount:()=>({selectedAccountId:'a'})}))
vi.mock('@/v8/nen-campaigns/list',()=>({default:({topAction,onTabChange}:{topAction:React.ReactNode;onTabChange:(tab:string)=>void})=><div><button onClick={()=>onTabChange('history')}>履歴</button>{topAction}</div>}))
vi.mock('@/lib/api',async original=>{const a=await original<typeof import('@/lib/api')>();return {...a,api:{...a.api,nenCampaigns:{...a.api.nenCampaigns,
 settings:async()=>({success:true,data:[]}),columns:async()=>({success:true,data:[]}),
 flowMetrics:async()=>({success:true,data:{summary:{}}}),columnMetrics:async()=>({success:true,data:{columns:[]}}),
 birthdayCoupon:async()=>({success:false}),deliveries:async()=>({success:true,data:{summary:{pending:2},deliveries:[]}}),
 overview:f.overview,sendPendingNow:f.send,
}}}})
import Page from './page'
afterEach(()=>{cleanup();vi.clearAllMocks()})
it('今すぐ送るは確認前と取消では送らず、確認した件数で確定する',async()=>{
 f.overview.mockResolvedValue({success:true,data:{jobs:{pending:5}}})
 f.send.mockResolvedValue({success:true,data:{queued:5}})
 render(<Page/>)
 fireEvent.click(await screen.findByRole('button',{name:'履歴'}))
 const button=await screen.findByRole('button',{name:'待っているものを今すぐ送る'})
 await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false))
 fireEvent.click(button)
 await waitFor(()=>expect(f.overview).toHaveBeenCalled())
 expect(f.send).not.toHaveBeenCalled()
 await screen.findByRole('dialog',{name:'待っている配信を今すぐ送りますか？'})
 fireEvent.click(screen.getByRole('button',{name:'キャンセル',exact:true}))
 expect(f.send).not.toHaveBeenCalled()
 fireEvent.click(button)
 await screen.findByRole('dialog',{name:'待っている配信を今すぐ送りますか？'})
 fireEvent.click(screen.getByRole('button',{name:'今すぐ送る',exact:true}))
 await waitFor(()=>expect(f.send).toHaveBeenCalledWith('a',5))
 expect(f.send).toHaveBeenCalledTimes(1)
})
