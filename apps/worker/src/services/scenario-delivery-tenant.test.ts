import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enrollFriendInScenario, publishScenarioVersion } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { pushImmediateFirstStep } from './immediate-first-step.js';
import { processStepDeliveries } from './step-delivery.js';

/*
 * 通を配る時の、統括の境界。
 *
 * 公開の後で持ち主が変わったタグや、確かめる前に始まった購読が残っていても、
 * 別の統括の物を友だちへ付けず、別の統括の本文を送らない。
 */
vi.mock('./auto-track.js', () => ({
  decorateForFriendPush: vi.fn(async (_db: unknown, messageType: string, content: string) => ({ messageType, content })),
}));

/** LINE へ送った相手と本文。 */
const sends = vi.hoisted(() => [] as Array<{ to: string; text: string }>);
const push = vi.hoisted(() => async (to: string, messages: Array<{ text?: string }>) => {
  for (const message of messages) sends.push({ to, text: message.text ?? '' });
  return {};
});
vi.mock('@line-crm/line-sdk', async (importOriginal) => ({
  ...await importOriginal<typeof import('@line-crm/line-sdk')>(),
  LineClient: class { pushMessage = push; },
}));

const PAST = '2026-01-01T00:00:00+09:00';
let testDb: SqliteD1;
const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const list = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).all(...args) as T[];
const deliver = () => processStepDeliveries(testDb.db, { pushMessage: push } as never);
const tagsOf = (friendId: string) => list<{ tag_id: string }>('SELECT tag_id FROM friend_tags WHERE friend_id = ? ORDER BY 1', friendId).map((row) => row.tag_id);
const statusOf = (id: string) => list<{ status: string }>('SELECT status FROM friend_scenarios WHERE id = ?', id)[0]?.status;
const notices = () => list<{ line_account_id: string | null; title: string; body: string; metadata: string }>(
  `SELECT line_account_id, title, body, metadata FROM notifications ORDER BY rowid`);

function insertScenario(id: string, account: string | null) {
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 1)`, id, `名前-${id}`, account);
  run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content) VALUES (?, ?, 0, 0, 'text', ?)`, `${id}-step`, id, `本文-${id}`);
}
function insertFriend(id: string, account: string | null, userId: string | null = null) {
  if (userId) run('INSERT OR IGNORE INTO users (id) VALUES (?)', userId);
  run(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id, user_id) VALUES (?, ?, ?, 1, ?, ?)`, id, `U-${id}`, id, account, userId);
}
const publish = (id: string) => publishScenarioVersion(testDb.db, id, { staffId: null, idempotencyKey: crypto.randomUUID() });
/** 確かめる前に公開された、別の統括のシナリオへの移動。 */
async function publishMoveToForeign(id: string) {
  const { id: version } = await publish(id);
  run(`UPDATE scenario_versions SET status = 'retired' WHERE id = ?`, version);
  run(`INSERT INTO scenario_versions (id, scenario_id, version_number, delivery_mode, on_complete_mode, on_complete_scenario_id,
         steps_snapshot, actions_snapshot, status, published_at, created_at, updated_at)
       SELECT id || '-move', scenario_id, version_number + 1, delivery_mode, 'move', 'foreign', steps_snapshot, actions_snapshot, 'published', published_at, created_at, updated_at
         FROM scenario_versions WHERE id = ?`, version);
  run('UPDATE scenarios SET current_published_version_id = ? WHERE id = ?', `${version}-move`, id);
}
function enroll(id: string, scenarioId: string, friendId: string, status = 'active', at = PAST) {
  run(`INSERT INTO friend_scenarios (id, friend_id, scenario_id, current_step_order, status, started_at, next_delivery_at, published_version_id, updated_at)
       SELECT ?, ?, id, -1, ?, ?, ?, current_published_version_id, ? FROM scenarios WHERE id = ?`,
    id, friendId, status, at, status === 'active' ? at : null, at, scenarioId);
}

beforeEach(async () => {
  sends.length = 0;
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO tenants (id, name) VALUES ('tenant-other', '別の統括')`);
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', null], ['acc-other', 'tenant-other']]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, id, `ch-${id}`, id, tenant);
    run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES (?, ?, ?, ?)`, `tag-${id}`, id, id, id);
  }
  insertScenario('shared', null);
  insertScenario('store', 'acc-1');
  insertScenario('foreign', 'acc-other');
  await publish('foreign');
  insertFriend('friend-1', 'acc-1');
  insertFriend('friend-2', 'acc-2');
  insertFriend('friend-other', 'acc-other');
});

describe('到達した時のタグ', () => {
  const reach = async (scenarioId: string, tagId: string) => {
    run('UPDATE scenario_steps SET on_reach_tag_id = ? WHERE scenario_id = ?', tagId, scenarioId);
    await publish(scenarioId);
  };
  const immediate = async (scenarioId: string, friendId: string) => {
    await enrollFriendInScenario(testDb.db, friendId, scenarioId);
    await pushImmediateFirstStep(testDb.db, friendId, scenarioId, { defaultAccessToken: 'token' } as never);
  };
  const cron = async (scenarioId: string, friendId: string) => { enroll('e', scenarioId, friendId); await deliver(); };

  for (const [route, start] of [['定期の配信', cron], ['登録した時の1通目', immediate]] as const) {
    it.each(['shared', 'store'])(`${route}：%s を公開した後で別の統括の物になったタグは付けず、配信と完了は進める`, async (id) => {
      await reach(id, 'tag-acc-1');
      run(`UPDATE tags SET line_account_id = 'acc-other' WHERE id = 'tag-acc-1'`);
      await start(id, 'friend-1');
      expect(tagsOf('friend-1')).toEqual([]);
      expect(sends).toEqual([{ to: 'U-friend-1', text: `本文-${id}` }]);
      expect(list('SELECT status FROM friend_scenarios')).toEqual([{ status: 'completed' }]);
    });

    it(`${route}：全店共通のシナリオは、同じ統括のどの店のタグも付ける`, async () => {
      await reach('shared', 'tag-acc-1');
      await start('shared', 'friend-2');
      expect(tagsOf('friend-2')).toEqual(['tag-acc-1']);
    });
  }

  it('公開した後で消えたタグがあっても、配信と完了は進める', async () => {
    await reach('store', 'tag-acc-1');
    run('UPDATE scenario_steps SET on_reach_tag_id = NULL');
    run(`DELETE FROM tags WHERE id = 'tag-acc-1'`);
    await cron('store', 'friend-1');
    expect([statusOf('e'), tagsOf('friend-1')]).toEqual(['completed', []]);
  });
});

describe('通を送った後のアクション', () => {
  const withAction = async (type: string, config: unknown) => {
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, step_id, sort_order, action_type, config_json) VALUES ('a', 'shared', 'step_sent', 'shared-step', 0, ?, '{}')`, type);
    await publish('shared');
    run('UPDATE scenario_actions SET config_json = ?', JSON.stringify(config));
  };

  it('参照は友だちの店ではなくシナリオの持ち主で確かめ、既定統括の別の店のタグも付ける', async () => {
    await withAction('tag', { op: 'add', tagIds: ['tag-acc-1'] });
    enroll('e', 'shared', 'friend-2');
    await deliver();
    expect(tagsOf('friend-2')).toEqual(['tag-acc-1']);
  });

  it('友だちの店の統括の物でも、シナリオの持ち主と統括が違えば使わない', async () => {
    await withAction('tag', { op: 'add', tagIds: ['tag-acc-other'] });
    enroll('e', 'shared', 'friend-other');
    await deliver();
    expect([tagsOf('friend-other'), statusOf('e')]).toEqual([[], 'completed']);
  });
});

describe('別の統括のシナリオを始めてしまっている購読', () => {
  it('移動先の店の友だちとつながっていても送らず、購読を止めて友だちの店へ1回だけ知らせる', async () => {
    await publishMoveToForeign('store');
    for (const n of [1, 2]) {
      insertFriend(`here-${n}`, 'acc-1', `user-${n}`);
      insertFriend(`there-${n}`, 'acc-other', `user-${n}`);
      enroll(`from-${n}`, 'store', `here-${n}`, 'completed');
      enroll(`e-${n}`, 'foreign', `here-${n}`);
    }
    await deliver();
    expect(sends).toEqual([]);
    expect([statusOf('e-1'), statusOf('e-2')]).toEqual(['paused', 'paused']);
    const sent = notices();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ line_account_id: 'acc-1' });
    expect(JSON.stringify(sent[0])).not.toMatch(/foreign|acc-other/);
  });

  it.each(['once', 'every-click'] as const)('登録した時・押した時（%s）も、送らずに始まっている購読を止めて知らせる', async (mode) => {
    enroll('e', 'foreign', 'friend-1');
    await pushImmediateFirstStep(testDb.db, 'friend-1', 'foreign', { defaultAccessToken: 'token' }, { mode });
    expect([sends, statusOf('e')]).toEqual([[], 'paused']);
    expect(notices()).toMatchObject([{ line_account_id: 'acc-1' }]);
  });

  it('まだ始まっていない時に押しても、購読を作らず、知らせも出さない', async () => {
    await pushImmediateFirstStep(testDb.db, 'friend-1', 'foreign', { defaultAccessToken: 'token' }, { mode: 'every-click' });
    expect([sends, list('SELECT id FROM friend_scenarios'), notices()]).toEqual([[], [], []]);
  });

  it.each([
    ['送る通が残っていない', () => run('UPDATE friend_scenarios SET current_step_order = 0')],
    ['友だちがブロックしている', () => run(`UPDATE friends SET is_following = 0 WHERE id = 'friend-1'`)],
    ['届け先の店につながる友だちがいない', () => undefined],
  ])('%s時も、完了にせずに止めて知らせる', async (_label, change) => {
    enroll('e', 'foreign', 'friend-1');
    change();
    await deliver();
    expect([statusOf('e'), sends, notices().length]).toEqual(['paused', [], 1]);
  });

  it('知らせを残せなくても、送らずに止める', async () => {
    insertFriend('here', 'acc-1', 'user-1');
    insertFriend('there', 'acc-other', 'user-1');
    enroll('e', 'foreign', 'here');
    run(`CREATE TRIGGER fail_notice BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'no notice'); END`);
    await deliver();
    expect([sends, statusOf('e')]).toEqual([[], 'paused']);
  });
});

describe('いま正しく届いている購読', () => {
  it.each([
    ['店が決まっていない友だちが、その店のシナリオを始めている', () => insertFriend('person', null), 'U-person'],
    ['同じ統括の別の店の友だちとつながっている', () => { insertFriend('person', 'acc-2', 'u'); insertFriend('linked', 'acc-1', 'u'); }, 'U-linked'],
    ['店の行が消えた友だちが、届け先の店の友だちとつながっている', () => { insertFriend('person', 'acc-gone', 'u'); insertFriend('linked', 'acc-1', 'u'); }, 'U-linked'],
  ])('%s：届く', async (_label, prepare, to) => {
    await publish('store');
    testDb.raw.pragma('foreign_keys = OFF');
    prepare();
    enroll('e', 'store', 'person');
    await deliver();
    expect(sends).toEqual([{ to, text: '本文-store' }]);
    expect(notices()).toEqual([]);
  });

  // 購読の行には入口が残らない。移動と本人の操作を時刻の近さで推測すると、自分で始めた人を止めてしまう。
  it.each([
    ['ずっと前に別のシナリオを読み終えている', '2025-06-01T00:00:00+09:00', PAST],
    ['別のシナリオを読み終えた直後', PAST, '2026-01-01T00:00:30+09:00'],
  ])('店が決まっていない友だちは、%sでも、自分で始めた別の統括の店のシナリオが届く', async (_label, finished, started) => {
    await publishMoveToForeign('store');
    insertFriend('person', null);
    enroll('before', 'store', 'person', 'completed', finished);
    enroll('e', 'foreign', 'person', 'active', started);
    await deliver();
    expect(sends).toEqual([{ to: 'U-person', text: '本文-foreign' }]);
    expect(statusOf('e')).toBe('completed');
    expect(notices()).toEqual([]);
  });

  it('全店共通のシナリオは、別の統括の店の友だちにも届く', async () => {
    await publish('shared');
    enroll('e', 'shared', 'friend-other');
    await deliver();
    expect(sends).toEqual([{ to: 'U-friend-other', text: '本文-shared' }]);
  });
});
