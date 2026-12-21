// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest';
import {DEFAULT_CUSTOMER_LOOK} from '@line-crm/shared';
import {createPreviewTransport} from './transport.js';
import {PREVIEW_CONFIG,readPreviewConfig,type PreviewConfig} from '@line-crm/shared';
import {api,restaurantBookingApi} from '../src/lib/api.js';
import {setLiffContext} from '../src/lib/liff-auth.js';
const config:PreviewConfig={type:PREVIEW_CONFIG,kind:'salon',accountName:'見本の店',look:DEFAULT_CUSTOMER_LOOK};
afterEach(()=>vi.unstubAllGlobals());
it('親から届く設定の種類・色・店名を検証する',()=>{
 expect(readPreviewConfig(config)).toEqual(config);
 for(const value of [null,{}, {...config,type:'other'}, {...config,kind:'web'}, {...config,look:{preset:'other'}},{...config,accountName:5}])expect(readPreviewConfig(value)).toBeNull();
});
it('未知のURL、外部ホスト、未対応の書き込みは実通信へ流さない',async()=>{
 const fetch=createPreviewTransport(config);
 expect((await fetch('https://example.invalid/api/liff/booking/requests',{method:'POST'})).status).toBe(403);
 expect((await fetch('/api/meet-consultations',{method:'POST'})).status).toBe(400);
 expect((await fetch('/api/liff/booking/settings',{method:'DELETE'})).status).toBe(400);
});
it.each(['salon','consult'] as const)('実際の %s のAPIクライアントでメニューから予約・完了の応答まで読める',async kind=>{
 setLiffContext({liffId:'sample-liff',lineUserId:'sample-user',idToken:'sample-not-a-token'});
 vi.stubGlobal('fetch',createPreviewTransport({...config,kind}));
 const {menus}=await api.menus();expect(menus).toHaveLength(1);
 expect(menus[0].meeting_mode).toBe(kind==='consult'?'customer_choice':undefined);
 const {staff}=await api.staffOf(menus[0].id);expect(staff).toHaveLength(1);
 const slots=await api.availability(menus[0].id,staff[0].id,'2099-01-01','2099-01-05');expect(slots.by_staff[0].slots.filter(s=>(s.remaining??1)>0)).toHaveLength(5);
 expect(await api.cancellationPreview({menuId:menus[0].id,staffId:staff[0].id,startsAt:'2099-01-01T04:00:00Z'})).toMatchObject({enabled:false,cardRequired:false});
 expect(await api.createRequest({menu_id:menus[0].id,staff_id:staff[0].id,starts_at:'2099-01-01T04:00:00Z'},'sample')).toMatchObject({booking_id:'sample-booking',status:'confirmed'});
});
it('飲食店の設定は本物のフォーム定義の形で返す',async()=>{
 setLiffContext({liffId:'sample-liff',lineUserId:'sample-user',idToken:'sample-not-a-token'});
 vi.stubGlobal('fetch',createPreviewTransport({...config,kind:'restaurant'}));
 const result=await restaurantBookingApi.link('sample-store');
 expect(result.data.reservationForm?.definition.fields.length).toBeGreaterThan(0);
});
it('保存済みイベントの題・残席・受付条件を見本内に反映し、書き込みは見本内だけで完了する',async()=>{
 const fetch=createPreviewTransport({...config,kind:'event',event:{name:'選んだイベント',description:'持ち物の案内',image_url:null,venue_name:'教室',requires_approval:1,waitlist_enabled:1,max_bookings_per_friend:2,slots:[{id:'s',starts_at:'2099-01-01T01:00:00Z',ends_at:'2099-01-01T02:00:00Z',capacity:10,remaining:0}]}});
 expect(await (await fetch('/api/liff/events/sample-event')).json()).toMatchObject({name:'選んだイベント',requires_approval:1,waitlist_enabled:1,venue_url:null});
 expect(await (await fetch('/api/liff/events/sample-event/slots')).json()).toMatchObject({items:[{remaining:0,capacity:10}]});
 expect((await fetch('/api/liff/events/sample-event/bookings',{method:'POST',body:'{}'})).status).toBe(200);
 expect((await fetch('https://example.invalid/api/liff/events/real-event/bookings',{method:'POST',body:'{}'})).status).toBe(403);
});

it.each([
 {requires_approval:1,waitlist_enabled:0,remaining:5,expected:{status:'requested'}},
 {requires_approval:0,waitlist_enabled:1,remaining:0,expected:{waitlisted:true}},
 {requires_approval:0,waitlist_enabled:0,remaining:5,expected:{status:'confirmed'}},
])('受付条件に合う申込完了の見本を返す %#',async({expected,remaining,...flags})=>{
 const fetch=createPreviewTransport({...config,kind:'event',event:{name:'教室',description:null,image_url:null,venue_name:null,max_bookings_per_friend:1,...flags,slots:[{id:'s',starts_at:'2099-01-01T01:00:00Z',ends_at:'2099-01-01T02:00:00Z',capacity:10,remaining}]}})
 const response=await fetch('/api/liff/events/sample-event/bookings',{method:'POST',body:JSON.stringify({slot_id:'s'})})
 expect(await response.json()).toMatchObject(expected)
})

it.each(['salon','restaurant'] as const)('%s: 見本の満席枠も表示設定で切り替わる',async kind=>{
 for(const showFullSlots of [true,false]){
  const fetch=createPreviewTransport({...config,kind,look:{...DEFAULT_CUSTOMER_LOOK,showFullSlots}});
  const path=kind==='restaurant'?'/api/liff/restaurant/availability':'/api/liff/booking/availability';
  const result=await(await fetch(path)).json();
  const full=kind==='restaurant'?result.data.slots.some((s:{available:boolean})=>!s.available):result.by_staff[0].slots.some((s:{remaining:number})=>s.remaining===0);
  expect(full).toBe(showFullSlots);
 }
});

it.each([[true,true],[true,false],[false,true]])('イベントの見本にも満席=%s・待ち=%sを反映する',async(showFullSlots,waitlistEnabled)=>{
 const fetch=createPreviewTransport({...config,kind:'event',look:{...DEFAULT_CUSTOMER_LOOK,showFullSlots,waitlistEnabled}});
 const detail=await(await fetch('/api/liff/events/sample-event')).json();expect(detail.waitlist_enabled).toBe(showFullSlots&&waitlistEnabled?1:0);
 const slots=await(await fetch('/api/liff/events/sample-event/slots')).json();expect(slots.items.some((s:{remaining:number})=>s.remaining===0)).toBe(showFullSlots);
 const joined=await fetch('/api/liff/events/sample-event/bookings',{method:'POST',body:JSON.stringify({slot_id:'sample-full-slot'})});expect(joined.status).toBe(showFullSlots&&waitlistEnabled?200:403);if(joined.ok)expect(await joined.json()).toMatchObject({waitlisted:true,slot_id:'sample-full-slot'});
});


it('イベント編集の保存済み受付条件は、全体の見え方設定より優先する',async()=>{
 const fetch=createPreviewTransport({...config,kind:'event',look:{...DEFAULT_CUSTOMER_LOOK,showFullSlots:false,waitlistEnabled:false},event:{name:'保存済みの教室',description:null,image_url:null,venue_name:null,requires_approval:1,waitlist_enabled:1,max_bookings_per_friend:1,slots:[{id:'saved-full',starts_at:'2099-01-01T01:00:00Z',ends_at:'2099-01-01T02:00:00Z',capacity:10,remaining:0}]}})
 expect(await(await fetch('/api/liff/events/sample-event')).json()).toMatchObject({requires_approval:1,waitlist_enabled:1})
 expect(await(await fetch('/api/liff/events/sample-event/slots')).json()).toMatchObject({items:[{id:'saved-full',remaining:0}]})
 expect(await(await fetch('/api/liff/events/sample-event/bookings',{method:'POST',body:JSON.stringify({slot_id:'saved-full'})})).json()).toMatchObject({waitlisted:true})
})
