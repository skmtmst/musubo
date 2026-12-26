import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {VisitStampSettings} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {saveStampCard,stampWallet,reconcileStampVisit} from './visit-stamps.js';
import {issueStampQr,redeemStampQr} from './visit-stamp-qr.js';
const tenant='00000000-0000-4000-8000-000000000001';
const settings:VisitStampSettings={mode:'visit',amountUnit:1000,maxPerVisit:10000,firstVisitBonus:0,expiryBasis:'none',expiryMonths:null,timezone:'Asia/Tokyo',slotCount:20,multipliers:[],rankMultipliers:[],rewards:[{id:'five',name:'5個の特典',stamps:5},{id:'goal',name:'ゴール',stamps:20}]};
let f:SqliteD1,card:string;
beforeEach(async()=>{
 vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('実通信は行わない');}));f=createTestD1({foreignKeys:true,now:()=>new Date()});
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,liff_id) VALUES('shop','試験店','fixture','fixture','fixture',?,'fixture-liff')").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop'),('other','U-other','shop');");
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('staff','店員','admin','fixture',?)").run(tenant);
 card=(await saveStampCard(f.db,tenant,{name:'紙のカード',active:true,accountIds:['shop'],expectedVersion:0,settings,rewardRule:'milestone'})).id;
});
afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.useRealTimers();});
const token=(id:string)=>(f.raw.prepare('SELECT token FROM visit_stamp_qr_codes WHERE id=?').get(id) as {token:string}).token;
it('店員QRは19個から3個を配分し、一度だけ消費・同じ依頼と別依頼の再読取でも増えない',async()=>{
 const {grantStamps}=await import('./visit-stamps.js');await grantStamps(f.db,{cardId:card,friendId:'friend',accountId:'shop',count:19,kind:'manual',reason:'来店',actorId:'staff',requestId:'nineteen'});
 const qr=await issueStampQr(f.db,card,'shop','staff','staff',{requestId:'issue',sessionId:'session',count:3});
 const result=await redeemStampQr(f.db,'shop','friend',token(qr.id),'read');expect(result.status).toBe('success');
 const w=await stampWallet(f.db,card,'friend','shop');expect(w.progress).toBe(2);expect(w.ordinal).toBe(2);
 await redeemStampQr(f.db,'shop','friend',token(qr.id),'read');await redeemStampQr(f.db,'shop','friend',token(qr.id),'another-read');expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(2);
 expect(await redeemStampQr(f.db,'shop','other',token(qr.id),'other-read')).toEqual({status:'invalid',reason:'used'});
});
it('固定QRは保存で版が変わっても同じ紙を使い、新しい本人の現在カードへ押す',async()=>{
 const legacy=await saveStampCard(f.db,tenant,{name:'旧カード',active:true,accountIds:['shop'],expectedVersion:0,settings});
 const qr=await issueStampQr(f.db,legacy.id,'shop','staff','storefront',{requestId:'print'});
 await saveStampCard(f.db,tenant,{name:'新カード',active:true,accountIds:['shop'],expectedVersion:legacy.version,rewardRule:'milestone',settings:{...settings,firstVisitBonus:2}},legacy.id);
 const result=await redeemStampQr(f.db,'shop','friend',token(qr.id),'read');expect(result.status).toBe('success');
 expect((await stampWallet(f.db,legacy.id,'friend','shop')).progress).toBe(3);
});
it('QRと自動押印は同じ来店を一度だけ扱う',async()=>{
 f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','FIXTURE','shop');
 INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES('visit','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');
 INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('mark','visit','store','visited',datetime('now'));`);
 const qr=await issueStampQr(f.db,card,'shop','staff','staff',{requestId:'issue',sessionId:'session',count:1});
 await redeemStampQr(f.db,'shop','friend',token(qr.id),'read','visit');await reconcileStampVisit(f.db,'restaurant','visit');
 expect((await stampWallet(f.db,card,'friend','shop')).progress).toBe(1);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE visit_key='restaurant:visit' AND kind='visit'").get()).toEqual({n:1});
});

it('案Aの店員QRも2人の同時読取で1人にだけ押す',async()=>{
 const qr=await issueStampQr(f.db,card,'shop','staff','staff',{requestId:'parallel',sessionId:'session',count:2});
 await Promise.allSettled([redeemStampQr(f.db,'shop','friend',token(qr.id),'one'),redeemStampQr(f.db,'shop','other',token(qr.id),'two')]);
 expect(f.raw.prepare("SELECT COUNT(*) n,SUM(delta) quantity FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:1,quantity:2});
 expect(f.raw.prepare('SELECT SUM(progress) n FROM visit_stamp_issued_cards').get()).toEqual({n:2});expect(f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
it('案Aの店員QRは30秒ちょうどで期限切れになり押さない',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 const qr=await issueStampQr(f.db,card,'shop','staff','staff',{requestId:'expire',sessionId:'session',count:2});vi.setSystemTime(new Date('2027-01-01T00:00:30Z'));
 expect(await redeemStampQr(f.db,'shop','friend',token(qr.id),'read')).toEqual({status:'invalid',reason:'expired'});
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:0});
});
it('案AのQRは別店舗の本人・店を取り違えず、どちらにも押さない',async()=>{
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('another','別店','another','fixture','fixture',?)").run(tenant);f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('outsider','U-outside','another')");
 const qr=await issueStampQr(f.db,card,'shop','staff','staff',{requestId:'scope',sessionId:'session',count:2});
 expect((await redeemStampQr(f.db,'another','outsider',token(qr.id),'wrong-shop')).status).toBe('invalid');
 expect((await redeemStampQr(f.db,'shop','outsider',token(qr.id),'wrong-friend')).status).toBe('friend_required');
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:0});
});
it('案Aでも書込直前に30秒を越えたら、QRの消費と押印を一緒に取り消す',async()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
 const qr=await issueStampQr(f.db,card,'shop','staff','staff',{requestId:'in-flight',sessionId:'session',count:2});
 const prepare=f.db.prepare.bind(f.db),batch=f.db.batch.bind(f.db);let awarding=false,advanced=false;
 f.db.prepare=(sql:string)=>{const q=prepare(sql),bind=q.bind.bind(q);q.bind=(...args:unknown[])=>{if(sql.includes('INSERT INTO visit_stamp_award_operations')&&String(args[4]).startsWith('qr:'))awarding=true;return bind(...args);};return q;};
 f.db.batch=async<T>(statements:D1PreparedStatement[])=>{if(awarding&&!advanced){advanced=true;vi.setSystemTime(new Date('2027-01-01T00:00:30Z'));}return batch<T>(statements);};
 await expect(redeemStampQr(f.db,'shop','friend',token(qr.id),'read')).rejects.toMatchObject({status:409});expect(advanced).toBe(true);
 expect(f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='visit'").get()).toEqual({n:0});expect(f.raw.prepare('SELECT status FROM visit_stamp_qr_codes WHERE id=?').get(qr.id)).toEqual({status:'active'});
});
