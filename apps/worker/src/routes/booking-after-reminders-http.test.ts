import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { processDueReminders } from '../features/booking/booking-reminders.js';

vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async () => true) }));
const { default: booking } = await import('./booking.js');
let db: SqliteD1;
const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as ExecutionContext;
beforeEach(() => {
  db = createTestD1();
  db.raw.exec(`
    INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret) VALUES ('a','ch','QA-1209','token','secret');
    INSERT INTO friends (id,line_user_id,line_account_id,display_name) VALUES ('f','U-test','a','QA-1209');
    INSERT INTO menus (id,line_account_id,name,duration_minutes,base_price) VALUES ('m','a','QA-1209',60,0);
    INSERT INTO staff (id,line_account_id,name,display_name) VALUES ('s','a','QA-1209','QA-1209');
    INSERT INTO bookings (id,line_account_id,friend_id,menu_id,staff_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
      VALUES ('b','a','f','m','s','2999-01-12T10:00:00Z','2999-01-12T11:00:00Z','2999-01-12T11:00:00Z','confirmed',0,'2026-12-09T00:00:00Z');
    INSERT INTO booking_reminders (id,booking_id,kind,scheduled_at,status) VALUES
      ('r1','b','day_before','2026-12-09T00:00:00Z','pending'),
      ('r2','b','hours_before','2026-12-09T01:00:00Z','failed'),
      ('sent','b','day_before','2026-12-08T00:00:00Z','sent');
  `);
});
afterEach(async () => { await Promise.allSettled(waits.splice(0)); db.raw.close(); });
function app() {
  const a = new Hono<Env>();
  a.use('*', async (c,next) => { c.set('staff',{id:'owner',name:'店長',role:'owner',readOnly:false}); await next(); });
  a.route('/',booking); return a;
}
for (const [path, body] of [
  ['/api/booking/admin/requests/b', {action:'complete'}],
  ['/api/booking/admin/requests/b', {action:'cancel'}],
  ['/api/booking/admin/bookings/b/visit', {kind:'visited'}],
  ['/api/booking/admin/bookings/b/visit', {kind:'no_show'}],
] as const) {
  test(`${JSON.stringify(body)} closes pending/failed reminders and preserves sent history`, async () => {
    const res = await app().request(`${path}?account_id=a`,{method:path.endsWith('/visit')?'POST':'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}, {DB:db.db} as Env['Bindings'],ctx);
    expect(res.status).toBe(200);
    expect(db.raw.prepare('SELECT id,status FROM booking_reminders ORDER BY id').all()).toEqual([
      {id:'r1',status:'cancelled'},{id:'r2',status:'cancelled'},{id:'sent',status:'sent'},
    ]);
    const sender = vi.fn(async () => {});
    await processDueReminders(db.db,{now:new Date('2026-12-10T00:00:00Z'),sender});
    expect(sender).not.toHaveBeenCalled();
  });
}
test('cron cleans up old terminal reservations without sending', async () => {
  db.raw.exec("UPDATE bookings SET status='completed'");
  const sender = vi.fn(async () => {});
  await processDueReminders(db.db,{now:new Date('2026-12-10T00:00:00Z'),sender});
  expect(db.raw.prepare("SELECT COUNT(*) n FROM booking_reminders WHERE status IN ('pending','failed')").get()).toEqual({n:0});
  expect(sender).not.toHaveBeenCalled();
});

test('undoing a visit restores only future reminders closed by that visit', async () => {
  db.raw.exec("UPDATE booking_reminders SET scheduled_at='2999-01-10T10:00:00Z',last_error='original' WHERE status IN ('pending','failed')");
  const a=app(); const env={DB:db.db} as Env['Bindings'];
  const marked = await a.request('/api/booking/admin/bookings/b/visit?account_id=a', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'visited'})},env,ctx);
  expect(marked.status).toBe(200);
  const undone = await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx);
  expect(undone.status).toBe(200);
  expect(db.raw.prepare("SELECT id,status,last_error FROM booking_reminders WHERE id IN ('r1','r2') ORDER BY id").all()).toEqual([
    {id:'r1',status:'pending',last_error:'original'}, {id:'r2',status:'failed',last_error:'original'},
  ]);
});

test('detail completion followed by undo restores future legacy reminder states and errors', async () => {
  db.raw.exec("UPDATE booking_reminders SET scheduled_at='2999-01-10T10:00:00Z',last_error='original' WHERE status IN ('pending','failed')");
  const a=app(), env={DB:db.db} as Env['Bindings'];
  expect((await a.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},env,ctx)).status).toBe(200);
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT id,status,last_error FROM booking_reminders WHERE id IN ('r1','r2') ORDER BY id").all()).toEqual([
    {id:'r1',status:'pending',last_error:'original'},{id:'r2',status:'failed',last_error:'original'},
  ]);
});
function genericReminder(claimed=false) {
  db.raw.exec(`INSERT INTO reminders(id,name,trigger_type,line_account_id) VALUES ('generic','QA-409','booking','a');
    INSERT INTO friend_reminders(id,friend_id,reminder_id,target_date,source_kind,source_id,source_event_id)
      VALUES ('enrolled','f','generic','2999-01-12','booking','b','b'),('manual','f','generic','2999-01-12','manual',NULL,NULL);`);
  for(const [id,fr,status] of [['future','enrolled',claimed?'claimed':'queued'],['retry','enrolled','retry_wait'],['sent-v6','enrolled','succeeded'],['manual-run','manual','queued']]) {
    db.raw.prepare(`INSERT INTO reminder_delivery_runs(id,reminder_id,friend_reminder_id,friend_id,reminder_step_id,scheduled_at,idempotency_key,line_retry_key,status,created_at,updated_at,lease_expires_at)
      VALUES (?,'generic',?,'f',?,'2999-01-10T10:00:00Z',?,?,?,?,?,?)`)
      .run(id,fr,id,id,id,status,'2026-12-09T00:00:00Z','2026-12-09T00:00:00Z',claimed&&id==='future'?'2999-01-12T10:00:00Z':null);
  }
}
for(const [path,body] of [
  ['/api/booking/admin/requests/b',{action:'complete'}], ['/api/booking/admin/requests/b',{action:'no_show'}],
  ['/api/booking/admin/bookings/b/visit',{kind:'visited'}], ['/api/booking/admin/bookings/b/visit',{kind:'no_show'}],
] as const) test(`${JSON.stringify(body)} stops generic booking reminders, preserves sent/manual schedules`,async()=>{
  genericReminder();const a=app(), env={DB:db.db} as Env['Bindings'];
  const response=await a.request(`${path}?account_id=a`,{method:path.endsWith('/visit')?'POST':'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},env,ctx);
  expect(response.status).toBe(200);
  expect(db.raw.prepare('SELECT id,status FROM reminder_delivery_runs ORDER BY id').all()).toEqual([
    {id:'future',status:'cancelled'},{id:'manual-run',status:'queued'},{id:'retry',status:'cancelled'},{id:'sent-v6',status:'succeeded'},
  ]);
  if('action' in body&&body.action==='complete'||'kind' in body&&body.kind==='visited') {
    expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(200);
    expect(db.raw.prepare("SELECT id,status FROM reminder_delivery_runs WHERE id IN ('future','retry') ORDER BY id").all()).toEqual([{id:'future',status:'queued'},{id:'retry',status:'retry_wait'}]);
  }
});
for(const [path,body] of [['/api/booking/admin/requests/b',{action:'complete'}],['/api/booking/admin/bookings/b/visit',{kind:'no_show'}]] as const)
  test(`${JSON.stringify(body)} returns 409 while generic send is in flight, without closing legacy reminders`,async()=>{
    genericReminder(true);const response=await app().request(`${path}?account_id=a`,{method:path.endsWith('/visit')?'POST':'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},{DB:db.db} as Env['Bindings'],ctx);
    expect(response.status).toBe(409);
    expect(db.raw.prepare("SELECT status FROM bookings WHERE id='b'").get()).toEqual({status:'confirmed'});
    expect(db.raw.prepare("SELECT id,status FROM booking_reminders WHERE id IN ('r1','r2') ORDER BY id").all()).toEqual([{id:'r1',status:'pending'},{id:'r2',status:'failed'}]);
    expect(db.raw.prepare('SELECT COUNT(*) n FROM booking_visit_marks').get()).toEqual({n:0});
  });

test('旧形式の予約起点も既存の一意判定で停止・復元し、別の手動予定は残す',async()=>{
  genericReminder();
  db.raw.exec(`UPDATE reminders SET lifecycle_status='published' WHERE id='generic';
    UPDATE friend_reminders SET source_kind='manual',source_id=NULL,source_event_id=NULL,target_date='2999-01-12T10:00:00.000Z' WHERE id='enrolled';
    UPDATE friend_reminders SET target_date='2999-01-13T10:00:00.000Z' WHERE id='manual';`);
  const a=app(), env={DB:db.db} as Env['Bindings'];
  expect((await a.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT status FROM reminder_delivery_runs WHERE id='future'").get()).toEqual({status:'cancelled'});
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT id,status FROM reminder_delivery_runs WHERE id IN ('future','manual-run') ORDER BY id").all()).toEqual([{id:'future',status:'queued'},{id:'manual-run',status:'queued'}]);
});

test('実行予定の未作成な未来の登録も、完了取消で元に戻す',async()=>{
  genericReminder();db.raw.exec("DELETE FROM reminder_delivery_runs WHERE friend_reminder_id='enrolled'");
  const a=app(), env={DB:db.db} as Env['Bindings'];
  expect((await a.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT status FROM friend_reminders WHERE id='enrolled'").get()).toEqual({status:'cancelled'});
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT status FROM friend_reminders WHERE id='enrolled'").get()).toEqual({status:'active'});
});

test('汎用予定の復元が一時失敗しても印を残し、同じ取消を再試行できる',async()=>{
  genericReminder();const a=app(), env={DB:db.db} as Env['Bindings'];
  await a.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},env,ctx);
  db.raw.exec("CREATE TRIGGER fail_restore BEFORE UPDATE OF status ON friend_reminders WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT,'test_restore_failure'); END");
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(500);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM booking_visit_marks').get()).toEqual({n:1});
  db.raw.exec('DROP TRIGGER fail_restore');
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT status FROM reminder_delivery_runs WHERE id='future'").get()).toEqual({status:'queued'});
});

test('復元の再試行までに別の更新があったら、古い予約通知は戻さない',async()=>{
  genericReminder();const a=app(), env={DB:db.db} as Env['Bindings'];
  await a.request('/api/booking/admin/requests/b?account_id=a',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'complete'})},env,ctx);
  db.raw.exec("CREATE TRIGGER fail_restore BEFORE UPDATE OF status ON friend_reminders WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT,'test_restore_failure'); END");
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(500);
  db.raw.exec("DROP TRIGGER fail_restore; UPDATE bookings SET starts_at='2999-01-13T10:00:00Z',confirmation_revision=confirmation_revision+1 WHERE id='b'");
  expect((await a.request('/api/booking/admin/bookings/b/visit?account_id=a',{method:'DELETE'},env,ctx)).status).toBe(200);
  expect(db.raw.prepare("SELECT status FROM reminder_delivery_runs WHERE id='future'").get()).toEqual({status:'cancelled'});
});
