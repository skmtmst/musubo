// @vitest-environment happy-dom
import React from 'react'
import {cleanup,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({id:'a',loading:false,status:'ready',count:vi.fn()}))
vi.mock('next/navigation',()=>({usePathname:()=>'/m/chats',useRouter:()=>({replace:vi.fn()})}))
vi.mock('@/contexts/account-context',()=>({AccountProvider:({children}:{children:React.ReactNode})=>children,useOptionalAccount:()=>({selectedAccountId:state.id}),useAccount:()=>({selectedAccountId:state.id,loading:state.loading,accounts:[{id:'a',name:'A'},{id:'b',name:'B',emailInboxEnabled:true}],setSelectedAccountId:vi.fn()})}))
vi.mock('@/lib/staff-role',()=>({useStaffRole:()=> 'owner'}))
vi.mock('@/lib/staff-capability',()=>({canViewFeature:()=>true}))
vi.mock('@/hooks/use-account-style',()=>({useAccountStyle:()=>({status:state.status,stale:false,data:{style:'restaurant'}})}))
vi.mock('@/lib/api',()=>({api:{chats:{quickCounts:state.count}}}))
vi.mock('@/components/auth-guard',()=>({default:({children}:{children:React.ReactNode})=>children}))
vi.mock('@/components/session-lost-notice',()=>({default:()=>null}))
vi.mock('@/components/ops/impersonation-notice',()=>({default:()=>null}))
vi.mock('@/components/unfamiliar-login-notice',()=>({default:()=>null}))
vi.mock('@/components/shared/account-switch-menu',()=>({default:()=>null}))
vi.mock('@/v8/musubot',()=>({MusubotHost:()=>null}))
import MobileShell,{useMobileShell} from './mobile-shell'
function Probe(){const shell=useMobileShell();return <output>{JSON.stringify({count:shell.tabs.find(t=>t.href==='/m/chats')?.badge,pending:shell.stylePending,ready:shell.ready})}</output>}
beforeEach(()=>{state.id='a';state.loading=false;state.status='ready';state.count.mockReset();state.count.mockResolvedValue({success:true,data:{all:2}})})
afterEach(cleanup)
it('選んだ店舗とPCと同じ未読条件で数え、前の店舗の返事を捨てる',async()=>{
 let finish!:(value:unknown)=>void
 state.count.mockImplementation(({accountId}:{accountId:string})=>accountId==='a'?new Promise(resolve=>{finish=resolve}):Promise.resolve({success:true,data:{all:1}}))
 const view=render(<MobileShell><Probe/></MobileShell>)
 await waitFor(()=>expect(state.count).toHaveBeenCalledWith({accountId:'a',unreadOnly:true,channel:'line'}))
 state.id='b';view.rerender(<MobileShell><Probe/></MobileShell>)
 await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('"count":1'))
 expect(state.count).toHaveBeenLastCalledWith({accountId:'b',unreadOnly:true,channel:'all'})
 finish({success:true,data:{all:9}})
 await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('"count":1'))
})
it('アカウントと業種の確認を待ち、取得失敗は待機を終える',()=>{
 state.loading=true
 const view=render(<MobileShell><Probe/></MobileShell>)
 expect(screen.getByRole('status').textContent).toContain('"ready":false')
 state.loading=false;state.status='loading';view.rerender(<MobileShell><Probe/></MobileShell>)
 expect(screen.getByRole('status').textContent).toContain('"pending":true')
 state.status='error';view.rerender(<MobileShell><Probe/></MobileShell>)
 expect(screen.getByRole('status').textContent).toContain('"pending":false')
})
