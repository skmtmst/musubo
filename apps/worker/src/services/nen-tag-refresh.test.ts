import { Miniflare } from 'miniflare';
import { countStuckFriendTagSideEffectRuns, listPendingFriendTagSideEffectRuns, listStuckFriendTagSideEffectRuns, publishScenarioVersion, toJstString } from '@line-crm/db';
import type { LineClient } from '@line-crm/line-sdk';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { attachTagAndFireSideEffects, detachTagAndFireSideEffects, retryFriendTagSideEffects } from '../features/friends/friend-tag-attach.js';
import { processEcEvent } from '../features/ec-commerce/ec-event-processing.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { NEN_TAG, refreshAllNenTags, syncNenEcTags, syncNenHealthTags, syncNenPetTags, syncNenPhotoTags } from './nen-tag-sync.js';
import { processStepDeliveries } from './step-delivery.js';
import { processDueTrackedClicks, processTrackedClick, recordTrackedClick } from './tracked-click-steps.js';
import type { Env } from '../worker-env.js';

/** 外への通信は、LINE も外部連携も全部止めてある。 */
const line = vi.hoisted(() => ({ push: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ requestId: 'ok' })) }));
vi.mock('@line-crm/line-sdk', async (original) => ({
  ...await original<typeof import('@line-crm/line-sdk')>(),
  LineClient: class { pushMessage = line.push; pushMessageWithRequestId = line.push; },
}));

const at = (days: number) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + days * 24 * 60 * 60 * 1000);
const minutes = (value: number) => at(value / (24 * 60));
let db: SqliteD1;
const run = (sql: string, ...args: unknown[]) => db.raw.prepare(sql).run(...args);
const count = (sql: string, ...args: unknown[]) => (db.raw.prepare(sql).get(...args) as { n: number }).n;
const has = (friendId: string, tagId: string) => count('SELECT COUNT(*) n FROM friend_tags WHERE friend_id=? AND tag_id=?', friendId, tagId) === 1;
const hold = (friendId: string, tagId: string, since = 'x') => run('INSERT INTO friend_tags(friend_id,tag_id,assigned_at) VALUES(?,?,?)', friendId, tagId, since);
type Kept = { waiting: Array<{ id: string; at: string }>; excluded: string | null };
const kept = (id: string) => JSON.parse((db.raw.prepare("SELECT value FROM account_settings WHERE line_account_id=? AND key='nen_tag_refresh'").get(id) as { value: string }).value) as Kept;
const waitingIds = (id: string) => (count("SELECT COUNT(*) n FROM account_settings WHERE line_account_id=? AND key='nen_tag_refresh'", id) ? kept(id).waiting.map((item) => item.id) : []);
const position = () => db.raw.prepare('SELECT last_friend_id AS last, cycle_started_at AS cycle, updated_at AS updated FROM nen_tag_refresh_state').get() as { last: string; cycle: string; updated: string };
const scheduled = (now: Date, target: D1Database = db.db) => refreshAllNenTags(target, { allTenants: true }, 500, now);
const byHand = (now: Date, target: D1Database = db.db, limit = 500) => refreshAllNenTags(target, ['a'], limit, now);
/** 付け直しの3つの入口のうち、定期と、担当者の操作。 */
const STARTS = [['定期', scheduled], ['担当者の付け直し', byHand]] as const;

function shop(id: string, ec = true): void {
  run("INSERT INTO line_accounts(id,channel_id,name,tenant_id,channel_access_token,channel_secret,is_active) VALUES(?,?,'店','default','token','secret',1)", id, id);
  if (!ec) return;
  run("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following,user_id) VALUES(?,?,?,'退会した人',0,NULL)", `${id}-old`, `${id}-old`, id);
  run("INSERT INTO nen_ec_member_snapshots(friend_id,synced_at) VALUES(?,'x')", `${id}-old`);
}
function friend(id: string, shopId = 'a'): string {
  run("INSERT INTO friends(id,line_user_id,line_account_id,display_name,is_following,user_id) VALUES(?,?,?,'友だち',1,?)", id, id, shopId, `u-${id}`);
  return id;
}
const friends = (from: number, size: number, shopId = 'a') => Array.from({ length: size }, (_, index) => friend(`f${String(from + index).padStart(4, '0')}`, shopId));
const connect = (status: string, shopDomain = 'shop.test', shopId = 'a') =>
  run("INSERT INTO ec_connectors(id,line_account_id,provider,shop_domain,status,event_types_json,created_at,updated_at) VALUES(?,?,'ec_cube',?,?,'[\"ec.order.confirmed\",\"ec.customer.profile_updated\"]','x','x')", `ec-${shopId}`, shopId, shopDomain, status);
const setting = (key: string, value: string) => run('INSERT INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?)', key, 'a', key, value);
const breakWrites = (when: string) => db.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON friend_tags WHEN ${when} BEGIN SELECT RAISE(ABORT,'壊れた'); END`);

/** タグが付いたら（action が remove なら、取り除かれたら）1通送る自動化。 */
function automation(tagId: string, action: 'add' | 'remove' = 'add'): void {
  const id = `${action}-${tagId}`;
  run("INSERT INTO automation_definitions(id,line_account_id,name,status) VALUES(?,'a','案内','active')", id);
  run(`INSERT INTO automation_versions(id,automation_id,version_number,status,trigger_type,trigger_config,action_config,published_at)
    VALUES(?,?,1,'published','tag_change',?,'[{"id":"s","type":"send_message","params":{"content":"案内"},"onFailure":"stop"}]','2026-01-01')`, `v-${id}`, id, JSON.stringify({ tagId, action }));
  run('UPDATE automation_definitions SET current_published_version_id=? WHERE id=?', `v-${id}`, id);
}
const fired = (tagId: string, action: 'add' | 'remove' = 'add') => count('SELECT COUNT(*) n FROM automation_runs WHERE automation_id=?', `${action}-${tagId}`);

/** 最初に point の文を流す直前で start を止め、その間に between を全部終えてから続ける。 */
async function interleave<T>(point: RegExp, start: (target: D1Database) => Promise<T>, between: () => Promise<unknown> | void): Promise<T> {
  let reached!: () => void;
  const paused = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const resumed = new Promise<void>((resolve) => { release = resolve; });
  let hit = false;
  const stop = async () => { if (!hit) { hit = true; reached(); await resumed; } };
  const marked = new WeakSet<object>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy: D1PreparedStatement = new Proxy(statement, { get(target, key) {
      if (key === 'inner') return target;
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      const call = value as (...args: unknown[]) => unknown;
      if (key === 'bind') return (...args: unknown[]) => wrap(call.apply(target, args) as D1PreparedStatement);
      return async (...args: unknown[]) => { await stop(); return call.apply(target, args); };
    } });
    marked.add(proxy);
    return proxy;
  };
  const target = {
    prepare: (sql: string) => (point.test(sql) ? wrap(db.db.prepare(sql)) : db.db.prepare(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      if (statements.some((statement) => marked.has(statement))) await stop();
      return db.db.batch(statements.map((statement) => (marked.has(statement) ? (statement as unknown as { inner: D1PreparedStatement }).inner : statement)));
    },
  } as unknown as D1Database;
  const first = start(target);
  await Promise.race([paused, first]);
  expect(hit).toBe(true);
  try { await between(); } finally { release(); }
  return first;
}
/** 計画を立てる前・タグを書く前（変えるタグが無い人は、条件を確かめる前）・位置を残す前。 */
const PLAN = /^SELECT f\.id, json_object/;
const WRITE = /^(DELETE FROM|INSERT INTO) friend_tags|^SELECT 1 AS same/;
const SAVE = /^UPDATE nen_tag_refresh_state/;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  db = createTestD1();
  run("INSERT OR IGNORE INTO tenants(id,name) VALUES('default','本部')");
  for (const id of new Set<string>(Object.values(NEN_TAG))) run('INSERT OR IGNORE INTO tags(id,name,normalized_name) VALUES(?,?,?)', id, id, id);
});
afterEach(() => { vi.unstubAllGlobals(); db.raw.close(); });

describe('タグをそろえるだけで、案内は動かさない', () => {
  /** タグが付いた・外れた時に動く物を、全部用意する。 */
  async function triggers(): Promise<void> {
    run("INSERT INTO scenarios(id,name,trigger_type,trigger_tag_id,is_active,delivery_mode,line_account_id) VALUES('sc','案内','tag_added',?,1,'relative','a')", NEN_TAG.purchaseNone);
    run("INSERT INTO scenario_steps(id,scenario_id,step_order,delay_minutes,message_type,message_content) VALUES('ss','sc',1,0,'text','シナリオの1通目')");
    run("INSERT OR IGNORE INTO scenario_triggers(id,scenario_id,kind,tag_id) VALUES('st','sc','tag_added',?)", NEN_TAG.purchaseNone);
    await publishScenarioVersion(db.db, 'sc', { staffId: null, idempotencyKey: 'pub' });
    automation(NEN_TAG.petUnregistered);
    automation(NEN_TAG.petRegistered, 'remove');
    run("INSERT INTO outgoing_webhooks(id,line_account_id,name,url,event_types,is_active) VALUES('w','a','外部','https://example.test/h','[\"tag_change\"]',1)");
    run('UPDATE tags SET mileage_reward=10 WHERE id=?', NEN_TAG.member);
    run("INSERT INTO conversion_points(id,name,event_type,status,line_account_id,tenant_id) VALUES('cp','会員','tag_added','active','a','default')");
    run("INSERT INTO scoring_rules(id,name,event_type,score_value,is_active) VALUES('score','点','tag_change',5,1)");
    run(`INSERT INTO automations(id,line_account_id,name,event_type,conditions,actions,is_active) VALUES('old','a','古い自動化','tag_change','{}','[{"type":"set_metadata","params":{"data":"{}"}}]',1)`);
  }
  /** 配信の処理まで動かし、起きたことを数える。 */
  async function happened() {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    try { await processStepDeliveries(db.db, { pushMessage: line.push, pushMessageWithRequestId: line.push } as unknown as LineClient); } finally { vi.useRealTimers(); }
    const rows = (table: string) => count(`SELECT COUNT(*) n FROM ${table}`);
    return {
      sent: line.push.mock.calls.length, scenarios: rows('friend_scenarios'), automations: rows('automation_runs'), webhooks: rows('outgoing_webhook_deliveries'), miles: rows('mileage_event_queue'),
      conversions: rows('conversion_events'), ledger: rows('friend_tag_side_effect_runs'), analytics: rows('analytics_events'), scores: rows('friend_scores'), oldAutomations: rows('automation_logs'),
    };
  }

  test('定期の付け直しは、何周しても友だちのタグだけを変え、台帳にも何も残さない', async () => {
    shop('a');
    const [id] = friends(0, 25);
    await triggers();
    hold(id, NEN_TAG.petRegistered);
    expect(await scheduled(at(0))).toMatchObject({ friends: 20, removed: 1, skipped: 0, failed: 0, hasMore: true, cursor: 'f0019' });
    expect(await scheduled(at(0.25))).toMatchObject({ friends: 5, removed: 0, failed: 0, hasMore: false, cursor: null });
    expect([NEN_TAG.member, NEN_TAG.purchaseNone, NEN_TAG.petUnregistered, NEN_TAG.deliveryOrder, NEN_TAG.petRegistered].map((tagId) => has(id, tagId))).toEqual([true, true, true, true, false]);
    expect(await scheduled(at(0.5))).toMatchObject({ friends: 20, added: 0, removed: 0, skipped: 0 });
    expect(Object.values(await happened())).toEqual(Array(10).fill(0));
    expect(kept('a')).toEqual({ waiting: [], excluded: null });
  });

  test('時間がたって休眠に変わったタグも、付け直しでは案内が動かない', async () => {
    shop('a');
    const id = friend('f1');
    run("INSERT INTO nen_ec_member_snapshots(friend_id,synced_at,purchase_count,orders_json) VALUES(?,'x',1,?)", id, JSON.stringify([{ date: at(-89).toISOString() }]));
    await scheduled(at(0));
    automation(NEN_TAG.purchaseDormant);
    automation(NEN_TAG.purchaseRecent90, 'remove');
    await scheduled(at(3));
    expect([has(id, NEN_TAG.purchaseDormant), has(id, NEN_TAG.purchaseRecent90)]).toEqual([true, false]);
    expect([fired(NEN_TAG.purchaseDormant), fired(NEN_TAG.purchaseRecent90, 'remove')]).toEqual([0, 0]);
  });

  test('担当者の付け直しも同じ。渡した店だけをそろえ、位置と控えは変えない', async () => {
    shop('a');
    shop('b');
    shop('food', false);
    const [id] = friends(0, 30);
    const [other, food] = [friend('g1', 'b'), friend('h1', 'food')];
    await triggers();
    await scheduled(at(-1));
    const before = [position(), kept('a')];
    expect(await refreshAllNenTags(db.db, ['a', 'food', null], 25, at(0))).toMatchObject({ friends: 25, failed: 0 });
    expect(await refreshAllNenTags(db.db, ['a', 'food', null], 500, at(0))).toMatchObject({ friends: 30, failed: 0 });
    expect([has(id, NEN_TAG.purchaseNone), has('f0029', NEN_TAG.purchaseNone), has(other, NEN_TAG.member), has(food, NEN_TAG.member)]).toEqual([true, true, false, false]);
    expect(Object.values(await happened())).toEqual(Array(10).fill(0));
    expect([position(), kept('a')]).toEqual(before);
  });

  test.each([['付け直し', false], ['ECの会員情報更新', true]] as const)('ランクのタグ：%sでは案内の起動を区別する', async (_source, fromEc) => {
    shop('a');
    const id = friend('f1');
    run("INSERT INTO nen_rank_settings(id,line_account_id,rank_key,name,tag_id,created_at,updated_at) VALUES('rank','a','gold','ゴールド',?,'x','x')", NEN_TAG.rankGold);
    run("INSERT INTO nen_ec_member_snapshots(friend_id,synced_at,member_rank_key) VALUES(?,'x','gold')", id);
    automation(NEN_TAG.rankGold);
    if (fromEc) await syncNenEcTags(db.db, id, at(0));
    else await refreshAllNenTags(db.db, ['a'], 200, at(0));
    expect(has(id, NEN_TAG.rankGold)).toBe(true);
    expect(fired(NEN_TAG.rankGold)).toBe(Number(fromEc));
    expect((await happened()).sent).toBe(Number(fromEc));
  });

  test('対照：本人の出来事と手の操作では、同じきっかけが全部動く', async () => {
    shop('a');
    const id = friend('f1');
    await triggers();
    await attachTagAndFireSideEffects(db.db, id, NEN_TAG.purchaseNone);
    await attachTagAndFireSideEffects(db.db, id, NEN_TAG.member);
    hold(id, NEN_TAG.petRegistered);
    await syncNenPetTags(db.db, id, at(0));
    expect(Object.entries(await happened()).filter(([, value]) => value === 0)).toEqual([]);
  });
});

describe('前の付与の、終わっていない工程', () => {
  /** 付与の直後に、シナリオ登録から先が落ちた形にする。 */
  async function halfDone(id: string): Promise<void> {
    await attachTagAndFireSideEffects(db.db, id, NEN_TAG.purchaseNone);
    run("UPDATE friend_tag_side_effect_runs SET status='pending', attempt_count=0 WHERE friend_id=? AND step_key<>'mileage'", id);
    run('DELETE FROM automation_runs');
  }

  test('対照：同じ付与のままなら、次に同じタグを付ける時も、掃除の口からも、残りが動く', async () => {
    shop('a');
    automation(NEN_TAG.purchaseNone);
    for (const id of ['f1', 'f2']) { friend(id); await halfDone(id); }
    await attachTagAndFireSideEffects(db.db, 'f1', NEN_TAG.purchaseNone);
    await retryFriendTagSideEffects(db.db, 'f2', NEN_TAG.purchaseNone);
    expect(fired(NEN_TAG.purchaseNone)).toBe(2);
  });

  test.each(STARTS)('一度外れて%sで付いても、昔のやり残しは動かない。後でほかの機能が同じタグを付けた時に、残りが1回だけ動く', async (_name, start) => {
    shop('a');
    const id = friend('f1');
    automation(NEN_TAG.purchaseNone);
    await halfDone(id);
    const { since } = db.raw.prepare('SELECT assigned_at since FROM friend_tags WHERE friend_id=?').get(id) as { since: string };
    run('DELETE FROM friend_tags WHERE friend_id=?', id);
    // 後処理が最近動いた人は見送るので、昔のやり残しの形にする。
    run("UPDATE friend_tag_side_effect_runs SET updated_at='x'");
    await start(new Date(since));
    expect(has(id, NEN_TAG.purchaseNone)).toBe(true);
    await start(at(0.25));
    expect(fired(NEN_TAG.purchaseNone)).toBe(0);
    for (let round = 0; round < 2; round += 1) expect(await attachTagAndFireSideEffects(db.db, id, NEN_TAG.purchaseNone)).toEqual({ added: false });
    expect(fired(NEN_TAG.purchaseNone)).toBe(1);
  });

  test('計測リンクを押した時も、もう付いているタグのやり残しが動く', async () => {
    shop('a');
    const id = friend('f1');
    automation(NEN_TAG.purchaseNone);
    await halfDone(id);
    run("INSERT INTO tracked_links(id,name,original_url,line_account_id) VALUES('link','案内','https://example.test','a')");
    const click = await recordTrackedClick(db.db, { linkId: 'link', linkName: '案内', friendId: id, accountId: 'a', tagId: NEN_TAG.purchaseNone, scenarioId: null, identityVerified: true, conversionPointIds: [] });
    await processTrackedClick({ DB: db.db } as Env['Bindings'], click.id, click.plan);
    await retryFriendTagSideEffects(db.db, id, NEN_TAG.purchaseNone);
    expect(fired(NEN_TAG.purchaseNone)).toBe(1);
  });

  /*
   * EC・質問・計測リンクの再試行は、前に流した SQL と同じ文を求める。付け直しの都合でここを変えると、配備をまたいだ処理が再開できない。
   * 値は、付け直しを作り直す前の本線で流れた SQL から取った。共通の口を変えると決めた時だけ、値を入れ直す。
   */
  test('タグの付け外しの共通の口が流す SQL は、付け直しを作り直す前と同じ', async () => {
    shop('a');
    const id = friend('f1');
    const queries: string[] = [];
    const target = new Proxy(db.db, { get(source, key) {
      const value = Reflect.get(source, key) as unknown;
      if (key === 'prepare') return (sql: string) => { queries.push(sql); return source.prepare(sql); };
      return typeof value === 'function' ? value.bind(source) : value;
    } }) as D1Database;
    await attachTagAndFireSideEffects(target, id, NEN_TAG.purchaseNone);
    run("UPDATE friend_tag_side_effect_runs SET status='pending', attempt_count=0");
    await attachTagAndFireSideEffects(target, id, NEN_TAG.purchaseNone);
    await detachTagAndFireSideEffects(target, id, NEN_TAG.purchaseNone);
    await detachTagAndFireSideEffects(target, id, NEN_TAG.member, 'receipt');
    await listPendingFriendTagSideEffectRuns(target);
    await listStuckFriendTagSideEffectRuns(target);
    await countStuckFriendTagSideEffectRuns(target);
    const text = [...new Set(queries)].filter((sql) => /friend_tag/.test(sql)).sort().join('\n;\n');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    expect(Buffer.from(digest).toString('hex')).toBe('e25314a68396c7df3c8ecb729a7d05ea602f4a574e865a3c42333c5845372756');
  });

  test('付いた日時は、日付として読める日本時間のまま', async () => {
    shop('a');
    friend('f1');
    await scheduled(at(0));
    const { since } = db.raw.prepare('SELECT DISTINCT assigned_at since FROM friend_tags').get() as { since: string };
    expect(since).toMatch(/^2026-12-01T09:00:00\.000\d{6}\+09:00$/);
    expect(Date.parse(since)).toBe(at(0).getTime());
  });
});

describe('対象にしてよいと確かめられた店だけ触る', () => {
  const bundle = (features: unknown, version: unknown = 1) => JSON.stringify({ version, data: { features } });

  test.each([['接続の記録が無い古いつながり', null, true], ['つながっている', 'connected', true], ['止めた', 'paused', false], ['鍵が切れた', 'auth_expired', false], ['不調', 'degraded', false], ['回数の上限', 'rate_limited', false]] as const)(
    'EC の接続：%s', async (_name, status, target) => {
      shop('a');
      const id = friend('f1');
      hold(id, NEN_TAG.petRegistered);
      if (status) connect(status);
      await scheduled(at(0));
      await byHand(at(0.1));
      expect([has(id, NEN_TAG.member), has(id, NEN_TAG.petRegistered), kept('a').excluded]).toEqual([target, !target, target ? null : 'ec_stopped']);
      // つなぎ直すと、理由が消えて動く。
      if (status) run("UPDATE ec_connectors SET status='connected'");
      await scheduled(at(0.25));
      expect([has(id, NEN_TAG.member), kept('a').excluded]).toEqual([true, null]);
    });

  test.each([
    ['feature.photo_review', 'true', null], ['feature.photo_review', '{"enabled":true}', null], ['feature.settings_bundle_v1', bundle({}), null], ['feature.settings_bundle_v1', bundle({ photo_review: true, ec_commerce: true }), null],
    ['feature.photo_review', 'false', 'photo_review_off'], ['feature.ec_commerce', '{"enabled":false}', 'ec_off'], ['feature.settings_bundle_v1', bundle({ ec_commerce: false }), 'ec_off'], ['feature.specialized.catalog', '[]', 'ec_off'],
    ['feature.photo_review', '{', 'setting_unreadable'], ['feature.photo_review', '{}', 'setting_unreadable'], ['feature.ec_commerce', '"on"', 'setting_unreadable'], ['feature.ec_commerce', '', 'setting_unreadable'], ['feature.specialized.catalog', '{}', 'setting_unreadable'],
    ['feature.settings_bundle_v1', '{', 'setting_unreadable'], ['feature.settings_bundle_v1', bundle({}, 0), 'setting_unreadable'], ['feature.settings_bundle_v1', bundle([]), 'setting_unreadable'], ['feature.settings_bundle_v1', bundle({ photo_review: 'false' }), 'setting_unreadable'],
  ])('設定 %s = %s', async (key, value, excluded) => {
    shop('a');
    const id = friend('f1');
    setting(key, value);
    await scheduled(at(0));
    expect([has(id, NEN_TAG.member), kept('a').excluded]).toEqual([excluded === null, excluded]);
  });

  test('EC につないだことの無い店には、控えも残さない。つないだだけで会員情報が無い店は、理由を残す', async () => {
    shop('food', false);
    shop('new', false);
    connect('connected', 'new.test', 'new');
    const ids = [friend('f1', 'food'), friend('f2', 'new')];
    for (const id of ids) hold(id, NEN_TAG.petRegistered);
    expect(await scheduled(at(0))).toMatchObject({ friends: 0, hasMore: false });
    expect(count('SELECT COUNT(*) n FROM friend_tags')).toBe(2);
    expect(count("SELECT COUNT(*) n FROM account_settings WHERE line_account_id='food'")).toBe(0);
    expect(kept('new').excluded).toBe('no_member_data');
  });

  test('その店の持ち物のランクのタグは付け、別の店・別の統括のタグは付けも外しもしない', async () => {
    shop('a');
    shop('b');
    run("INSERT INTO tenants(id,name) VALUES('other','別の統括')");
    run("UPDATE line_accounts SET tenant_id='other' WHERE id='b'");
    for (const id of ['f1', 'f2']) friend(id);
    run("INSERT INTO tags(id,name,normalized_name,line_account_id) VALUES('mine','自店','自店','a'),('other','他店','他店','b')");
    run("INSERT INTO nen_rank_settings(id,line_account_id,rank_key,name,tag_id,created_at,updated_at) VALUES('1','a','gold','金','mine','x','x'),('2','a','silver','銀','other','x','x')");
    run("INSERT INTO nen_ec_member_snapshots(friend_id,synced_at,member_rank_key) VALUES('f1','x','gold'),('f2','x','silver')");
    hold('f1', 'other');
    await scheduled(at(0));
    expect([has('f1', 'mine'), has('f1', 'other'), has('f2', 'other')]).toEqual([true, true, false]);
  });

  test.each([['ECがランクを知らせていない', true, null, true], ['設定に無いランク', true, 'vip', false], ['店の設定が無い', false, 'vip', true], ['一致する', true, 'gold', true]] as const)(
    '今のランクのタグ：%s時', async (_name, configured, key, stays) => {
      shop('a');
      const id = friend('f1');
      if (configured) run("INSERT INTO nen_rank_settings(id,line_account_id,rank_key,name,tag_id,created_at,updated_at) VALUES('r','a','gold','ゴールド',?,'x','x')", NEN_TAG.rankGold);
      run("INSERT INTO nen_ec_member_snapshots(friend_id,synced_at,member_rank_key) VALUES(?,'x',?)", id, key);
      hold(id, NEN_TAG.rankGold);
      await scheduled(at(0));
      expect(has(id, NEN_TAG.rankGold)).toBe(stays);
    });

  test('店が削除したタグがあっても失敗にせず、残りを付ける', async () => {
    shop('a');
    const id = friend('f1');
    run('DELETE FROM tags WHERE id=?', NEN_TAG.member);
    db.raw.pragma('foreign_keys = ON');
    expect(await scheduled(at(0))).toMatchObject({ failed: 0, skipped: 0 });
    expect([has(id, NEN_TAG.member), has(id, NEN_TAG.ecLinked)]).toEqual([false, true]);
  });
});

/** 処理の途中か、これから再開される EC の出来事。 */
function ecEvent(id: string, { status = 'retryable_failed', event = 'failed', attempts = 0, to = id as string | null, customer = null as string | null, source = 'eccube:a', retryAt = '2026-12-31T00:00:00.000Z' as string | null } = {}): void {
  run("INSERT INTO ec_events(id,source,external_event_id,event_type,line_account_id,customer_id,line_user_id,payload,status,received_at,updated_at) VALUES('e-'||?,?,'x-'||?,'ec.order.confirmed','a',?,?,'{}',?,'x','x')", id, source, id, customer, to, event);
  run("INSERT INTO ec_action_executions(id,event_id,line_account_id,action_type,rule_version,idempotency_key,status,attempt_count,next_retry_at,created_at,updated_at) VALUES('w-'||?,'e-'||?,'a','process','1','k-'||?,?,?,?,'x','x')", id, id, id, status, attempts, status === 'retryable_failed' ? retryAt : null);
}
function memberLink(friendId: string, source: string, shopKey: string): void {
  db.raw.pragma('foreign_keys = OFF');
  run("INSERT INTO ec_identity_links(id,tenant_id,candidate_id,source_key,shop_key,external_customer_id,line_account_id,friend_id,linked_at) VALUES('l','default','c',?,?,'7','a',?,'x')", source, shopKey, friendId);
}

/*
 * 計画と書き込みの間に変わり得る物の表。f1 は付けるだけ、f2 は取り除くだけ、f3 は両方、f4 は変えるタグが無い人。
 * どれが変わっても、4人とも1件も書かれず、見送った人として残ること。
 */
const PEOPLE = ['f1', 'f2', 'f3', 'f4'];
const each = (work: (id: string) => void) => () => PEOPLE.forEach(work);
const everyone = (sql: string) => () => { run(`${sql} IN ('f1','f2','f3','f4')`); };
const recent = toJstString(minutes(-1));
/** 3番目は、選んだ後・計画の前に変わった時も、誰にも書かないはずの物か。 */
const CHANGES: Array<[string, () => void, boolean]> = [
  ['友だちが別の店へ移る', everyone("UPDATE friends SET line_account_id='b' WHERE id"), true],
  ['友だちがブロックする', everyone('UPDATE friends SET is_following=0 WHERE id'), true],
  ['会員との結び付きが変わる', everyone("UPDATE friends SET user_id='other-'||id WHERE id"), false],
  ['EC の接続が止まる', () => { connect('paused'); }, true],
  ['EC の機能を切る', () => { setting('feature.ec_commerce', 'false'); }, true],
  ['写真の審査を切る', () => { setting('feature.photo_review', 'false'); }, true],
  ['まとめた設定で切る', () => { setting('feature.settings_bundle_v1', '{"version":1,"data":{"features":{"photo_review":false}}}'); }, true],
  ['専用機能の一覧から EC を抜く', () => { setting('feature.specialized.catalog', '[]'); }, true],
  ['設定が壊れる', () => { setting('feature.ec_commerce', '{'); }, true],
  ['店の会員情報が無くなる', () => { run("DELETE FROM nen_ec_member_snapshots WHERE friend_id='a-old'"); }, true],
  ['ランクの設定が変わる', () => { run("INSERT INTO nen_rank_settings(id,line_account_id,rank_key,name,tag_id,created_at,updated_at) VALUES('r','a','gold','金',NULL,'x','x')"); }, true],
  ['動かすタグが別の店の物になる', () => { run("UPDATE tags SET line_account_id='b' WHERE id IN (?,?)", NEN_TAG.purchaseNone, NEN_TAG.petRegistered); }, false],
  ['動かさないタグが、この店で使えるようになる', () => { run("UPDATE tags SET line_account_id='a' WHERE id=?", NEN_TAG.healthDiary); }, false],
  ['別の処理が同じ時刻にタグを足す', each((id) => { hold(id, 'hand', toJstString(at(0))); }), false],
  ['取り除くはずのタグが付け直される', () => { run("UPDATE friend_tags SET assigned_at='y'"); }, false],
  ['配信停止を選ぶ', each((id) => { hold(id, NEN_TAG.deliveryOptout, 'y'); }), false],
  ['注文が届く', each((id) => { run("INSERT INTO nen_ec_member_snapshots(friend_id,synced_at,purchase_count) VALUES(?,'x',1)", id); }), false],
  ['日付を変えずに日記を上書きする', () => { run('UPDATE nen_health_logs SET heart_rate_bpm=80'); }, false],
  ['体調の印が変わる', () => { run("UPDATE nen_care_flags SET status='resolved'"); }, false],
  ['写真が採用される', () => { run("UPDATE nen_photo_submissions SET status='adopted'"); }, false],
  ['ペットの体重が変わる', () => { run('UPDATE nen_pet_profiles SET weight_kg=30'); }, false],
  ['ペットを直した直後', () => { run('UPDATE nen_pet_profiles SET updated_at=?', recent); }, true],
  ['ペットを保管した直後', () => { run("UPDATE nen_pet_profiles SET archived_at='x', updated_at=?", recent); }, true],
  ['保管済みのペットだけが新しい', each((id) => { run("INSERT INTO nen_pet_profiles(id,friend_id,name,archived_at,created_at,updated_at) VALUES('gone-'||?,?,'犬','x','x',?)", id, id, recent); }), true],
  ['日記を書いた直後', () => { run('UPDATE nen_health_logs SET created_at=?', recent); }, true],
  ['写真を審査した直後', () => { run("UPDATE nen_photo_submissions SET status='rejected', updated_at=?", recent); }, true],
  ['体調の印を閉じた直後', () => { run("UPDATE nen_care_flags SET status='resolved', updated_at=?", recent); }, true],
  ['EC の出来事が途中で止まっている', each((id) => { ecEvent(id); }), true],
  ['EC の出来事を処理している', each((id) => { ecEvent(id, { status: 'processing', event: 'processing' }); }), true],
  ['EC の出来事を受け取ったばかり', each((id) => { ecEvent(id, { status: 'pending', event: 'received' }); }), true],
];

describe.each(STARTS)('計画と書き込みの間に変わる物（%s）', (kind, start) => {
  const written = () => ['SELECT * FROM friend_tags ORDER BY friend_id, tag_id', 'SELECT * FROM friend_tag_side_effect_runs', 'SELECT * FROM automation_runs'].map((sql) => db.raw.prepare(sql).all());
  const shape = () => PEOPLE.map((id) => [has(id, NEN_TAG.purchaseNone), has(id, NEN_TAG.petRegistered)]);
  async function prepare(): Promise<void> {
    shop('a');
    shop('b');
    run("INSERT INTO tags(id,name,normalized_name) VALUES('hand','手','手')");
    for (const id of PEOPLE) {
      friend(id);
      run("INSERT INTO nen_pet_profiles(id,friend_id,name,animal_type,weight_kg,created_at,updated_at) VALUES('pet-'||?,?,'犬','dog',5,'x','x')", id, id);
      run("INSERT INTO nen_health_logs(id,pet_id,friend_id,logged_on,stool_status,appetite,created_at) VALUES('log-'||?,'pet-'||?,?,'2026-11-01','normal','good','x')", id, id, id);
      run("INSERT INTO nen_care_flags(id,pet_id,friend_id,flag_type,status,detected_at,updated_at) VALUES('flag-'||?,'pet-'||?,?,'poor_appetite','active','x','x')", id, id, id);
      run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('photo-'||?,?,'pet-'||?,'k-'||?,'https://example.test/p','image/png','x','x')", id, id, id, id);
    }
    run("UPDATE tags SET line_account_id='b' WHERE id=?", NEN_TAG.healthDiary);
    await scheduled(at(-1));
    run("DELETE FROM friend_tags WHERE friend_id IN ('f1','f3') AND tag_id=?", NEN_TAG.purchaseNone);
    // ペットを持つ人なので、「登録なし」のタグは取り除く側になる。
    for (const id of ['f2', 'f3']) hold(id, NEN_TAG.petUnregistered);
    automation(NEN_TAG.purchaseNone);
    automation(NEN_TAG.petUnregistered, 'remove');
  }
  const leftover = () => PEOPLE.map((id) => has(id, NEN_TAG.petUnregistered));

  test('対照：何も変わらなければ、4人とも計画どおりにそろう', async () => {
    await prepare();
    expect(await interleave(WRITE, (target) => start(at(0), target), () => undefined)).toMatchObject({ friends: 4, added: 2, removed: 2, skipped: 0, failed: 0 });
    expect([shape(), leftover()]).toEqual([Array(4).fill([true, true]), Array(4).fill(false)]);
    expect(count('SELECT COUNT(*) n FROM automation_runs')).toBe(0);
  });

  test.each(CHANGES)('%s：誰にも1件も書かず、見送った人に数える', async (_name, change) => {
    await prepare();
    let after: unknown;
    const result = await interleave(WRITE, (target) => start(at(0), target), () => { change(); after = written(); });
    expect(written()).toEqual(after);
    expect(result).toMatchObject({ friends: 4, added: 0, removed: 0, skipped: 4, failed: 0 });
    if (kind === '定期') expect(waitingIds('a')).toEqual(PEOPLE);
  });

  test.each(CHANGES)('選んだ後・計画の前に、%s：古い見方では書かない', async (_name, change, untouched) => {
    await prepare();
    let after: unknown;
    const result = await interleave(PLAN, (target) => start(at(0), target), () => { change(); after = written(); });
    if (untouched) expect([written(), result.skipped]).toEqual([after, 4]);
    else expect([result.skipped, leftover()]).toEqual([0, Array(4).fill(_name === '動かすタグが別の店の物になる' ? expect.any(Boolean) : false)]);
  });

  test.each([['取り除く文', 'DELETE', ['f2', 'f3']], ['付ける文', 'INSERT', ['f1', 'f3']]] as const)('%sが失敗したら、その人の分が全部戻り、ほかの人は進む', async (_name, statement, bad) => {
    await prepare();
    const before = [shape(), leftover()];
    db.raw.exec(`CREATE TRIGGER broken BEFORE ${statement} ON friend_tags BEGIN SELECT RAISE(ABORT,'壊れた'); END`);
    expect(await start(at(0))).toMatchObject({ failed: 2, skipped: 0 });
    PEOPLE.forEach((id, index) => {
      const same = [shape()[index], leftover()[index]];
      if ((bad as readonly string[]).includes(id)) expect(same).toEqual([before[0][index], before[1][index]]);
      else expect(same).toEqual([[true, true], false]);
    });
  });

  test.each([
    ['全部', [NEN_TAG.petRegistered, NEN_TAG.actionPhotoPosted]],
    ['一部', [NEN_TAG.petRegistered]],
  ] as const)('外す予定のタグの%sが書き込み直前に別の処理で消えていた時は、付ける側も書かずに見送る', async (_scope, gone) => {
    shop('a');
    const id = friend('f1');
    hold(id, NEN_TAG.petRegistered);
    hold(id, NEN_TAG.actionPhotoPosted);
    automation(NEN_TAG.purchaseNone);
    automation(NEN_TAG.petRegistered, 'remove');
    let snapshotAfterDelete: unknown;
    const result = await interleave(WRITE, (target) => start(at(0), target), () => {
      for (const tagId of gone) {
        run('DELETE FROM friend_tags WHERE friend_id=? AND tag_id=?', id, tagId);
      }
      snapshotAfterDelete = written();
    });
    expect(result).toMatchObject({ friends: 1, added: 0, removed: 0, skipped: 1, failed: 0 });
    expect(written()).toEqual(snapshotAfterDelete);
    expect(has(id, NEN_TAG.member)).toBe(false);
    expect(has(id, NEN_TAG.purchaseNone)).toBe(false);
    expect(line.push).not.toHaveBeenCalled();
    if (kind === '定期') expect(waitingIds('a')).toEqual([id]);
    expect(await start(at(0.25))).toMatchObject({ friends: 1, skipped: 0, failed: 0 });
    expect([has(id, NEN_TAG.member), has(id, NEN_TAG.purchaseNone), has(id, NEN_TAG.petRegistered), has(id, NEN_TAG.actionPhotoPosted)]).toEqual([
      true, true, false, false,
    ]);
    expect([count('SELECT COUNT(*) n FROM automation_runs'), count('SELECT COUNT(*) n FROM friend_tag_side_effect_runs'), line.push.mock.calls.length]).toEqual([0, 0, 0]);
  });
});

describe('付け直し × 本人の出来事', () => {
  /** 本人の出来事。記録だけを入れる record と、そのタグを合わせる sync に分ける。 */
  const PET = ['ペットの登録', NEN_TAG.petRegistered, NEN_TAG.petUnregistered,
    (id: string, when: string) => { run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('pet',?,'犬',?,?)", id, when, when); }, syncNenPetTags] as const;
  const ORDER = ['はじめての注文', NEN_TAG.purchaseFirst, NEN_TAG.purchaseNone,
    (id: string, when: string) => { run('INSERT INTO nen_ec_member_snapshots(friend_id,synced_at,purchase_count) VALUES(?,?,1)', id, when); ecEvent(id); }, async (target: D1Database, id: string, now: Date) => {
      await syncNenEcTags(target, id, now);
      run("UPDATE ec_action_executions SET status='succeeded'");
    }] as const;
  const EVENTS = [
    PET, ORDER,
    ['健康日記', NEN_TAG.healthDiary, null, (id: string, when: string) => {
      run("INSERT INTO nen_health_logs(id,pet_id,friend_id,logged_on,stool_status,appetite,created_at) VALUES('log','pet-1',?,'2026-12-01','normal','good',?)", id, when);
    }, syncNenHealthTags],
    ['写真の投稿', NEN_TAG.actionPhotoPosted, null, (id: string, when: string) => {
      run("INSERT INTO nen_photo_submissions(id,friend_id,pet_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('photo',?,'pet-1','k','https://example.test/p','image/png',?,?)", id, when, when);
    }, syncNenPhotoTags],
  ] as const;

  describe.each(EVENTS)('%s', (_event, gained, lost, record, sync) => {
    function prepare(): string {
      shop('a');
      automation(gained);
      if (lost) automation(lost, 'remove');
      return friend('f1');
    }
    const result = (id: string) => [has(id, gained), fired(gained), lost && has(id, lost), lost && fired(lost, 'remove')];

    test.each(STARTS)('%sが計画した後に出来事が入る：出来事の結果が残り、案内は1回だけ', async (_name, start) => {
      const id = prepare();
      if (lost) hold(id, lost);
      await interleave(WRITE, (target) => start(at(0), target), async () => { record(id, toJstString(at(0))); await sync(db.db, id, at(0)); });
      expect(result(id)).toEqual([true, 1, lost && false, lost && 1]);
      await scheduled(at(0.25));
      expect([...result(id), has(id, NEN_TAG.deliveryOrder)]).toEqual([true, 1, lost && false, lost && 1, true]);
    });

    test.each(STARTS)('%sが終わった後に出来事が入る：案内は1回だけ', async (_name, start) => {
      const id = prepare();
      await start(at(0));
      record(id, toJstString(minutes(1)));
      await sync(db.db, id, minutes(1));
      await scheduled(at(0.25));
      expect(result(id)).toEqual([true, 1, lost && false, lost && 1]);
    });

    test.each(STARTS)('出来事の記録とタグの間に%sが入る：その人は見送るので、出来事の案内は消えない', async (_name, start) => {
      const id = prepare();
      if (lost) hold(id, lost);
      record(id, toJstString(minutes(-9)));
      expect(await start(at(0))).toMatchObject({ friends: 1, skipped: 1, added: 0, removed: 0 });
      await sync(db.db, id, minutes(1));
      expect(result(id)).toEqual([true, 1, lost && false, lost && 1]);
      await scheduled(at(0.25));
      expect([fired(gained), has(id, NEN_TAG.deliveryOrder)]).toEqual([1, true]);
    });
  });

  test('記録から10分を過ぎた人は、見送らずにそろえる', async () => {
    shop('a');
    const id = friend('f1');
    PET[3](id, toJstString(minutes(-11)));
    expect(await scheduled(at(0))).toMatchObject({ skipped: 0 });
    expect(has(id, NEN_TAG.petRegistered)).toBe(true);
  });

  test('静かに付いた後の、中身の変わらない EC の知らせでは何も動かず、2回目の注文ではその分だけが動く', async () => {
    shop('a');
    friend('f1');
    const receive = async (eventId: string, when: Date, event: Record<string, unknown>) => {
      run("INSERT INTO ec_events(id,source,external_event_id,event_type,line_account_id,customer_id,line_user_id,payload,status,received_at,updated_at) VALUES(?,'eccube:a',?,?,'a','7','f1','{}','received','x','x')", eventId, eventId, String(event.event_type));
      await processEcEvent(db.db, {
        account: db.raw.prepare("SELECT * FROM line_accounts WHERE id='a'").get() as never, lineAccountId: 'a', eventRowId: eventId, now: when.toISOString(),
        event: { occurred_at: when.toISOString(), customer_id: 7, line_user_id: 'f1', ...event, event_id: eventId } as never,
      });
    };
    await receive('first', at(-1), { event_type: 'ec.order.confirmed', order: { number: 'N-1', total: 3_000 } });
    // 前から買っていて、タグだけがまだ付いていない人。
    run("DELETE FROM friend_tags WHERE friend_id='f1'");
    run('DELETE FROM friend_tag_side_effect_runs');
    const watched = [NEN_TAG.member, NEN_TAG.purchaseFirst, NEN_TAG.purchaseRepeat];
    for (const tagId of watched) automation(tagId);
    await scheduled(at(0));
    expect(has('f1', NEN_TAG.purchaseFirst)).toBe(true);
    await receive('same', minutes(1), { event_type: 'ec.customer.profile_updated' });
    expect(watched.map((tagId) => fired(tagId))).toEqual([0, 0, 0]);
    await receive('second', minutes(2), { event_type: 'ec.order.confirmed', order: { number: 'N-2', total: 4_000 } });
    expect(watched.map((tagId) => fired(tagId))).toEqual([0, 0, 1]);
  });
});

describe('誰の EC の出来事を待つか', () => {
  const waits = async () => (await scheduled(at(0))).skipped === 1;

  test('店別の保存キーを持つ友だちは、LINE の番号で見分けて待つ', async () => {
    shop('a');
    const id = friend('f1');
    run("UPDATE friends SET line_user_id='musubo-scope:f1:U1' WHERE id=?", id);
    ecEvent(id, { to: 'U1' });
    expect(count("SELECT COUNT(*) n FROM friends WHERE id='f1' AND line_platform_user_id='U1'")).toBe(1);
    expect(await waits()).toBe(true);
  });

  test.each([
    ['接続元・ショップが合う', 'eccube:a', 'shop.test', true], ['別の接続元', 'eccube:old', 'shop.test', false], ['別のショップ', 'eccube:a', 'old.test', false],
  ])('LINE の番号が無い出来事は、会員の結び付きで決める：%s', async (_name, source, shopKey, expected) => {
    shop('a');
    connect('connected');
    const id = friend('f1');
    ecEvent(id, { to: null, customer: '7' });
    memberLink(id, source, shopKey);
    expect(await waits()).toBe(expected);
    run("UPDATE ec_identity_links SET unlinked_at='x'");
    expect(await scheduled(at(0.25))).toMatchObject({ skipped: 0 });
  });

  test('会員の結び付きが別の友だちを指す出来事では、LINE の番号の人ではなく、結び付いた人を待つ', async () => {
    shop('a');
    connect('connected');
    for (const id of ['f1', 'f2']) friend(id);
    ecEvent('f1', { customer: '7' });
    memberLink('f2', 'eccube:a', 'shop.test');
    await scheduled(at(0));
    expect(waitingIds('a')).toEqual(['f2']);
  });

  test.each([
    ['済んだ', { status: 'succeeded', event: 'processed' }], ['送らずに終えた', { status: 'skipped', event: 'skipped' }], ['上限まで失敗した', { status: 'permanent_failed' }], ['回数を使い切った', { attempts: 3 }],
    ['処理は済み、控えだけが残った', { status: 'processing', event: 'processed' }], ['相手が決まらない', { status: 'pending', event: 'identity_pending' }],
    ['次の時刻が無い昔の失敗', { attempts: 1, retryAt: null }], ['昔の失敗を送り直した処理が、途中で止まったまま', { attempts: 1, retryAt: null, event: 'processing' }],
  ])('もう再開しない出来事は待たない：%s', async (_name, options) => {
    shop('a');
    const id = friend('f1');
    ecEvent(id, options);
    expect(await waits()).toBe(false);
    expect(has(id, NEN_TAG.member)).toBe(true);
  });
});

describe('EC の処理の途中で、結び付きや昔の失敗が変わる時', () => {
  test.each([['次の時刻が無い昔の失敗', { attempts: 1, retryAt: null }], ['上限まで失敗した', { status: 'permanent_failed', attempts: 3 }]])('%sでも、EC が送り直して処理している間は待つ', async (_name, options) => {
    shop('a');
    const id = friend('f1');
    ecEvent(id, { ...options, event: 'processing' });
    run('UPDATE ec_events SET updated_at=?', minutes(-59).toISOString());
    expect(await scheduled(at(0))).toMatchObject({ skipped: 1 });
    expect(await scheduled(at(0.25))).toMatchObject({ skipped: 0 });
    expect(has(id, NEN_TAG.member)).toBe(true);
  });

  test('タグを付ける直前に、上限まで失敗した注文を EC が送り直し始めたら、1件も書かない', async () => {
    shop('a');
    friend('f1');
    ecEvent('f1', { status: 'permanent_failed', attempts: 3 });
    const result = await interleave(WRITE, (target) => scheduled(at(0), target), () => { run("UPDATE ec_events SET status='processing', updated_at=?", at(0).toISOString()); });
    expect([result.added, result.skipped, count("SELECT COUNT(*) n FROM friend_tags WHERE friend_id='f1'")]).toEqual([0, 1, 0]);
  });

  // f1 は処理を始めた時に決まった本人、f2 は途中の変更の後に決まる別の人。
  test.each([
    ['結び付きが外れる', () => { memberLink('f1', 'eccube:a', 'shop.test'); }, "UPDATE ec_identity_links SET unlinked_at='x'", 'f2'],
    ['別の人へ結び付く', () => undefined, 'link', 'f1'],
  ])('注文の情報を残した後に%s：始めに決まった本人のタグには触らず、本人の自動化が動く', async (_name, before, change, line) => {
    shop('a');
    connect('connected');
    for (const id of ['f1', 'f2']) friend(id);
    ecEvent('f2', { status: 'pending', event: 'received', customer: '7' });
    before();
    automation(NEN_TAG.purchaseFirst);
    const received = await interleave(/^SELECT customer_id, orders_json, subscription_json, purchase_count/, (target) => processEcEvent(target, {
      account: db.raw.prepare("SELECT * FROM line_accounts WHERE id='a'").get() as never, lineAccountId: 'a', eventRowId: 'e-f2', now: at(0).toISOString(),
      event: { event_id: 'x-f2', event_type: 'ec.order.confirmed', customer_id: 7, line_user_id: line, occurred_at: at(0).toISOString(), order: { number: 'N-1', total: 3_000 } } as never,
    }), async () => {
      expect(count("SELECT COUNT(*) n FROM nen_ec_member_snapshots WHERE friend_id='f1' AND purchase_count=1")).toBe(1);
      if (change === 'link') memberLink('f2', 'eccube:a', 'shop.test');
      else run(change);
      await scheduled(at(0));
      expect([has('f1', NEN_TAG.purchaseFirst), waitingIds('a').includes('f1')]).toEqual([false, true]);
    });
    expect([received, has('f1', NEN_TAG.purchaseFirst), fired(NEN_TAG.purchaseFirst)]).toEqual(['processed', true, 1]);
  });
});

describe('前の付与の後処理が、まだ動いているかもしれない時', () => {
  /** 前に付いて外れたタグの、後処理の記録。 */
  const effect = (id: string, updated: string, status = 'pending', tagId: string = NEN_TAG.purchaseNone) =>
    run("INSERT INTO friend_tag_side_effect_runs(friend_id,tag_id,step_key,assigned_at,status,created_at,updated_at) VALUES(?,?,'event_tag_change','y',?,'x',?)", id, tagId, status, updated);

  test.each(STARTS)('%s：最近動いた後処理があるタグは付けず、人ごと見送る。昔のやり残しなら待たずに付ける', async (_name, start) => {
    shop('a');
    for (const id of ['f1', 'f2']) friend(id);
    effect('f1', toJstString(minutes(-59)));
    effect('f2', toJstString(minutes(-61)));
    // 今回付けないタグの後処理は、最近動いていても待たない。
    effect('f2', toJstString(minutes(-1)), 'pending', NEN_TAG.petRegistered);
    expect(await start(at(0))).toMatchObject({ skipped: 1, failed: 0 });
    expect(['f1', 'f2'].map((id) => [has(id, NEN_TAG.purchaseNone), has(id, NEN_TAG.member)])).toEqual([[false, false], [true, true]]);
    expect(await start(at(0.25))).toMatchObject({ skipped: 0, failed: 0 });
    expect(has('f1', NEN_TAG.purchaseNone)).toBe(true);
  });

  test.each(STARTS)('%s：計画の後・付ける直前に後処理が動いても、1件も書かない', async (_name, start) => {
    shop('a');
    friend('f1');
    expect(await interleave(WRITE, (target) => start(at(0), target), () => { effect('f1', toJstString(minutes(0)), 'running'); })).toMatchObject({ added: 0, skipped: 1 });
    expect(count("SELECT COUNT(*) n FROM friend_tags WHERE friend_id='f1'")).toBe(0);
  });

  test('付与の後処理の途中でタグが外れても、付け直しは付けない', async () => {
    shop('a');
    friend('f1');
    vi.useFakeTimers({ toFake: ['Date'], now: at(0) });
    try {
      // マイルの記録が済み、シナリオ登録の途中。
      await interleave(/^SELECT line_account_id FROM friends/, (target) => attachTagAndFireSideEffects(target, 'f1', NEN_TAG.purchaseNone), async () => {
        run('DELETE FROM friend_tags');
        expect(await scheduled(at(0))).toMatchObject({ added: 0, skipped: 1 });
      });
    } finally { vi.useRealTimers(); }
    expect(has('f1', NEN_TAG.purchaseNone)).toBe(false);
  });
});

describe('見送った人・失敗した人と、進む位置', () => {
  test('見送った人は次の回の最初に見直し、そろえば一覧から消える', async () => {
    shop('a');
    friends(0, 25);
    ecEvent('f0003');
    expect(await scheduled(at(0))).toMatchObject({ friends: 20, skipped: 1, hasMore: true });
    expect(kept('a').waiting).toEqual([{ id: 'f0003', at: at(0).toISOString() }]);
    expect(await scheduled(at(0.25))).toMatchObject({ friends: 6, skipped: 1, hasMore: false });
    expect(kept('a').waiting).toEqual([{ id: 'f0003', at: at(0.25).toISOString() }]);
    run("UPDATE ec_action_executions SET status='succeeded'");
    await scheduled(at(0.5));
    expect([has('f0003', NEN_TAG.member), waitingIds('a')]).toEqual([true, []]);
  });

  test('変えるタグが無い人も、使えるタグが変わったら見送り、次の回にそろえる', async () => {
    shop('a');
    shop('b');
    const id = friend('f1');
    run("UPDATE tags SET line_account_id='b' WHERE id=?", NEN_TAG.purchaseNone);
    await scheduled(at(-1));
    await interleave(/^SELECT 1 AS same/, (target) => scheduled(at(0), target), () => { run('UPDATE tags SET line_account_id=NULL WHERE id=?', NEN_TAG.purchaseNone); });
    expect([waitingIds('a'), has(id, NEN_TAG.purchaseNone)]).toEqual([['f1'], false]);
    await scheduled(at(0.25));
    expect([waitingIds('a'), has(id, NEN_TAG.purchaseNone)]).toEqual([[], true]);
  });

  test('見送った人が何人いても、1回の半分はまだ見ていない人に使う', async () => {
    shop('a');
    const ids = friends(0, 60);
    ids.slice(0, 20).forEach((id) => ecEvent(id));
    await scheduled(at(0));
    expect([position().last, waitingIds('a').length]).toEqual(['f0019', 20]);
    await scheduled(at(0.25));
    expect([position().last, waitingIds('a').length]).toEqual(['f0029', 20]);
    // 一覧の中でも、試したのが古い人から順に回る。
    expect(kept('a').waiting.filter((item) => item.at === at(0).toISOString()).map((item) => item.id)).toEqual(ids.slice(10, 20));
  });

  test('ずっと失敗する人が2つの店にいても、後ろで待つ人に順番が回る', async () => {
    shop('a');
    shop('b');
    for (let index = 0; index < 15; index += 1) { friend(`a${index + 10}`); friend(`b${index + 10}`, 'b'); }
    friend('b99', 'b');
    friends(0, 90);
    breakWrites("NEW.friend_id<'c'");
    let day = 0;
    const next = async () => { await scheduled(at(day)).catch(() => undefined); day += 0.25; };
    while (day < 5 && !waitingIds('b').includes('b99')) await next();
    db.raw.exec('DROP TRIGGER broken');
    breakWrites("NEW.friend_id<'b99'");
    // 待っている31人を10人ずつ回すので、4回で必ず全員に番が来る。
    for (let round = 0; round < 4; round += 1) await next();
    expect([has('b99', NEN_TAG.member), position().last > 'c']).toEqual([true, true]);
  });

  test('全員が失敗した回は位置を進めずに失敗を知らせ、同じ人たちがもう一度失敗したら先へ進む', async () => {
    shop('a');
    friends(0, 42);
    breakWrites("NEW.friend_id<'f0040'");
    await expect(scheduled(at(0))).rejects.toThrow('nen_tag_refresh_all_failed');
    expect([position().last, waitingIds('a').length]).toEqual(['', 20]);
    await expect(scheduled(at(0.25))).rejects.toThrow('nen_tag_refresh_all_failed');
    expect(position().last).toBe('f0019');
    for (let day = 0.5; day < 3; day += 0.25) await scheduled(at(day)).catch((error: Error) => { expect(error.message).toBe('nen_tag_refresh_all_failed'); });
    expect(has('f0041', NEN_TAG.member)).toBe(true);
  });

  test.each([['満杯', 200], ['あと5人で満杯', 195]])('一覧が%sの時に、次に見る人が全員失敗しても、同じ所で止まり続けない', async (_name, size) => {
    shop('a');
    const ids = friends(0, 211);
    setting('nen_tag_refresh', JSON.stringify({ waiting: ids.slice(0, size).map((id) => ({ id, at: at(-1).toISOString() })), excluded: null }));
    run("INSERT INTO nen_tag_refresh_state(id,last_friend_id,cycle_started_at,updated_at) VALUES(1,'f0199',?,?)", at(-1).toISOString(), at(-1).toISOString());
    breakWrites("NEW.friend_id < 'f0210'");
    for (let round = 0; round < 3; round += 1) await scheduled(at(round / 4)).catch((error: Error) => { expect(error.message).toBe('nen_tag_refresh_all_failed'); });
    expect([has('f0210', NEN_TAG.member), waitingIds('a').length]).toEqual([true, 200]);
  });

  test('1人のデータが読めない時も、ほかの人は進む', async () => {
    shop('a');
    friends(0, 3);
    const flaky = new Proxy(db.db, { get(target, key) {
      if (key !== 'prepare') { const value = Reflect.get(target, key) as unknown; return typeof value === 'function' ? value.bind(target) : value; }
      return (sql: string) => {
        const statement = target.prepare(sql);
        if (!PLAN.test(sql)) return statement;
        return { ...statement, bind: (...args: unknown[]) => (String(args[0]).includes('f0001') ? { all: async () => { throw new Error('読めない'); } } : statement.bind(...args)) };
      };
    } }) as D1Database;
    expect(await scheduled(at(0), flaky)).toMatchObject({ friends: 3, failed: 1 });
    expect(['f0000', 'f0001', 'f0002'].map((id) => has(id, NEN_TAG.member))).toEqual([true, false, true]);
    expect(waitingIds('a')).toEqual(['f0001']);
  });

  test('店を移った人・ブロックした人は、一覧から消える', async () => {
    shop('a');
    shop('b');
    for (const id of ['f1', 'f2']) { friend(id); ecEvent(id); }
    await scheduled(at(0));
    run("UPDATE friends SET line_account_id='b' WHERE id='f1'");
    run("UPDATE friends SET is_following=0 WHERE id='f2'");
    await scheduled(at(0.25));
    expect(waitingIds('a')).toEqual([]);
  });

  test('店ごとに覚えるのは200人まで。入りきらない人も、次の周で見る', async () => {
    shop('a');
    friends(0, 230);
    breakWrites("NEW.friend_id NOT LIKE '%9'");
    for (let day = 0; day < 6; day += 0.25) await scheduled(at(day)).catch(() => undefined);
    expect(kept('a').waiting).toHaveLength(200);
    db.raw.exec('DROP TRIGGER broken');
    for (let day = 6; day < 13; day += 0.25) await scheduled(at(day));
    expect([count('SELECT COUNT(*) n FROM friend_tags WHERE tag_id=?', NEN_TAG.member), waitingIds('a')]).toEqual([230, []]);
  });

  test.each([['計画の前', PLAN], ['タグを書く前', WRITE], ['位置を残す前', SAVE]])('先の定期を%sで止め、後の定期を最後まで動かす：先の定期の古い位置と一覧は残らない', async (_name, point) => {
    shop('a');
    friends(0, 25);
    ecEvent('f0003');
    automation(NEN_TAG.purchaseNone);
    let saved: unknown;
    const stale = await interleave(point, (target) => scheduled(at(0), target), async () => {
      run("UPDATE ec_action_executions SET status='succeeded'");
      await scheduled(at(0));
      ecEvent('f0010');
      saved = [position(), kept('a')];
    });
    expect(stale).toMatchObject({ hasMore: true, cursor: '' });
    expect([position(), kept('a')]).toEqual(saved);
    for (const day of [0.25, 0.5]) await scheduled(at(day));
    expect([count('SELECT COUNT(*) n FROM friend_tags WHERE tag_id=?', NEN_TAG.member), fired(NEN_TAG.purchaseNone)]).toEqual([25, 0]);
  });

  test('同じ時刻に2つの定期が動いても、先に始まって後に終わる方の古い一覧は残らない', async () => {
    shop('a');
    for (const id of ['f1', 'f2']) friend(id);
    ecEvent('f1');
    await interleave(SAVE, (target) => scheduled(at(0), target), async () => {
      run("UPDATE ec_action_executions SET status='succeeded'");
      await scheduled(at(0));
    });
    expect([waitingIds('a'), has('f1', NEN_TAG.member)]).toEqual([[], true]);
  });

  test('EC の出来事と処理の記録を、店の全件ぶん読まない', async () => {
    shop('a');
    friend('f1');
    const queries: string[] = [];
    const target = new Proxy(db.db, { get(source, key) {
      const value = Reflect.get(source, key) as unknown;
      if (key === 'prepare') return (sql: string) => { queries.push(sql); return source.prepare(sql); };
      return typeof value === 'function' ? value.bind(source) : value;
    } }) as D1Database;
    await scheduled(at(0), target);
    await scheduled(at(0.25), target);
    const guarded = queries.filter((sql) => WRITE.test(sql));
    expect(guarded.length).toBeGreaterThan(1);
    for (const sql of guarded) {
      const plan = (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill('')) as Array<{ detail: string }>).map((row) => row.detail);
      expect(plan.filter((detail) => /^SCAN (?!.*(json_each|VIRTUAL TABLE|CONSTANT ROW|subquery|SUBQUERY))/.test(detail))).toEqual([]);
      expect(plan.some((detail) => detail.includes('idx_ec_events_status_received (status=?'))).toBe(true);
    }
  });

  test('控えの値が読めない店も、最初から数え直して動く', async () => {
    shop('a');
    const id = friend('f1');
    setting('nen_tag_refresh', '{');
    await scheduled(at(0));
    expect([has(id, NEN_TAG.member), kept('a')]).toEqual([true, { waiting: [], excluded: null }]);
  });
});

test('本物の D1 と同じ上限で、日記200件ずつの20人分をまとめて進められる', async () => {
  shop('a');
  const ids = friends(0, 25);
  hold(ids[0], NEN_TAG.petRegistered);
  hold(ids[0], NEN_TAG.rankGold);
  const log = db.raw.prepare("INSERT INTO nen_health_logs(id,pet_id,friend_id,logged_on,weight_kg,stool_status,appetite,created_at) VALUES(?,?,?,?,5.5,'normal','good','x')");
  db.raw.pragma('foreign_keys = OFF');
  db.raw.transaction(() => { for (const id of ids) for (let day = 0; day < 200; day += 1) log.run(`${id}-${day}`, `p-${id}`, id, at(-day).toISOString().slice(0, 10)); })();
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] });
  try {
    const real = await mf.getD1Database('DB') as unknown as D1Database;
    const schema = db.raw.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid").all() as Array<{ sql: string }>;
    for (let from = 0; from < schema.length; from += 200) await real.batch(schema.slice(from, from + 200).map((row) => real.prepare(row.sql)));
    for (const id of ids) run("INSERT INTO nen_pet_profiles(id,friend_id,name,created_at,updated_at) VALUES('p-'||?,?,'犬','x','x')", id, id);
    for (const table of ['tenants', 'line_accounts', 'tags', 'friends', 'friend_tags', 'nen_ec_member_snapshots', 'nen_pet_profiles', 'nen_health_logs']) {
      const rows = db.raw.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
      const names = (db.raw.prepare(`PRAGMA table_xinfo(${table})`).all() as Array<{ name: string; hidden: number }>).filter((column) => column.hidden === 0).map((column) => column.name);
      for (let from = 0; from < rows.length; from += 500) {
        await real.prepare(`INSERT OR REPLACE INTO ${table}(${names.join(',')}) SELECT ${names.map((name) => `json_extract(value,'$.${name}')`).join(',')} FROM json_each(?)`).bind(JSON.stringify(rows.slice(from, from + 500))).run();
      }
    }
    expect(await refreshAllNenTags(real, { allTenants: true }, 500, at(0))).toMatchObject({ friends: 20, removed: 0, failed: 0, skipped: 0, hasMore: true });
    expect(await refreshAllNenTags(real, { allTenants: true }, 500, at(0.25))).toMatchObject({ friends: 5, failed: 0, skipped: 0, hasMore: false });
    // ペットを消すと日記も消える。取り除くのはペットの2件と日記の4件、付けるのは「登録なし」の1件。
    await real.prepare('DELETE FROM nen_pet_profiles WHERE friend_id=?').bind(ids[0]).run();
    expect(await refreshAllNenTags(real, ['a'], 500, at(0.5))).toMatchObject({ friends: 25, failed: 0, skipped: 0, added: 1, removed: 6 });
    expect(await real.prepare('SELECT COUNT(DISTINCT friend_id) n FROM friend_tags WHERE tag_id=?').bind(NEN_TAG.member).first()).toEqual({ n: 25 });
  } finally { await mf.dispose(); }
}, 60_000);


describe('再開する処理とのすき間（受け入れた残り）と、送り直し', () => {
  afterEach(() => vi.useRealTimers());
  test.each([59, 60, 61])('旧工程を読んだ後・予約前にタグが外れて、最後に動いてから%i分後に定期が動く：定期は動かさず、旧工程の再開だけが1件動かす', async age => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(0) });
    shop('a');
    const id = friend('f1');
    automation(NEN_TAG.purchaseNone);
    await attachTagAndFireSideEffects(db.db, id, NEN_TAG.purchaseNone);
    run('DELETE FROM automation_runs');
    run("UPDATE friend_tag_side_effect_runs SET status='pending', attempt_count=0 WHERE friend_id=? AND step_key='event_tag_change'", id);
    run("UPDATE friend_tag_side_effect_runs SET updated_at=?", toJstString(minutes(-age)));
    await interleave(/^UPDATE friend_tag_side_effect_runs\s+SET status = 'running'/,
      target => retryFriendTagSideEffects(target, id, NEN_TAG.purchaseNone), async () => {
        run("DELETE FROM friend_tags WHERE friend_id=? AND tag_id=?", id, NEN_TAG.purchaseNone);
        await scheduled(at(0));
        expect(has(id, NEN_TAG.purchaseNone)).toBe(age >= 60);
        expect(fired(NEN_TAG.purchaseNone)).toBe(0);
      });
    expect(fired(NEN_TAG.purchaseNone)).toBe(1);
    await scheduled(at(0.25));
    expect(has(id, NEN_TAG.purchaseNone)).toBe(true);
    expect(waitingIds('a')).toEqual([]);
  });

  test('計測リンク：新規の付与で予約前に落ち、1時間後に同じタグを付け直してから再開する：定期では0件、再開した時に1件', async () => {
    shop('a');
    const id = friend('f1');
    const tagId = NEN_TAG.purchaseNone;
    automation(tagId);
    run("INSERT INTO tracked_links(id,name,original_url,line_account_id) VALUES('link','試験','https://example.test','a')");
    const env = { DB: db.db } as Env['Bindings'];
    const click = await recordTrackedClick(db.db, { linkId: 'link', linkName: '試験', friendId: id, accountId: 'a',
      tagId, scenarioId: null, identityVerified: true, conversionPointIds: [] });
    db.raw.exec("CREATE TRIGGER stop_claim BEFORE UPDATE ON friend_tag_side_effect_runs WHEN NEW.status='running' AND NEW.step_key='event_tag_change' BEGIN SELECT RAISE(ABORT,'stop'); END");
    await expect(processTrackedClick(env, click.id, click.plan)).rejects.toThrow();
    expect(has(id, tagId)).toBe(true);
    expect(fired(tagId)).toBe(0);
    db.raw.exec('DROP TRIGGER stop_claim');
    run('DELETE FROM friend_tags WHERE friend_id=? AND tag_id=?', id, tagId);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(Date.now() + 61 * 60_000) });
    await scheduled(new Date());
    expect(has(id, tagId)).toBe(true);
    expect(fired(tagId)).toBe(0);
    expect(await processDueTrackedClicks(env)).toBe(1);
    expect(fired(tagId)).toBe(1);
  });

  test('ECが同じ注文をもう一度送ったら、再試行上限の記録が残っていても処理中は本人に先回りしない', async () => {
    shop('a');
    connect('connected');
    const id = friend('f1');
    ecEvent(id, { status: 'permanent_failed', event: 'failed', attempts: 3, customer: '7' });
    // 本物の受信口は event_id・action_type・rule_version で同じ処理の行を再利用する。
    run("UPDATE ec_action_executions SET action_type='line_notification', rule_version='ec-action-v1', idempotency_key='ec:event:e-f1:line_notification:v1'");
    automation(NEN_TAG.purchaseFirst);
    const received = await interleave(/^SELECT customer_id, orders_json, subscription_json, purchase_count/,
      target => processEcEvent(target, {
        account: db.raw.prepare("SELECT * FROM line_accounts WHERE id='a'").get() as never,
        lineAccountId: 'a', eventRowId: 'e-f1', now: at(0).toISOString(),
        event: { event_id: 'x-f1', event_type: 'ec.order.confirmed', customer_id: 7, line_user_id: id,
          occurred_at: at(0).toISOString(), order: { number: 'N-1', total: 3000 } } as never,
      }), async () => {
        expect(count("SELECT COUNT(*) n FROM nen_ec_member_snapshots WHERE friend_id='f1' AND purchase_count=1")).toBe(1);
        expect(count("SELECT COUNT(*) n FROM ec_events WHERE id='e-f1' AND status='processing'")).toBe(1);
        expect(count("SELECT COUNT(*) n FROM ec_action_executions WHERE event_id='e-f1'")).toBe(1);
        await scheduled(at(0));
      });
    expect(received).toBe('processed');
    expect(has(id, NEN_TAG.purchaseFirst)).toBe(true);
    expect(fired(NEN_TAG.purchaseFirst)).toBe(1);
  });
});
