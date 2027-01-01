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

it('⋯の［接続解除］は確認してから解除し、やめるでは何も送らない',async()=>{
 calls.fetch.mockImplementation(async(url:string,o?:{method?:string})=>o?.method==='PUT'?{success:true,data:{}}:url.includes('inbound-emails')?{data:[],total:0}:{data:[row(true)]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/ぐるなび/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'接続解除'}))
 const dialog=screen.getByRole('dialog',{name:'接続を解除しますか？'})
 expect(within(dialog).getByText('ぐるなびの予約が予約台帳に入らなくなります。解除中に届いた予約メールは最長30日保管します。いつでもつなぎ直せます。')).toBeTruthy()
 fireEvent.click(within(dialog).getByRole('button',{name:'やめる'}))
 expect(puts()).toHaveLength(0)
 fireEvent.click(screen.getByRole('button',{name:/ぐるなび/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'接続解除'}))
 fireEvent.click(within(screen.getByRole('dialog',{name:'接続を解除しますか？'})).getByRole('button',{name:'接続解除'}))
 await waitFor(()=>expect(puts()).toHaveLength(1))
 expect(puts()[0][0]).toContain('/api/restaurant-test/media-email-import/gurunavi?account_id=a')
 expect(JSON.parse(puts()[0][1].body)).toEqual({storeId:'s',enabled:false,expectedVersion:3})
})

it('解除中の行は「接続解除中」と出し、⋯の［もう一度つなぐ］でつなぎ直す',async()=>{
 calls.fetch.mockImplementation(async(url:string,o?:{method?:string})=>o?.method==='PUT'?{success:true,data:{}}:url.includes('inbound-emails')?{data:[],total:0}:{data:[row(false)]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit />)
 const table=await screen.findByRole('table')
 expect(within(table).getByText('接続解除中').closest('[data-tone]')?.getAttribute('data-tone')).toBe('neutral')
 fireEvent.click(screen.getByRole('button',{name:/ぐるなび/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'もう一度つなぐ'}))
 await waitFor(()=>expect(puts()).toHaveLength(1))
 expect(JSON.parse(puts()[0][1].body)).toEqual({storeId:'s',enabled:true,expectedVersion:3,heldAction:'import'})
})

it('閲覧だけの人には接続解除を出さない',async()=>{
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[row(true)]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit={false} />)
 fireEvent.click(await screen.findByRole('button',{name:/ぐるなび/}))
 await screen.findByRole('menuitem',{name:'取り込んだ記録を見る'})
 expect(screen.queryByRole('menuitem',{name:'接続解除'})).toBeNull()
})

it('食べログなどの「⋯」から、通知先の足し方を案内する窓を開く',async()=>{
 calls.addresses.mockResolvedValue({data:[{id:'x',address:'store@example.test'}]})
 calls.fetch.mockImplementation(async(url:string)=>url.includes('inbound-emails')?{data:[],total:0}:{data:[{...row(true),id:'tabelog',code:'tabelog',name:'食べログ',status:'not_receiving',daysWithoutReceipt:null}]})
 render(<ChannelsBoard accountId="a" storeId="s" date="2026-12-19" canEdit />)
 fireEvent.click(await screen.findByRole('button',{name:/食べログ/}))
 fireEvent.click(await screen.findByRole('menuitem',{name:'つなぎ方を見る'}))
 const dialog=screen.getByRole('dialog',{name:'食べログをつなぐ'})
 expect(within(dialog).getByText('store@example.test')).toBeTruthy()
 fireEvent.click(within(dialog).getAllByRole('button',{name:'閉じる'}).at(-1)!)
 await waitFor(()=>expect(screen.queryByRole('dialog',{name:'食べログをつなぐ'})).toBeNull())
})
