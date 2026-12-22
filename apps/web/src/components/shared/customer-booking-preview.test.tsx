// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {DEFAULT_CUSTOMER_LOOK} from '@line-crm/shared'
import CustomerBookingPreview from './customer-booking-preview'
import {PREVIEW_READY,PREVIEW_CONFIG} from '@line-crm/shared'
const style=vi.hoisted(()=>({style:'salon',status:'ready',stale:false,reload:vi.fn()}))
vi.mock('@/hooks/use-account-style',()=>({useAccountStyle:()=>({data:style.status==='ready'?style:null,status:style.status,stale:style.stale,reload:style.reload})}))
afterEach(()=>{cleanup();style.style='salon';style.status='ready';style.stale=false;style.reload.mockClear()})
it.each([['salon','サロン'],['restaurant','飲食店'],['consult','面談'],['lesson','イベント']])('店のスタイル %s の予約を最初に見せる',(value,label)=>{
 style.style=value;render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/> )
 expect(screen.getByTitle(`${label}の予約の見本`).getAttribute('sandbox')).toBe('allow-scripts')
})
it('同じ見本からの準備完了だけに下書きを渡し、色・店が替わると入力も古い通信も捨てる',()=>{
 const view=render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/> )
 const frame=screen.getByTitle('サロンの予約の見本') as HTMLIFrameElement
 const child={postMessage:vi.fn()} as unknown as Window
 Object.defineProperty(frame,'contentWindow',{value:child})
 const send=child.postMessage as ReturnType<typeof vi.fn>
 const ready=(source:Window|null,origin='null')=>window.dispatchEvent(new MessageEvent('message',{source,origin,data:{type:PREVIEW_READY}}))
 ready(window);ready(frame.contentWindow,'https://example.invalid');expect(send).not.toHaveBeenCalled()
 fireEvent.load(frame);expect(send).toHaveBeenCalledTimes(1)
 ready(frame.contentWindow);expect(send).toHaveBeenLastCalledWith({type:PREVIEW_CONFIG,kind:'salon',look:DEFAULT_CUSTOMER_LOOK,accountName:'店A'},'*')
 view.rerender(<CustomerBookingPreview look={{...DEFAULT_CUSTOMER_LOOK,preset:'night'}} accountName="店A" accountId="a"/> )
 const changed=screen.getByTitle('サロンの予約の見本') as HTMLIFrameElement
 expect(changed).not.toBe(frame)
 ready(frame.contentWindow);expect(send).toHaveBeenCalledTimes(2)
 view.rerender(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店B" accountId="b"/> )
 expect(screen.getByTitle('サロンの予約の見本')).not.toBe(changed)
})
it('4種類を切り替えても保存や予約のAPIは呼ばない',()=>{
 const fetch=vi.spyOn(window,'fetch')
 render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/> )
 fireEvent.click(screen.getByRole('button',{name:'見本の予約の種類'}))
 fireEvent.click(screen.getByRole('option',{name:'面談'}).querySelector('button')!)
 expect(screen.getByTitle('面談の予約の見本')).toBeTruthy()
 expect(fetch).not.toHaveBeenCalled();fetch.mockRestore()
})

it('不透明な見本に送るのは表示設定だけで、応答の余分な項目を渡さない',()=>{
 const look={...DEFAULT_CUSTOMER_LOOK,internalValue:'sample-private-value'}
 render(<CustomerBookingPreview look={look} accountName="店A" accountId="a"/> )
 const frame=screen.getByTitle('サロンの予約の見本') as HTMLIFrameElement
 const postMessage=vi.fn();Object.defineProperty(frame,'contentWindow',{value:{postMessage}})
 fireEvent.load(frame)
 expect(postMessage).toHaveBeenCalledWith({type:PREVIEW_CONFIG,kind:'salon',accountName:'店A',look:DEFAULT_CUSTOMER_LOOK},'*')
})

it('予約表示の設定も見本へ渡す',()=>{
 const look={...DEFAULT_CUSTOMER_LOOK,showFullSlots:false,waitlistEnabled:false}
 render(<CustomerBookingPreview look={look} accountName="店A" accountId="a"/> )
 const frame=screen.getByTitle('サロンの予約の見本') as HTMLIFrameElement
 const postMessage=vi.fn();Object.defineProperty(frame,'contentWindow',{value:{postMessage}})
 fireEvent.load(frame)
 expect(postMessage).toHaveBeenCalledWith({type:PREVIEW_CONFIG,kind:'salon',accountName:'店A',look},'*')
})

it.each(['idle','loading'])('スタイルが%sの間は種類を決めず、選択肢もiframeも出さない',status=>{
 style.status=status
 const view=render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a" selectedKind="salon"/>)
 expect(view.container.querySelector('iframe')).toBeNull()
 expect(screen.queryByRole('button',{name:'見本の予約の種類'})).toBeNull()
 expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull()
 style.status='ready';style.style='restaurant'
 view.rerender(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/>)
 expect(screen.getByTitle('飲食店の予約の見本')).toBeTruthy()
})
it.each(['error','stale'])('スタイルの%sでは見本を作らず、再試行をhookへ返す',failure=>{
 style.status=failure==='error'?'error':'ready';style.stale=failure==='stale'
 const view=render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/>)
 expect(view.container.querySelector('iframe')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'もう一度読み込む'}))
 expect(style.reload).toHaveBeenCalledTimes(1)
 style.status='ready';style.stale=false;style.style='restaurant'
 view.rerender(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/>)
 expect(screen.getByTitle('飲食店の予約の見本')).toBeTruthy()
})
it('店を替えた直後は旧店で選んだ種類を出さず、新しいスタイルの確定を待つ',()=>{
 const view=render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a"/>)
 fireEvent.click(screen.getByRole('button',{name:'見本の予約の種類'}))
 fireEvent.click(screen.getByRole('option',{name:'面談'}).querySelector('button')!)
 style.status='loading'
 view.rerender(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店B" accountId="b"/>)
 expect(view.container.querySelector('iframe')).toBeNull()
 style.status='ready';style.style='restaurant'
 view.rerender(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店B" accountId="b"/>)
 expect(screen.getByTitle('飲食店の予約の見本')).toBeTruthy()
 expect(screen.queryByTitle('面談の予約の見本')).toBeNull()
})
it.each(['idle','loading','error'])('イベント指定はスタイル%sでも待たずに表示する',status=>{
 style.status=status
 render(<CustomerBookingPreview look={DEFAULT_CUSTOMER_LOOK} accountName="店A" accountId="a" event={{name:'見本の催し',description:null,image_url:null,venue_name:null,requires_approval:0,waitlist_enabled:0,max_bookings_per_friend:null,slots:[]}}/>)
 expect(screen.getByTitle('イベントの予約の見本')).toBeTruthy()
 expect(screen.queryByRole('button',{name:'見本の予約の種類'})).toBeNull()
})
