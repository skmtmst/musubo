import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { BOOKING_NOTICE_KINDS, convertBroadcastAsset } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { authMiddleware } from '../middleware/auth.js';
import booking from './booking.js';
import { bookingNoticeMessages } from '../features/booking/booking-notice-template.js';
import { sendBookingNotification } from '../features/booking/booking-notifier.js';
import { notifyForBooking } from '../features/booking/booking-notification.js';
import { processDueReminders } from '../features/booking/booking-reminders.js';
import { prepareEventNotification } from '../services/event-notification-plan.js';
vi.mock('../services/feature-enforcement.js', async original => ({...await original<typeof import('../services/feature-enforcement.js')>(), featureJobCanRun: async () => true }));
const access = vi.hoisted(() => ({ allowed: true }));
vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: async () => access.allowed }));
let t: SqliteD1;
const now = new Date('2026-12-10T00:00:00Z');
const ctx = { menuName: '面談', staffName: '担当者', startsAt: '2026-12-12 14:00', daysUntil: 2, hoursUntil: 48 };
const fallback = [{ type: 'text' as const, text: 'いつもの文面' }];
const path = '/api/booking/admin/notice-templates?account_id=a';
function app(view = false) {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => { c.set('staff', { id: 's', name: '担当', role: view ? 'staff' : 'owner', readOnly: view,
    viewPermissionKeys: ['booking.settings'] }); await next(); });
  a.route('/', booking); return a;
}
function request(method: string, data?: unknown, view = false) {
  return app(view).request(path, { method, ...(data ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}) }, { DB: t.db });
}
async function save(templates: Record<string, string>, expectedVersion = 0) {
  const res = await request('PUT', { templates, expectedVersion });
  expect(res.status).toBe(200); return res;
}
function template(id = 'tpl', type = 'text', content = 'ご予約 {{var.reservation_datetime}} {{var.course_name}} {{var.staff_name}} {{var.guest_count}} {{account.name}} {{var.reservation_url}} {{name}}') {
  t.raw.prepare(`INSERT INTO templates(id,line_account_id,name,message_type,message_content,published_version) VALUES(?,'a',?,?,?,1)`)
    .run(id, id, type, content);
}
const build = (kind: typeof BOOKING_NOTICE_KINDS[number] = 'approved') => bookingNoticeMessages(t.db, { accountId: 'a', to: 'U-f', kind,
  values: { reservation_datetime: ctx.startsAt, course_name: ctx.menuName, staff_name: ctx.staffName, guest_count: '2', reservation_url: 'https://example.com/booking' }, fallback, now });
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); access.allowed = true;
  t = createTestD1();
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('a','c','本店','token','secret','liff-a'),('other','d','他店','','',NULL);
    INSERT INTO friends(id,line_user_id,line_account_id,is_following,display_name) VALUES('f','U-f','a',1,'見本 花子');
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('s','a','担当者','担当者');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('m','a','面談',60,0);
    INSERT INTO booking_settings(id,line_account_id,timezone) VALUES('bs','a','Asia/Tokyo');
    INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
    VALUES('b','a','f','s','m','2026-12-12T05:00:00Z','2026-12-12T06:00:00Z','2026-12-12T06:00:00Z','confirmed',0,'2026-12-01');`);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
});
afterEach(() => { t.raw.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('既定は空・閲覧できるが閲覧のみは保存できない・他店は拒否', async () => {
  const initial = await request('GET', undefined, true); expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({ data: { version: 0, templates: {}, unavailable: [] } });
  expect((await request('PUT', { expectedVersion: 0, templates: {} }, true)).status).toBe(403);
  access.allowed = false; expect((await request('GET')).status).toBe(403);
});
it('全種類の設定を保存・読み直し・競合拒否・解除できる', async () => {
  template(); const templates = Object.fromEntries(BOOKING_NOTICE_KINDS.map(kind => [kind, 'tpl']));
  await save(templates);
  expect(await (await request('GET')).json()).toMatchObject({ data: { version: 1, templates, unavailable: [] } });
  expect((await request('PUT', { templates: {}, expectedVersion: 0 })).status).toBe(409);
  await save({}, 1); expect(await build()).toEqual(fallback);
});
it.each(BOOKING_NOTICE_KINDS.filter(kind => kind !== 'cancelled_by_admin'))('%s：未選択は既定・選択は予約本人の値で送り・公開停止は既定', async kind => {
  expect(await build(kind)).toEqual(fallback); template(); await save({ [kind]: 'tpl' });
  const messages = await build(kind);
  expect(messages).toEqual([{ type: 'text', text: 'ご予約 2026-12-12 14:00 面談 担当者 2 本店 https://example.com/booking 見本 花子' }]);
  await sendBookingNotification({ channelAccessToken: 'token', toLineUserId: 'U-f', kind, ctx, messages });
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body)); expect(body.messages).toEqual(messages);
  t.raw.exec('UPDATE templates SET published_version=0'); expect(await build(kind)).toEqual(fallback);
  expect(await (await request('GET')).json()).toMatchObject({ data: { unavailable: [kind] } });
});
it.each(['draft','other','deleted'])('保存時：%sは選べない', async mode => {
  template();
  if (mode === 'draft') t.raw.exec('UPDATE templates SET published_version=0');
  if (mode === 'other') t.raw.exec("UPDATE templates SET line_account_id='other'");
  if (mode === 'deleted') t.raw.exec("UPDATE templates SET deleted_at='2026-12-09'");
  expect((await request('PUT', { expectedVersion: 0, templates: { approved: 'tpl' } })).status).toBe(400);
  expect(t.raw.prepare("SELECT count(*) n FROM account_settings WHERE key='booking.notification_templates'").get()).toEqual({ n: 0 });
});
it('削除後は警告を返し、送る本文は既定に戻る', async () => {
  template(); await save({ approved: 'tpl' }); t.raw.exec("UPDATE templates SET deleted_at='2026-12-09'");
  expect(await build()).toEqual(fallback); expect(await (await request('GET')).json()).toMatchObject({ data: { unavailable: ['approved'] } });
});
it('Flexの引用符・改行は壊れず、下書きは送らない', async () => {
  template('card','flex',JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '{{var.course_name}}', wrap: true }] } }));
  t.raw.exec("UPDATE templates SET draft_message_content='下書き',draft_message_type='text',draft_revision=1");
  await save({ approved: 'card' });
  const messages = await bookingNoticeMessages(t.db, { accountId: 'a', to: 'U-f', kind: 'approved', values: { course_name: '見本"\\\n$&' }, fallback });
  expect(messages[0]).toMatchObject({ type: 'flex', contents: { body: { contents: [{ text: '見本"\\\n$&' }] } } });
  expect(JSON.stringify(messages)).not.toContain('下書き');
});
it('カルーセルを選ぶ時に上限検査し、送る時の壊れた本文は既定へ戻す', async () => {
  const col = { text: 'ご予約 {{var.course_name}}', actions: [{ type: 'uri', label: '予約を見る', uri: 'https://example.com' }] };
  template('carousel','carousel',JSON.stringify([col])); await save({ approved: 'carousel' });
  expect(await build()).toMatchObject([{ type: 'template', template: { type: 'carousel', columns: [{ text: 'ご予約 面談' }] } }]);
  t.raw.prepare('UPDATE templates SET message_content=?').run(JSON.stringify(Array(11).fill(col)));
  expect((await request('PUT', { expectedVersion: 1, templates: { approved: 'carousel' } })).status).toBe(400);
  expect(await build()).toEqual(fallback);
});
it('ない値は既存の空文字規約で展開し、別予約の値を引かない', async () => {
  template('tpl','text','[{{var.staff_name}}][{{var.guest_count}}] {{reservation_datetime}}'); await save({ approved: 'tpl' });
  expect(await bookingNoticeMessages(t.db, { accountId: 'a', to: 'U-f', kind: 'approved', values: { reservation_datetime: '今回の日時' }, fallback })).toEqual([{ type: 'text', text: '[][] 今回の日時' }]);
});
it('実予約通知とリマインドにテンプレートが接続されている', async () => {
  template('tpl','text','予約：{{var.reservation_datetime}} {{var.course_name}} {{var.guest_count}}'); await save({ approved: 'tpl', day_before: 'tpl' });
  await notifyForBooking(t.db, 'b', 'approved');
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
  expect(body.messages).toEqual([{ type: 'text', text: '予約：2026-12-12 14:00 面談 1' }]);
  t.raw.exec("INSERT INTO booking_reminders(id,booking_id,kind,scheduled_at) VALUES('r','b','day_before','2026-12-10T00:00:00.000Z')");
  const sender = vi.fn(async () => {}); await processDueReminders(t.db, { now, sender });
  expect(sender).toHaveBeenCalledWith(expect.objectContaining({ messages: [{ type: 'text', text: '予約：2026-12-12 14:00 面談 1' }] }));
});
it('イベントの公開テンプレートは末尾追記を付けず、既存の送信写しに固定する', async () => {
  template('tpl','text','参加：{{var.course_name}} {{var.guest_count}}'); await save({ approved: 'tpl' });
  t.raw.exec(`INSERT INTO events(id,line_account_id,name) VALUES('e','a','教室');
    INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('es','e','2026-12-12T05:00:00Z','2026-12-12T06:00:00Z',10);
    INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,party_size) VALUES('eb','a','e','es','f','confirmed','2026-12-09',2);`);
  await (await prepareEventNotification(t.db, { accountId: 'a', operationId: 'event-template', to: 'U-f', kind: 'confirmed', ctx: { eventName: '教室', startsAtJst: ctx.startsAt, confirmationExtra: '追加文' }, subject: { bookingId: 'eb', slotId: 'es', status: 'confirmed' }, now })).run();
  const row = t.raw.prepare("SELECT input_json FROM workflow_steps WHERE subject_id='event-template'").get() as { input_json: string };
  const input = JSON.parse(row.input_json);
  expect(input.snapshot.messages).toEqual([{ type: 'text', text: '参加：教室 2' }]);
  expect(JSON.stringify(input.snapshot.messages)).not.toContain('追加文');
});

it('複数吹き出しのテンプレートは順番どおり文字とカードを送る', async () => {
  template('pack','text','先頭');
  t.raw.prepare('UPDATE templates SET message_bubbles_json=?').run(JSON.stringify([
    { id: 'one', type: 'text', content: { text: '日時 {{var.reservation_datetime}}' } },
    { id: 'two', type: 'flex', content: { flexJson: JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '{{var.course_name}}' }] } }) } },
  ]));
  await save({ approved: 'pack' });
  const messages = await build();
  expect(messages).toMatchObject([{ type: 'text', text: '日時 2026-12-12 14:00' }, { type: 'flex', contents: { body: { contents: [{ text: '面談' }] } } }]);
  await sendBookingNotification({ channelAccessToken: 'token', toLineUserId: 'U-f', kind: 'approved', ctx, messages });
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body)).messages).toEqual(messages);
});
it('リッチメッセージをLINEの画像マップとして送り、タップ範囲の上限を超えたものは選べない', async () => {
  const action = { type: 'uri', linkUri: 'https://example.com', area: { x: 0, y: 0, width: 1040, height: 1040 } };
  const content = { baseUrl: 'https://example.com/notice', baseSize: { width: 1040, height: 1040 }, actions: [action], altText: '予約のご案内' };
  template('rich', 'imagemap', JSON.stringify(content)); await save({ approved: 'rich' });
  expect(await build()).toMatchObject([{ type: 'imagemap', baseUrl: content.baseUrl, actions: [action] }]);
  t.raw.prepare('UPDATE templates SET message_content=?').run(JSON.stringify({ ...content, actions: Array(51).fill(action) }));
  expect((await request('PUT', { expectedVersion: 1, templates: { approved: 'rich' } })).status).toBe(400);
  expect(await build()).toEqual(fallback);
});

it('イベント予約のINSERT前でも申込時の人数で通知を固定できる', async () => {
  template('tpl', 'text', '受付人数：{{var.guest_count}}'); await save({ requested: 'tpl' });
  t.raw.exec(`INSERT INTO events(id,line_account_id,name) VALUES('e','a','教室');
    INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('es','e','2026-12-12T05:00:00Z','2026-12-12T06:00:00Z',10);`);
  const plan = await prepareEventNotification(t.db, { accountId: 'a', operationId: 'event-before-insert', to: 'U-f', kind: 'received_pending',
    ctx: { eventName: '教室', startsAtJst: ctx.startsAt, partySize: 3 }, subject: { bookingId: 'new-eb', slotId: 'es', status: 'requested' }, now });
  t.raw.exec(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,party_size) VALUES('new-eb','a','e','es','f','requested','2026-12-09',3)`);
  await plan.run();
  const row = t.raw.prepare("SELECT input_json FROM workflow_steps WHERE subject_id='event-before-insert'").get() as { input_json: string };
  expect(JSON.parse(row.input_json).snapshot.messages).toEqual([{ type: 'text', text: '受付人数：3' }]);
});

it('既存のイベント取消kindは選択でき、取消済みの予約のテンプレートを送信写しへ保存する', async () => {
  template('tpl', 'text', '取り消しました：{{var.course_name}}'); await save({ cancelled_by_admin: 'tpl' });
  expect(await (await request('GET')).json()).toMatchObject({ data: { templates: { cancelled_by_admin: 'tpl' }, defaultPreviews: { cancelled_by_admin: expect.stringContaining('キャンセル') } } });
  t.raw.exec(`INSERT INTO events(id,line_account_id,name) VALUES('e','a','教室');
    INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('es','e','2026-12-12T05:00:00Z','2026-12-12T06:00:00Z',10);
    INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,party_size) VALUES('eb','a','e','es','f','cancelled','2026-12-09',2);`);
  await (await prepareEventNotification(t.db, { accountId: 'a', operationId: 'event-cancelled-template', to: 'U-f', kind: 'cancelled_by_admin',
    ctx: { eventName: '教室', startsAtJst: ctx.startsAt }, subject: { bookingId: 'eb', slotId: 'es', status: 'cancelled' }, now })).run();
  const row = t.raw.prepare("SELECT input_json FROM workflow_steps WHERE subject_id='event-cancelled-template'").get() as { input_json: string };
  expect(JSON.parse(row.input_json).snapshot.messages).toEqual([{ type: 'text', text: '取り消しました：教室' }]);
});
it('飲食店では来店フォローの優先説明を返し、ほかのスタイルでは出さない', async () => {
  expect(await (await request('GET')).json()).toMatchObject({ data: { usesApprovedRestaurantFollowup: false } });
  t.raw.exec("INSERT INTO account_styles(line_account_id,style,selection_mode,updated_at) VALUES('a','restaurant','configured','2026-12-09')");
  expect(await (await request('GET')).json()).toMatchObject({ data: { usesApprovedRestaurantFollowup: true } });
});

it.each(['research','coupon'])('%s は選択と保存で拒否し、保存済みでも既定文へ戻す', async type => {
  const content = type === 'research' ? {assetId:'research-1',description:'回答をお願いします',questions:[{text:'お名前',format:'free',required:true}]} : {assetId:'coupon-1',description:'特典の案内',startsAt:'2026-12-01',endsAt:'2026-12-31'};
  expect(convertBroadcastAsset(type as 'research' | 'coupon', '案内', content).ok).toBe(true);
  template('tpl', type === 'research' ? 'text' : type, JSON.stringify(content));
  if (type === 'research') t.raw.prepare('UPDATE templates SET message_bubbles_json=?').run(JSON.stringify([{type:'research',content}]));
  const validate = await app().request('/api/booking/admin/notice-templates/validate?account_id=a', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templateId: 'tpl' }) }, { DB: t.db });
  expect(validate.status).toBe(400);
  expect((await request('PUT', { expectedVersion: 0, templates: { approved: 'tpl' } })).status).toBe(400);
  t.raw.prepare('INSERT INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?)').run('notice','a','booking.notification_templates',JSON.stringify({version:1,templates:{approved:'tpl'}}));
  expect(await build()).toEqual(fallback);
});
it('埋め込み tapExtras は選択を拒否し、保存後の編集でも送信に漏らさない', async () => {
  const content = { type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'button', action: { type: 'uri', label: '確認', uri: 'https://example.com', tapExtras: { tagIds: ['tag'], scoreChange: 1 } } }] } };
  template('tpl','flex',JSON.stringify(content));
  expect((await request('PUT', { expectedVersion:0, templates:{approved:'tpl'} })).status).toBe(400);
  delete (content.body.contents[0].action as {tapExtras?:unknown}).tapExtras;
  t.raw.prepare('UPDATE templates SET message_content=?').run(JSON.stringify(content)); await save({approved:'tpl'});
  (content.body.contents[0].action as {tapExtras?:unknown}).tapExtras = { tagIds: ['tag'], scoreChange: 1 };
  t.raw.prepare('UPDATE templates SET message_content=?').run(JSON.stringify(content));
  expect(await build()).toEqual(fallback);
});
it('imagemap の予約URLを変換前に仮置換し、送信時は本物のURLにする', async () => {
  const content = { baseUrl:'https://example.com/map', altText:'予約', baseSize:{width:1040,height:1040}, actions:[{type:'uri',linkUri:'{{var.reservation_url}}',area:{x:0,y:0,width:1040,height:1040}}] };
  template('tpl','imagemap',JSON.stringify(content)); await save({approved:'tpl'});
  expect(await build()).toMatchObject([{ type:'imagemap', actions:[{linkUri:'https://example.com/booking'}] }]);
});
it('複数カードのURLと通知欄の差し込みを展開する', async () => {
  template();
  t.raw.prepare('UPDATE templates SET message_bubbles_json=?').run(JSON.stringify([{ id:'card',type:'card_message',content:{cards:[{ title:'ご予約 {{course_name}}',description:'ご案内',actionLabel:'確認',actionUrl:'{{var.reservation_url}}'}]} }]));
  await save({approved:'tpl'});
  const messages = await build();
  expect(messages).toMatchObject([{type:'template',altText:'ご予約 面談'}]);
  expect(JSON.stringify(messages)).toContain('https://example.com/booking');
  expect(JSON.stringify(messages)).not.toContain('{{');
});
it('対面で空になるMeet URLのFlexボタンは送信せず既定文に戻す', async () => {
  template('tpl','flex',JSON.stringify({type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'button',action:{type:'uri',label:'参加',uri:'{{var.meet_url}}'}}]}}));
  await save({approved:'tpl'}); expect(await build()).toEqual(fallback);
});
it('authMiddleware を通し、予約閲覧と設定編集だけで読取・候補選択ができ、権限なしや他店は拒否', async () => {
  template(); template('draft'); template('deleted'); template('other');
  t.raw.exec("UPDATE templates SET published_version=0 WHERE id='draft'; UPDATE templates SET deleted_at='2026-12-01' WHERE id='deleted'; UPDATE templates SET line_account_id='other' WHERE id='other';");
  t.raw.prepare('UPDATE templates SET draft_message_content=? WHERE id=?').run('秘密の下書き','tpl');
  t.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,permission_keys,view_permission_keys,access_level) VALUES
    ('viewer','閲覧','staff','viewer','[]','["/booking/bookings"]','read_only'),
    ('editor','設定','staff','editor','["/booking/bookings","booking.settings"]','[]','full'),
    ('denied','権限なし','staff','denied','[]','[]','full');`);
  const secured = new Hono<Env>(); secured.use('*',authMiddleware); secured.route('/',booking);
  const call = (key:string, url:string, method='GET', body?:unknown) => secured.request(url,{method,headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:body ? JSON.stringify(body):undefined},{DB:t.db});
  expect((await call('viewer',path)).status).toBe(200);
  const candidates = await call('editor','/api/booking/admin/notice-templates/candidates?account_id=a');
  expect(candidates.status).toBe(200);
  const data = await candidates.json() as {data:{templates:{id:string}[]}};
  expect(data.data.templates.map(row=>row.id)).toEqual(['tpl']); expect(JSON.stringify(data)).not.toContain('秘密の下書き');
  expect((await call('editor','/api/booking/admin/notice-templates/validate?account_id=a','POST',{templateId:'tpl'})).status).toBe(200);
  expect((await call('viewer',path,'PUT',{expectedVersion:0,templates:{approved:'tpl'}})).status).toBe(403);
  expect((await call('denied',path)).status).toBe(403);
  access.allowed=false; expect((await call('editor','/api/booking/admin/notice-templates/candidates?account_id=a')).status).toBe(403);
});
it('複数吹き出しのリッチメッセージもリンクと通知欄の差し込みを展開する', async () => {
  template();
  t.raw.prepare('UPDATE templates SET message_bubbles_json=?').run(JSON.stringify([{type:'rich_message',content:{baseUrl:'https://example.com/map',baseSize:{width:1040,height:1040},description:'ご予約 {{var.course_name}}',tapAreas:[{x:0,y:0,width:100,height:100,actionType:'uri',uri:'{{var.reservation_url}}'}]}}]));
  await save({approved:'tpl'});
  expect(await build()).toMatchObject([{type:'imagemap',altText:'ご予約 面談',actions:[{linkUri:'https://example.com/booking'}]}]);
});
it('複数吹き出しのリッチビデオの通知欄も展開する', async () => {
  template();
  t.raw.prepare('UPDATE templates SET message_bubbles_json=?').run(JSON.stringify([{type:'rich_video',content:{baseUrl:'https://example.com/map',baseSize:{width:1040,height:1040},altText:'ご予約 {{course_name}}',actions:[],video:{originalContentUrl:'https://example.com/video.mp4',previewImageUrl:'https://example.com/preview.jpg',area:{x:0,y:0,width:1040,height:1040}}}}]));
  await save({approved:'tpl'});
  expect(await build()).toMatchObject([{type:'imagemap',altText:'ご予約 面談'}]);
});

it('新しい予約札は通知対象の値を使い、近い別予約へ置き換えない',async()=>{
  template('sample-target','text','{{reservation.reservation_datetime}} {{reservation.menu_name}} {{reservation.guest_count}}');
  await save({approved:'sample-target'});
  const messages=await bookingNoticeMessages(t.db,{accountId:'a',to:'U-f',kind:'approved',values:{reservation_datetime:'2030年の通知対象',course_name:'通知対象のメニュー',guest_count:'3'},fallback,now});
  expect(messages).toEqual([{type:'text',text:'2030年の通知対象 通知対象のメニュー 3'}]);
});
it('通知対象の必須値がないときは既定文へ戻し、別予約の値を使わない',async()=>{
  template('sample-missing','text','{{reservation.meet_url}}');
  await save({approved:'sample-missing'});
  expect(await build()).toEqual(fallback);
});
