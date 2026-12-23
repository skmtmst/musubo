/** フォローと、メッセージ・LIFF の登録・別のフォロー・ブロックの届く順番。本物の受信口と DB で確かめ、LINE だけ差し替える。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { publishScenarioVersion, upsertFriend } from '@line-crm/db';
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
import { webhook } from './webhook.js';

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
