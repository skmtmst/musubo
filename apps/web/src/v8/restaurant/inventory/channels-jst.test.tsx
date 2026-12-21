// @vitest-environment happy-dom
import React from 'react'
import {render,screen,fireEvent,cleanup,waitFor,within} from '@testing-library/react'
import {it,expect,vi,afterEach,beforeEach} from 'vitest'
const calls=vi.hoisted(()=>({fetch:vi.fn(), addresses: vi.fn(), issue: vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),replace:vi.fn()}),useSearchParams:()=>new URLSearchParams()}))
vi.mock('@/lib/api',async(o)=>({...await o<typeof import('@/lib/api')>(),fetchApi:calls.fetch}))
vi.mock('@/lib/restaurant-test-api',()=>({restaurantTestApi:{listIntakeAddresses:calls.addresses,issueIntakeAddress:calls.issue}}))
vi.mock('@/lib/staff-role',()=>({useStaffRole:()=> 'owner'}))
vi.mock('@/components/shared/use-permission-lock-reason',()=>({usePermissionLockReason:()=>undefined}))
vi.mock('@/components/shared/date-time-field',async(o)=>({...await o<typeof import('@/components/shared/date-time-field')>(),default:({onChange,...props}:React.ComponentProps<typeof import('@/components/shared/date-time-field').default>)=><input {...props} onChange={e=>onChange(e.target.value)}/>}))
import ChannelsBoard from './channels'
beforeEach(()=>{calls.addresses.mockReset().mockResolvedValue({data:[]});calls.issue.mockReset()})
afterEach(cleanup)
it('アドレス再発行は対象店と環境を示し、店の切替後に古い確認を使えない',async()=>{
 calls.addresses.mockResolvedValue({data:[{address:'example@example.test'}]})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[]})
 const view=render(<ChannelsBoard accountId="a" storeId="s" storeName="本店" date="2026-10-20" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/発行し直す（旧は/}))
 const dialog=screen.getByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})
 expect(within(dialog).getByText('LINEアカウント')).toBeTruthy()
 expect(within(dialog).getByText('本店')).toBeTruthy()
 expect(within(dialog).getByText('環境')).toBeTruthy()
 view.rerender(<ChannelsBoard accountId="b" storeId="t" storeName="支店" date="2026-10-20" canEdit />)
 expect(screen.queryByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})).toBeNull()
 expect(calls.issue).not.toHaveBeenCalled()
})
it('アドレスの再発行確認は店を切り替えると閉じる',async()=>{
 calls.addresses.mockResolvedValue({data:[{address:'example@example.test'}]})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[]})
 const view=render(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/発行し直す（旧は/}))
 expect(screen.getByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})).toBeTruthy()
 view.rerender(<ChannelsBoard accountId="b" storeId="t" date="2026-10-20" canEdit />)
 await screen.findByRole('button',{name:/発行し直す（旧は/})
 expect(screen.queryByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})).toBeNull()
 expect(calls.issue).not.toHaveBeenCalled()
})
it('OP-R05 manual intake stores Japan local time regardless of device timezone',async()=>{
 calls.fetch.mockImplementation(async(url:string,options?:{method?:string})=>options?.method==='POST'?{success:true}:url.includes('inbound-emails')?{data:[{id:'e',receivedAt:'2026-10-20T01:00:00Z',status:'quarantined'}],total:1}:{data:[]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:'手で直して取り込む'}))
 fireEvent.change(screen.getByLabelText('お客さまのお名前'),{target:{value:'人工客'}})
 fireEvent.change(screen.getByLabelText('来店の日時'),{target:{value:'2026-10-20T10:00'}})
 fireEvent.click(screen.getByRole('button',{name:'台帳へ取り込む'}))
 await waitFor(()=>expect(calls.fetch.mock.calls.some(([,o])=>o?.method==='POST')).toBe(true))
 const body=JSON.parse(calls.fetch.mock.calls.find(([,o])=>o?.method==='POST')![1].body)
 expect(body.startsAt).toBe('2026-10-20T01:00:00.000Z')
})

it('予約経路は4媒体だけを決まった順に出し、状態を色で示す', async () => {
 const common = {todayCount:0,lastReceivedAt:null,unreadableCount:0,receiveMethod:'email_forward',daysWithoutReceipt:0}
 const verification = (status:string, method='link') => ({id:`v-${status}`,method,status,pin:null,url:null,receivedAt:'2026-10-20T01:00:00Z',expiresAt:null,startedAt:null,connectedAt:null})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[
  {...common,id:'tabelog',code:'tabelog',name:'食べログ',status:'preparing',daysWithoutReceipt:null},
  {...common,id:'retty',code:'retty',name:'Retty',status:'not_receiving',daysWithoutReceipt:7},
  {...common,id:'google',code:'google',name:'Google',status:'preparing',daysWithoutReceipt:null},
  {...common,id:'hotpepper',code:'hotpepper',name:'ホットペッパーグルメ',status:'receiving',verification:verification('connected','auto_link')},
  {...common,id:'gurunavi',code:'gurunavi',name:'ぐるなび',status:'preparing',daysWithoutReceipt:null,verification:verification('checking','pin')},
  {...common,id:'direct',code:'direct',name:'直接媒体',receiveMethod:'direct',status:'preparing',daysWithoutReceipt:null},
 ]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 const table = await screen.findByRole('table')
 const rows = within(table).getAllByRole('row').slice(1)
 expect(rows.map(row => row.getAttribute('data-row-id') ?? row.textContent?.split(/\s/)[0])).toHaveLength(4)
 const row = (name:string) => rows.find(item => within(item).queryByText(name))!
 expect(rows.map(item => ['ぐるなび','ホットペッパーグルメ','Retty','食べログ'].find(name => within(item).queryByText(name)))).toEqual(['ぐるなび','ホットペッパーグルメ','Retty','食べログ'])
 expect(within(table).queryByText('Google')).toBeNull()
 expect(within(table).queryByText('直接媒体')).toBeNull()
 for (const name of ['ぐるなび','Retty']) expect(row(name).querySelector('[data-source]')).toBeNull()
 expect(within(row('食べログ')).getByText('メール転送')).toBeTruthy()
 expect(within(row('食べログ')).getByText('未設定').closest('[data-tone]')?.getAttribute('data-tone')).toBe('neutral')
 expect(within(row('ホットペッパーグルメ')).getByText('接続済み').closest('[data-tone]')?.getAttribute('data-tone')).toBe('success')
 expect(within(row('ぐるなび')).getByText('確認中').closest('[data-tone]')?.getAttribute('data-tone')).toBe('info')
 expect(within(row('Retty')).getByText('7日届いていない').closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning')
})

it('取り込みアドレスの欄に転送手順と試し受けのボタンを出さない', async () => {
 calls.addresses.mockResolvedValue({data:[{address:'example@example.test'}]})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 await screen.findByRole('button',{name:/発行し直す（旧は/})
 expect(screen.queryByRole('button',{name:'転送の設定のしかた'})).toBeNull()
 expect(screen.queryByRole('button',{name:/試しに受け取る/})).toBeNull()
 expect(screen.getByRole('button',{name:/取り込みアドレスの使い方/})).toBeTruthy()
})

it('再発行の窓を閉じた後や店を変えた後は古い確定を使えない',async()=>{
 calls.addresses.mockResolvedValue({data:[{address:'example@example.test'}]})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[]})
 const view=render(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/発行し直す（旧は/}))
 const dialog=screen.getByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})
 const button=within(dialog).getByRole('button',{name:'発行し直す'})
 const key=Object.keys(button).find(name=>name.startsWith('__reactProps$'))!
 const oldClick=(button as unknown as Record<string,{onClick:(event:unknown)=>void}>)[key].onClick
 view.rerender(<ChannelsBoard accountId="b" storeId="t" date="2026-10-20" canEdit />)
 view.rerender(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 oldClick({defaultPrevented:false,preventDefault(){},stopPropagation(){},currentTarget:button,target:button})
 expect(calls.issue).not.toHaveBeenCalled()
})

it('再発行を閉じた後の古い確定を拒否し、新しい確認は実行できる',async()=>{
 calls.addresses.mockResolvedValue({data:[{address:'example@example.test'}]})
 calls.issue.mockResolvedValue({success:true})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-10-20" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/発行し直す（旧は/}))
 let dialog=screen.getByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})
 const button=within(dialog).getByRole('button',{name:'発行し直す'})
 const key=Object.keys(button).find(name=>name.startsWith('__reactProps$'))!
 const oldClick=(button as unknown as Record<string,{onClick:(event:unknown)=>void}>)[key].onClick
 fireEvent.click(within(dialog).getByRole('button',{name:'キャンセル'}))
 fireEvent.click(screen.getByRole('button',{name:/発行し直す（旧は/}))
 oldClick({defaultPrevented:false,preventDefault(){},stopPropagation(){},currentTarget:button,target:button})
 expect(calls.issue).not.toHaveBeenCalled()
 dialog=screen.getByRole('dialog',{name:'取り込みアドレスを発行し直しますか？'})
 fireEvent.click(within(dialog).getByRole('button',{name:'発行し直す'}))
 expect(calls.issue).toHaveBeenCalledExactlyOnceWith('a','s')
})
