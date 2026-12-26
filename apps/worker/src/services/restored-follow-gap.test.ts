/** 受信でフォロー中へ戻した後、ブロック中に予定時刻が来ていた送信がまとめて届かないこと。実DBで、種類ごとに確かめる。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFollowSendStop, restoreFollowFromContact, updateFriendFollowStatus, wasBeforeRestore } from '@line-crm/db';
import { gapFixture, seedGapBooking } from '../test-utils/gap1.js';
import { processDueReminders } from '../features/booking/booking-reminders.js';
import { processWebinarFollowups } from '../features/webinars/webinar-followups.js';
import { processWebinarNotificationJobs } from '../features/webinars/webinar-notifications.js';
import { processWebinarReminders } from '../features/webinars/webinar-reminders.js';
import { processDueEventReminders } from './event-booking-reminders.js';
import { processDueMeetConsultationReminders } from './meet-consultation-reminders.js';
import { processLiveRankNotices } from './member-rank-live-notices.js';
import { processRankNotices } from './member-ranks.js';
import { processNenDeliveries } from './nen-engagement.js';
import { processVisitStampReminders } from './visit-stamp-reminders.js';

vi.mock('./feature-enforcement.js', async () => ({
  ...await vi.importActual<typeof import('./feature-enforcement.js')>('./feature-enforcement.js'), featureJobCanRun: async () => true,
}));

const MINUTE = 60_000;
const BLOCKED = Date.parse('2026-10-17T00:00:00.000Z');
const IN_GAP = BLOCKED + 60 * MINUTE;
const RESTORED = BLOCKED + 120 * MINUTE;
const AFTER = RESTORED + 3 * MINUTE;
const NOW = new Date(RESTORED + 5 * MINUTE);
const START = '2026-10-17T06:00:00.000Z';
const iso = (at: number) => new Date(at).toISOString();
/** 日本時間の印を付けた形。申込ボタン・日程の画面・申込・登録の時刻は、本番でもこの形で残る。 */
const jst = (at: number) => new Date(at + 9 * 60 * MINUTE).toISOString().replace('Z', '+09:00');
const seconds = (at: number) => Math.floor(at / 1000);

let d: ReturnType<typeof gapFixture>;
beforeEach(() => {
  d = gapFixture();
  vi.useFakeTimers({ toFake: ['Date'] });
  d.raw.exec("UPDATE friends SET last_followed_at='2026-09-01T00:00:00.000Z',created_at='2026-09-01T00:00:00.000Z'");
});
afterEach(() => { vi.useRealTimers(); d.raw.close(); });

type Return = '受信で復元' | 'もう一度友だち追加' | '2回目の復元' | '時刻の無い復元' | '記録の無い人';
async function comeBack(how: Return = '受信で復元'): Promise<void> {
  vi.setSystemTime(BLOCKED);
  await updateFriendFollowStatus(d.db, 'Uf', false, 'a', iso(BLOCKED));
  vi.setSystemTime(RESTORED);
  const restore = async (at: number) => expect(await restoreFollowFromContact(d.db, {
    lineUserId: 'Uf', lineAccountId: 'a', occurredAt: iso(at), firstDelivery: true,
  })).toBe(true);
  if (how === '受信で復元') await restore(RESTORED);
  else if (how === '2回目の復元') {
    // 予定（IN_GAP）を処理しないまま復元し、もう一度ブロックしてから復元する。
    vi.setSystemTime(IN_GAP + MINUTE);
    await restore(IN_GAP + MINUTE);
    await updateFriendFollowStatus(d.db, 'Uf', false, 'a', iso(IN_GAP + 2 * MINUTE));
    vi.setSystemTime(RESTORED);
    await restore(RESTORED);
  } else if (how === '時刻の無い復元') {
    d.raw.exec("UPDATE friends SET last_unfollowed_at=NULL WHERE id='f'");
    await restore(RESTORED);
  } else if (how === '記録の無い人') d.raw.exec("UPDATE friends SET is_following=1 WHERE id='f'");
  else await updateFriendFollowStatus(d.db, 'Uf', true, 'a', iso(RESTORED));
  expect(d.raw.prepare("SELECT is_following f FROM friends WHERE id='f'").get()).toEqual({ f: 1 });
  vi.setSystemTime(NOW);
}
const accepted = () => vi.fn(async (_request: Request) => new Response('{}', { status: 200, headers: { 'x-line-request-id': 'fixture' } }));
const proxy = (proxyDispatch: ReturnType<typeof accepted>) => ({
  now: NOW, proxyBaseUrl: 'https://proxy.invalid', defaultAccessToken: 'fixture', defaultLiffId: 'liff', proxyDispatch,
});
const all = (sql: string) => d.raw.prepare(sql).all();

function webinar(extra = ''): void {
  d.raw.exec(`INSERT INTO webinars(id,account_id,title,slug,status,duration_seconds,created_at,updated_at)
      VALUES('w','a','説明会','demo','active',86400,'2026-09-01','2026-09-01');${extra}`);
}
function followupConfig(): void {
  webinar(`INSERT INTO webinar_followup_configs(webinar_id,enabled_at,stage_enabled_at,booking_menu_id,booking_url)
      VALUES('w','2026-09-01','2026-09-01','menu','https://example.test/book');
    INSERT INTO forms(id,name) VALUES('form','申込');
    INSERT INTO webinar_ctas(id,webinar_id,at_seconds,kind,title,button_label,form_id,created_at,updated_at)
      VALUES('cta','w',0,'form','申込','申込','form','2026-09-01','2026-09-01');`);
}

/** 1件だけ作り、処理し、残った状態を返す。due は予定時刻。 */
const kinds: Record<string, { seed(due: number): void; run(send: ReturnType<typeof accepted>): Promise<unknown>; state(): unknown[]; stopped: unknown }> = {
  会員ランクの知らせ: {
    seed: (due) => rankNotice(due),
    run: (send) => processLiveRankNotices(d.db, NOW, { transmit: async () => { await send(new Request('https://proxy.invalid')); } }),
    state: () => all('SELECT status FROM member_rank_notices'), stopped: { status: 'skipped_blocked' },
  },
  NENの案内: {
    seed: (due) => {
      d.raw.exec(`INSERT OR REPLACE INTO nen_campaign_settings(campaign_key,label,category,title,body_text,created_at,updated_at)
        VALUES('column','コラム','column','題名','本文','2026-01-01','2026-01-01')`);
      d.raw.prepare(`INSERT INTO nen_delivery_jobs(id,campaign_key,friend_id,line_account_id,source_key,payload,campaign_snapshot,scheduled_at,created_at,updated_at)
        VALUES('job','column','f','a','column:1','{}',?,?,'2026-01-01','2026-01-01')`).run(JSON.stringify({
        campaign_key: 'column', label: 'コラム', category: 'column', delay_days: 0, delivery_time: '10:00', is_enabled: 1, title: '題名', body_text: '本文',
      }), iso(due).slice(0, 19).replace('T', ' '));
    },
    run: (send) => processNenDeliveries(d.db, proxy(send)),
    state: () => all('SELECT status,last_error FROM nen_delivery_jobs'), stopped: { status: 'skipped', last_error: 'friend_unavailable' },
  },
  来店スタンプの期限: {
    seed: (due) => {
      d.raw.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,created_at,updated_at) VALUES('card','t','カード',?,1,'2026-09-01','2026-09-01')`)
        .run(JSON.stringify({ mode: 'visit', amountUnit: 1000, maxPerVisit: 10, firstVisitBonus: 0, expiryMonths: 6, timezone: 'Asia/Tokyo', multipliers: [], rankMultipliers: [], rewards: [], expiryReminder: 'day_before' }));
      d.raw.exec("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES('card','a')");
      d.raw.prepare("INSERT INTO visit_stamp_wallets(card_id,friend_id,balance,expires_at) VALUES('card','f',1,?)").run(iso(due + 24 * 60 * MINUTE));
    },
    run: (send) => processVisitStampReminders(d.db, proxy(send)),
    state: () => all('SELECT status,error_code FROM notification_deliveries'), stopped: { status: 'excluded', error_code: 'friend_not_following' },
  },
  ウェビナーの通知: {
    seed: (due) => {
      webinar(`INSERT INTO webinar_notification_settings(webinar_id,created_at,updated_at) VALUES('w','2026-09-01','2026-09-01');
        INSERT INTO webinar_registrations(id,webinar_id,friend_id,session_start_at,created_at) VALUES('reg','w','f',${seconds(Date.parse(START))},'2026-09-01');`);
      d.raw.prepare(`INSERT INTO webinar_notification_jobs(id,webinar_id,registration_id,friend_id,session_start_at,settings_version,kind,scheduled_at,next_retry_at,line_retry_key,created_at,updated_at)
        SELECT 'n','w','reg','f',?,version,'day_before',?,?,'retry-1','2026-09-01','2026-09-01' FROM webinar_notification_settings`)
        .run(seconds(Date.parse(START)), seconds(due), seconds(due));
    },
    run: (send) => processWebinarNotificationJobs(d.db, proxy(send)),
    state: () => all('SELECT status,last_error_code FROM webinar_notification_jobs'), stopped: { status: 'skipped', last_error_code: 'friend_not_following' },
  },
  ウェビナー開始前の案内: {
    seed: (due) => webinar(`INSERT INTO webinar_registrations(id,webinar_id,friend_id,session_start_at,created_at)
      VALUES('reg','w','f',${seconds(due) + 300},'2026-09-01');`),
    run: (send) => processWebinarReminders(d.db, proxy(send)),
    state: () => all('SELECT notified_at IS NOT NULL done FROM webinar_registrations'), stopped: { done: 1 },
  },
};
function rankNotice(due: number): void {
  d.raw.exec(`INSERT INTO tags(id,name,line_account_id) VALUES('rank-tag','ランク','a');
    INSERT INTO member_rank_programs(account_id,status,updated_at) VALUES('a','active','2026-09-01T00:00:00Z');
    INSERT INTO member_rank_tiers(id,account_id,sort,name,threshold,tag_id) VALUES('tier','a',0,'金',0,'rank-tag');
    INSERT INTO account_settings(id,line_account_id,key,value) VALUES('rank-test','a','test_recipients','["f"]');`);
  d.raw.prepare(`INSERT INTO member_rank_notices(id,account_id,friend_id,change_key,kind,tier_id,purpose,messages_json,base_messages_json,scheduled_at)
    VALUES('n','a','f','k','upgrade','tier','notice','[{"type":"text","text":"変更"}]','[{"type":"text","text":"変更"}]',?)`).run(iso(due));
}
const followups: Record<string, (due: number) => void> = {
  日程を選ばなかった人: (due) => d.raw.prepare("INSERT INTO webinar_picker_opens(id,webinar_id,friend_id,opened_at) VALUES('p','w','f',?)").run(jst(due - 30 * MINUTE)),
  見に来なかった人: (due) => d.raw.prepare(`INSERT INTO webinar_registrations(id,webinar_id,friend_id,session_start_at,notified_at,created_at)
    VALUES('reg','w','f',?,'2026-09-01','2026-09-02')`).run(seconds(due - 30 * MINUTE)),
  申込後に予約がない人: (due) => d.raw.prepare("INSERT INTO form_submissions(id,form_id,friend_id,created_at) VALUES('fs','form','f',?)").run(jst(due - 30 * MINUTE)),
  '申込ボタンの30分後': (due) => clicked(due - 30 * MINUTE),
  '申込ボタンの24時間後': (due) => {
    clicked(due - 1440 * MINUTE);
    d.raw.exec(`INSERT INTO webinar_followups(id,webinar_id,friend_id,kind,retry_key,status,created_at,updated_at)
      VALUES('first','w','f','after_30m','first-key','sent','2026-10-16','2026-10-16')`);
  },
};
function clicked(at: number): void {
  d.raw.prepare(`INSERT INTO webinar_viewers(id,webinar_id,friend_id,session_start_at,joined_at,cta_clicked_at) VALUES('v','w','f',1,?,?)`).run(jst(at), jst(at));
}
for (const [name, seed] of Object.entries(followups)) kinds[`ウェビナーの追いかけ：${name}`] = {
  seed: (due) => { followupConfig(); seed(due); },
  run: (send) => processWebinarFollowups(d.db, proxy(send)),
  state: () => [...all('SELECT last_error FROM webinar_journey_followups'), ...all("SELECT last_error FROM webinar_followups WHERE id!='first'")],
  stopped: { last_error: 'friend_not_following' },
};

const BOUNDARY = [['1分前', -MINUTE, 0], ['1分後', MINUTE, 1]] as const;
describe.each(Object.entries(kinds))('受信で復元した後の送信：%s', (_name, kind) => {
  it.each(BOUNDARY)('本番と同じ書式の予定が復元の%sなら、送るのは決まりどおり', async (_when, offset, sent) => {
    kind.seed(RESTORED + offset);
    await comeBack();
    const send = accepted();
    await kind.run(send);
    expect(send).toHaveBeenCalledTimes(sent);
  });
  it.each(['受信で復元', '2回目の復元', '時刻の無い復元'] as const)('%sより前に予定時刻が来た分は送らずに終わり、次の回でも送らない', async (how) => {
    kind.seed(IN_GAP);
    await comeBack(how);
    const send = accepted();
    await kind.run(send);
    expect(kind.state()).toEqual([kind.stopped]);
    await kind.run(send);
    expect(send).not.toHaveBeenCalled();
  });
  it('復元より後の予定は、ふだんどおり1通送る', async () => {
    kind.seed(AFTER);
    await comeBack();
    const send = accepted();
    await kind.run(send);
    expect(send).toHaveBeenCalledOnce();
  });
  it.each(['もう一度友だち追加', '記録の無い人'] as const)('%sの動きは変えない', async (how) => {
    kind.seed(IN_GAP);
    await comeBack(how);
    const send = accepted();
    await kind.run(send);
    expect(send).toHaveBeenCalledOnce();
  });
});

it.each(BOUNDARY)('NENの案内を「今すぐ」にした日本時間の印つきの予定も、復元の%sで分ける', async (_when, offset, sent) => {
  kinds['NENの案内']!.seed(IN_GAP);
  d.raw.prepare('UPDATE nen_delivery_jobs SET scheduled_at=?').run(jst(RESTORED + offset));
  await comeBack();
  const send = accepted();
  await kinds['NENの案内']!.run(send);
  expect(send).toHaveBeenCalledTimes(sent);
});

it('会員ランクの模擬の処理も、ブロック中に過ぎた知らせを送った扱いにしない', async () => {
  rankNotice(IN_GAP);
  await comeBack();
  await processRankNotices(d.db, NOW);
  expect(all('SELECT status FROM member_rank_notices')).toEqual([{ status: 'skipped_blocked' }]);
});

type Slot = 'day' | 'hour';
const reminders: Record<string, { seed(rows: Array<[Slot, number, string?]>): void; run(send: () => void): Promise<unknown>; state(): unknown[] }> = {
  予約: {
    seed: (rows) => {
      seedGapBooking(d, 'bk', 'confirmed', START);
      for (const [slot, due, status = 'pending'] of rows) d.raw.prepare('INSERT INTO booking_reminders(id,booking_id,kind,scheduled_at,status) VALUES(?,?,?,?,?)')
        .run(slot, 'bk', slot === 'day' ? 'day_before' : 'hours_before', iso(due), status);
    },
    run: (send) => processDueReminders(d.db, { now: NOW, sender: async () => send() }),
    state: () => all('SELECT id,status,last_error FROM booking_reminders ORDER BY id'),
  },
  イベント: {
    seed: (rows) => {
      d.raw.exec(`INSERT INTO events(id,line_account_id,name) VALUES('e','a','催し');
        INSERT INTO event_slots(id,event_id,starts_at,ends_at) VALUES('slot','e','${START}','2026-10-17T07:00:00.000Z');
        INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,lock_version) VALUES('eb','a','e','slot','f','confirmed','2026-10-01',1);`);
      for (const [slot, due, status = 'pending'] of rows) d.raw.prepare('INSERT INTO event_booking_reminders(id,booking_id,kind,scheduled_at,status,booking_version) VALUES(?,?,?,?,?,1)')
        .run(slot, 'eb', slot === 'day' ? 'day_before' : 'hours_before', iso(due), status);
    },
    run: (send) => processDueEventReminders(d.db, { now: NOW, sender: async () => send() }),
    state: () => all('SELECT id,status,last_error FROM event_booking_reminders ORDER BY id'),
  },
  Meet: {
    seed: (rows) => {
      d.raw.exec(`INSERT INTO meet_consultations(id,external_event_id,friend_id,title,starts_at,ends_at,meet_url)
        VALUES('m','ext','f','相談','${START}','2026-10-17T07:00:00.000Z','https://meet.google.com/abc-defg-hij');`);
      for (const [slot, due, status = 'pending'] of rows) d.raw.prepare(`INSERT INTO meet_consultation_notification_runs
        (id,consultation_id,line_account_id,friend_id,recipient_id,starts_at,ends_at,meet_url,kind,scheduled_at,retry_key,status)
        VALUES(?,'m','a','f','Uf',?,'2026-10-17T07:00:00.000Z','https://meet.google.com/abc-defg-hij',?,?,?,?)`)
        .run(slot, START, slot === 'day' ? 'day_before' : 'hour_before', iso(due), `key-${slot}`, status);
    },
    run: (send) => processDueMeetConsultationReminders(d.db, { ...proxy(vi.fn(async () => { send(); return new Response('{}', { status: 200 }); })) }),
    state: () => all('SELECT id,status,last_error FROM meet_consultation_notification_runs ORDER BY id'),
  },
};
const dropped = { id: 'day', status: 'cancelled', last_error: 'friend_not_following' };
describe.each(Object.entries(reminders))('受信で復元した後の開始前の案内：%s', (_name, kind) => {
  async function run(rows: Array<[Slot, number, string?]>, how?: Return) {
    kind.seed(rows);
    await comeBack(how);
    const send = vi.fn();
    await kind.run(send);
    await kind.run(send);
    return { sent: send.mock.calls.length, rows: kind.state() };
  }
  it.each(['受信で復元', '2回目の復元', '時刻の無い復元'] as const)('%s：2通とも過ぎていたら、開始にいちばん近い1通だけを送る', async (how) => {
    const result = await run([['day', IN_GAP - 30 * MINUTE], ['hour', IN_GAP]], how);
    expect(result).toEqual({ sent: 1, rows: [dropped, { id: 'hour', status: 'sent', last_error: null }] });
  });
  it.each(BOUNDARY)('これから届く分がある時、予定が復元の%sの分を送るのは決まりどおり', async (_when, offset, sent) => {
    const result = await run([['day', RESTORED + offset], ['hour', RESTORED + 60 * MINUTE]]);
    expect(result).toEqual({ sent, rows: [sent ? { id: 'day', status: 'sent', last_error: null } : dropped, { id: 'hour', status: 'pending', last_error: null }] });
  });
  it('2通が同じ時刻でも、開始前の1通だけを送る', async () => {
    const result = await run([['day', IN_GAP], ['hour', IN_GAP]]);
    expect(result).toEqual({ sent: 1, rows: [dropped, { id: 'hour', status: 'sent', last_error: null }] });
  });
  it('これから届く分があれば、過ぎた分は送らない', async () => {
    const result = await run([['day', IN_GAP], ['hour', RESTORED + 60 * MINUTE]]);
    expect(result).toEqual({ sent: 0, rows: [dropped, { id: 'hour', status: 'pending', last_error: null }] });
  });
  it('近い分がもう送信済みなら、過ぎた分は送らない', async () => {
    const result = await run([['day', IN_GAP], ['hour', IN_GAP + 30 * MINUTE, 'sent']]);
    expect(result).toEqual({ sent: 0, rows: [dropped, { id: 'hour', status: 'sent', last_error: null }] });
  });
  it.each([['1通しか無い', []], ['近い分が取り消し済み', [['hour', IN_GAP + 30 * MINUTE, 'cancelled']]]] as Array<[string, Array<[Slot, number, string]>]>)(
    '%s時は、過ぎた1通を送る', async (_case, more) => {
      const result = await run([['day', IN_GAP], ...more]);
      expect(result).toMatchObject({ sent: 1, rows: [{ id: 'day', status: 'sent' }, ...more.map(() => ({ id: 'hour', status: 'cancelled' }))] });
    });
  it.each(['もう一度友だち追加', '記録の無い人'] as const)('%sには、今までどおり2通送る', async (how) => {
    expect((await run([['day', IN_GAP], ['hour', IN_GAP + 30 * MINUTE]], how)).sent).toBe(2);
  });
});

it('復元の後に作った予定は、時刻がもう過ぎていても今までどおり送る', async () => {
  const created = iso(RESTORED + MINUTE);
  for (const [name, table] of [['NENの案内', 'nen_delivery_jobs'], ['ウェビナーの通知', 'webinar_notification_jobs']] as const) {
    kinds[name]!.seed(IN_GAP);
    d.raw.prepare(`UPDATE ${table} SET created_at=?`).run(created);
  }
  d.raw.prepare(`INSERT INTO webinar_registrations(id,webinar_id,friend_id,session_start_at,created_at) VALUES('late','w','f',?,?)`).run(seconds(IN_GAP) + 300, created);
  await comeBack();
  for (const name of ['NENの案内', 'ウェビナーの通知']) {
    const send = accepted();
    await kinds[name]!.run(send);
    expect(send, name).toHaveBeenCalledOnce();
  }
  // 通知の設定が無いウェビナーだけが、開始前の案内の対象になる。
  d.raw.exec("DELETE FROM webinar_notification_jobs; DELETE FROM webinar_notification_settings");
  const send = accepted();
  await kinds['ウェビナー開始前の案内']!.run(send);
  expect(send).toHaveBeenCalledOnce();
});

describe('最新の復元より前かの判定', () => {
  const due = (at: number | null, created?: number) => wasBeforeRestore(d.db, 'f', at === null ? null : iso(at), created === undefined ? null : iso(created));
  it('ちょうどの時刻までを前とし、後と予定なしは含めない。ブロックより前の予定も前に入れる', async () => {
    await comeBack();
    expect([await due(BLOCKED - 1000), await due(RESTORED), await due(RESTORED + 1000), await due(null)]).toEqual([true, true, false, false]);
  });
  it('作った時刻を渡すと、復元の後に作った予定だけを外す', async () => {
    await comeBack();
    expect([await due(IN_GAP, BLOCKED), await due(IN_GAP, RESTORED + 1000)]).toEqual([true, false]);
  });
  it('復元の記録が無い人は、ブロックの記録があっても当てはめない', async () => {
    await comeBack('記録の無い人');
    expect(await due(IN_GAP)).toBe(false);
  });
  it('復元の後に本物の友だち追加が届いた人は、ブロック中の予定も今までどおりに扱う', async () => {
    await comeBack();
    expect(await due(IN_GAP)).toBe(true);
    await updateFriendFollowStatus(d.db, 'Uf', true, 'a', iso(RESTORED + 1000));
    expect(await due(IN_GAP)).toBe(false);
  });
  it('復元の後にもう一度友だち追加した人と、別の人には当てはめない', async () => {
    await comeBack();
    expect(await wasBeforeRestore(d.db, 'f2', iso(IN_GAP))).toBe(false);
    await updateFriendFollowStatus(d.db, 'Uf', false, 'a', iso(AFTER));
    await updateFriendFollowStatus(d.db, 'Uf', true, 'a', iso(AFTER + 1000));
    expect(await due(IN_GAP)).toBe(false);
  });
});

it('独立レビュー：ブロック時刻が空の人も復元後に古いフォローの案内を再開しない', async () => {
  d.raw.exec("UPDATE friends SET is_following=0,last_unfollowed_at=NULL WHERE id='f'");
  vi.setSystemTime(RESTORED);
  expect(await restoreFollowFromContact(d.db, { lineUserId:'Uf', lineAccountId:'a', occurredAt:iso(RESTORED), firstDelivery:true })).toBe(true);
  const result=await getFollowSendStop(d.db,{lineAccountId:'a',friendId:'f',eventId:null,occurredAt:iso(BLOCKED-1000)});
  expect(result.stop).toBe('friend_blocked');
});

it('独立レビュー：最初のブロック中に来た予定は、処理される前にもう一度ブロックと復元があっても送らない', async () => {
  rankNotice(IN_GAP);
  await comeBack();
  vi.setSystemTime(RESTORED+1000);
  expect(await updateFriendFollowStatus(d.db,'Uf',false,'a',iso(RESTORED+1000))).toBe(true);
  vi.setSystemTime(RESTORED+2000);
  expect(await restoreFollowFromContact(d.db,{lineUserId:'Uf',lineAccountId:'a',occurredAt:iso(RESTORED+2000),firstDelivery:true})).toBe(true);
  vi.setSystemTime(NOW);
  const send=accepted();
  await processLiveRankNotices(d.db,NOW,{transmit:async()=>{await send(new Request('https://proxy.invalid'));}});
  expect(send).not.toHaveBeenCalled();
  expect(all('SELECT status FROM member_rank_notices')).toEqual([{status:'skipped_blocked'}]);
});

it('独立レビュー：予約の貸出中の古い案内は取り消さない', async () => {
  reminders['予約'].seed([['day',IN_GAP],['hour',RESTORED+60*MINUTE]]);
  await comeBack();
  d.raw.prepare("UPDATE booking_reminders SET sent_at=?,retry_count=1 WHERE id='day'").run(NOW.toISOString());
  const send=vi.fn();
  await reminders['予約'].run(send);
  expect(send).not.toHaveBeenCalled();
  expect(reminders['予約'].state()).toEqual([{id:'day',status:'pending',last_error:null},{id:'hour',status:'pending',last_error:null}]);
});

it('独立レビュー：イベントの実行権を持つ古い案内は取り消さない', async () => {
  reminders['イベント'].seed([['day',IN_GAP],['hour',RESTORED+60*MINUTE]]);
  await comeBack();
  d.raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,lease_owner,lease_expires_at,retry_key,created_at,updated_at)
    VALUES('line:a','event_reminder','day','send','running','owner',?,'key',?,?)`).run(NOW.getTime()+60000,NOW.getTime(),NOW.getTime());
  const send=vi.fn();
  await reminders['イベント'].run(send);
  expect(send).not.toHaveBeenCalled();
  expect(reminders['イベント'].state()).toEqual([{id:'day',status:'pending',last_error:null},{id:'hour',status:'pending',last_error:null}]);
});

it('独立レビュー：Meetの送信を開始した古い案内は、新しい近い案内が増えても取り消さない', async () => {
  reminders['Meet'].seed([['day',IN_GAP]]);
  await comeBack();
  let started!: () => void;
  let release!: () => void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const sender=vi.fn(async () => { started(); await hold; return new Response('{}',{status:200}); });
  const first=processDueMeetConsultationReminders(d.db,proxy(sender));
  try {
    await Promise.race([ready,first.then(()=>{throw new Error('送信を開始せず終了');})]);
    d.raw.prepare(`INSERT INTO meet_consultation_notification_runs
      (id,consultation_id,line_account_id,friend_id,recipient_id,starts_at,ends_at,meet_url,kind,scheduled_at,retry_key,status)
      VALUES('hour','m','a','f','Uf',?,'2026-10-17T07:00:00.000Z','https://meet.google.com/abc-defg-hij','hour_before',?,'key-hour','pending')`).run(START,iso(RESTORED+60*MINUTE));
    const second=vi.fn(async()=>new Response('{}',{status:200}));
    await processDueMeetConsultationReminders(d.db,proxy(second));
    expect(second).not.toHaveBeenCalled();
    const row=d.raw.prepare("SELECT status,last_error FROM meet_consultation_notification_runs WHERE id='day'").get();
    expect(row).not.toMatchObject({status:'cancelled',last_error:'friend_not_following'});
  } finally {release();await first;}
  expect(reminders['Meet'].state()).toMatchObject([{id:'day',status:'sent',last_error:null},{id:'hour',status:'pending',last_error:null}]);
});

it('独立レビュー：終了済みのウェビナー追いかけは本物のフォローで期間の判定が外れても再送しない', async () => {
  followupConfig();
  clicked(IN_GAP-30*MINUTE);
  await comeBack();
  const send=accepted();
  await processWebinarFollowups(d.db,proxy(send));
  expect(all("SELECT last_error FROM webinar_followups WHERE kind='after_30m'")).toEqual([{last_error:'friend_not_following'}]);
  await updateFriendFollowStatus(d.db,'Uf',true,'a',iso(RESTORED+1000));
  expect(await wasBeforeRestore(d.db,'f',iso(IN_GAP))).toBe(false);
  await processWebinarFollowups(d.db,proxy(send));
  expect(send).not.toHaveBeenCalled();
  expect(all("SELECT last_error FROM webinar_followups WHERE kind='after_30m'")).toEqual([{last_error:'friend_not_following'}]);
});

it('独立レビュー：時刻が空だったブロックを復元した後、復元より前の時刻を持つ本物の新しいフォローが遅着しても案内を止めない', async () => {
  d.raw.exec("UPDATE friends SET is_following=0,last_unfollowed_at=NULL WHERE id='f'");
  vi.setSystemTime(RESTORED);
  expect(await restoreFollowFromContact(d.db, {lineUserId:'Uf',lineAccountId:'a',occurredAt:iso(RESTORED-2000),firstDelivery:true})).toBe(true);
  expect(await wasBeforeRestore(d.db, 'f', iso(IN_GAP))).toBe(true);
  vi.setSystemTime(RESTORED+1000);
  expect(await updateFriendFollowStatus(d.db,'Uf',true,'a',iso(RESTORED-1000))).toBe(true);
  expect((await getFollowSendStop(d.db,{lineAccountId:'a',friendId:'f',eventId:null,occurredAt:iso(RESTORED-1000)})).stop).toBeNull();
});
