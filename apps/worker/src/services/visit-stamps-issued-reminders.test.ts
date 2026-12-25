import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,grantStamps,setStampPin,offerStampReward,useStampReward,inspectStampWallet} from './visit-stamps.js';
import {processVisitStampReminders} from './visit-stamp-reminders.js';
const tenant='00000000-0000-4000-8000-000000000001';
const s:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,receiptBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'goal',name:'20個の特典',stamps:20}]};
let f:SqliteD1;
beforeEach(async()=>{f=createTestD1({foreignKeys:true});f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験店','fixture','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);await setStampPin(f.db,'shop','staff','1234');});
afterEach(()=>f.raw.close());

const now=new Date('2027-01-24T00:00:00Z');
async function setup(){const c=await saveStampCard(f.db,tenant,{name:'期限付きカード',active:true,accountIds:['shop'],expectedVersion:0,settings:{...s,expiryBasis:'last_visit',expiryMonths:6,expiryReminder:'week_before'},rewardRule:'milestone'});
 await grantStamps(f.db,{cardId:c.id,friendId:'friend',accountId:'shop',count:22,reason:'来店',kind:'manual',actorId:'staff',requestId:'22',at:'2026-07-31T00:00:00Z'});return c;
}
it('現在と前の発行カードの期限を各1回だけ通知し、財布コピーとの二重を作らない',async()=>{
 await setup();const dispatch=vi.fn(async(request:Request)=>{expect(request.headers.get('X-Line-Harness-Source')).toBeNull();return new Response('{}',{status:200});});
 await Promise.all([processVisitStampReminders(f.db,{now,proxyBaseUrl:'https://proxy.test',proxyDispatch:dispatch}),processVisitStampReminders(f.db,{now,proxyBaseUrl:'https://proxy.test',proxyDispatch:dispatch})]);
 await processVisitStampReminders(f.db,{now,proxyBaseUrl:'https://proxy.test',proxyDispatch:dispatch});expect(dispatch).toHaveBeenCalledTimes(2);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM notification_instances WHERE source_event_type='visit_stamp_expiry'").get()).toEqual({n:2});
});
it('発行時の期限は固定したまま、最新の停止は前の発行カードの通知にも効く',async()=>{
 const c=await setup();await saveStampCard(f.db,tenant,{name:'停止',active:false,accountIds:['shop'],expectedVersion:c.version,settings:{...s,expiryBasis:'none',expiryMonths:null},rewardRule:'milestone'},c.id);
 const dispatch=vi.fn(async()=>new Response('{}',{status:200}));await processVisitStampReminders(f.db,{now,proxyBaseUrl:'https://proxy.test',proxyDispatch:dispatch});expect(dispatch).not.toHaveBeenCalled();
});
it('お知らせの有無は発行時の版に従い、文面のカード名は現行版の名前で送る',async()=>{
 const c=await setup();
 await saveStampCard(f.db,tenant,{name:'現行のカード名',active:true,accountIds:['shop'],expectedVersion:c.version,settings:{...s,expiryBasis:'last_visit',expiryMonths:6,expiryReminder:'none'},rewardRule:'milestone'},c.id);
 const texts:string[]=[];
 const dispatch=vi.fn(async(request:Request)=>{
  const body=await request.json() as {messages:Array<{text:string}>};
  texts.push(...body.messages.map(m=>m.text));
  return new Response('{}',{status:200});
 });
 await processVisitStampReminders(f.db,{now,proxyBaseUrl:'https://proxy.test',proxyDispatch:dispatch});
 expect(texts).toHaveLength(2);
 for(const text of texts){
  expect(text).toContain('「現行のカード名」の有効期限は');
  expect(text).not.toContain('期限付きカード');
 }
});
