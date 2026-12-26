import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { publishScenarioVersion } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { scenarios } from '../routes/scenarios.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processStepDeliveries } from './step-delivery.js';

vi.mock('./auto-track.js', () => ({
  decorateForFriendPush: vi.fn(async (_db: unknown, messageType: string, content: string) => ({ messageType, content })),
}));

/** LINE へ送った相手と本文。店の鍵で送った分も、共通の鍵で送った分もここに入る。 */
const sends = vi.hoisted(() => [] as Array<{ to: string; text: string }>);
vi.mock('@line-crm/line-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@line-crm/line-sdk')>();
  return {
    ...actual,
    LineClient: class {
      async pushMessage(to: string, messages: Array<{ text?: string }>) {
        for (const message of messages) sends.push({ to, text: message.text ?? '' });
        return {};
      }
    },
  };
});

const KEY = 'move-owner-key';
const OTHER_TENANT = 'tenant-other';
let testDb: SqliteD1;
const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const get = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) as T;
const list = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).all(...args) as T[];

function insertScenario(id: string, account: string | null) {
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 1)`, id, `名前-${id}`, account);
  run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content)
       VALUES (?, ?, 0, 0, 'text', ?)`, `${id}-step`, id, `本文-${id}`);
}
function insertFriend(id: string, account: string | null, userId: string | null = null) {
  if (userId) run('INSERT OR IGNORE INTO users (id) VALUES (?)', userId);
  run(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id, user_id) VALUES (?, ?, ?, 1, ?, ?)`,
    id, `U-${id}`, id, account, userId);
}

beforeEach(async () => {
  sends.length = 0;
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO tenants (id, name) VALUES (?, '別の統括')`, OTHER_TENANT);
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', null], ['acc-other', OTHER_TENANT]]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, id, `ch-${id}`, id, tenant);
  }
  run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level)
       VALUES ('owner-1', 'owner', 'owner', ?, 1, 'active', ?, '[]', 'full')`, KEY, DEFAULT_TENANT_ID);
  insertScenario('source', 'acc-1');
  insertScenario('shared', null);
  insertScenario('source-shop2', 'acc-2');
  insertScenario('other-source', 'acc-other');
  insertScenario('next', 'acc-1');
  insertScenario('next-shop2', 'acc-2');
  insertScenario('next-shared', null);
  insertScenario('next-other', 'acc-other');
  for (const id of ['next', 'next-shop2', 'next-shared', 'next-other']) await publish(id);
  insertFriend('friend-1', 'acc-1');
  insertFriend('friend-2', 'acc-2');
  insertFriend('friend-other', 'acc-other');
  insertFriend('friend-none', null);
});

const publish = (id: string) => publishScenarioVersion(testDb.db, id, { staffId: null, idempotencyKey: crypto.randomUUID() });

async function api(path: string, method: string, body?: unknown, headers?: Record<string, string>) {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.route('/', scenarios);
  const response = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: testDb.db, WORKER_URL: 'https://worker.example.com', API_KEY: 'unused' } as unknown as Env['Bindings']);
  return { status: response.status, body: await response.json().catch(() => ({})) as { error?: string; code?: string } };
}
const saveTarget = (id: string, target: string | null) =>
  api(`/api/scenarios/${id}`, 'PUT', { onCompleteMode: 'move', onCompleteScenarioId: target });
/** 保存の確かめが無かった頃の設定。表へ直接書く。 */
const storeTarget = (id: string, target: string | null) =>
  run(`UPDATE scenarios SET on_complete_mode = 'move', on_complete_scenario_id = ? WHERE id = ?`, target, id);
/** 確かめる前に公開された版。指している物を表へ直接書く。 */
async function publishWithTarget(id: string, target: string | null) {
  await publish(id);
  storeTarget(id, target);
  const version = get<{ id: string }>('SELECT current_published_version_id AS id FROM scenarios WHERE id = ?', id).id;
  run(`UPDATE scenario_versions SET status = 'retired' WHERE id = ?`, version);
  const next = `${version}-legacy`;
  run(`INSERT INTO scenario_versions (id, scenario_id, version_number, delivery_mode, on_complete_mode, on_complete_scenario_id,
         steps_snapshot, actions_snapshot, status, published_at, created_at, updated_at)
       SELECT ?, scenario_id, version_number + 1, delivery_mode, 'move', ?, steps_snapshot, actions_snapshot, 'published', published_at, created_at, updated_at
         FROM scenario_versions WHERE id = ?`, next, target, version);
  run('UPDATE scenarios SET current_published_version_id = ? WHERE id = ?', next, id);
}
const enroll = (scenarioId: string, friendId: string) =>
  run(`INSERT INTO friend_scenarios (id, friend_id, scenario_id, current_step_order, status, started_at, next_delivery_at, published_version_id, updated_at)
       SELECT ?, ?, id, -1, 'active', '2026-01-01T00:00:00+09:00', '2026-01-01T00:00:00+09:00', current_published_version_id, '2026-01-01T00:00:00+09:00'
         FROM scenarios WHERE id = ?`, `enroll-${scenarioId}-${friendId}`, friendId, scenarioId);
const deliver = () => processStepDeliveries(testDb.db, {
  pushMessage: async (to: string, messages: Array<{ text?: string }>) => {
    for (const message of messages) sends.push({ to, text: message.text ?? '' });
    return {};
  },
} as never);
const statusOf = (scenarioId: string, friendId: string) =>
  get<{ status: string } | undefined>('SELECT status FROM friend_scenarios WHERE scenario_id = ? AND friend_id = ?', scenarioId, friendId)?.status;
/** 登録の文を作る瞬間（移動先を確かめ終えた後）に、ほかの人の変更を1回だけ割り込ませる。 */
function deliverWithChange(targetId: string, change: () => void) {
  const prepare = testDb.db.prepare.bind(testDb.db);
  let done = false;
  const spy = vi.spyOn(testDb.db, 'prepare').mockImplementation((sql: string) => {
    const statement = prepare(sql);
    if (!/INSERT OR IGNORE INTO friend_scenarios/.test(sql)) return statement;
    const bind = statement.bind.bind(statement);
    statement.bind = (...args: unknown[]) => {
      if (!done && args.includes(targetId)) { done = true; change(); }
      return bind(...args);
    };
    return statement;
  });
  return deliver().finally(() => { spy.mockRestore(); expect(done).toBe(true); });
}
const notices = () => list<{ line_account_id: string | null; title: string; body: string; metadata: string }>(
  `SELECT line_account_id, title, body, metadata FROM notifications WHERE event_type = 'scenario_move_unavailable' ORDER BY rowid`);

const MISSING = '移動先のシナリオが見つかりません。移動先を選び直してください。';

describe('移動先の保存', () => {
  it.each([
    ['店 → 同じ店', 'source', 'next'],
    ['店 → 全店共通', 'source', 'next-shared'],
    ['全店共通 → 各店', 'shared', 'next'],
    ['全店共通 → 統括の指定が無い店', 'shared', 'next-shop2'],
    ['全店共通 → 全店共通', 'shared', 'next-shared'],
  ])('%s は保存できる', async (_label, id, target) => {
    expect((await saveTarget(id, target)).status).toBe(200);
    expect(get('SELECT on_complete_mode AS mode, on_complete_scenario_id AS target FROM scenarios WHERE id = ?', id)).toEqual({ mode: 'move', target });
  });

  it.each([
    ['店 → 別の統括', 'source', 'next-other', MISSING],
    ['全店共通 → 別の統括', 'shared', 'next-other', MISSING],
    ['店 → 無い ID', 'source', 'no-such-id', MISSING],
    ['全店共通 → 無い ID', 'shared', 'no-such-id', MISSING],
    ['店 → 同じ統括の別の店', 'source', 'next-shop2', '別のLINEアカウントのシナリオへは移動できません。移動先を選び直してください。'],
  ])('%s は理由を返して何も変えない', async (_label, id, target, error) => {
    const before = get('SELECT * FROM scenarios WHERE id = ?', id);
    const result = await saveTarget(id, target);
    expect(result).toMatchObject({ status: 422, body: { code: 'SCENARIO_MOVE_TARGET_INVALID', error } });
    expect(get('SELECT * FROM scenarios WHERE id = ?', id)).toEqual(before);
  });

  it('移動先だけを送っても確かめ、移動をやめる保存は残っている不正な移動先に邪魔されない', async () => {
    expect((await api('/api/scenarios/source', 'PUT', { onCompleteScenarioId: 'next-other' })).status).toBe(422);
    storeTarget('source', 'next-other');
    expect((await api('/api/scenarios/source', 'PUT', { onCompleteMode: 'pause', onCompleteScenarioId: null })).status).toBe(200);
  });
});

describe('移動先の公開', () => {
  const publishApi = (id: string, key: string = crypto.randomUUID()) =>
    api(`/api/scenarios/${id}/publish`, 'POST', {}, { 'Idempotency-Key': key });

  it.each([
    ['source', 'next-other', MISSING],
    ['shared', 'next-other', MISSING],
    ['source', 'next-shop2', '別のLINEアカウントのシナリオへは移動できません。移動先を選び直してください。'],
    ['source', null, '「次のシナリオへ移動」の移動先が選ばれていません。移動先のシナリオを選んでください。'],
  ])('%s に残っている移動先 %s では公開しない', async (id, target, error) => {
    storeTarget(id, target);
    expect(await publishApi(id)).toMatchObject({ status: 422, body: { code: 'SCENARIO_MOVE_TARGET_INVALID', error } });
    expect(get('SELECT current_published_version_id AS v FROM scenarios WHERE id = ?', id)).toEqual({ v: null });
    expect(list('SELECT id FROM scenario_versions WHERE scenario_id = ?', id)).toEqual([]);
  });

  it('使える移動先と、移動しない設定に残った移動先は公開できる', async () => {
    storeTarget('shared', 'next');
    expect((await publishApi('shared')).status).toBe(200);
    storeTarget('source', 'next-other');
    run(`UPDATE scenarios SET on_complete_mode = 'pause' WHERE id = 'source'`);
    expect((await publishApi('source')).status).toBe(200);
  });
});

describe('配り終えた時の移動', () => {
  it.each([
    ['店 → 同じ店', 'source', 'next', 'friend-1'],
    ['店 → 全店共通', 'source', 'next-shared', 'friend-1'],
    ['全店共通 → 友だちの店', 'shared', 'next', 'friend-1'],
    ['全店共通 → 統括の指定が無い店', 'shared', 'next-shop2', 'friend-2'],
    ['全店共通 → 全店共通', 'shared', 'next-shared', 'friend-2'],
    ['店がまだ決まっていない友だち', 'shared', 'next', 'friend-none'],
    ['統括の指定が無い店 → 同じ店', 'source-shop2', 'next-shop2', 'friend-2'],
    ['統括の指定が無い店 → 全店共通', 'source-shop2', 'next-shared', 'friend-2'],
  ])('%s は移動して、次の本文も届く', async (_label, id, target, friend) => {
    await publishWithTarget(id, target);
    enroll(id, friend);
    await deliver();
    expect([statusOf(id, friend), statusOf(target, friend)]).toEqual(['completed', 'active']);
    run(`UPDATE friend_scenarios SET next_delivery_at = '2026-01-01T00:00:00+09:00' WHERE status = 'active'`);
    await deliver();
    expect(sends.map((sent) => sent.text)).toEqual([`本文-${id}`, `本文-${target}`]);
    expect(notices()).toEqual([]);
  });

  it('同じ人として移動先の店の友だちとつながっていれば、別の店からも移せる', async () => {
    insertFriend('linked-1', 'acc-1', 'user-1');
    insertFriend('linked-2', 'acc-2', 'user-1');
    await publishWithTarget('shared', 'next-shop2');
    enroll('shared', 'linked-1');
    await deliver();
    expect(statusOf('next-shop2', 'linked-1')).toBe('active');
    run(`UPDATE friend_scenarios SET next_delivery_at = '2026-01-01T00:00:00+09:00' WHERE status = 'active'`);
    await deliver();
    expect(sends).toEqual([
      { to: 'U-linked-1', text: '本文-shared' },
      { to: 'U-linked-2', text: '本文-next-shop2' },
    ]);
    expect(statusOf('next-shop2', 'linked-1')).toBe('completed');
    expect(notices()).toEqual([]);
  });

  it.each([
    ['店 → 別の統括', 'source', 'next-other', 'friend-1', 'missing'],
    ['全店共通 → 別の統括', 'shared', 'next-other', 'friend-1', 'missing'],
    ['店 → 同じ統括の別の店', 'source', 'next-shop2', 'friend-1', 'cross_account'],
    ['全店共通 → 友だちの店ではない店', 'shared', 'next-shop2', 'friend-1', 'friend_account'],
    ['移動先が選ばれていない', 'source', null, 'friend-1', 'not_selected'],
  ])('%s は移動だけを止め、元は完了にして、理由を店へ1回だけ知らせる', async (_label, id, target, friend, reason) => {
    run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES ('done', '完了', 'acc-1', '完了')`);
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
         VALUES ('done-action', ?, 'scenario_completed', 0, 'tag', '{"op":"add","tagIds":["done"]}')`, id);
    insertFriend('friend-1b', 'acc-1');
    await publishWithTarget(id, target);
    enroll(id, friend);
    enroll(id, 'friend-1b');
    await deliver();
    expect([statusOf(id, friend), statusOf(id, 'friend-1b')]).toEqual(['completed', 'completed']);
    expect(list(`SELECT scenario_id FROM friend_scenarios WHERE scenario_id != ?`, id)).toEqual([]);
    expect(list(`SELECT friend_id FROM friend_tags WHERE tag_id = 'done' ORDER BY 1`)).toHaveLength(2);
    expect(sends.map((sent) => sent.text)).toEqual([`本文-${id}`, `本文-${id}`]);
    const sent = notices();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ line_account_id: 'acc-1', title: `シナリオ「名前-${id}」の完了後の移動ができませんでした` });
    const version = get<{ v: string }>('SELECT current_published_version_id AS v FROM scenarios WHERE id = ?', id).v;
    expect(JSON.parse(sent[0]!.metadata)).toEqual({ scenarioId: id, reason, versionId: version });
    if (target) expect(JSON.stringify(sent[0])).not.toContain(target);
  });

  it.each([
    ['停止中', `UPDATE scenarios SET is_active = 0 WHERE id = 'next'`, 'stopped'],
    ['未公開', `UPDATE scenarios SET current_published_version_id = NULL WHERE id = 'next'`, 'unpublished'],
  ])('移動先が%sなら移さず知らせ、移動先を読み終えた記録も消さない', async (_label, change, reason) => {
    await publishWithTarget('source', 'next');
    enroll('source', 'friend-1');
    enroll('next', 'friend-1');
    run(`UPDATE friend_scenarios SET status = 'completed', next_delivery_at = NULL WHERE scenario_id = 'next'`);
    run(change);
    await deliver();
    expect([statusOf('source', 'friend-1'), statusOf('next', 'friend-1')]).toEqual(['completed', 'completed']);
    expect(notices().map((notice) => JSON.parse(notice.metadata).reason)).toEqual([reason]);
  });

  it('移動先が受け付けない時も、元の完了はそのままで理由を知らせる', async () => {
    insertScenario('running', 'acc-1');
    await publish('running');
    run(`UPDATE scenarios SET allow_concurrent = 0 WHERE id = 'next'`);
    await publishWithTarget('source', 'next');
    enroll('source', 'friend-1');
    enroll('running', 'friend-1');
    run(`UPDATE friend_scenarios SET next_delivery_at = '2099-01-01T00:00:00+09:00' WHERE scenario_id = 'running'`);
    enroll('next', 'friend-1');
    run(`UPDATE friend_scenarios SET status = 'completed', next_delivery_at = NULL WHERE scenario_id = 'next'`);
    const history = get('SELECT * FROM friend_scenarios WHERE scenario_id = ?', 'next');
    await deliver();
    expect(statusOf('source', 'friend-1')).toBe('completed');
    expect(list('SELECT * FROM friend_scenarios WHERE scenario_id = ?', 'next')).toEqual([history]);
    expect(notices().map((notice) => JSON.parse(notice.metadata).reason)).toEqual(['not_started']);
  });

  it('移動先を読み終えていた友だちは、前の購読を消して最初から始める', async () => {
    await publishWithTarget('source', 'next');
    enroll('source', 'friend-1');
    enroll('next', 'friend-1');
    run(`UPDATE friend_scenarios SET status = 'completed', next_delivery_at = NULL WHERE scenario_id = 'next'`);
    await deliver();
    expect(list(`SELECT status, current_step_order FROM friend_scenarios WHERE scenario_id = 'next'`)).toEqual([{ status: 'active', current_step_order: -1 }]);
  });

  describe('確かめてから登録するまでに変わった時', () => {
    beforeEach(() => {
      insertFriend('linked-1', 'acc-1', 'user-1');
      insertFriend('linked-2', 'acc-2', 'user-1');
      run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES ('done', '完了', 'acc-1', '完了')`);
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
           VALUES ('done-action', 'shared', 'scenario_completed', 0, 'tag', '{"op":"add","tagIds":["done"]}')`);
    });

    it.each([
      ['移動先が別の統括の物になった', `UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'next-shop2'`, 'missing'],
      ['元のシナリオが別の店の物になった', `UPDATE scenarios SET line_account_id = 'acc-1' WHERE id = 'shared'`, 'cross_account'],
      ['友だちの連携が外れた', `UPDATE friends SET user_id = NULL WHERE id = 'linked-1'`, 'friend_account'],
      ['移動先が止まった', `UPDATE scenarios SET is_active = 0 WHERE id = 'next-shop2'`, 'stopped'],
    ])('%s：移さず、読み終えた記録と元の完了・アクションを残して、今の理由を知らせる', async (_label, change, reason) => {
      await publishWithTarget('shared', 'next-shop2');
      enroll('shared', 'linked-1');
      enroll('next-shop2', 'linked-1');
      run(`UPDATE friend_scenarios SET status = 'completed', next_delivery_at = NULL WHERE scenario_id = 'next-shop2'`);
      const history = get('SELECT * FROM friend_scenarios WHERE scenario_id = ?', 'next-shop2');
      await deliverWithChange('next-shop2', () => run(change));
      expect(list('SELECT * FROM friend_scenarios WHERE scenario_id = ?', 'next-shop2')).toEqual([history]);
      expect(statusOf('shared', 'linked-1')).toBe('completed');
      expect(list(`SELECT friend_id FROM friend_tags WHERE tag_id = 'done'`)).toEqual([{ friend_id: 'linked-1' }]);
      expect(notices().map((notice) => JSON.parse(notice.metadata).reason)).toEqual([reason]);
    });

    it('移動先が公開し直されただけなら、新しい版で移す', async () => {
      await publishWithTarget('shared', 'next-shop2');
      enroll('shared', 'linked-1');
      const republish = () => {
        const old = get<{ v: string }>(`SELECT current_published_version_id AS v FROM scenarios WHERE id = 'next-shop2'`).v;
        run(`UPDATE scenario_versions SET status = 'retired' WHERE id = ?`, old);
        run(`INSERT INTO scenario_versions (id, scenario_id, version_number, delivery_mode, steps_snapshot, actions_snapshot, status, published_at, created_at, updated_at)
             SELECT 'fresh', scenario_id, version_number + 1, delivery_mode, steps_snapshot, actions_snapshot, 'published', published_at, created_at, updated_at FROM scenario_versions WHERE id = ?`, old);
        run(`UPDATE scenarios SET current_published_version_id = 'fresh' WHERE id = 'next-shop2'`);
      };
      await deliverWithChange('next-shop2', republish);
      expect(list(`SELECT status, published_version_id AS v FROM friend_scenarios WHERE scenario_id = 'next-shop2'`)).toEqual([{ status: 'active', v: 'fresh' }]);
      expect(notices()).toEqual([]);
    });
  });

  it('別の統括の店の友だちは全店共通のシナリオへ移さず、共通のシナリオの名前も知らせに出さない', async () => {
    await publishWithTarget('shared', 'next-shared');
    enroll('shared', 'friend-other');
    await deliver();
    expect(statusOf('next-shared', 'friend-other')).toBeUndefined();
    const [notice] = notices();
    expect(notice).toMatchObject({ line_account_id: 'acc-other', title: 'シナリオの完了後の移動ができませんでした' });
    expect(notice!.title + notice!.body + notice!.metadata).not.toMatch(/名前-|shared/);
  });

  it('知らせを残せなくても、元のシナリオは完了し、完了時のアクションも動く', async () => {
    run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES ('done', '完了', 'acc-1', '完了')`);
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
         VALUES ('done-action', 'source', 'scenario_completed', 0, 'tag', '{"op":"add","tagIds":["done"]}')`);
    await publishWithTarget('source', 'next-other');
    enroll('source', 'friend-1');
    run(`CREATE TRIGGER fail_notice BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'no notice'); END`);
    await deliver();
    expect(statusOf('source', 'friend-1')).toBe('completed');
    expect(list(`SELECT friend_id FROM friend_tags WHERE tag_id = 'done'`)).toEqual([{ friend_id: 'friend-1' }]);
  });
});

describe('別の統括のシナリオの購読者にされている友だち', () => {
  beforeEach(() => enroll('next-other', 'friend-1'));

  it('店の違う友だちには本文を送らず、購読を止めて知らせる', async () => {
    await deliver();
    expect(notices()).toMatchObject([{ line_account_id: 'acc-1', title: '使えないシナリオの配信を止めました' }]);
    expect(sends).toEqual([]);
    expect(statusOf('next-other', 'friend-1')).toBe('paused');
  });
});
