import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitlistFixture, futureSlot } from '../test-utils/waitlist-fixture.js';
import type { SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { processBookingWaitlists } from './waitlist-tick.js';
vi.mock('../features/booking/booking-automatic-line.js', () => ({ sendAutomaticBookingLine: vi.fn(async () => true) }));
let fixture: SqliteD1, slot: string; beforeEach(() => { fixture = waitlistFixture(); slot = futureSlot(); }); afterEach(() => fixture.raw.close());
function env() { return { DB: fixture.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', LIFF_URL: 'https://liff.example.test' } as Env['Bindings']; }
function addPerson(id: string, friend: string) { fixture.raw.prepare(`INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,friend_id,identity_key) VALUES(?,'a','s','m',?,?,?)`).run(id, slot, friend, 'friend:' + friend); }
describe('定期実行の順送り', () => {
  it('予約の変更で空いた枠を拾い、案内期限が切れたら次へ進める', async () => { addPerson('first', 'f0'); addPerson('second', 'f1'); fixture.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES('full','a','f7','s','m',?,?,?,'confirmed',0,?)`).run(slot, new Date(Date.parse(slot) + 3600000).toISOString(), new Date(Date.parse(slot) + 3600000).toISOString(), slot); await processBookingWaitlists(env(), 'a'); expect(fixture.raw.prepare("SELECT COUNT(*) n FROM booking_waitlist WHERE status='invited'").get()).toMatchObject({ n: 0 }); fixture.raw.exec("UPDATE bookings SET status='cancelled' WHERE id='full'"); await processBookingWaitlists(env(), 'a'); expect(fixture.raw.prepare("SELECT status FROM booking_waitlist WHERE id='first'").get()).toMatchObject({ status: 'invited' }); fixture.raw.prepare("UPDATE booking_waitlist SET hold_expires_at=? WHERE id='first'").run(new Date(Date.now() - 1000).toISOString()); await processBookingWaitlists(env(), 'a'); expect(fixture.raw.prepare("SELECT status FROM booking_waitlist WHERE id='second'").get()).toMatchObject({ status: 'invited' }); });
  it('先頭の大きい組から案内した後、小さい空き卓にも次の組を案内する', async () => { fixture.raw.prepare(`INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key) VALUES('big','store',?,6,'試験の組','test-user-0','line:test-user-0'),('small','store',?,2,'試験の組','test-user-1','line:test-user-1')`).run(slot, slot); await processBookingWaitlists(env(), 'a'); expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_seat_waitlist WHERE status='invited'").get()).toMatchObject({ n: 2 }); });
});

describe('案内済みの枠と次の繰り上げを分ける',()=>{
  beforeEach(async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2030-05-01T00:00:00Z'));
    const {useSqliteClock}=await import('../test-utils/sqlite-clock.js');useSqliteClock(fixture.raw,()=>new Date());
    // フォローを使わず、標準の案内を送る店として通知設定を明示する。
    fixture.raw.exec('DELETE FROM rt_store_followup_rows;DELETE FROM rt_store_followup_templates');
    slot=futureSlot();vi.clearAllMocks();vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('real_network_disabled')}));
  });
  afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()});
  function invited(kind:'people'|'seats',id:string,at:string,friend:string,uid:string,expires:string){
    const end=new Date(Date.parse(at)+(kind==='people'?60:120)*60000).toISOString();
    if(kind==='people')fixture.raw.prepare(`INSERT INTO booking_waitlist(id,line_account_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,friend_id,identity_key,status,invited_at,hold_expires_at,notified_at,notification_retry_key,created_at) VALUES(?,'a','s','m',?,?,?,?,?,'invited',?,?,?,?, '2029-01-01')`).run(id,at,end,end,friend,'friend:'+friend,new Date().toISOString(),expires,new Date().toISOString(),'retry-'+id);
    else fixture.raw.prepare(`INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status,table_id,invited_at,hold_expires_at,notified_at,notification_retry_key,created_at) VALUES(?,'store',?,?,2,'試験の組',?,?,'invited','t',?,?,?,?, '2029-01-01')`).run(id,at,end,uid,'line:'+uid,new Date().toISOString(),expires,new Date().toISOString(),'retry-'+id);
  }
  function waiting(kind:'people'|'seats',id:string,friend='f0',uid='test-user-0'){
    if(kind==='people')addPerson(id,friend);
    else fixture.raw.prepare(`INSERT INTO rt_seat_waitlist(id,store_id,starts_at,guest_count,customer_name,line_uid,identity_key) VALUES(?,'store',?,2,'試験の組',?,?)`).run(id,slot,uid,'line:'+uid);
  }
  it.each(['people','seats'] as const)('%s: 案内済み100枠があっても101枠目をcron入口から繰り上げる',async kind=>{
    for(let i=0;i<100;i++){
      const friend='old-friend-'+i,uid='old-user-'+i;
      if(kind==='people')fixture.raw.prepare("INSERT INTO friends(id,line_account_id,line_user_id,display_name) VALUES(?,'a',?,'試験')").run(friend,uid);
      invited(kind,'old-'+i,futureSlot(i+2),friend,uid,'2030-05-01T00:30:00Z');
    }
    slot=futureSlot(103);waiting(kind,'ready');const table=kind==='people'?'booking_waitlist':'rt_seat_waitlist';
    fixture.raw.prepare(`UPDATE ${table} SET last_processed_at='2030-05-01T00:00:00Z' WHERE id='ready'`).run();
    await processBookingWaitlists(env());
    expect(fixture.raw.prepare(`SELECT status,notified_at FROM ${table} WHERE id='ready'`).get()).toEqual({status:'invited',notified_at:expect.any(String)});
    const {sendAutomaticBookingLine}=await import('../features/booking/booking-automatic-line.js');expect(sendAutomaticBookingLine).toHaveBeenCalledTimes(1);
    expect(fixture.raw.prepare(`SELECT COUNT(*) n FROM ${table} WHERE id LIKE 'old-%' AND status='invited'`).get()).toEqual({n:100});
    await processBookingWaitlists(env());expect(sendAutomaticBookingLine).toHaveBeenCalledTimes(1);
  });
  it.each(['people','seats'] as const)('%s: 案内期限までは仮押さえを守り、期限後は次の人へcron入口から1通案内する',async kind=>{
    if(kind==='seats')fixture.raw.exec("UPDATE rt_tables SET is_active=0 WHERE id='large'");
    invited(kind,'offered',slot,'f0','test-user-0','2030-05-01T00:01:00Z');waiting(kind,'next','f1','test-user-1');
    const table=kind==='people'?'booking_waitlist':'rt_seat_waitlist';
    await processBookingWaitlists(env());expect(fixture.raw.prepare(`SELECT status FROM ${table} WHERE id='next'`).get()).toEqual({status:'waiting'});
    const {sendAutomaticBookingLine}=await import('../features/booking/booking-automatic-line.js');expect(sendAutomaticBookingLine).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2030-05-01T00:02:00Z'));await processBookingWaitlists(env());
    expect(fixture.raw.prepare(`SELECT status,finish_reason FROM ${table} WHERE id='offered'`).get()).toEqual({status:'finished',finish_reason:'offer_expired'});

    expect(fixture.raw.prepare(`SELECT status,notified_at FROM ${table} WHERE id='next'`).get()).toEqual({status:'invited',notified_at:expect.any(String)});
    await processBookingWaitlists(env());expect(sendAutomaticBookingLine).toHaveBeenCalledTimes(1);
  });
  it.each(['people','seats'] as const)('%s: 待機者のいない枠の期限切れもcron先頭で処理する',async kind=>{
    invited(kind,'offered',slot,'f0','test-user-0','2030-05-01T00:01:00Z');
    vi.setSystemTime(new Date('2030-05-01T00:02:00Z'));await processBookingWaitlists(env());
    const table=kind==='people'?'booking_waitlist':'rt_seat_waitlist';
    expect(fixture.raw.prepare(`SELECT status,finish_reason FROM ${table} WHERE id='offered'`).get()).toEqual({status:'finished',finish_reason:'offer_expired'});
    const {sendAutomaticBookingLine}=await import('../features/booking/booking-automatic-line.js');expect(sendAutomaticBookingLine).not.toHaveBeenCalled();
  });

});
