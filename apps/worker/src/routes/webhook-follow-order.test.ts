/** フォローと、メッセージ・LIFF の登録・別のフォロー・ブロックの届く順番。本物の受信口と DB で確かめ、LINE だけ差し替える。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createScheduledChatSend, enrollFriendInScenario, jstNow, markFriendAddEventRouting, publishScenarioVersion, recoverStuckDeliveries, upsertFriend } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const line = vi.hoisted(() => ({
  getProfile: vi.fn(), replyMessage: vi.fn(), replyMessageWithRequestId: vi.fn(), pushMessage: vi.fn(),
}));
vi.mock('@line-crm/line-sdk', async () => ({
  ...await vi.importActual<typeof import('@line-crm/line-sdk')>('@line-crm/line-sdk'),
  verifySignature: vi.fn(async (secret: string) => secret === 'sa'),
  LineClient: vi.fn().mockImplementation(function () { return line; }),
}));
vi.mock('../services/event-bus.js', () => ({
  fireEvent: vi.fn().mockResolvedValue(undefined),
  logOutgoingMessage: vi.fn().mockResolvedValue(undefined),
}));
import { fireEvent } from '../services/event-bus.js';
import { webhook } from './webhook.js';
import { processReminderDeliveries } from '../services/reminder-delivery.js';
import { processDueScheduledChatSends } from '../services/scheduled-chat-sends.js';
import { processStepDeliveries } from '../services/step-delivery.js';

let item: SqliteD1;
let at: number;
beforeEach(async () => {
  item = createTestD1();
  at = Date.now() - 60_000;
  vi.clearAllMocks();
  // 紹介リンクの記録を待つ 200ms の繰り返しは、この試験では待たない。
  const wait = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((work: () => void, ms?: number) => wait(work, ms === 200 ? 0 : ms)) as typeof setTimeout);
  line.getProfile.mockResolvedValue({ displayName: '花子' });
  line.replyMessage.mockResolvedValue(undefined);
  line.pushMessage.mockResolvedValue(undefined);
  item.raw.exec(`
    INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,is_active)
      VALUES ('a','ca','店A','ta','sa',1),('b','cb','店B','tb','sb',1);
    INSERT INTO scenarios (id,name,trigger_type,is_active,delivery_mode,allow_concurrent,line_account_id)
      VALUES ('s','初回案内','friend_add',1,'relative',1,'a');
    INSERT INTO scenario_steps (id,scenario_id,step_order,delay_minutes,message_type,message_content)
      VALUES ('s1','s',0,0,'text','ようこそ');
    INSERT INTO friend_add_rules (id,line_account_id,friend_kind,name,priority,is_unknown_route_fallback,status,current_version_id,created_at,updated_at)
      VALUES ('r','a','first_time','初回案内',1,1,'published','v','2026-09-01T00:00:00.000','2026-09-01T00:00:00.000');
  `);
  item.raw.prepare(`INSERT INTO friend_add_rule_versions (id,rule_id,version_number,definition_snapshot,status) VALUES ('v','r',1,?,'published')`)
    .run(JSON.stringify({
      routeIds: [], scenarioId: 's', messageType: 'scenario', messageText: '', timing: 'immediate', actions: [], friendCondition: '',
      activeFrom: null, activeUntil: null, weekdays: [], timeWindows: [], resendSuppressionHours: 24,
    }));
  await publishScenarioVersion(item.db, 's', { staffId: null, idempotencyKey: 'seed' });
});
afterEach(() => { vi.restoreAllMocks(); item.raw.close(); });

const event = (type: string, id: string, after = 0, extra: object = {}) => ({
  type, webhookEventId: id, timestamp: at + after, source: { type: 'user', userId: 'U1' }, replyToken: `reply-${id}`,
  mode: 'active', deliveryContext: { isRedelivery: false }, ...(type === 'follow' ? { follow: { isUnblocked: false } } : {}), ...extra,
});
const follow = (id = 'follow', after = 0) => event('follow', id, after);
const message = (after = 2000) => event('message', 'message', after, { message: { type: 'text', id: 'm1', text: 'こんにちは' } });
async function post(value: object, db: D1Database = item.db): Promise<void> {
  const app = new Hono();
  app.route('/', webhook);
  const waitUntil = vi.fn();
  const response = await app.request('/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Line-Signature': 'x'.repeat(44) },
    body: JSON.stringify({ destination: 'bot', events: [value] }),
  }, { DB: db, LINE_CHANNEL_SECRET: 'sa', LINE_CHANNEL_ACCESS_TOKEN: 'ta' }, { waitUntil, passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext);
  expect(response.status).toBe(200);
  await waitUntil.mock.calls[0]?.[0];
}
const liff = (accountId = 'a') => upsertFriend(item.db, { lineUserId: 'U1', lineAccountId: accountId, displayName: 'LIFF' });

/** pattern に当たる SQL の直前に、1回だけ work を割り込ませる。 */
function before(pattern: RegExp, work: () => unknown): D1Database {
  const queries = new WeakMap<object, string>();
  let done = false;
  const run = async (sqls: string[]) => {
    if (!done && sqls.some((sql) => pattern.test(sql))) { done = true; await work(); }
  };
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const proxy = new Proxy(statement, { get(target, key) {
      const value = Reflect.get(target, key);
      if (key === 'bind') return (...args: unknown[]) => wrap(target.bind(...args), sql);
      if (typeof value !== 'function') return value;
      return Object.assign(async (...args: unknown[]) => { await run([sql]); return value(...args); }, { sync: value.sync });
    } });
    queries.set(proxy, sql);
    return proxy;
  };
  return new Proxy(item.db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql);
    if (key === 'batch') return async (items: D1PreparedStatement[]) => {
      await run(items.map((statement) => queries.get(statement) ?? ''));
      return target.batch(items);
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
const FRIEND_INSERT = /^\s*INSERT INTO friends\b/;
const ORDER_CHECK = /AS allowed/;
const MILEAGE = /INTO (?:mileage|activity_mileage)\w*/;
const LEDGER_INSERT = /INTO friend_add_events/;

const count = (table: string) => (item.raw.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
const started = () => ({
  greeting: line.replyMessage.mock.calls.length + line.pushMessage.mock.calls.length,
  ledger: count('friend_add_events'),
  scenario: count('friend_scenarios'),
});
const once = { greeting: 1, ledger: 1, scenario: 1 };
const none = { greeting: 0, ledger: 0, scenario: 0 };
const receipt = (id = 'follow') => (item.raw.prepare('SELECT status FROM line_webhook_events WHERE webhook_event_id=?').get(id) as { status: string }).status;
const lastFollowed = () => (item.raw.prepare("SELECT last_followed_at v FROM friends WHERE line_account_id='a'").get() as { v: string }).v;

describe('フォローより先に、メッセージや LIFF が友だちの行を作った時', () => {
  it.each([
    ['同じ時刻のメッセージが割り込む', () => post(message(0)), true],
    ['2秒後のメッセージが割り込む', () => post(message()), true],
    ['LIFF の登録が割り込む', () => liff(), true],
    ['同じ時刻のメッセージが先に終わる', () => post(message(0)), false],
    ['2秒後のメッセージが先に終わる', () => post(message()), false],
    ['LIFF の登録が先に終わる', () => liff(), false],
  ] as const)('%s時も、あいさつ・台帳・シナリオを1回だけ始める', async (_name, other, overlaps) => {
    if (!overlaps) await other();
    await post(follow(), overlaps ? before(FRIEND_INSERT, other) : item.db);
    expect(started()).toEqual(once);
    expect(receipt()).toBe('succeeded');
    await post(follow());
    expect(started()).toEqual(once);
    expect(count('friends')).toBe(1);
  });
  it('前にフォローしてブロックした人が、LIFF の登録の後に追加し直しても続きへ進む', async () => {
    await post(follow('older', -20_000));
    await post(event('unfollow', 'block', -10_000));
    await liff();
    await post(follow());
    expect(item.raw.prepare('SELECT webhook_event_id id,friend_kind kind FROM friend_add_events ORDER BY occurred_at').all())
      .toEqual([{ id: 'older', kind: 'first_time' }, { id: 'follow', kind: 'returning' }]);
  });
  it('続きへ進んでも、最後のフォロー日時を古い時刻へ戻さない', async () => {
    await liff();
    const saved = lastFollowed();
    await post(follow());
    expect(started()).toEqual(once);
    expect(lastFollowed()).toBe(saved);
  });
  it('あいさつを送った後に止まってやり直しても、2通目を送らない', async () => {
    await liff();
    await post(follow(), before(/UPDATE line_webhook_events[\s\S]*succeeded/, () => { throw new Error('stopped'); }));
    expect(started()).toEqual(once);
    expect(receipt()).toBe('failed');
    await post(follow());
    expect(started()).toEqual(once);
    expect(receipt()).toBe('succeeded');
  });
  it('ほかの店の新しいフォローとブロックでは止まらない', async () => {
    const own = await liff();
    const other = await liff('b');
    const newer = new Date(at + 30_000).toISOString();
    item.raw.prepare('UPDATE friends SET last_unfollowed_at=? WHERE id=?').run(newer, other.id);
    const add = item.raw.prepare(`INSERT INTO friend_add_events (id,line_account_id,friend_id,webhook_event_id,friend_kind,occurred_at) VALUES (?,'b',?,?,'first_time',?)`);
    add.run('e1', other.id, 'other-1', newer);
    add.run('e2', own.id, 'other-2', newer);
    await post(follow());
    expect(started()).toEqual({ ...once, ledger: 3 });
  });
  it('同じ店の別の人の新しいフォローでは止まらない', async () => {
    await liff();
    const other = await upsertFriend(item.db, { lineUserId: 'U2', lineAccountId: 'a' });
    item.raw.prepare(`INSERT INTO friend_add_events (id,line_account_id,friend_id,webhook_event_id,friend_kind,occurred_at) VALUES ('e','a',?,'other','first_time',?)`)
      .run(other.id, new Date(at + 30_000).toISOString());
    await post(follow());
    expect(started()).toEqual({ ...once, ledger: 2 });
  });
});

describe('続きへ進まない時', () => {
  it('本当に新しいフォローが先に済んでいたら、遅れて届いた古いフォローでは何もしない', async () => {
    await post(follow('newer', 2000));
    expect(started()).toEqual(once);
    await post(follow());
    expect(started()).toEqual(once);
    expect(receipt()).toBe('succeeded');
  });
  it('新しいフォローが台帳に残る前に古いフォローが進んでも、あいさつは1回だけ', async () => {
    await post(follow('newer', 2000), before(LEDGER_INSERT, () => post(follow())));
    expect(started()).toMatchObject({ greeting: 1, scenario: 1 });
  });
  it('より新しいブロックの後に LIFF がフォロー中へ戻していても、古いフォローでは送らない', async () => {
    await post(event('unfollow', 'block', 2000));
    await liff();
    expect(item.raw.prepare('SELECT is_following f FROM friends').get()).toEqual({ f: 1 });
    await post(follow());
    expect(started()).toEqual(none);
  });
  it.each(['読めない時刻', '2026-13-45T99:99:99'])('ブロックの時刻が「%s」なら、新しいブロックとみなして送らない', async (stamp) => {
    await liff();
    item.raw.prepare('UPDATE friends SET last_unfollowed_at=?').run(stamp);
    await post(follow());
    expect(started()).toEqual(none);
  });
  it('台帳の時刻が読めなければ、新しいフォローとみなして送らない', async () => {
    const friend = await liff();
    item.raw.prepare(`INSERT INTO friend_add_events (id,line_account_id,friend_id,webhook_event_id,friend_kind,occurred_at) VALUES ('e','a',?,'other','first_time','不明')`).run(friend.id);
    await post(follow());
    expect(started()).toEqual({ ...none, ledger: 1 });
  });
  it('確かめる直前にブロック中へ変わったら、記録が無くても送らない', async () => {
    await liff();
    await post(follow(), before(ORDER_CHECK, () => item.raw.exec('UPDATE friends SET is_following=0')));
    expect(started()).toEqual(none);
  });
  it.each([
    ['台帳を読めない', () => { throw new Error('D1_ERROR: unavailable'); }],
    ['友だちの行がほかの店へ移っている', () => item.raw.exec("UPDATE friends SET line_account_id='b'")],
  ] as const)('%s時は成功と記録せず、戻ればやり直しで1回だけ始める', async (_name, broken) => {
    await liff();
    await post(follow(), before(ORDER_CHECK, broken));
    expect(started()).toEqual(none);
    expect(receipt()).toBe('failed');
    item.raw.exec("UPDATE friends SET line_account_id='a'");
    await post(follow());
    expect(started()).toEqual(once);
    expect(receipt()).toBe('succeeded');
  });
});

const stopped = () => { throw new Error('stopped'); };
const steps = () => (item.raw.prepare("SELECT step_key k FROM workflow_steps WHERE status NOT IN ('succeeded','canceled') ORDER BY k").all() as Array<{ k: string }>).map((row) => row.k);
const ledger = (id = 'follow') => item.raw.prepare('SELECT routing_status status,error_code reason,delivery_count sent FROM friend_add_events WHERE webhook_event_id=?').get(id);
const newerFollow = (sent: boolean) => item.raw.prepare(`INSERT INTO friend_add_events (id,line_account_id,friend_id,webhook_event_id,friend_kind,occurred_at,routing_status,delivery_count)
  SELECT 'n','a',id,'newer','returning',?,?,? FROM friends WHERE line_account_id='a'`).run(new Date(at + 5000).toISOString(), sent ? 'completed' : 'suppressed', sent ? 1 : 0);

describe('途中で止まった受信をやり直す時', () => {
  it.each(['LIFF が先に作った行', '普通のフォロー'])('%s：あいさつの後に止まり、ブロックされてからやり直しても、残りを終えて送った記録を残す', async (kind) => {
    if (kind !== '普通のフォロー') await liff();
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(follow());
    expect({ ...started(), receipt: receipt() }).toEqual({ ...once, receipt: 'failed' });
    const sent = ledger();
    expect(sent).toMatchObject({ status: 'completed', sent: 1 });
    await post(event('unfollow', 'block', 90_000));
    await post(follow());
    expect(started()).toEqual(once);
    expect(ledger()).toEqual(sent);
    expect(vi.mocked(fireEvent).mock.calls.filter(([, type]) => type === 'friend_add')).toHaveLength(2);
    expect({ receipt: receipt(), left: steps() }).toEqual({ receipt: 'succeeded', left: [] });
  });
  it('ブロックが無くても、やり直しで送った記録を「送らなかった」に書き換えない', async () => {
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(follow());
    await post(follow());
    expect(ledger()).toMatchObject({ status: 'completed', sent: 1 });
    expect({ ...started(), receipt: receipt() }).toEqual({ ...once, receipt: 'succeeded' });
  });
  it('再送を抑える時間が0の設定でも、やり直しで2通目を送らない', async () => {
    item.raw.exec(`UPDATE friend_add_rule_versions SET status='retired' WHERE id='v';
      INSERT INTO friend_add_rule_versions (id,rule_id,version_number,definition_snapshot,status)
      SELECT 'v2',rule_id,2,json_set(definition_snapshot,'$.resendSuppressionHours',0),'published' FROM friend_add_rule_versions WHERE id='v';
      UPDATE friend_add_rules SET current_version_id='v2'`);
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(follow());
    await post(follow());
    expect(started()).toEqual(once);
  });
  it('マイルの所で止まり、ブロックされてからやり直すと、残りを終えて「ブロック中」と残し、送らない', async () => {
    await liff();
    await post(follow(), before(MILEAGE, stopped));
    expect({ ...started(), receipt: receipt() }).toEqual({ ...none, ledger: 1, receipt: 'failed' });
    await post(event('unfollow', 'block', 90_000));
    await post(follow());
    expect(started()).toEqual({ ...none, ledger: 1 });
    expect(ledger()).toEqual({ status: 'suppressed', reason: 'friend_blocked', sent: 0 });
    expect({ receipt: receipt(), left: steps(), claims: count('friend_add_send_claims') }).toEqual({ receipt: 'succeeded', left: [], claims: 0 });
    expect(vi.mocked(fireEvent).mock.calls.filter(([, type]) => type === 'friend_add')).toHaveLength(1);
  });
  it('送った後、台帳を確定する前に止まり、ブロックされてからやり直しても、送れた数を残す', async () => {
    await post(follow(), before(/SET routing_status = CASE/, stopped));
    expect(started().greeting).toBe(1);
    item.raw.exec("UPDATE friends SET is_following=0; DELETE FROM friend_add_send_claims; UPDATE line_webhook_events SET status='failed'; UPDATE workflow_steps SET status='failed' WHERE step_key IN ('__run','fireEvent:4')");
    await post(follow());
    expect(started()).toEqual(once);
    expect(ledger()).toEqual({ status: 'completed', reason: null, sent: 1 });
  });
  it('前の送信が届いたか分からない時は、その後にブロックされても「送達不明」と残す', async () => {
    await liff();
    await post(follow(), before(MILEAGE, stopped));
    item.raw.prepare(`INSERT INTO friend_add_send_claims (line_account_id,friend_id,event_id,generation,claimed_at,dispatched_at)
      SELECT 'a',friend_id,id,1,?,? FROM friend_add_events`).run('2026-01-01T00:00:00.000+09:00', jstNow());
    item.raw.exec('UPDATE friends SET is_following=0');
    await post(follow());
    expect(started().greeting).toBe(0);
    expect(ledger()).toMatchObject({ reason: 'delivery_unknown' });
  });
  it('送信権を返せないまま止まっても、やり直しで送った記録を書き換えない', async () => {
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(follow(), before(/DELETE FROM friend_add_send_claims/, stopped));
    expect(count('friend_add_send_claims')).toBe(1);
    await post(follow());
    expect(ledger()).toMatchObject({ status: 'completed', sent: 1 });
    expect({ ...started(), receipt: receipt() }).toEqual({ ...once, receipt: 'succeeded' });
  });
  it('「ブロック中」と残した後にフォロー中へ戻っても、やり直しでは送らない', async () => {
    await liff();
    await post(follow(), before(MILEAGE, stopped));
    item.raw.exec('UPDATE friends SET is_following=0');
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(follow());
    item.raw.exec('UPDATE friends SET is_following=1');
    await post(follow());
    expect({ ...started(), receipt: receipt() }).toEqual({ ...none, ledger: 1, receipt: 'succeeded' });
    expect(ledger()).toMatchObject({ reason: 'friend_blocked' });
  });
  it.each([[true, 0, 'newer_follow_sent'], [false, 1, null]] as const)('間に来た新しいフォローが案内を送ったか＝%s なら、やり直しで送るのは %d 通', async (sent, greeting, reason) => {
    await liff();
    await post(follow(), before(MILEAGE, stopped));
    newerFollow(sent);
    await post(follow());
    expect(started()).toMatchObject({ greeting });
    expect(ledger()).toMatchObject({ reason });
    expect({ receipt: receipt(), left: steps() }).toEqual({ receipt: 'succeeded', left: [] });
  });
  it.each([
    ['時刻が読めない', 'a', null, 0, 'newer_follow_sent'],
    ['ほかの店の', 'b', 5000, 1, null],
    ['2日前の', 'a', -172_800_000, 1, null],
  ] as const)('%s送信済みのフォローがある時、やり直しで送るのは決まった数だけ', async (_name, account, after, greeting, reason) => {
    await liff();
    await post(follow(), before(MILEAGE, stopped));
    item.raw.prepare(`INSERT INTO friend_add_events (id,line_account_id,friend_id,webhook_event_id,friend_kind,occurred_at,routing_status,delivery_count)
      SELECT 'n',?,id,'other','returning',?,'completed',1 FROM friends`).run(account, after === null ? '不明' : new Date(at + after).toISOString());
    await post(follow());
    expect(started().greeting).toBe(greeting);
    expect(ledger()).toMatchObject({ reason });
  });
  it('シナリオの登録の後、送る直前にブロックされたら送らない', async () => {
    await post(follow(), before(/INTO friend_scenarios/, () => item.raw.exec('UPDATE friends SET is_following=0')));
    expect(started().greeting).toBe(0);
    expect(ledger()).toEqual({ status: 'suppressed', reason: 'friend_blocked', sent: 0 });
    expect(receipt()).toBe('succeeded');
  });
  it('今もフォロー中かを読めない時は、送らずに「確かめられなかった」と残す', async () => {
    await post(follow(), before(/AS newer/, stopped));
    expect(started()).toEqual({ ...none, ledger: 1 });
    expect(ledger()).toMatchObject({ reason: 'send_claim_unavailable', sent: 0 });
  });
  it('最初の判定で「続けない」とした受信は、やり直しでも続けない', async () => {
    await post(event('unfollow', 'block', 2000));
    await liff();
    await post(follow(), before(/UPDATE line_webhook_events[\s\S]*succeeded/, stopped));
    item.raw.exec('UPDATE friends SET last_unfollowed_at=NULL');
    await post(follow());
    expect({ ...started(), receipt: receipt() }).toEqual({ ...none, receipt: 'succeeded' });
  });
});

describe('店が決まっていない古い行に、遅れてフォローが届いた時', () => {
  const legacy = (following = 1) => item.raw.prepare(`INSERT INTO friends (id,line_user_id,line_account_id,is_following,last_followed_at,created_at,updated_at)
    VALUES ('legacy','U1',NULL,?,?,'2026-01-01T00:00:00.000+09:00','2026-01-01T00:00:00.000+09:00')`).run(following, new Date(at + 10_000).toISOString());
  const rows = () => item.raw.prepare('SELECT id,line_account_id account FROM friends ORDER BY line_account_id').all() as Array<{ id: string; account: string | null }>;
  const CLAIM = /^UPDATE friends SET line_account_id = \?, updated_at/;
  it('自分の店の行として引き取り、1回だけ始める', async () => {
    legacy();
    const saved = new Date(at + 10_000).toISOString();
    await post(follow());
    expect(rows()).toEqual([{ id: 'legacy', account: 'a' }]);
    expect({ ...started(), receipt: receipt() }).toEqual({ ...once, receipt: 'succeeded' });
    expect(lastFollowed()).toBe(saved);
    await post(follow());
    expect(started()).toEqual(once);
  });
  it('ほかの店が先に引き取ったら、その行には触らず自分の店の行を作る', async () => {
    legacy();
    let other: unknown;
    const read = () => item.raw.prepare("SELECT * FROM friends WHERE id='legacy'").get();
    await post(follow(), before(CLAIM, () => { item.raw.exec("UPDATE friends SET line_account_id='b' WHERE id='legacy'"); other = read(); }));
    expect(read()).toEqual(other);
    expect(rows()).toEqual([{ id: expect.not.stringMatching('legacy'), account: 'a' }, { id: 'legacy', account: 'b' }]);
    expect({ ...started(), receipt: receipt() }).toEqual({ ...once, receipt: 'succeeded' });
    expect(item.raw.prepare("SELECT count(*) n FROM friend_add_events WHERE friend_id='legacy'").get()).toEqual({ n: 0 });
  });
  it.each([['引き取る前', CLAIM], ['引き取った後', ORDER_CHECK]] as const)('%sに止まっても、やり直しで1回だけ始める', async (_name, pattern) => {
    legacy();
    await post(follow(), before(pattern, stopped));
    expect({ ...started(), receipt: receipt() }).toEqual({ ...none, receipt: 'failed' });
    await post(follow());
    expect(rows()).toEqual([{ id: 'legacy', account: 'a' }]);
    expect({ ...started(), receipt: receipt(), left: steps() }).toEqual({ ...once, receipt: 'succeeded', left: [] });
  });
  it('どの店の受信か決まらない時は受け付けず、行にも触らない', async () => {
    legacy();
    item.raw.exec("UPDATE line_accounts SET channel_secret='other'");
    await post(follow());
    expect(rows()).toEqual([{ id: 'legacy', account: null }]);
    expect({ ...started(), receipts: count('line_webhook_events') }).toEqual({ ...none, receipts: 0 });
  });
  it('別の統括の店は引き取らず、自分の店の行を作る', async () => {
    legacy();
    item.raw.exec("INSERT INTO tenants (id,name) VALUES ('other','別の統括'); UPDATE line_accounts SET tenant_id='other' WHERE id='a'");
    await post(follow());
    expect(rows()).toEqual([{ id: 'legacy', account: null }, { id: expect.not.stringMatching('legacy'), account: 'a' }]);
    expect({ ...started(), receipt: receipt() }).toEqual({ ...once, receipt: 'succeeded' });
  });
  it('ブロック中の行なら、所属も変えず何も始めない', async () => {
    legacy(0);
    await post(follow());
    expect(rows()).toEqual([{ id: 'legacy', account: null }]);
    expect({ ...started(), receipt: receipt() }).toEqual({ ...none, receipt: 'succeeded' });
  });
});

/** 公開中のルールを書き換える。 */
const changeRule = (values: Record<string, unknown>) => {
  item.raw.prepare(`INSERT INTO friend_add_rule_versions (id,rule_id,version_number,definition_snapshot,status)
    SELECT 'v2',rule_id,2,json_patch(definition_snapshot,?),'draft' FROM friend_add_rule_versions WHERE id='v'`).run(JSON.stringify(values));
  item.raw.exec("UPDATE friend_add_rule_versions SET status='retired' WHERE id='v'; UPDATE friend_add_rule_versions SET status='published' WHERE id='v2'; UPDATE friend_add_rules SET current_version_id='v2'");
};
const textRule = { messageType: 'text', messageText: '本文のあいさつ', scenarioId: '', resendSuppressionHours: 0 };
/** 止まった受信の貸出を終わらせ、すぐやり直せる形にする。 */
const releaseRun = () => item.raw.exec(`UPDATE line_webhook_events SET status='failed' WHERE status!='succeeded';
  UPDATE workflow_steps SET status='failed',lease_owner=NULL,lease_expires_at=NULL WHERE status='running';
  UPDATE workflow_steps SET next_attempt_at=NULL`);
const expireMarks = () => item.raw.exec("UPDATE friend_add_send_claims SET claimed_at='2020-01-01T00:00:00.000+09:00',dispatched_at=CASE WHEN dispatched_at IS NOT NULL THEN '2020-01-01T00:00:00.000+09:00' END");
const cron = async () => {
  item.raw.exec("UPDATE friend_scenarios SET updated_at='2020-01-01T00:00:00.000+09:00' WHERE status='delivering'");
  await recoverStuckDeliveries(item.db);
  await processStepDeliveries(item.db, line as never, 'https://worker.example');
};

describe('どの工程で1回落ちても、やり直しの後に届くのは1通で、記録と合う', () => {
  const points = [
    ['マイルの付与', MILEAGE],
    ['台帳の行の作成', LEDGER_INSERT],
    ['停止したリンクの確かめ', /FROM entry_route_stop_suppressions/],
    ['送信の予約', /INTO friend_add_send_claims/],
    ['送る前の確かめ', /AS newer/],
    ['ルールの読み取り', /r\.id AS rule_id/],
    ['予約の持ち主の確かめ', /UPDATE friend_add_send_claims/],
    ['シナリオの登録', /INTO friend_scenarios/],
    ['送れた数の記録', /SET delivery_count = delivery_count/],
    ['台帳の確定', /SET routing_status = CASE/],
    ['予約の返却', /DELETE FROM friend_add_send_claims/],
    ['友だち追加の知らせ', null],
    ['受信の完了', /UPDATE line_webhook_events[\s\S]*succeeded/],
  ] as const;
  const rules = [['シナリオ', { resendSuppressionHours: 0 }], ['本文だけ', textRule]] as const;
  const later = [['すぐ', () => undefined], ['印の期限が切れた後', expireMarks]] as const;
  const cases = points.flatMap(([point, pattern]) => rules.flatMap(([rule, values]) => later.map(([when, wait]) => ({ point, pattern, rule, values, when, wait }))))
    .filter(({ point, rule }) => !(point === 'シナリオの登録' && rule === '本文だけ'));
  it.each(cases)('$point で落ちる・$rule・$whenやり直す', async ({ pattern, values, wait }) => {
    changeRule(values);
    if (!pattern) vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(follow(), pattern ? before(pattern, stopped) : item.db);
    expect(started().greeting).toBeLessThanOrEqual(1);
    for (let retry = 0; retry < 2; retry += 1) {
      releaseRun();
      wait();
      await post(follow());
    }
    const sent = started().greeting;
    const saved = ledger() as { status: string; sent: number };
    // 登録の後に止まった時は、残りの1通を定期配信が送る。
    expect(saved).toMatchObject(sent ? { status: 'completed', sent: 1 } : { status: 'partial_failed', sent: 0 });
    await cron();
    expect(started().greeting).toBe(1);
    expect({ receipt: receipt(), left: steps() }).toEqual({ receipt: 'succeeded', left: [] });
  });
});

describe('送れた記録と、確かめられなかった記録', () => {
  it('確かめに失敗した受信は成功にせず、その間にブロックされたら、やり直しで「ブロック中」と決める', async () => {
    await post(follow(), before(/AS newer/, stopped));
    expect(ledger()).toEqual({ status: 'partial_failed', reason: 'send_claim_unavailable', sent: 0 });
    expect({ receipt: receipt(), claims: count('friend_add_send_claims') }).toEqual({ receipt: 'failed', claims: 0 });
    item.raw.exec('UPDATE friends SET is_following=0');
    await post(follow());
    expect(ledger()).toEqual({ status: 'suppressed', reason: 'friend_blocked', sent: 0 });
    expect({ ...started(), receipt: receipt() }).toEqual({ ...none, ledger: 1, receipt: 'succeeded' });
  });
  it('前の実行が「確かめられなかった」で終わっていても、やり直しでは案内を最後の1通まで送る', async () => {
    item.raw.exec(`INSERT INTO message_templates (id,name,message_type,message_content) VALUES ('t','紹介','text','紹介の案内');
      INSERT INTO entry_routes (id,name,ref_code,is_active,line_account_id,intro_template_id) VALUES ('q','QR','REF',1,'a','t')`);
    await liff();
    item.raw.exec("UPDATE friends SET ref_code='REF'");
    await post(follow(), before(/AS newer/, stopped));
    expect(started().greeting).toBe(0);
    await post(follow());
    expect([line.replyMessage.mock.calls.length, line.pushMessage.mock.calls.length]).toEqual([1, 1]);
    expect(ledger()).toEqual({ status: 'completed', reason: null, sent: 1 });
  });
  it('台帳を確定できなかった受信は成功にせず、やり直しで送れた数のまま確定する', async () => {
    await post(follow(), before(/SET routing_status = CASE/, stopped));
    expect({ receipt: receipt(), ledger: ledger() }).toMatchObject({ receipt: 'failed', ledger: { status: 'pending', sent: 1 } });
    await post(follow());
    expect({ receipt: receipt(), ledger: ledger() }).toEqual({ receipt: 'succeeded', ledger: { status: 'completed', reason: null, sent: 1 } });
  });
  it('送れた記録があれば、送信の予約も再送を抑える時間も無くても送り直さない', async () => {
    changeRule(textRule);
    await post(follow(), before(/SET routing_status = CASE/, stopped));
    expect(ledger()).toMatchObject({ status: 'pending', sent: 1 });
    item.raw.exec('DELETE FROM friend_add_send_claims');
    await post(follow());
    expect(started().greeting).toBe(1);
    expect(ledger()).toEqual({ status: 'completed', reason: null, sent: 1 });
  });
  it('前の版が「確かめられなかった」を「配信なし」と残した行も、やり直しで1通だけ送る', async () => {
    await post(follow(), before(/AS newer/, stopped));
    item.raw.exec("UPDATE friend_add_events SET routing_status='suppressed'");
    await post(follow());
    expect(started()).toEqual(once);
    expect(ledger()).toEqual({ status: 'completed', reason: null, sent: 1 });
  });
  it('届いたか分からないまま止まった受信は、印の期限が切れても送り直さない', async () => {
    changeRule(textRule);
    await post(follow(), before(MILEAGE, stopped));
    item.raw.exec(`INSERT INTO friend_add_send_claims (line_account_id,friend_id,event_id,generation,claimed_at,dispatched_at)
      SELECT 'a',friend_id,id,1,'2020-01-01T00:00:00.000+09:00','2020-01-01T00:00:00.000+09:00' FROM friend_add_events`);
    await post(follow());
    expect(started().greeting).toBe(0);
    expect(ledger()).toMatchObject({ reason: 'delivery_unknown', sent: 0 });
  });
  it.each([
    ['suppressed', null, 'completed', null],
    ['failed', null, 'completed', null],
    ['partial_failed', null, 'completed', null],
    ['partial_failed', 'suppressed', 'partial_failed', 'completed'],
  ] as const)('送れた行へ「%s」（処理の失敗の元の結末=%s）を0通で書いても、送れた記録は減らない', async (status, base, saved, savedBase) => {
    await post(follow());
    const id = (item.raw.prepare('SELECT id FROM friend_add_events').get() as { id: string }).id;
    await markFriendAddEventRouting(item.db, { eventId: id, lineAccountId: 'a', status, errorCode: 'x', deliveryCount: 0, actionBaseStatus: base });
    expect(item.raw.prepare('SELECT routing_status status,delivery_count sent,action_base_status base FROM friend_add_events').get())
      .toEqual({ status: saved, sent: 1, base: savedBase });
  });
});

describe('ブロックの記録が残った人から1対1の受信があった時', () => {
  type Row = Record<'is_following' | 'last_unfollowed_at' | 'last_followed_at' | 'first_followed_at' | 'current_follow_started_at' | 'unfollow_count', unknown>;
  const row = (accountId = 'a') => item.raw.prepare(`SELECT is_following,last_unfollowed_at,last_followed_at,first_followed_at,current_follow_started_at,unfollow_count
    FROM friends WHERE line_account_id=?`).get(accountId) as Row;
  const postback = (after = 2000, data = 'menu') => event('postback', 'postback', after, { postback: { data } });
  const sticker = (after = 2000) => event('message', 'sticker', after, { message: { type: 'sticker', id: 'm2', packageId: '1', stickerId: '1' } });
  /** 追加 → ブロック（at の時刻）まで進め、あいさつなどの数を0に戻す。 */
  const blocked = async () => {
    await post(follow('older', -20_000));
    await post(event('unfollow', 'block', 0));
    expect(row().is_following).toBe(0);
    vi.clearAllMocks();
    return { row: row(), started: started(), mileage: count('engagement_events') };
  };

  it.each([
    ['文字', () => message()], ['スタンプ', () => sticker()], ['ボタン', () => postback()], ['テストのボタン', () => postback(2000, 'sq-test:x')],
  ] as const)('%sを受けたらフォロー中へ戻し、日時・回数・友だち追加の処理は動かさない', async (_name, value) => {
    const old = await blocked();
    await post(value());
    expect(row()).toEqual({ ...old.row, is_following: 1 });
    expect(started()).toMatchObject({ ledger: old.started.ledger, scenario: old.started.scenario });
    expect(JSON.stringify([line.pushMessage.mock.calls, line.replyMessage.mock.calls])).not.toContain('ようこそ');
    expect(count('engagement_events') - old.mileage).toBeLessThanOrEqual(1);
    expect(vi.mocked(fireEvent).mock.calls.filter(([, type]) => type === 'friend_add')).toHaveLength(0);
  });
  it.each([['前', -1000], ['同じ時刻', 0]] as const)('ブロックより%sの受信が遅れて届いても戻さない', async (_name, after) => {
    await blocked();
    await post(message(after));
    expect(row().is_following).toBe(0);
  });
  it('受信の後のブロックを、同じ受信のやり直しで打ち消さない', async () => {
    await blocked();
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(message(2000));
    expect({ following: row().is_following, receipt: receipt('message') }).toEqual({ following: 1, receipt: 'failed' });
    await post(event('unfollow', 'block-2', 3000));
    await post(message(2000));
    expect(row().is_following).toBe(0);
  });
  it('読んでから書くまでの間に来たブロックを打ち消さない', async () => {
    await blocked();
    await post(message(2000), before(/UPDATE friends SET is_following = 1/, () => post(event('unfollow', 'block-2', 3000))));
    expect({ following: row().is_following, at: Date.parse(row().last_unfollowed_at as string) - at }).toEqual({ following: 0, at: 3000 });
  });
  it.each([
    ['グループ', { type: 'group', groupId: 'G1', userId: 'U1' }], ['ルーム', { type: 'room', roomId: 'R1', userId: 'U1' }],
  ] as const)('%sの発言では戻さない', async (_name, source) => {
    await blocked();
    await post({ ...message(), source });
    expect(row().is_following).toBe(0);
  });
  it('ほかの店の同じ人の記録は変えない', async () => {
    await blocked();
    await liff('b');
    item.raw.exec("UPDATE friends SET is_following=0,last_unfollowed_at='2026-01-01T00:00:00.000+09:00' WHERE line_account_id='b'");
    await post(message());
    expect([row().is_following, row('b').is_following]).toEqual([1, 0]);
  });
  const friend = () => (item.raw.prepare("SELECT id FROM friends WHERE line_account_id='a'").get() as { id: string }).id;
  const setBlockedAt = (stamp: string | null) => item.raw.prepare('UPDATE friends SET last_unfollowed_at=?').run(stamp);
  it.each([['2026-01-01 00:00:00', 1], ['読めない時刻', 0]] as const)('ブロックの時刻が「%s」の時は %d になる', async (stamp, following) => {
    await blocked();
    setBlockedAt(stamp);
    await post(message());
    expect(row().is_following).toBe(following);
  });
  it.each([
    ['いま届いた受信', 0, false, 1], ['5分を過ぎた受信', -5 * 60_000, false, 0], ['5分より先の時刻の受信', 7 * 60_000, false, 0], ['LINE の再送', 0, true, 0],
  ] as const)('ブロックの時刻が空の人：%sなら %4$d になる', async (_name, after, isRedelivery, following) => {
    await blocked();
    setBlockedAt(null);
    await post({ ...message(after), deliveryContext: { isRedelivery } });
    expect(row().is_following).toBe(following);
  });
  it('ブロックの時刻が空の人を、こちらのやり直しでは戻さない', async () => {
    await blocked();
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(message());
    expect(receipt('message')).toBe('failed');
    item.raw.exec('UPDATE friends SET is_following=0,last_unfollowed_at=NULL');
    await post(message());
    expect(row().is_following).toBe(0);
  });
  const restores = () => item.raw.prepare("SELECT subject_id,status,updated_at FROM workflow_steps WHERE process_kind='follow_restore'").all() as Array<{ subject_id: string; status: string; updated_at: number }>;
  it('戻した時刻は1人1行で残り、同じ受信のやり直しでは増えず、値もそのまま。次の復元では新しい時刻になる', async () => {
    await blocked();
    vi.mocked(fireEvent).mockRejectedValueOnce(new Error('stopped'));
    await post(message());
    const first = restores();
    expect(first).toEqual([{ subject_id: friend(), status: 'succeeded', updated_at: expect.any(Number) }]);
    await post(message());
    expect(restores()).toEqual(first);
    item.raw.exec("UPDATE workflow_steps SET updated_at=1 WHERE process_kind='follow_restore'");
    await post(event('unfollow', 'block-2', 3000));
    await post(event('message', 'again', 4000, { message: { type: 'text', id: 'm9', text: 'また来ました' } }));
    expect(restores()).toHaveLength(1);
    expect(restores()[0]!.updated_at).toBeGreaterThan(1);
  });
  it('時刻の行を書けなければ、フォロー中にも戻さない', async () => {
    await blocked();
    item.raw.exec("CREATE TRIGGER stop_restore BEFORE INSERT ON workflow_steps WHEN NEW.process_kind='follow_restore' BEGIN SELECT RAISE(ABORT,'stop'); END");
    await post(message());
    expect({ following: row().is_following, rows: restores(), receipt: receipt('message') }).toEqual({ following: 0, rows: [], receipt: 'succeeded' });
  });
  it('戻さなかった受信では、時刻の行を作らない', async () => {
    await blocked();
    await post(message(-1000));
    expect(restores()).toEqual([]);
  });
  it('送る前に止まったフォローを、ブロックして戻した後にやり直しても、何も始めない', async () => {
    await post(follow(), before(/AS newer/, stopped));
    expect({ greeting: started().greeting, receipt: receipt() }).toEqual({ greeting: 0, receipt: 'failed' });
    await post(event('unfollow', 'block', 1000));
    await post(message(2000));
    const old = started();
    await post(follow());
    expect(started()).toEqual(old);
    expect(row().is_following).toBe(1);
  });
  it('送る直前の待ちの間にブロックと復元が両方起きたら、古いフォローの案内を送らない', async () => {
    await post(follow(), before(/AS newer/, async () => {
      await post(event('unfollow', 'block', 1000));
      await post(message(2000));
      expect(row().is_following).toBe(1);
    }));
    expect(started()).toMatchObject({ greeting: 0, scenario: 0 });
  });
  it('ブロックと同じ時刻の古い友だち追加は、戻した後に届いても新しい追加に数えない', async () => {
    const old = await blocked();
    await post(message());
    await post(follow('same-time', 0));
    expect(started()).toEqual({ ...old.started, greeting: 0 });
  });
  it.each([['古い', 1000, 1], ['同じ時刻の', 2000, 0], ['新しい', 3000, 0]] as const)('戻した受信より%sブロックが後から届いたら %3$d になる', async (_name, after, following) => {
    await blocked();
    await post(message(2000));
    await post(event('unfollow', 'late-block', after));
    expect({ following: row().is_following, receipt: receipt('late-block') }).toEqual({ following, receipt: 'succeeded' });
  });
  it('ブロックの時刻も受信の時刻も無ければ戻さない', async () => {
    await blocked();
    setBlockedAt(null);
    await post({ ...message(), timestamp: null });
    expect(row().is_following).toBe(0);
  });
  /** あいさつの後に、次の通を待っているシナリオを1つ作る。 */
  const waiting = (trigger: string, startedAt: number, linked = false) => {
    const iso = (after: number) => new Date(at + after).toISOString();
    item.raw.prepare("INSERT INTO scenarios (id,name,trigger_type,is_active,delivery_mode,allow_concurrent,line_account_id) VALUES ('w','続き',?,1,'relative',1,'a')").run(trigger);
    item.raw.exec("INSERT INTO scenario_steps (id,scenario_id,step_order,delay_minutes,message_type,message_content) VALUES ('w1','w',0,0,'text','続きの案内')");
    return publishScenarioVersion(item.db, 'w', { staffId: null, idempotencyKey: 'w' }).then(() => {
      item.raw.prepare(`INSERT INTO friend_scenarios (id,friend_id,scenario_id,current_step_order,status,started_at,next_delivery_at,published_version_id,updated_at)
        VALUES ('fw',?,'w',-1,'active',?,?,(SELECT current_published_version_id FROM scenarios WHERE id='w'),?)`).run(friend(), iso(startedAt), iso(90_000), iso(startedAt));
      if (linked) item.raw.exec("UPDATE friend_add_events SET scenario_enrollment_id='fw'");
    });
  };
  const deliver = async () => {
    vi.clearAllMocks();
    // 続きの予定は復元より後。その時刻まで進めて、ブロック中に過ぎた分の判定とは分けて確かめる。
    vi.useFakeTimers({ toFake: ['Date'], now: at + 120_000 });
    try { await processStepDeliveries(item.db, line as never); } finally { vi.useRealTimers(); }
    return { sent: line.pushMessage.mock.calls.filter((call) => JSON.stringify(call).includes('続きの案内')).length,
      status: (item.raw.prepare("SELECT status FROM friend_scenarios WHERE id='fw'").get() as { status: string }).status };
  };
  it.each([
    ['友だち追加で始まる', 'friend_add', -10_000, false, 0], ['友だち追加の案内から始めた', 'manual', -10_000, true, 0],
    ['ほかのきっかけの', 'manual', -10_000, false, 1], ['戻した後に始めた', 'friend_add', 70_000, false, 1],
  ] as const)('戻した後、%sシナリオの続きは、ブロック前に始まっていれば送らない', async (_name, trigger, startedAt, linked, sent) => {
    await blocked();
    await waiting(trigger, startedAt, linked);
    await post(message());
    expect(await deliver()).toEqual({ sent, status: 'completed' });
  });
  it('ブロックの時刻が空の人も、戻す前に始まった友だち追加のシナリオと、古いフォローの再試行を始めない', async () => {
    await post(follow(), before(/AS newer/, stopped));
    await post(event('unfollow', 'block', 1000));
    setBlockedAt(null);
    await waiting('friend_add', -10_000);
    await post(message());
    expect({ following: row().is_following, blockedAt: row().last_unfollowed_at }).toEqual({ following: 1, blockedAt: null });
    const old = started();
    await post(follow());
    expect(started()).toEqual(old);
    expect(await deliver()).toEqual({ sent: 0, status: 'completed' });
  });
  it('復元の記録が無い人のシナリオは、ブロックの記録があっても今までどおり続ける', async () => {
    await blocked();
    await waiting('friend_add', -10_000);
    item.raw.exec('UPDATE friends SET is_following=1');
    expect((await deliver()).sent).toBe(1);
  });
  it('もう一度友だち追加した人のシナリオは、今までどおり続ける', async () => {
    await blocked();
    await waiting('friend_add', -10_000);
    await post(follow('back', 1000));
    expect((await deliver()).sent).toBe(1);
  });
  it('契約が止まっている店と、通知専用の店でも戻す', async () => {
    await blocked();
    item.raw.exec("UPDATE line_accounts SET role='platform_notice' WHERE id='a'");
    await post(message());
    expect(row().is_following).toBe(1);
    await post(event('unfollow', 'block-2', 3000));
    item.raw.exec("UPDATE line_accounts SET role=NULL WHERE id='a'; UPDATE tenants SET status='suspended'");
    await post(event('message', 'late', 4000, { message: { type: 'text', id: 'm3', text: 'こんにちは' } }));
    expect(row().is_following).toBe(1);
  });
  it('戻した後に、ブロックより前の古い友だち追加が遅れて届いても、あいさつを送らない', async () => {
    const old = await blocked();
    await post(message());
    await post(follow('late', -10_000));
    expect(started()).toEqual({ ...old.started, greeting: 0 });
  });
  it('戻した後に、本物の友だち追加が遅れて届いたら、今までどおり1回だけ進める', async () => {
    const old = await blocked();
    await post(message());
    await post(follow('back', 1000));
    expect(started().ledger).toBe(old.started.ledger + 1);
    expect(Date.parse(row().last_followed_at as string) - at).toBe(1000);
    expect(row().current_follow_started_at).toBe(row().last_followed_at);
  });
  describe('ブロックの時刻が空の人を戻した後に、本物の友だち追加が遅れて届いた時', () => {
    const CONTACT = 2000;
    beforeEach(() => {
      // 戻ってきた人へのあいさつ。直前の案内からの間隔では止めない。
      item.raw.exec(`INSERT INTO friend_add_rules (id,line_account_id,friend_kind,name,priority,is_unknown_route_fallback,status,current_version_id,created_at,updated_at)
          SELECT 'r2',line_account_id,'returning','おかえり',2,is_unknown_route_fallback,status,'v2',created_at,updated_at FROM friend_add_rules WHERE id='r';
        INSERT INTO friend_add_rule_versions (id,rule_id,version_number,definition_snapshot,status)
          SELECT 'v2','r2',1,json_set(definition_snapshot,'$.resendSuppressionHours',0),status FROM friend_add_rule_versions WHERE id='v';`);
    });
    /** ブロックの時刻を空にし、受信で戻す。戻した時刻は受信より後になる。 */
    const restoredWithoutTime = async (times = 1) => {
      setBlockedAt(null);
      for (let turn = 0; turn < times; turn++) {
        if (turn) item.raw.exec('UPDATE friends SET is_following=0,last_unfollowed_at=NULL');
        await post(event('message', `back-${turn}`, CONTACT, { message: { type: 'text', id: `back-${turn}`, text: 'こんにちは' } }));
        expect(row()).toMatchObject({ is_following: 1, last_unfollowed_at: null });
      }
      vi.clearAllMocks();
      return restores()[0]!.updated_at - at;
    };
    const cases = [
      ['受信の1秒前', () => CONTACT - 1000], ['受信の1秒後', () => CONTACT + 1000],
      ['戻した時刻ちょうど', (restored: number) => restored], ['戻した時刻の1秒後', (restored: number) => restored + 1000],
    ] as const;
    it.each(cases.flatMap(([when, after]) => (['記録あり', '記録なし'] as const).map((last) => [when, last, after] as const)))(
      '%sの追加（前の追加の%s）なら、あいさつを1回だけ始め、再送では増やさない', async (_when, last, after) => {
        const old = await blocked();
        if (last === '記録なし') item.raw.exec('UPDATE friends SET last_followed_at=NULL');
        const followedAt = after(await restoredWithoutTime());
        await post(follow('real', followedAt));
        expect(started()).toMatchObject({ greeting: 1, ledger: old.started.ledger + 1 });
        expect(Date.parse(row().last_followed_at as string) - at).toBe(followedAt);
        const once = started();
        await post(follow('real', followedAt));
        await post({ ...follow('real', followedAt), deliveryContext: { isRedelivery: true } });
        expect(started()).toEqual(once);
      });
    it('2回戻した後も、2回目の後に届いた本物の追加だけであいさつを始める', async () => {
      await blocked();
      await restoredWithoutTime(2);
      await post(follow('real', CONTACT + 1000));
      expect(started().greeting).toBe(1);
    });
    it.each([['同じ', -20_000], ['もっと古い', -30_000]] as const)('控えと%s時刻の追加が届いても、あいさつを始めない', async (_name, after) => {
      const old = await blocked();
      await restoredWithoutTime();
      await post(follow('late', after));
      expect(started()).toMatchObject({ greeting: 0, scenario: old.started.scenario });
    });
    it('1回目の後の本物の追加を送り切れないまま、もう一度戻した時は、その追加を再開しない', async () => {
      await blocked();
      await restoredWithoutTime();
      await post(follow('real', CONTACT + 1000), before(/AS newer/, stopped));
      expect({ greeting: started().greeting, receipt: receipt('real') }).toEqual({ greeting: 0, receipt: 'failed' });
      item.raw.exec('UPDATE friends SET is_following=0,last_unfollowed_at=NULL');
      await post(event('message', 'again', CONTACT + 2000, { message: { type: 'text', id: 'again', text: 'こんにちは' } }));
      expect(row().is_following).toBe(1);
      vi.clearAllMocks();
      await post(follow('real', CONTACT + 1000));
      expect(started().greeting).toBe(0);
    });
    it('控えの無い記録では、前の分を送らない側に倒し、戻した時刻より後の追加だけを新しい追加とみなす', async () => {
      await blocked();
      const restored = await restoredWithoutTime();
      item.raw.exec("UPDATE workflow_steps SET result_json=json_remove(result_json,'$.followedAt') WHERE process_kind='follow_restore'");
      await post(follow('before', restored - 1000));
      expect(started().greeting).toBe(0);
      await post(follow('after', restored + 1000));
      expect(started().greeting).toBe(1);
    });
  });
  it('記録を直せなくても、受信の処理は続ける', async () => {
    await blocked();
    await post(message(), before(/UPDATE friends SET is_following = 1/, () => { throw new Error('D1_ERROR'); }));
    expect({ receipt: receipt('message'), following: row().is_following }).toEqual({ receipt: 'succeeded', following: 0 });
  });
});

describe('受信で復元した直後：ブロック中に予定時刻が来ていた送信', () => {
  const old = () => new Date(at - 20_000).toISOString();
  const IN_GAP = 1000;
  const AFTER_RESTORE = 90_000;
  /** 送る時刻。復元（本物の時計）より後の予定も届く所まで進める。 */
  const sendAt = () => new Date(at + 120_000);
  async function restore(): Promise<void> {
    item.raw.prepare("UPDATE friends SET created_at=?,first_followed_at=?,last_followed_at=?,current_follow_started_at=? WHERE line_account_id='a'").run(old(), old(), old(), old());
    await post(event('unfollow', 'blocked'));
    await post(message());
    expect(item.raw.prepare('SELECT is_following f FROM friends').get()).toEqual({ f: 1 });
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: sendAt() });
  }
  afterEach(() => { vi.useRealTimers(); });
  const cases = [['ブロック中', IN_GAP, 0], ['復元より後', AFTER_RESTORE, 1]] as const;
  const boundary = [['1分前', -60_000, 0], ['1分後', 60_000, 1]] as const;
  /** 復元の記録に残った時刻からの差で、予定を本番と同じ書式で置き直す。時計は復元の2分後まで進め、その時刻を返す。 */
  const moveDue = (sql: string, offset: number, zone: 'Z' | '+09:00'): Date => {
    const { restored } = item.raw.prepare("SELECT updated_at restored FROM workflow_steps WHERE process_kind='follow_restore'").get() as { restored: number };
    const due = restored + offset;
    item.raw.prepare(sql).run(zone === 'Z' ? new Date(due).toISOString() : new Date(due + 9 * 3_600_000).toISOString().replace('Z', zone));
    const now = new Date(restored + 120_000);
    vi.setSystemTime(now);
    return now;
  };

  it.each(cases)('シナリオの次の1通：予定が%sなら、送るのは決まりどおり', async (_when, after, sent) => {
    // 友だち追加で始まったシナリオはブロックで終わるので、別のきっかけのシナリオで確かめる。
    item.raw.exec("UPDATE scenarios SET trigger_type='manual' WHERE id='s'");
    const friend = await liff();
    const enrollment = await enrollFriendInScenario(item.db, friend.id, 's');
    item.raw.prepare('UPDATE friend_scenarios SET started_at=?,next_delivery_at=? WHERE id=?').run(old(), new Date(at + after).toISOString(), enrollment!.id);
    await restore();
    await cron();
    expect(line.pushMessage).toHaveBeenCalledTimes(sent);
    expect(item.raw.prepare('SELECT status FROM friend_scenarios').get()).toEqual({ status: 'completed' });
  });
  it.each(boundary)('シナリオの次の1通：予定が復元の%sなら、送るのは決まりどおり', async (_when, offset, sent) => {
    item.raw.exec("UPDATE scenarios SET trigger_type='manual' WHERE id='s'");
    const enrollment = await enrollFriendInScenario(item.db, (await liff()).id, 's');
    item.raw.prepare('UPDATE friend_scenarios SET started_at=? WHERE id=?').run(old(), enrollment!.id);
    await restore();
    moveDue('UPDATE friend_scenarios SET next_delivery_at=?', offset, '+09:00');
    await cron();
    expect(line.pushMessage).toHaveBeenCalledTimes(sent);
  });
  it.each(boundary)('予約した1対1の送信：予定が復元の%sなら、送るのは決まりどおり', async (_when, offset, sent) => {
    const friend = await liff();
    item.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES('owner-1','owner','owner','fixture-owner')");
    await createScheduledChatSend(item.db, {
      id: 'sc', friendId: friend.id, lineAccountId: 'a', staffId: 'owner-1', messageType: 'text', content: '予約した送信', quotedMessageId: null,
      idempotencyKey: '11111111-2222-4333-8444-555555555555', scheduledAt: new Date(at + IN_GAP).toISOString(), now: old(),
    });
    await restore();
    const now = moveDue('UPDATE scheduled_chat_sends SET scheduled_at=?', offset, 'Z');
    await processDueScheduledChatSends({ DB: item.db, LINE_CHANNEL_ACCESS_TOKEN: 'ta' }, { now: now.toISOString() });
    expect(line.pushMessage).toHaveBeenCalledTimes(sent);
  });
  it.each(boundary)('リマインダの1通：日本時間で登録した予定が復元の%sなら、送るのは決まりどおり', async (_when, offset, sent) => {
    const friend = await liff();
    item.raw.exec(`INSERT INTO reminders(id,name,line_account_id,is_active,trigger_type,delivery_mode) VALUES('rm','通知','a',1,'manual','countdown');
      INSERT INTO reminder_steps(id,reminder_id,offset_minutes,message_type,message_content) VALUES('rm1','rm',0,'text','お知らせ');`);
    item.raw.prepare("INSERT INTO friend_reminders(id,friend_id,reminder_id,target_date,status,created_at,updated_at) VALUES('en',?,'rm',?,'active',?,?)")
      .run(friend.id, old(), old(), old());
    await restore();
    const now = moveDue('UPDATE friend_reminders SET target_date=?', offset, '+09:00');
    const send = vi.fn(async () => ({ data: {}, requestId: 'fixture' }));
    const client = { pushMessageWithRequestId: send } as never;
    await processReminderDeliveries(item.db, client, { now, pause: async () => {}, resolveClient: async () => client });
    expect(send).toHaveBeenCalledTimes(sent);
  });
  it.each(cases)('予約した1対1の送信：予定が%sなら、送るのは決まりどおり', async (_when, after, sent) => {
    const friend = await liff();
    item.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES('owner-1','owner','owner','fixture-owner')");
    await createScheduledChatSend(item.db, {
      id: 'sc', friendId: friend.id, lineAccountId: 'a', staffId: 'owner-1', messageType: 'text', content: '予約した送信', quotedMessageId: null,
      idempotencyKey: '11111111-2222-4333-8444-555555555555', scheduledAt: new Date(at + after).toISOString(), now: old(),
    });
    await restore();
    await processDueScheduledChatSends({ DB: item.db, LINE_CHANNEL_ACCESS_TOKEN: 'ta' }, { now: sendAt().toISOString() });
    expect(line.pushMessage).toHaveBeenCalledTimes(sent);
    const row = item.raw.prepare('SELECT last_error_code code FROM scheduled_chat_sends').get();
    expect(row).toEqual({ code: sent ? null : 'friend_not_following' });
  });
  it.each([
    ...cases.map(([when, after, sent]) => [`予定が${when}`, after, -20_000, sent] as const),
    ['復元の後に登録し、予定がもう過ぎている時', IN_GAP, AFTER_RESTORE, 1],
  ] as const)('リマインダの1通：%s、送るのは決まりどおり', async (_when, after, createdAfter, sent) => {
    const friend = await liff();
    item.raw.exec(`INSERT INTO reminders(id,name,line_account_id,is_active,trigger_type,delivery_mode) VALUES('rm','通知','a',1,'manual','countdown');
      INSERT INTO reminder_steps(id,reminder_id,offset_minutes,message_type,message_content) VALUES('rm1','rm',0,'text','お知らせ');`);
    item.raw.prepare("INSERT INTO friend_reminders(id,friend_id,reminder_id,target_date,status,created_at,updated_at) VALUES('en',?,'rm',?,'active',?,?)")
      .run(friend.id, new Date(at + after).toISOString(), new Date(at + createdAfter).toISOString(), old());
    await restore();
    const send = vi.fn(async () => ({ data: {}, requestId: 'fixture' }));
    const client = { pushMessageWithRequestId: send } as never;
    await processReminderDeliveries(item.db, client, { now: sendAt(), pause: async () => {}, resolveClient: async () => client });
    expect(send).toHaveBeenCalledTimes(sent);
  });
});
