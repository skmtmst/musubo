// @vitest-environment happy-dom
import {render,screen,fireEvent,cleanup,waitFor,within} from '@testing-library/react'
import {it,expect,vi,afterEach,beforeEach} from 'vitest'
const calls=vi.hoisted(()=>({fetch:vi.fn(), addresses: vi.fn()}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),replace:vi.fn()}),useSearchParams:()=>new URLSearchParams()}))
vi.mock('@/lib/api',async(o)=>({...await o<typeof import('@/lib/api')>(),fetchApi:calls.fetch}))
vi.mock('@/lib/restaurant-test-api',()=>({restaurantTestApi:{listIntakeAddresses:calls.addresses,issueIntakeAddress:vi.fn()}}))
vi.mock('@/lib/staff-role',()=>({useStaffRole:()=> 'owner'}))
vi.mock('@/components/shared/use-permission-lock-reason',()=>({usePermissionLockReason:()=>undefined}))
import ChannelsBoard from './channels'

/* Pen 1218-booking-seat-flow 5：取り込みの止める・再開を予約経路の行の「⋯」で行う。口は設定の［止める］と同じ。 */
const row=(enabled:boolean)=>({id:'gurunavi',code:'gurunavi',name:'ぐるなび',todayCount:0,lastReceivedAt:null,unreadableCount:0,receiveMethod:'email_forward',status:'receiving',daysWithoutReceipt:0,emailImportSupported:true,emailImportEnabled:enabled,emailImportVersion:3})
const puts=()=>calls.fetch.mock.calls.filter(([,o])=>o?.method==='PUT')
beforeEach(()=>{calls.addresses.mockReset().mockResolvedValue({data:[]});calls.fetch.mockReset()})
afterEach(cleanup)

it('⋯の［取り込みを止める］は確認してから止め、やめるでは何も送らない',async()=>{
 calls.fetch.mockImplementation(async(url:string,o?:{method?:string})=>o?.method==='PUT'?{success:true,data:{}}:url.includes('inbound-emails')?{data:[],total:0}:{data:[row(true)]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/ぐるなび/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'取り込みを止める'}))
 const dialog=screen.getByRole('dialog',{name:'取り込みを止めますか？'})
 expect(within(dialog).getByText('ぐるなびの予約メールを取り込まなくなります。止めている間に届いた予約は台帳に入りません。')).toBeTruthy()
 fireEvent.click(within(dialog).getByRole('button',{name:'やめる'}))
 expect(puts()).toHaveLength(0)
 fireEvent.click(screen.getByRole('button',{name:/ぐるなび/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'取り込みを止める'}))
 fireEvent.click(within(screen.getByRole('dialog',{name:'取り込みを止めますか？'})).getByRole('button',{name:'止める'}))
 await waitFor(()=>expect(puts()).toHaveLength(1))
 expect(puts()[0][0]).toContain('/api/restaurant-test/media-email-import/gurunavi?account_id=a')
 expect(JSON.parse(puts()[0][1].body)).toEqual({storeId:'s',enabled:false,expectedVersion:3})
})

it('止めている行は「止めています」と出し、⋯の［取り込みを再開する］で再開する',async()=>{
 calls.fetch.mockImplementation(async(url:string,o?:{method?:string})=>o?.method==='PUT'?{success:true,data:{}}:url.includes('inbound-emails')?{data:[],total:0}:{data:[row(false)]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit />)
 const table=await screen.findByRole('table')
 expect(within(table).getByText('止めています').closest('[data-tone]')?.getAttribute('data-tone')).toBe('neutral')
 fireEvent.click(screen.getByRole('button',{name:/ぐるなび/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'取り込みを再開する'}))
 await waitFor(()=>expect(puts()).toHaveLength(1))
 expect(JSON.parse(puts()[0][1].body)).toEqual({storeId:'s',enabled:true,expectedVersion:3,heldAction:'import'})
})

it('閲覧だけの人には止める・再開を出さない',async()=>{
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[row(true)]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit={false} />)
 fireEvent.click(await screen.findByRole('button',{name:/ぐるなび/}))
 await screen.findByRole('menuitem',{name:'取り込んだ記録を見る'})
 expect(screen.queryByRole('menuitem',{name:'取り込みを止める'})).toBeNull()
})
