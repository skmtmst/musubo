import * as database from '@line-crm/db';

import { logger } from '@line-crm/shared/server';
import { type RestaurantCustomerBooking, defaultRestaurantReservationForm, resolveRestaurantReservationAllergyNotice } from '@line-crm/shared';
import { saveRestaurantReservationForm } from '../services/restaurant-reservation-form.js';
import * as reservationForms from '../services/restaurant-reservation-form.js';

import { Hono } from 'hono';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
const mocks = vi.hoisted(() => ({
  send: vi.fn(async (_env: unknown, _input: unknown) => true),
  followupSend: vi.fn(async () => ({})),
  readOptions: null as null | typeof import('../services/allergy-options.js').accountAllergyOptions,
}));
vi.mock('../features/booking/booking-automatic-line.js', () => ({
  sendAutomaticBookingLine: mocks.send,
}));
vi.mock('../services/waitlist-tick.js', () => ({
  processBookingWaitlists: vi.fn(),
}));
vi.mock('../services/allergy-options.js', async (o) => {
  const actual = await o<typeof import('../services/allergy-options.js')>();
  mocks.readOptions = actual.accountAllergyOptions;
  return { ...actual, accountAllergyOptions: vi.fn(actual.accountAllergyOptions) };
});
vi.mock('@line-crm/db', async (o) => ({
  ...(await o<Record<string, unknown>>()),
  isAccountFeatureEnabled: vi.fn(async () => true),
}));
import * as allergyOptions from '../services/allergy-options.js';
import { refreshedDiningSnapshot } from '../services/restaurant-dining-snapshot.js';
import { restaurantCustomerBooking } from './restaurant-customer-booking.js';import { resetVerifiedTokensForTest } from './restaurant-customer-identity.js';

let db: SqliteD1;
async function read(r: Response) {
  return (await r.json()) as {
    data: import('@line-crm/shared').RestaurantCustomerBooking;
  };
}
const start = '2027-10-01T03:00:00.000Z';
function app() {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => {
    c.env = { DB: db.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings'];
    await next();
  });
  a.route('/', restaurantCustomerBooking);
  return a;
}
const request = (path: string, body?: unknown, token = 'one') =>
  app().request(path + (path.includes('?') ? '&' : '?') + 'liffId=liff1', {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const hold = (requestId = 'request_123', token = 'one') =>
  request(
    '/api/liff/restaurant/holds',
    { storeId: 'store', startsAt: start, guestCount: 2, requestId },
    token,
  );

beforeEach(() => {
  vi.clearAllMocks();resetVerifiedTokensForTest();
  if (mocks.readOptions) vi.mocked(allergyOptions.accountAllergyOptions).mockImplementation(mocks.readOptions);
  db = createTestD1();
  db.raw.exec(`
 INSERT INTO tenants(id,name) VALUES('t1','1'),('t2','2');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id,tenant_id) VALUES('a1','1','1','','','login1','liff1','t1'),('a2','2','2','','','login2','liff2','t2');
 INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('f1','Uone','a1','本人'),('f2','Utwo','a1','二人目');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a1','店');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','s','a1');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('other','org','他店','o','a2');
 INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table1','store','1','卓1','table',4),('table2','store','2','卓2','table',4);
 INSERT INTO rt_media(id,code,name,sender_addresses,parser_key) VALUES('media','hotpepper','媒体','[]','hp');
 INSERT INTO rt_store_media_links(store_id,media_id,close_on_booking) VALUES('store','media',1);
 INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before,cancel_deadline_minutes_before) VALUES('bs','a1',365,0,0);
 `);
  db.raw
    .prepare(
      "INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'staff')",
    )
    .run(
      JSON.stringify(
        Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          periods: [{ opensAt: '12:00', closesAt: '16:00' }],
        })),
      ),
    );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const b = new URLSearchParams(String(init?.body));
      return new Response(
        JSON.stringify({
          sub: 'U' + b.get('id_token'),
          aud: b.get('client_id'),
          exp: Date.now() / 1000 + 3600,
        }),
        { status: 200 },
      );
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.raw.close();
  vi.unstubAllGlobals();
});

describe('フォームからの予約のアレルギー',()=>{
 function savedAnswer(withContact=false,extra:{blocks?:unknown[];answers?:Record<string,unknown>}={}){
  const layout={version:1,header:[],sections:[{id:'section',blocks:[{id:'seat-block',kind:'input',type:'booking',name:'seat',label:'予約',booking:{kind:'seats',storeId:'store',menuId:''}}]}],options:{}};
  if(withContact) (layout.sections[0].blocks as unknown[]).push(
    {id:'name-block',kind:'input',type:'text',name:'answer_name',label:'お名前',fixedField:'name'},
    {id:'phone-block',kind:'input',type:'text',name:'answer_phone',label:'電話番号',limit:{format:'tel'}},
  );
  (layout.sections[0].blocks as unknown[]).push(...(extra.blocks??[]));
  db.raw.prepare("INSERT INTO forms(id,name,fields,layout,is_active) VALUES('form','フォーム','[]',?,1)").run(JSON.stringify(layout));
  const version=db.raw.prepare("SELECT current_published_version_id v FROM forms WHERE id='form'").get() as {v:string};
  db.raw.prepare("INSERT INTO form_submissions(id,form_id,friend_id,data,form_version_id) VALUES('answer','form','f1',?,?)").run(JSON.stringify({seat:{kind:'seats',storeId:'store',guestCount:2,startsAt:start},...(withContact?{answer_name:'回答の本人',answer_phone:'090-0000-0001'}:{}),...extra.answers}),version.v);
  db.raw.exec(`INSERT INTO form_submit_claims(tenant_id,line_account_id,form_id,friend_id,idempotency_key,request_hash,status,submission_id,owner,created_at,updated_at,expires_at) VALUES('t1','a1','form','f1','submission-key','hash','completed','answer','owner',datetime('now'),datetime('now'),datetime('now','+1 day'))`);
 }
 const allergyBlock={id:'allergy-block',kind:'input',type:'checkbox',name:'answer_allergy',label:'アレルギー',fixedField:'allergy',choices:[{id:'a1',label:'卵'},{id:'a2',label:'えび'},{id:'ao',label:'そのほか（自由に書く）',isOther:true}]};
 const requireAllergy=async()=>{const definition=defaultRestaurantReservationForm();definition.fields=definition.fields.map(field=>field.id==='allergy'?{...field,label:'食べられない物',required:true}:field);await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});};
 it('フォームのアレルギーの答えを予約へ渡し、候補に無い物は「そのほか」で残す（店が必須でも確定できる）',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵','キウイ']}});
  await requireAllergy();
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status,await response.clone().text()).toBe(200);
  const booking=(await read(response)).data;
  expect(booking.allergies).toEqual([{kind:'option',value:'卵'},{kind:'other',value:'キウイ'}]);
  expect(db.raw.prepare('SELECT allergy_note,status FROM rt_reservations WHERE id=?').get(booking.id)).toEqual({allergy_note:'卵、その他：キウイ',status:'confirmed'});
 });
 it('フォームの欄にアレルギーの答えがある時は、終わりの画面の未回答の印を付けても、確定済みの保存内容と比べる',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵']}});
  await requireAllergy();
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  expect((await request('/api/liff/restaurant/form-booking',{...body,allergyUnanswered:true})).status).toBe(200);
  db.raw.prepare("UPDATE rt_reservations SET allergy_note='えび',allergies_json=?").run(JSON.stringify([{kind:'option',value:'えび'}]));
  const before=db.raw.prepare('SELECT * FROM rt_reservations').all();
  const again=await request('/api/liff/restaurant/form-booking',{...body,allergyUnanswered:true});
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:[{kind:'option',value:'えび'}]});
  expect(db.raw.prepare('SELECT * FROM rt_reservations').all()).toEqual(before);
 });
 it('フォームにアレルギーの欄が無く店が必須の時は、席を押さえたまま選ぶための答えを返し、選んだ物を付けて確定できる',async()=>{
  await database.saveVersionedAccountSetting(db.db,{accountId:'a1',key:'friend.allergy_options_v1',data:['卵','そば'],expectedVersion:0});
  savedAnswer(true);
  await requireAllergy();
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const need=await request('/api/liff/restaurant/form-booking',body);
  expect(need.status).toBe(400);
  expect(await need.json()).toMatchObject({code:'allergy_required',message:'食べられない物を選んでください',allergyLabel:'食べられない物',allergyOptions:['卵','そば']});
  expect(db.raw.prepare("SELECT status FROM rt_reservations").all()).toEqual([{status:'pending'}]);
  const done=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'そば'}]});
  expect(done.status,await done.clone().text()).toBe(200);
  expect((await read(done)).data.allergies).toEqual([{kind:'option',value:'そば'}]);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
 });
 it('フォームのアレルギーが未回答で店が必須の時も、選ぶための答えを返す。必須でなければ未回答のまま確定する',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:[]}});
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const plain=await request('/api/liff/restaurant/form-booking',body);
  expect(plain.status).toBe(200);
  // 未回答はお客さまの席予約と同じく空の答え（「なし」にしない）。
  const plainBooking=(await read(plain)).data;
  expect(plainBooking.allergies ?? []).toEqual([]);
  expect(db.raw.prepare('SELECT allergy_note FROM rt_reservations WHERE id=?').get(plainBooking.id)).toEqual({allergy_note:null});
 });
 it('フォームの答えと終わりの画面で選んだ物の両方があれば、合わせて残す',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵']}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key',allergies:[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]});
  expect(response.status).toBe(200);
  expect((await read(response)).data.allergies).toEqual([{kind:'option',value:'卵'},{kind:'option',value:'えび'}]);
 });
 it('終わりの画面で選んだ物がフォームの答えと同じ食材なら、表記・種別が違っても1つにする',async()=>{
  savedAnswer(true,{blocks:[allergyBlock],answers:{answer_allergy:['卵']}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key',allergies:[{kind:'other',value:'玉子'}]});
  expect(response.status,await response.clone().text()).toBe(200);
  expect((await read(response)).data.allergies).toEqual([{kind:'option',value:'卵'}]);
 });
 describe('フォームからの予約の送り直し（同じ送信キー）',()=>{
  const body={formId:'form',blockId:'seat-block',submissionKey:'submission-key'};
  const ebi=[{kind:'option',value:'えび'}];
  const VARIANTS=[
   ['同じ答え',ebi],
   ['えび→卵',[{kind:'option',value:'卵'}]],
   ['追加',[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]],
   ['なし混在',[{kind:'option',value:'なし'},{kind:'option',value:'えび'}]],
   ['不正な種別',[{kind:'bad',value:'えび'}]],
  ] as const;
  const setup=async()=>{
   await database.saveVersionedAccountSetting(db.db,{accountId:'a1',key:'friend.allergy_options_v1',data:['卵','そば','えび'],expectedVersion:0});
   savedAnswer(true);
   await requireAllergy();
  };
  const reservation=()=>db.raw.prepare('SELECT status,allergy_note,allergies_json,customer_version FROM rt_reservations').all();
  const answer=()=>db.raw.prepare('SELECT data FROM form_submissions').all();
  // 確定済み：同じ答えだけ受付済みとして通す。違う答えは409で保存済みを返し、混在・不正な種別は400。どれも書き換えない。
  const confirmedExpect:Record<string,[number,Record<string,unknown>]>={
   '同じ答え':[200,{success:true}],
   'えび→卵':[409,{error:'request_conflict',savedAllergies:ebi,savedAllergyNote:'えび',booking:{status:'confirmed'}}],
   '追加':[409,{error:'request_conflict',savedAllergies:ebi,savedAllergyNote:'えび',booking:{status:'confirmed'}}],
   'なし混在':[400,{code:'allergy_none_with_others'}],
   '不正な種別':[400,{code:'invalid_customer_details'}],
  };
  it.each(VARIANTS)('確定済みへ「%s」を送り直す',async(name,allergies)=>{
   await setup();
   expect((await request('/api/liff/restaurant/form-booking',body)).status).toBe(400);
   const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(first.status,await first.clone().text()).toBe(200);
   const before=reservation(),saved=answer();
   expect(before).toMatchObject([{status:'confirmed',allergy_note:'えび'}]);
   const resent=await request('/api/liff/restaurant/form-booking',{...body,allergies});
   const [status,shape]=confirmedExpect[name]!;
   expect([name,resent.status]).toEqual([name,status]);
   expect(await resent.json()).toMatchObject(shape);
   expect(reservation()).toEqual(before);
   expect(answer()).toEqual(saved);
  });
  // 処理途中（席は押さえたが確定していない）：まだ何も保存していないので、正しい形なら今の答えで確定する。混在・不正な種別は400で押さえたまま。
  const pendingExpect:Record<string,[number,string|null]>={
   '同じ答え':[200,'えび'],'えび→卵':[200,'卵'],'追加':[200,'えび、卵'],'なし混在':[400,null],'不正な種別':[400,null],
  };
  it.each(VARIANTS)('処理途中へ「%s」を送る',async(name,allergies)=>{
   await setup();
   expect((await request('/api/liff/restaurant/form-booking',body)).status).toBe(400);
   const before=reservation(),saved=answer();
   expect(before).toMatchObject([{status:'pending',allergy_note:null}]);
   const resent=await request('/api/liff/restaurant/form-booking',{...body,allergies});
   const [status,note]=pendingExpect[name]!;
   expect([name,resent.status,await resent.clone().text()].slice(0,2)).toEqual([name,status]);
   if(status===200)expect(reservation()).toMatchObject([{status:'confirmed',allergy_note:note}]);
   else expect(reservation()).toEqual(before);
   expect(answer()).toEqual(saved);
   expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
  });
  it('途中で取り消された予約とぶつかった時は、受付済みの予約を付けずに返す（画面が予約済みと見せない）',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   // 押さえの期限が切れた予約を、仮押さえを取り直す前に取り消す
   db.raw.exec("UPDATE rt_reservations SET hold_expires_at=datetime('now','-1 minute')");
   const original=reservationForms.readRestaurantCustomerReservationForm;
   // 同じ本人・同じ日時・同じ人数の別の受付済み（依頼が違う）があっても、今回の依頼の予約ではないので付けない
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{db.raw.exec("UPDATE rt_reservations SET status='cancelled'");db.raw.exec("INSERT INTO rt_reservations(id,store_id,source,external_id,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,customer_request_id) SELECT 'other_b',store_id,source,'other_b',customer_name,line_uid,guest_count,starts_at,ends_at,NULL,'confirmed','other_request' FROM rt_reservations WHERE id<>'other_b' LIMIT 1");return original(...args);});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'cancelled'});
   expect(json).not.toHaveProperty('booking');
   expect(db.raw.prepare("SELECT status FROM rt_reservations WHERE id<>'other_b'").all()).toEqual([{status:'cancelled'}]);
   expect(db.raw.prepare("SELECT status FROM rt_reservations WHERE id='other_b'").get()).toEqual({status:'confirmed'});
  });
  it('受付済みと見た後に取り消された予約とぶつかった時は、読み直して受付済みの予約を付けない',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   const original=reservationForms.readRestaurantCustomerReservationForm;
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{db.raw.exec("UPDATE rt_reservations SET status='cancelled'");db.raw.exec("INSERT INTO rt_reservations(id,store_id,source,external_id,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,customer_request_id) SELECT 'other_b',store_id,source,'other_b',customer_name,line_uid,guest_count,starts_at,ends_at,NULL,'confirmed','other_request' FROM rt_reservations WHERE id<>'other_b' LIMIT 1");return original(...args);});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'cancelled'});
   expect(json).not.toHaveProperty('booking');
  });
  it('今回の予約が押さえのまま（受付済みでも取り消しでもない）でぶつかった時は、not_confirmed を付けて予約は付けない',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   db.raw.exec("UPDATE rt_reservations SET hold_expires_at=NULL");
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'not_confirmed'});
   expect(json).not.toHaveProperty('booking');
   expect(reservation()).toMatchObject([{status:'pending'}]);
  });
  it('ぶつかった後に今回の予約を読み直せなかった時は、受付済みとも取り消しとも言わず「確かめられない」を付ける',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   const original=reservationForms.readRestaurantCustomerReservationForm;
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{
    db.raw.prepare("UPDATE rt_reservations SET status='confirmed',hold_expires_at=NULL,allergy_note='えび',allergies_json=?").run(JSON.stringify(ebi));
    const prepare=db.db.prepare.bind(db.db);
    vi.spyOn(db.db,'prepare').mockImplementation((sql:string)=>{if(sql.startsWith('SELECT *,NULL seat_type FROM rt_reservations WHERE store_id=? AND line_uid=? AND customer_request_id=?'))throw new Error('read failed');return prepare(sql);});
    return original(...args);
   });
   vi.spyOn(console,'error').mockImplementation(()=>{});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
   expect(response.status).toBe(409);
   const json=await response.json() as Record<string,unknown>;
   expect(json).toMatchObject({error:'request_conflict',bookingCheck:'unavailable'});
   expect(json).not.toHaveProperty('booking');
  });
  it('受付済みの予約が取り消された後に同じ回答を送り直すと、取り消し済みの予約をそのまま返す（承認待ちにしない）',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   db.raw.exec("UPDATE rt_reservations SET status='cancelled'");
   const again=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
   expect(again.status).toBe(200);
   expect((await again.json() as {data:{status:string}}).data.status).toBe('cancelled');
   expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
  });
  it('確定の口へ渡す前に受付済みになった予約とぶつかった時は、受付済みの予約と保存済みの内容を付けて返す',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   const original=reservationForms.readRestaurantCustomerReservationForm;
   vi.spyOn(reservationForms,'readRestaurantCustomerReservationForm').mockImplementation(async(...args)=>{db.raw.prepare("UPDATE rt_reservations SET status='confirmed',hold_expires_at=NULL,allergy_note='えび',allergies_json=?").run(JSON.stringify(ebi));return original(...args);});
   const response=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
   expect(response.status).toBe(409);
   expect(await response.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:ebi,booking:{status:'confirmed'}});
  });
  it('確定済みでも、一度も答えていない印（allergyUnanswered）を付けた再試行だけは比べずに受付済みとして通す',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   const before=reservation();
   const again=await request('/api/liff/restaurant/form-booking',{...body,allergyUnanswered:true});
   expect(again.status).toBe(200);
   expect(reservation()).toEqual(before);
  });
  it('確定済みに、印も品目も無い送信は「答えなし」として比べ、保存済みと違えば変更は届いていないと返す',async()=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   expect((await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi})).status).toBe(200);
   const before=reservation(),saved=answer();
   const again=await request('/api/liff/restaurant/form-booking',body);
   expect(again.status).toBe(409);
   expect(await again.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:ebi,savedAllergyNote:'えび',booking:{status:'confirmed'}});
   expect(reservation()).toEqual(before);
   expect(answer()).toEqual(saved);
  });
  it.each([
   ['印と品目の両方',{allergyUnanswered:true,allergies:ebi}],
   ['印の値が true でない',{allergyUnanswered:'yes'}],
   ['印が false',{allergyUnanswered:false}],
  ])('終わりの画面のアレルギーの送り方が矛盾する（%s）時は、何も書かずに断る',async(_label,extra)=>{
   await setup();
   await request('/api/liff/restaurant/form-booking',body);
   const before=reservation();
   const response=await request('/api/liff/restaurant/form-booking',{...body,...extra});
   expect(response.status).toBe(400);
   expect(await response.json()).toMatchObject({code:'invalid_form_booking'});
   expect(reservation()).toEqual(before);
  });
  describe('同じ鍵の同時の仮押さえ（後から来た方が席の重なりで断られた）',()=>{
   // 先に来た送信が同じ鍵の予約を作った直後に、後から来た送信の仮押さえが断られた形を作る。
   const raceHold=(after:()=>void=()=>{})=>{
    const real=restaurantCustomerBooking.request.bind(restaurantCustomerBooking);
    vi.spyOn(restaurantCustomerBooking,'request').mockImplementation((async(input:RequestInfo|URL,init?:RequestInit,env?:unknown)=>{
     const response=await real(input as never,init as never,env as never);
     if(new URL(String(input)).pathname!=='/api/liff/restaurant/holds')return response;
     after();
     return new Response(JSON.stringify({success:false,error:'slot_conflict'}),{status:409,headers:{'Content-Type':'application/json'}});
    }) as never);
   };
   it('自分の予約が押さえ中なら、満席と言わず処理中の印を付ける。同じ組で送り直すと受付済みになる',async()=>{
    await setup();
    raceHold();
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({error:'slot_conflict',bookingCheck:'processing'});
    vi.restoreAllMocks();
    const again=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(again.status).toBe(200);
    expect(reservation()).toMatchObject([{status:'confirmed',allergy_note:'えび'}]);
    expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:1});
   });
   it('自分の予約がもう受付済みでも、処理中の印（送り直すと保存済みと比べる）',async()=>{
    await setup();
    raceHold(()=>{db.raw.prepare("UPDATE rt_reservations SET status='confirmed',hold_expires_at=NULL,allergy_note='えび',allergies_json=?").run(JSON.stringify(ebi));});
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
    expect(await first.json()).toMatchObject({error:'slot_conflict',bookingCheck:'processing'});
    vi.restoreAllMocks();
    const again=await request('/api/liff/restaurant/form-booking',{...body,allergies:[{kind:'option',value:'卵'}]});
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({error:'request_conflict',bookingCheck:'confirmed',savedAllergies:ebi});
   });
   it('自分の予約が取り消し済みなら、取り消しの印',async()=>{
    await setup();
    raceHold(()=>{db.raw.exec("UPDATE rt_reservations SET status='cancelled'");});
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(await first.json()).toMatchObject({error:'slot_conflict',bookingCheck:'cancelled'});
   });
   it('自分の予約が押さえの期限切れなら、本当に埋まった時と同じく印を付けない',async()=>{
    await setup();
    raceHold(()=>{db.raw.exec("UPDATE rt_reservations SET hold_expires_at=datetime('now','-1 minute')");});
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    const json=await first.json() as Record<string,unknown>;
    expect(json).toMatchObject({error:'slot_conflict'});
    expect(json).not.toHaveProperty('bookingCheck');
   });
   it('同じ鍵の予約が無い（本当に埋まった）時は、印を付けずに満席のまま返す',async()=>{
    await setup();
    vi.spyOn(restaurantCustomerBooking,'request').mockImplementation((async()=>new Response(JSON.stringify({success:false,error:'slot_conflict'}),{status:409,headers:{'Content-Type':'application/json'}})) as never);
    const first=await request('/api/liff/restaurant/form-booking',{...body,allergies:ebi});
    expect(first.status).toBe(409);
    const json=await first.json() as Record<string,unknown>;
    expect(json).toMatchObject({error:'slot_conflict'});
    expect(json).not.toHaveProperty('bookingCheck');
   });
  });
 });
 it('100文字を超えるフォームの答えは切らずに断る',async()=>{
  savedAnswer(true,{blocks:[{...allergyBlock,type:'text',choices:undefined}],answers:{answer_allergy:'あ'.repeat(101)}});
  const response=await request('/api/liff/restaurant/form-booking',{formId:'form',blockId:'seat-block',submissionKey:'submission-key'});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'invalid_reservation_answers',message:'アレルギーは1つ100文字以内で書いてください'});
  expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
 });
});

describe('お客さまのアレルギーの選択式（席の予約）',()=>{
 const requiredAllergy=async()=>{
  const definition=defaultRestaurantReservationForm();
  definition.fields=definition.fields.map(field=>field.id==='allergy'?{...field,required:true}:field);
  await saveRestaurantReservationForm(db.db,{storeId:'store',accountId:'a1',staffId:'owner',expectedVersion:0,definition});
 };
 it('店の情報に、その店のLINEアカウントのアレルギー候補を足す（初期・確認専用・初期なしの3つ）',async()=>{
  await database.saveVersionedAccountSetting(db.db,{accountId:'a1',key:'friend.allergy_options_v1',data:['キウイ','卵'],expectedVersion:0});
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','allergy-link')");
  for(const query of ['','?initial=1&guestCount=2','?initial=1&mine=1&mineOnly=1']){
   const link=await request(`/api/liff/restaurant/link/allergy-link${query}`);
   expect(link.status).toBe(200);
   expect(((await link.json()) as {data:{allergyOptions?:string[]}}).data.allergyOptions).toEqual(['キウイ','卵']);
  }
 });
 it('候補を読めなかった時も店の情報は返し、候補は付けない（画面は既定の候補で選べる）',async()=>{
  db.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','allergy-down')");
  const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
  vi.mocked(allergyOptions.accountAllergyOptions).mockRejectedValueOnce(new Error('D1 down'));
  const link=await request('/api/liff/restaurant/link/allergy-down');
  expect(link.status).toBe(200);
  const {data}=(await link.json()) as {data:{id:string;allergyOptions?:string[]}};
  expect(data.id).toBe('store');expect(data).not.toHaveProperty('allergyOptions');
  expect(warn).toHaveBeenCalledWith('restaurant_booking.allergy_options_unavailable');
 });
 it('必須で未回答は、選択式でも何も送らない時も「選んでください」で断り、保存しない',async()=>{
  await requiredAllergy();
  const {data:h}=await read(await hold('allergy_required_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  for(const body of [{},{allergies:[]}]){
   const response=await request(url,{expectedVersion:h.version,expectedFormVersion:1,...body});
   expect(response.status).toBe(400);
   expect(await response.json()).toMatchObject({code:'invalid_reservation_answers',message:'アレルギーを選んでください'});
  }
  expect(db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending',allergies_json:null});
  const ok=await request(url,{expectedVersion:h.version,expectedFormVersion:1,allergies:[{kind:'option',value:'なし'}]});
  expect(ok.status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'なし',allergies_json:JSON.stringify([{kind:'option',value:'なし'}])});
 });
 it('古い画面が文字で送る allergyNote も今までどおり受け、空なら「入れてください」',async()=>{
  await requiredAllergy();
  const {data:h}=await read(await hold('allergy_legacy_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  const empty=await request(url,{expectedVersion:h.version,expectedFormVersion:1,allergyNote:''});
  expect(await empty.json()).toMatchObject({code:'invalid_reservation_answers',message:'アレルギーを入れてください'});
  expect((await request(url,{expectedVersion:h.version,expectedFormVersion:1,allergyNote:'甲殻類全般'})).status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'甲殻類全般',allergies_json:null});
 });
 it('選んだ形と文字を両方送ると断る（どちらを信じるか決めない）',async()=>{
  const {data:h}=await read(await hold('allergy_both_1'));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}],allergyNote:'卵'});
  expect(response.status).toBe(400);
  expect(db.raw.prepare('SELECT status FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending'});
 });
 it('確定済みの答えと違う送り直し（少ない・多い・全部なし）は上書きせず、受付済みと保存済みの内容を返す。種別だけの違いは同じと見る',async()=>{
  const {data:h}=await read(await hold('allergy_resend_confirmed'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]})).status).toBe(200);
  for(const allergies of [[{kind:'option',value:'卵'}],[{kind:'option',value:'えび'},{kind:'option',value:'卵'},{kind:'option',value:'乳'}],[]]){
   const response=await request(url,{expectedVersion:h.version,allergies});
   expect(response.status).toBe(409);
   expect(await response.json()).toMatchObject({error:'request_conflict',savedAllergies:[{kind:'option',value:'えび'},{kind:'option',value:'卵'}]});
  }
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value:'卵'},{kind:'other',value:'海老'}]})).status).toBe(200);
  expect(db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergies_json:JSON.stringify([{kind:'option',value:'えび'},{kind:'option',value:'卵'}])});
 });
 it('文字だけの古い記録（えび、卵）で確定済みの予約も、送り直しの答えと区切って比べる',async()=>{
  const {data:h}=await read(await hold('allergy_resend_legacy'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version})).status).toBe(200);
  db.raw.prepare("UPDATE rt_reservations SET allergies_json=NULL, allergy_note='えび、卵' WHERE id=?").run(h.id);
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'},{kind:'option',value:'えび'}]})).status).toBe(200);
  const response=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}]});
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({error:'request_conflict',savedAllergies:null,savedAllergyNote:'えび、卵'});
  expect(db.raw.prepare('SELECT allergies_json,allergy_note FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergies_json:null,allergy_note:'えび、卵'});
 });
 it('独立確認：旧画面の「なし」を店の具体的な品目と同じ回答に保存しない',async()=>{
  const {data:h}=await read(await hold('indep_legacy_none'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:customer_version,allergyNote:'無し'});
  const saved=db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id);
  expect([response.status,saved]).toEqual([400,{status:'pending',allergies_json:JSON.stringify([{kind:'option',value:'えび'}])}]);
 });
 it('独立確認：すでに記録された品目を「そのほか」の別表記で送っても二重に保存しない',async()=>{
  const {data:h}=await read(await hold('indep_merge_duplicate'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:customer_version,allergies:[{kind:'other',value:'海老'}]});
  expect(response.status).toBe(200);
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergy_note:'えび',allergies_json:JSON.stringify([{kind:'option',value:'えび'}])});
 });
 it('独立確認：確定済みの未回答と壊れた選択式データを同じ扱いにしない',async()=>{
  const {data:h}=await read(await hold('indep_bad_confirmed'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,allergies:[]})).status).toBe(200);
  const response=await request(url,{expectedVersion:h.version,allergies:'卵'});
  expect(response.status).toBe(400);
 });
 // 入口（お客さまの仮押さえ・確定・前の画面の文字）× 入力の種類 の表。管理画面の4入口と同じ表（restaurant-test-hold-day.test.ts）を使う。
 const ALLERGY_INPUT_TABLE:Array<[string,unknown,{saved:unknown}|{code:string}]>=[
  ['候補',[{kind:'option',value:'卵'}],{saved:[{kind:'option',value:'卵'}]}],
  ['そのほか',[{kind:'other',value:'キウイ'}],{saved:[{kind:'other',value:'キウイ'}]}],
  ['「なし」だけ',[{kind:'option',value:'なし'}],{saved:[{kind:'option',value:'なし'}]}],
  ['「なし」の言い方（特になし）',[{kind:'other',value:'特になし'}],{saved:[{kind:'option',value:'なし'}]}],
  ['「なし」と品目',[{kind:'option',value:'なし'},{kind:'option',value:'えび'}],{code:'allergy_none_with_others'}],
  ['品目と「無し」と書いた物',[{kind:'option',value:'えび'},{kind:'other',value:'無し'}],{code:'allergy_none_with_others'}],
  ['文の中の「なし」（卵なし）',[{kind:'other',value:'卵なし'}],{saved:[{kind:'other',value:'卵なし'}]}],
  ['同じ品目の別の書き方（えび・海老）',[{kind:'option',value:'えび'},{kind:'other',value:'海老'}],{saved:[{kind:'option',value:'えび'}]}],
  ['似ているだけの物（えび・えびせん）',[{kind:'option',value:'えび'},{kind:'other',value:'えびせん'}],{saved:[{kind:'option',value:'えび'},{kind:'other',value:'えびせん'}]}],
  ['形が違う（文字だけ）','卵',{code:'invalid_customer_details'}],
  ['読み取れない文字',[{kind:'other',value:'…'}],{code:'invalid_allergy_text'}],
 ];
 it.each(ALLERGY_INPUT_TABLE)('お客さまの仮押さえで：%s',async(_name,allergies,expected)=>{
  const response=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'allergy_table_hold',allergies});
  const body=await response.json() as {code?:string;data?:{id:string}};
  if('code' in expected){
   expect([response.status,body.code]).toEqual([400,expected.code]);
   expect(db.raw.prepare('SELECT COUNT(*) n FROM rt_reservations').get()).toEqual({n:0});
  }else{
   expect(response.status).toBeLessThan(300);
   expect(JSON.parse((db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(body.data!.id) as {allergies_json:string}).allergies_json)).toEqual(expected.saved);
  }
 });
 it.each(ALLERGY_INPUT_TABLE)('お客さまの確定で：%s',async(_name,allergies,expected)=>{
  const {data:h}=await read(await hold('allergy_table_confirm'));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,allergies});
  const body=await response.json() as {code?:string};
  const row=db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {status:string;allergies_json:string|null};
  if('code' in expected){
   expect([response.status,body.code,row]).toEqual([400,expected.code,{status:'pending',allergies_json:null}]);
  }else{
   expect([response.status,row.status,JSON.parse(row.allergies_json!)]).toEqual([200,'confirmed',expected.saved]);
  }
 });
 const NOTE_TABLE:Array<[string,string,{saved:unknown}|{code:string}]>=[
  ['「無し」','無し',{code:'allergy_none_with_others'}],
  ['「特になし。」','特になし。',{code:'allergy_none_with_others'}],
  ['文の中の「なし」（卵なし）','卵なし',{saved:[{kind:'option',value:'えび'},{kind:'other',value:'卵なし'}]}],
  ['同じ品目の別の書き方（海老）','海老',{saved:[{kind:'option',value:'えび'}]}],
  ['似ているだけの物（えびせん）','えびせん',{saved:[{kind:'option',value:'えび'},{kind:'other',value:'えびせん'}]}],
  ['読み取れない文字','…',{code:'invalid_allergy_text'}],
  ['前の画面の長い文字（150字・今までどおり200字まで）','甲'.repeat(150),{saved:[{kind:'option',value:'えび'},{kind:'other',value:'甲'.repeat(150)}]}],
 ];
 it.each(NOTE_TABLE)('前の画面の文字を、お店の「えび」の記録に合わせる：%s',async(_name,allergyNote,expected)=>{
  const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
  const {data:h}=await read(await hold('allergy_table_note'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:customer_version,allergyNote});
  const body=await response.json() as {code?:string};
  const row=db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id) as {status:string;allergies_json:string};
  if('code' in expected){
   // お店の入力は消さずに断る。「なし」とぶつかった時は記録に残す（お客さまの情報は書かない）。
   expect([response.status,body.code,row.status,JSON.parse(row.allergies_json)]).toEqual([400,expected.code,'pending',[{kind:'option',value:'えび'}]]);
   if(expected.code==='allergy_none_with_others')expect(warn).toHaveBeenCalledWith('restaurant_reservation.allergy_none_conflicts_store_record');
  }else{
   expect([response.status,row.status,JSON.parse(row.allergies_json)]).toEqual([200,'confirmed',expected.saved]);
  }
  warn.mockRestore();
 });
 it('梨の「ナシ」は「なし」と別の答え：お店の「なし」に足すと、お店の記録も品目も残る',async()=>{
  const {data:a}=await read(await hold('allergy_pear_merge'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('なし',JSON.stringify([{kind:'option',value:'なし'}]),a.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(a.id) as {customer_version:number};
  const merged=await request(`/api/liff/restaurant/reservations/${a.id}/confirm`,{expectedVersion:customer_version,allergies:[{kind:'other',value:'ﾅｼ'}]});
  expect(merged.status,await merged.clone().text()).toBe(200);
  // お店の「なし」は消さず、品目も残す。見せ方は品目あり（注意が出る）
  expect(db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(a.id)).toEqual({allergy_note:'その他：ナシ',allergies_json:JSON.stringify([{kind:'option',value:'なし'},{kind:'other',value:'ナシ'}])});
 });
 it('梨の「ナシ」と「なし」が同じ送信にあれば順に関係なく断り、確定済みの「なし」へ「ナシ」を送り直すと違う答えとして扱う',async()=>{
  const {data:b}=await read(await hold('allergy_pear_mixed'));
  for(const allergies of [[{kind:'option',value:'なし'},{kind:'other',value:'ナシ'}],[{kind:'other',value:'ナシ'},{kind:'option',value:'なし'}]]){
   const response=await request(`/api/liff/restaurant/reservations/${b.id}/confirm`,{expectedVersion:b.version,allergies});
   expect([response.status,((await response.json()) as {code?:string}).code]).toEqual([400,'allergy_none_with_others']);
  }
  const url=`/api/liff/restaurant/reservations/${b.id}/confirm`;
  expect((await request(url,{expectedVersion:b.version,allergies:[{kind:'option',value:'なし'}]})).status).toBe(200);
  const resent=await request(url,{expectedVersion:b.version,allergies:[{kind:'other',value:'ナシ'}]});
  expect(resent.status).toBe(409);
  expect(await resent.json()).toMatchObject({error:'request_conflict',savedAllergies:[{kind:'option',value:'なし'}]});
 });
 it.each([['ナシ','other','ナシ','kata'],['ﾅｼ','other','ナシ','half'],['えび','option','えび','ebi']] as const)('お店の「なし」に「%s」を足して確定した後、応答が切れて同じ送信を送り直すと通る（違う答え・「なし」だけは409、混在は400）',async(item,kind,saved,id)=>{
  const {data:a}=await read(await hold(`allergy_retry_${id}`));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('なし',JSON.stringify([{kind:'option',value:'なし'}]),a.id);
  const {customer_version}=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(a.id) as {customer_version:number};
  const url=`/api/liff/restaurant/reservations/${a.id}/confirm`;
  const body={expectedVersion:customer_version,allergies:[{kind,value:item}]};
  const first=await request(url,body);
  expect(first.status,await first.clone().text()).toBe(200);
  const stored=()=>db.raw.prepare('SELECT status,allergy_note,allergies_json FROM rt_reservations WHERE id=?').get(a.id);
  const after=stored();
  expect(after).toEqual({status:'confirmed',allergy_note:kind==='other'?`その他：${saved}`:saved,allergies_json:JSON.stringify([{kind:'option',value:'なし'},{kind,value:saved}])});
  // 初回と同じ送信の送り直し（応答切れ）は受付済みとして通し、保存は変えない
  const again=await request(url,body);
  expect(again.status,await again.clone().text()).toBe(200);
  expect(stored()).toEqual(after);
  // 対照：違う品目・品目を足した・「なし」だけは今までどおり 409 で前の内容を返す
  for(const allergies of [[{kind:'other',value:'卵'}],[{kind,value:item},{kind:'other',value:'卵'}],[{kind:'option',value:'なし'}]]){
   const resent=await request(url,{expectedVersion:customer_version,allergies});
   expect([allergies,resent.status]).toEqual([allergies,409]);
   expect(await resent.json()).toMatchObject({error:'request_conflict',savedAllergies:[{kind:'option',value:'なし'},{kind,value:saved}]});
  }
  // 送った側の「なし」と品目の混在は、確定済みでも 400（保存済みと同じ並びでも通さない）
  const mixed=await request(url,{expectedVersion:customer_version,allergies:[{kind:'option',value:'なし'},{kind,value:item}]});
  expect([mixed.status,((await mixed.json()) as {code?:string}).code]).toEqual([400,'allergy_none_with_others']);
  expect(stored()).toEqual(after);
 });
 it('確定済みの予約でも、形の違う入力は比べる前に 400 で断り、保存しない',async()=>{
  const {data:h}=await read(await hold('allergy_shape_confirmed'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  expect((await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}]})).status).toBe(200);
  for(const allergies of ['卵',[{kind:'option'}],[{kind:'x',value:'卵'}],{}]){
   const response=await request(url,{expectedVersion:h.version,allergies});
   expect([response.status,((await response.json()) as {code?:string}).code]).toEqual([400,'invalid_customer_details']);
  }
  expect(db.raw.prepare('SELECT allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({allergies_json:JSON.stringify([{kind:'option',value:'卵'}])});
 });
 it('「なし」とほかを一緒に送ると、仮押さえ・確定とも理由の code を分けて断る',async()=>{
  const both=[{kind:'option',value:'なし'},{kind:'option',value:'えび'}];
  const held=await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'allergy_both_hold',allergies:both});
  expect(held.status).toBe(400);
  expect(await held.json()).toMatchObject({code:'allergy_none_with_others',message:'「アレルギーなし」とほかのアレルギーは一緒に選べません'});
  const {data:h}=await read(await hold('allergy_both_confirm'));
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:h.version,allergies:both});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'allergy_none_with_others'});
  expect(db.raw.prepare('SELECT status,allergies_json FROM rt_reservations WHERE id=?').get(h.id)).toEqual({status:'pending',allergies_json:null});
 });
 it('お店が品目を記録した予約に、お客さまが「なし」を送ると止める（品目を守る）',async()=>{
  const {data:h}=await read(await hold('allergy_store_recorded'));
  db.raw.prepare('UPDATE rt_reservations SET allergy_note=?,allergies_json=? WHERE id=?').run('えび',JSON.stringify([{kind:'option',value:'えび'}]),h.id);
  const current=db.raw.prepare('SELECT customer_version FROM rt_reservations WHERE id=?').get(h.id) as {customer_version:number};
  const response=await request(`/api/liff/restaurant/reservations/${h.id}/confirm`,{expectedVersion:current.customer_version,allergies:[{kind:'option',value:'なし'}]});
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:'allergy_none_with_others',message:'お店に「えび」の記録があるため、「アレルギーなし」は選べません'});
 });
 it('「そのほか」の空・長さは整えた後の文字で数え、候補の変更とは別の code で断る',async()=>{
  const {data:h}=await read(await hold('allergy_other_text'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  for(const [value,message] of [['その他：','そのほかのアレルギーを書いてください'],['㍿'.repeat(30),'そのほかのアレルギーは100文字以内で書いてください'],['😀…','そのほかのアレルギーは文字で書いてください']] as const){
   const response=await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value}]});
   expect(response.status).toBe(400);
   expect(await response.json()).toMatchObject({code:'invalid_allergy_text',message});
  }
  const option=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'キウイ'}]});
  expect(await option.json()).toMatchObject({code:'allergy_option_unavailable'});
 });
 it('候補の設定がずっと読めなくても、全部「そのほか」なら候補を読まずに受け、読めないことを記録に残す',async()=>{
  const warn=vi.spyOn(logger,'warn').mockImplementation(()=>{});
  vi.mocked(allergyOptions.accountAllergyOptions).mockRejectedValue(new Error('D1 down'));
  try{
   const {data:h}=await read(await hold('allergy_options_down'));
   const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
   const option=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'卵'}]});
   expect(option.status).toBe(400);
   expect(await option.json()).toMatchObject({code:'allergy_option_unavailable'});
   expect(warn).toHaveBeenCalledWith('restaurant_reservation.allergy_options_unavailable');
   const other=await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value:'卵'},{kind:'other',value:'キウイ'}]});
   expect(other.status,await other.clone().text()).toBe(200);
   expect((await read(other)).data.allergies).toEqual([{kind:'other',value:'卵'},{kind:'other',value:'キウイ'}]);
  }finally{vi.mocked(allergyOptions.accountAllergyOptions).mockReset().mockImplementation(mocks.readOptions!);}
 });
 it('候補から外れた物を候補として送ると allergies を指して断り、「そのほか」で送り直せば受ける',async()=>{
  const {data:h}=await read(await hold('allergy_resend_1'));
  const url=`/api/liff/restaurant/reservations/${h.id}/confirm`;
  const rejected=await request(url,{expectedVersion:h.version,allergies:[{kind:'option',value:'キウイ'}]});
  expect(rejected.status).toBe(400);
  expect(((await rejected.json()) as {fields?:Record<string,string>}).fields).toHaveProperty('allergies');
  const ok=await request(url,{expectedVersion:h.version,allergies:[{kind:'other',value:'キウイ'}]});
  expect(ok.status).toBe(200);
  expect((await read(ok)).data.allergies).toEqual([{kind:'other',value:'キウイ'}]);
 });
});

describe('お客さまの答えと、お店が足した物の出どころ',()=>{
 const option=(...values:string[])=>values.map(value=>({kind:'option',value}));
 const snapshot=()=>JSON.parse((db.raw.prepare('SELECT dining_snapshot_json s FROM rt_reservations').get() as {s:string}).s) as Record<string,unknown>;
 const allergies=(labels:string[])=>db.raw.prepare("UPDATE rt_reservations SET allergy_note=?,allergies_json=?").run(labels.join('、'),JSON.stringify(option(...labels)));
 /** お客さまが卵と答えた仮予約に、お店が乳を足す。 */
 async function held(){
  const made=(await read(await request('/api/liff/restaurant/holds',{storeId:'store',startsAt:start,guestCount:2,requestId:'request_123',allergies:option('卵')}))).data;
  const row=db.raw.prepare('SELECT allergy_note,allergies_json,line_uid,dining_snapshot_json,guest_count,course_id FROM rt_reservations').get() as {allergy_note:string;allergies_json:string;line_uid:string;dining_snapshot_json:string;guest_count:number;course_id:string|null};
  const next=refreshedDiningSnapshot(row.dining_snapshot_json,{...row,allergy_note:'卵、乳'},{by:'store',row});
  allergies(['卵','乳']);db.raw.prepare('UPDATE rt_reservations SET dining_snapshot_json=?').run(next);
  expect(snapshot()).toMatchObject({customerAnswer:['卵']});
  return made;
 }
 const send=(made:RestaurantCustomerBooking,action:string,body:object)=>request(`/api/liff/restaurant/reservations/${made.id}/${action}`,{expectedVersion:(db.raw.prepare('SELECT customer_version v FROM rt_reservations').get() as {v:number}).v,...body});
 it('お店が足した物と同じ答えをお客さまが送ったら、お客さまの答えにする',async()=>{
  const made=await held();
  expect((await send(made,'confirm',{allergies:option('卵','乳')})).status).toBe(200);
  expect(snapshot()).toMatchObject({allergy:'卵、乳',customerAnswer:['卵','乳']});
 });
 it('足した分だけを送っても、前にお客さまが答えた物はお客さまの答えのまま。お店だけが足した物は含めない',async()=>{
  const made=await held();
  expect((await send(made,'confirm',{allergies:option('えび')})).status).toBe(200);
  expect(snapshot()).toMatchObject({allergy:'卵、乳、えび',customerAnswer:['卵','えび']});
 });
 it('前の画面の文字で同じ内容を送った時も、お客さまの答えにする',async()=>{
  const made=await held();
  expect((await send(made,'confirm',{allergyNote:'乳'})).status).toBe(200);
  expect(snapshot()).toMatchObject({allergy:'卵、乳',customerAnswer:['卵','乳']});
 });
 it('答えを送らない確定・日時だけの変更では、だれの答えかを変えない',async()=>{
  for(const body of [{},{allergies:[]}]){
   db.raw.exec('DELETE FROM rt_reservations');
   expect((await send(await held(),'confirm',body)).status).toBe(200);
   expect(snapshot()).toMatchObject({allergy:'卵、乳',customerAnswer:['卵']});
  }
  const row=db.raw.prepare('SELECT id,customer_version version FROM rt_reservations').get() as RestaurantCustomerBooking;
  expect((await send(row,'reschedule',{startsAt:'2027-10-01T04:00:00.000Z',guestCount:2})).status).toBe(200);
  expect(snapshot()).toMatchObject({allergy:'卵、乳',customerAnswer:['卵']});
 });
 it('お店が答えを置き換えた後の日時だけの変更でも、最初の答えを消さない',async()=>{
  const made=await held();
  expect((await send(made,'confirm',{})).status).toBe(200);
  const row=db.raw.prepare('SELECT allergy_note,allergies_json,line_uid,dining_snapshot_json,guest_count,course_id FROM rt_reservations').get() as Parameters<typeof refreshedDiningSnapshot>[1]&{line_uid:string;dining_snapshot_json:string};
  db.raw.prepare('UPDATE rt_reservations SET dining_snapshot_json=?').run(refreshedDiningSnapshot(row.dining_snapshot_json,{...row,allergy_note:'乳'},{by:'store',row}));allergies(['乳']);
  expect((await send(made,'reschedule',{startsAt:'2027-10-01T04:00:00.000Z',guestCount:2})).status).toBe(200);
  expect(snapshot()).toMatchObject({allergy:'乳',customerAnswer:['卵']});
 });
 it('前の版の予約は、お客さまが今の内容を全部答えた時だけ、お客さまの答えにする',async()=>{
  for(const [said,expected] of [[['卵','乳'],{customerAnswer:['卵','乳']}],[['卵'],{customerAnswerUnknown:true}]] as const){
   db.raw.exec('DELETE FROM rt_reservations');
   const made=await held();
   db.raw.prepare('UPDATE rt_reservations SET dining_snapshot_json=?').run(JSON.stringify({allergy:'卵、乳',original:{allergy:'卵'}}));
   expect((await send(made,'confirm',{allergies:option(...said)})).status).toBe(200);
   expect(snapshot()).toMatchObject(expected);
   if('customerAnswerUnknown' in expected)expect(snapshot()).not.toHaveProperty('customerAnswer');
  }
 });
 /** 選ぶ形になる前の予約（文字だけ）を、お店が品目ごとの形で直した後の仮予約。 */
 async function heldFromText(answer:string,now:string[]){
  const made=await held();
  const row={allergy_note:answer,allergies_json:null,line_uid:'U1',guest_count:2,course_id:null};
  const next=refreshedDiningSnapshot(JSON.stringify({allergy:answer}),{...row,allergy_note:now.join('、')},{by:'store',row});
  allergies(now);db.raw.prepare('UPDATE rt_reservations SET dining_snapshot_json=?').run(next);
  expect(snapshot()).toMatchObject({customerAnswer:answer});
  return made;
 }
 /** 台帳と同じ判定で、保存後の出どころを読む。 */
 const sources=()=>{
  const row=db.raw.prepare('SELECT allergy_note,allergies_json FROM rt_reservations').get() as {allergy_note:string;allergies_json:string};
  return resolveRestaurantReservationAllergyNotice({allergies:JSON.parse(row.allergies_json),allergyNote:row.allergy_note,customerAnswer:snapshot().customerAnswer as string[]}).sources.map(item=>[item.longLabel,item.text]);
 };
 it('前に1つの文で答えた複数の品目は、追加で答えても、お客さまの答えのまま残る',async()=>{
  const made=await heldFromText('卵、乳',['卵','乳','えび']);
  expect((await send(made,'confirm',{allergies:option('かに')})).status).toBe(200);
  expect(snapshot()).toMatchObject({allergy:'卵、乳、えび、かに',customerAnswer:['卵','乳','かに']});
  expect(sources()).toEqual([['予約で答えた','卵・乳・かに'],['お店で足した','えび']]);
 });
 it('今の品目と対応しない自由文は、分けずに原文のまま残す',async()=>{
  const text='卵は加熱なら可、乳';
  for(const now of [['卵','乳','えび'],[text,'えび']]){
   db.raw.exec('DELETE FROM rt_reservations');
   const made=await heldFromText(text,now);
   expect((await send(made,'confirm',{allergies:option('かに')})).status).toBe(200);
   expect(snapshot()).toMatchObject({customerAnswer:[text,'かに']});
   expect(sources()[0]).toEqual(['予約で答えた',`${text}・かに`]);
  }
  expect(sources()[1]).toEqual(['お店で足した','えび']);
 });
 it('前の画面の文字で複数の品目を送った時も、品目ごとにお客さまの答えにする',async()=>{
  const made=await held();
  expect((await send(made,'confirm',{allergyNote:'卵、乳'})).status).toBe(200);
  expect(snapshot().customerAnswer).toEqual(expect.arrayContaining(['卵','乳']));
  expect(sources().map(([label])=>label)).toEqual(['予約で答えた']);
 });
});
