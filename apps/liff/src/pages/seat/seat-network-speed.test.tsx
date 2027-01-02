// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { setLiffContext } from '../../lib/liff-auth.js';
import { restaurantLinkPath } from '../../lib/restaurant-initial.js';
import { jstDateOffset } from '@line-crm/shared';
import SeatReserve from './seat-reserve.js';
vi.mock('@line/liff',()=>({default:{getProfile:vi.fn(async()=>({displayName:'Fixture'})),closeWindow:vi.fn()}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();window.history.replaceState(null,'','/');});
it.each([{mine:false,cancel:false},{mine:true,cancel:false},{mine:true,cancel:true}])('opens the complete week/mine=$mine with one request and cancel=$cancel with an asynchronous refresh',async({mine,cancel})=>{
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const dates=Array.from({length:7},(_,i)=>jstDateOffset(i,new Date(today+'T03:00:00Z')));
 const booking={id:'booking',storeId:'store',startsAt:dates[1]+'T09:00:00Z',endsAt:dates[1]+'T11:00:00Z',guestCount:2,status:'confirmed',version:1,holdExpiresAt:null,note:null,customerPhone:null,seatType:'table'};
 const paths:string[]=[];
 setLiffContext({liffId:'liff',lineUserId:'fixture',idToken:'fixture'});
 window.history.replaceState(null,'','/o?page=restaurant&token=entry&guestCount=2'+(mine?'&view=mine':''));
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  const url=new URL(String(input),window.location.origin);paths.push(url.pathname);
  if(url.pathname==='/api/liff/restaurant/link/entry'){
   expect(url.searchParams.get('initial')).toBe('1');
   return Response.json({success:true,data:{id:'store',name:'Fixture',timezone:'Asia/Tokyo',initial:{dates,courses:[],...(mine?{bookings:cancel?[booking]:[]}:{}),availability:dates.map(date=>({storeId:'store',date,guestCount:2,slots:[{startsAt:date+'T09:00:00Z',endsAt:date+'T11:00:00Z',available:true,remainingTables:3,seatTypes:['table']}],cancelDeadlineMinutesBefore:0,cutoffMinutesBefore:0}))}}});
  }
  if(url.pathname==='/api/liff/restaurant/reservations')return Response.json({success:true,data:[{...booking,status:'cancelled',version:2}]});
  if(url.pathname==='/api/liff/restaurant/reservations/booking/cancel')return Response.json({success:true,data:{...booking,status:'cancelled',version:2}});
  if(url.pathname==='/api/liff/booking/settings')return Response.json({liff_waitlist_enabled:true,liff_show_full_slots:true});
  if(url.pathname==='/api/liff/booking/seat-waitlist')return Response.json({success:true,waitlist:[]});
  if(url.pathname==='/api/liff/config')return Response.json({success:true,data:{accountName:'Fixture'}});
  if(url.pathname==='/api/liff/customer-look')return Response.json({success:true,data:{settings:{liff_theme:'line'}}});
  throw new Error('Unexpected request '+url.pathname);
 }));
 render(<MemoryRouter initialEntries={['/o?page=restaurant&token=entry&guestCount=2'+(mine?'&view=mine':'')]}><SeatReserve/></MemoryRouter>);
 if(mine)await screen.findByText(cancel?'2名・予約済み':'これからのご予約はありません。');else await screen.findByRole('radio',{name:'18:00 空きあり'});
 expect(paths.filter(p=>p.startsWith('/api/liff/restaurant/'))).toHaveLength(1);
 if(cancel){
  fireEvent.click(screen.getByRole('button',{name:'取り消す'}));
  const dialog=screen.getByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button',{name:'取り消す'}));
  await screen.findByText('2名・取り消し済み');
  expect(paths.filter(p=>p.startsWith('/api/liff/restaurant/'))).toHaveLength(3);
 }
 if(mine)return;
 fireEvent.click(screen.getByRole('button',{name:'次の日'}));
 await screen.findByRole('radio',{name:'18:00 空きあり'});
 expect(paths.filter(p=>p.startsWith('/api/liff/restaurant/'))).toHaveLength(1);
});


it.each(['warm','initial-failed','other-account'])('先行取得 %s で確認を開き、次の予約に進むまで週の空きを読まない', async mode=>{
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const dates=Array.from({length:7},(_,i)=>jstDateOffset(i,new Date(today+'T03:00:00Z')));
 const availability=dates.map(date=>({storeId:'store',date,guestCount:2,slots:[{startsAt:date+'T09:00:00Z',endsAt:date+'T11:00:00Z',available:true,remainingTables:3,seatTypes:['table' as const]}],cancelDeadlineMinutesBefore:0,cutoffMinutesBefore:0}));
 const data={success:true as const,data:{id:'store',name:'見本の店',timezone:'Asia/Tokyo',initial:{dates:[],courses:[],availability:[],bookings:[],mineOnly:true as const,cancelDeadlineMinutesBefore:60}}};
 const paths:string[]=[];
 setLiffContext({liffId:'liff',lineUserId:'fixture',idToken:'fixture'});
 window.history.replaceState(null,'','/o?page=restaurant&token=entry&guestCount=2&view=mine');
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  const url=new URL(String(input),window.location.origin);paths.push(url.pathname);
  if(url.pathname==='/api/liff/restaurant/link/entry')return Response.json(data);
  if(url.pathname==='/api/liff/restaurant/availability/week')return Response.json({success:true,data:availability});
  if(url.pathname==='/api/liff/booking/settings')return Response.json({liff_waitlist_enabled:true,liff_show_full_slots:true});
  if(url.pathname==='/api/liff/customer-look')return Response.json({success:true,data:{settings:{liff_theme:'line'}}});
  throw new Error('Unexpected request '+url.pathname);
 }));
 render(<MemoryRouter initialEntries={['/o?page=restaurant&token=entry&guestCount=2&view=mine']}><SeatReserve accountName="見本の店" initialPrefetch={{liffId:mode==='other-account'?'other':'liff',path:restaurantLinkPath('entry',{guestCount:2,mine:true}),result:Promise.resolve(mode==='initial-failed'?null:data)}}/></MemoryRouter>);
 await screen.findByText('これからのご予約はありません。');
 expect(paths.filter(p=>p.startsWith('/api/liff/restaurant/'))).toEqual(mode==='warm'?[]:['/api/liff/restaurant/link/entry']);
 expect(paths).not.toContain('/api/liff/config');
 fireEvent.click(screen.getByRole('button',{name:'新しく予約する'}));
 await screen.findByRole('radio',{name:'18:00 空きあり'});
 expect(paths.filter(p=>p.endsWith('/availability/week'))).toHaveLength(1);
});

it('設定が遅れて届いても予約の画面を先に出し、届いた後は受付期間より先の月へ進めない',async()=>{
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const dates=Array.from({length:7},(_,i)=>jstDateOffset(i,new Date(today+'T03:00:00Z')));
 let sendSettings!:(response:Response)=>void;
 const settings=new Promise<Response>(resolve=>{sendSettings=resolve;});
 const availability=dates.map(date=>({storeId:'store',date,guestCount:2,slots:[{startsAt:date+'T09:00:00Z',endsAt:date+'T11:00:00Z',available:true,remainingTables:3,seatTypes:['table']}],cancelDeadlineMinutesBefore:0,cutoffMinutesBefore:0}));
 setLiffContext({liffId:'liff',lineUserId:'fixture',idToken:'fixture'});
 window.history.replaceState(null,'','/o?page=restaurant&token=entry&guestCount=2');
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  const url=new URL(String(input),window.location.origin);
  if(url.pathname==='/api/liff/restaurant/link/entry')return Response.json({success:true,data:{id:'store',name:'見本の店',timezone:'Asia/Tokyo',initial:{dates,courses:[],availability}}});
  if(url.pathname==='/api/liff/booking/settings')return settings;
  if(url.pathname==='/api/liff/restaurant/availability/week')return Response.json({success:true,data:availability});
  if(url.pathname==='/api/liff/config')return Response.json({success:true,data:{accountName:'見本の店'}});
  if(url.pathname==='/api/liff/customer-look')return Response.json({success:true,data:{settings:{liff_theme:'line'}}});
  throw new Error('Unexpected request '+url.pathname);
 }));
 render(<MemoryRouter initialEntries={['/o?page=restaurant&token=entry&guestCount=2']}><SeatReserve/></MemoryRouter>);
 await screen.findByRole('radio',{name:'18:00 空きあり'});
 fireEvent.click(screen.getByRole('button',{name:'日にちを選ぶ'}));
 const next=await screen.findByRole('button',{name:'次の月'});
 expect(next).toHaveProperty('disabled',false);
 sendSettings(Response.json({liff_waitlist_enabled:true,liff_show_full_slots:true,booking_window_days:0}));
 await vi.waitFor(()=>expect(screen.getByRole('button',{name:'次の月'})).toHaveProperty('disabled',true));
});
