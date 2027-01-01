import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { findOtherTenantResource, getTagAddedScenarioIdsForAccount, listTagStartedScenarios, publishScenarioVersion } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { runActionRows, runScenarioActions } from '../features/scenarios/scenario-actions/index.js';
import { handleQuestionAnswer } from '../features/scenarios/scenario-question-answer/index.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { scenarios } from './scenarios.js';

/*
 * 全店共通のシナリオ（店の指定なし）が指す物の、統括の境界。
 *
 * 全店共通は既定統括の物。既定統括のどの店の物でも使え、別の統括の物は
 * 保存・公開・実行のどこでも使わない。
 */
const KEY = 'shared-owner-key';
let testDb: SqliteD1;
const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const get = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) as T;
const list = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).all(...args) as T[];

/** 店2（既定統括）と、別の統括の店に、同じ種類の物を1つずつ置く。 */
function insertResources(suffix: string, account: string, tenant: string) {
  run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES (?, ?, ?, ?)`, `tag-${suffix}`, `タグ${suffix}`, account, `タグ${suffix}`);
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 1)`, `scen-${suffix}`, suffix, account);
  run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content) VALUES (?, ?, 0, 0, 'text', '本文')`, `step-${suffix}`, `scen-${suffix}`);
  run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id) VALUES (?, ?, 'text', '文', ?)`, `tpl-${suffix}`, suffix, account);
  run(`INSERT INTO reminders (id, name, line_account_id) VALUES (?, ?, ?)`, `rem-${suffix}`, suffix, account);
  run(`INSERT INTO events (id, line_account_id, name, is_published, lifecycle_status) VALUES (?, ?, ?, 1, 'published')`, `event-${suffix}`, account, suffix);
  run(`INSERT INTO support_marks (id, name, color) VALUES (?, ?, '#444444')`, `mark-${suffix}`, suffix);
  run(`INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, '2026-09-01')`, `mark-${suffix}`, tenant, account);
  run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES (?, ?, ?, 'text', 'active')`, `field-${suffix}`, suffix, `key_${suffix}`);
  run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, '2026-09-01')`, `field-${suffix}`, tenant, account);
  run(`INSERT INTO common_vars (id, name, var_key, value, line_account_id) VALUES (?, ?, ?, '1', ?)`, `var-${suffix}`, suffix, `var_${suffix}`, account);
  run(`INSERT INTO forms (id, name) VALUES (?, ?)`, `form-${suffix}`, suffix);
  run(`INSERT INTO form_accounts (form_id, line_account_id) VALUES (?, ?)`, `form-${suffix}`, account);
}

beforeEach(async () => {
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  run(`INSERT INTO tenants (id, name) VALUES ('tenant-other', '別の統括')`);
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', null], ['acc-other', 'tenant-other']]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, id, `ch-${id}`, id, tenant);
  }
  run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level)
       VALUES ('owner-1', 'owner', 'owner', ?, 1, 'active', ?, '[]', 'full')`, KEY, DEFAULT_TENANT_ID);
  insertResources('shop2', 'acc-2', DEFAULT_TENANT_ID);
  insertResources('other', 'acc-other', 'tenant-other');
  for (const [id, account] of [['shared', null], ['store', 'acc-1']]) {
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES (?, ?, 'manual', ?, 1)`, id, id, account);
    run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content) VALUES (?, ?, 0, 0, 'text', '本文')`, `${id}-step`, id);
  }
  run(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id) VALUES ('friend-2', 'U-2', '店2の人', 1, 'acc-2')`);
  run(`INSERT INTO friends (id, line_user_id, display_name, is_following, line_account_id) VALUES ('friend-other', 'U-o', '別の統括の人', 1, 'acc-other')`);
});

async function api(path: string, method: string, body?: unknown) {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.route('/', scenarios);
  const response = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify(body ?? {}),
  }, { DB: testDb.db, WORKER_URL: 'https://worker.example.com', API_KEY: 'unused' } as unknown as Env['Bindings']);
  return { status: response.status, body: await response.json().catch(() => ({})) as { error?: string; code?: string; data?: { id: string } } };
}

const ACTIONS: Array<[string, string, (suffix: string) => Record<string, unknown>]> = [
  ['tag', 'タグ', (s) => ({ op: 'add', tagIds: [`tag-${s}`] })],
  ['scenario', 'シナリオ', (s) => ({ op: 'start', scenarioId: `scen-${s}` })],
  ['send_template', 'テンプレート', (s) => ({ templateId: `tpl-${s}` })],
  ['reminder', 'リマインダ', (s) => ({ op: 'start', reminderId: `rem-${s}` })],
  ['support_mark', '対応マーク', (s) => ({ markId: `mark-${s}` })],
  ['friend_field', '友だち情報欄', (s) => ({ fieldId: `field-${s}`, op: 'set', value: '済' })],
  ['common_var', '共通情報', (s) => ({ varKey: `var_${s}`, op: 'add', value: '1' })],
];
const missing = (label: string) => `${label}が見つかりません。選び直してください。`;
const actionRows = () => list('SELECT * FROM scenario_actions');
const insertAction = (scenarioId: string, actionType: string, config: unknown, id = 'stored') =>
  run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES (?, ?, 'scenario_completed', 0, ?, ?)`,
    id, scenarioId, actionType, JSON.stringify(config));
const question = (choice: Record<string, unknown>) => ({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'none', ...choice }] });
const CHOICES: Array<[string, string, (suffix: string) => Record<string, unknown>]> = [
  ['付けるタグ', 'タグ', (s) => ({ addTagIds: [`tag-${s}`] })],
  ['外すタグ', 'タグ', (s) => ({ removeTagIds: [`tag-${s}`] })],
  ['友だち情報欄', '友だち情報欄', (s) => ({ field: { fieldId: `field-${s}`, value: '済' } })],
  ['シナリオ', 'シナリオ', (s) => ({ behavior: 'scenario', scenario: { op: 'start', scenarioId: `scen-${s}` } })],
  ['フォーム', '回答フォーム', (s) => ({ behavior: 'form', url: 'https://example.com/form', formId: `form-${s}` })],
];

describe('全店共通のシナリオのアクションの保存', () => {
  const create = (type: string, config: unknown) =>
    api('/api/scenarios/shared/actions', 'POST', { hook: 'scenario_completed', actionType: type, config });

  it.each(ACTIONS)('%s：同じ統括の店の物は保存でき、別の統括の物と無い物は同じ文で断る', async (type, label, config) => {
    expect(await create(type, config('shop2'))).toMatchObject({ status: 200 });
    const before = actionRows();
    expect(before).toHaveLength(1);
    for (const suffix of ['other', 'nowhere']) {
      expect(await create(type, config(suffix))).toMatchObject({ status: 400, body: { error: missing(label) } });
    }
    const id = (before[0] as { id: string }).id;
    expect(await api(`/api/scenarios/shared/actions/${id}`, 'PUT', { config: config('other') })).toMatchObject({ status: 400, body: { error: missing(label) } });
    expect(actionRows()).toEqual(before);
  });

  it('店のシナリオでも、別の統括の物は見つからない物と同じ文にする', async () => {
    for (const [type, label, config] of ACTIONS) {
      const result = await api('/api/scenarios/store/actions', 'POST', { hook: 'scenario_completed', actionType: type, config: config('other') });
      expect([type, result.status, result.body.error]).toEqual([type, 400, missing(label)]);
    }
  });
});

describe('きっかけのタグ', () => {
  const add = (id: string, tagId: unknown) => api(`/api/scenarios/${id}/triggers`, 'POST', { kind: 'tag_added', tagId });

  it('全店共通のシナリオは同じ統括のどの店のタグでもよく、別の統括のタグと無いタグは同じ文で断る', async () => {
    expect((await add('shared', 'tag-shop2')).status).toBe(200);
    for (const id of ['tag-other', 'nowhere']) {
      expect(await add('shared', id)).toMatchObject({ status: 400, body: { error: 'タグが見つかりません。' } });
    }
    expect((await add('shared', { id: 'tag-shop2' })).status).toBe(400);
    expect(await add('store', 'tag-shop2')).toMatchObject({ status: 400, body: { error: 'ほかのLINEアカウントのタグは開始条件にできません。' } });
    expect(list('SELECT scenario_id, tag_id FROM scenario_triggers')).toEqual([{ scenario_id: 'shared', tag_id: 'tag-shop2' }]);
  });

  it('保存済みの別の統括のタグでは、全店共通のシナリオを始めない', async () => {
    await publishScenarioVersion(testDb.db, 'shared', { staffId: null, idempotencyKey: 'shared' });
    for (const [i, tag] of ['tag-shop2', 'tag-other'].entries()) {
      run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES (?, 'shared', 'tag_added', ?)`, `trigger-${i}`, tag);
    }
    expect(await getTagAddedScenarioIdsForAccount(testDb.db, 'tag-shop2', 'acc-2')).toEqual(['shared']);
    expect(await getTagAddedScenarioIdsForAccount(testDb.db, 'tag-other', 'acc-other')).toEqual([]);
    // 「このタグで始まるシナリオ」の一覧も、実際に始まる物と同じ範囲にする。
    expect((await listTagStartedScenarios(testDb.db, ['tag-shop2'], 'acc-2')).map((row) => row.id)).toEqual(['shared']);
    expect(await listTagStartedScenarios(testDb.db, ['tag-other'], 'acc-other')).toEqual([]);
  });
});

describe('開始タグ（triggerTagId）の保存', () => {
  const create = (lineAccountId: string | null, triggerTagId: unknown) =>
    api('/api/scenarios', 'POST', { name: '作成', triggerType: 'tag_added', lineAccountId, triggerTagId });
  const saved = (id: string) => get<{ trigger_tag_id: string | null; name: string }>('SELECT trigger_tag_id, name FROM scenarios WHERE id = ?', id);
  const count = () => get<{ n: number }>('SELECT COUNT(*) AS n FROM scenarios').n;

  it.each([['全店共通', null], ['店', 'acc-1']] as const)('作成：%sのシナリオは、別の統括のタグと無いタグを同じ文で断り、何も作らない', async (_name, account) => {
    const before = count();
    const other = await create(account, 'tag-other');
    expect([other.status, other.body.error]).toEqual([400, 'タグが見つかりません。']);
    expect(await create(account, 'no-such-tag')).toEqual(other);
    expect(count()).toBe(before);
  });

  it('作成：全店共通は同じ統括のどの店のタグでもよく、店のシナリオは別の店のタグを断る', async () => {
    expect((await create(null, 'tag-shop2')).status).toBe(201);
    const before = count();
    const shop = await create('acc-1', 'tag-shop2');
    expect([shop.status, shop.body.error]).toEqual([400, 'ほかのLINEアカウントのタグは開始条件にできません。']);
    expect(count()).toBe(before);
  });

  it.each([null, ''])('作成：タグの指定なし（%j）は、そのまま作れる', async (tagId) => {
    const before = count();
    const created = await create('acc-1', tagId);
    expect([created.status, saved(created.body.data!.id)?.trigger_tag_id, count()]).toEqual([201, null, before + 1]);
  });

  it.each(['shared', 'store'])('更新：%s のシナリオは、別の統括のタグと無いタグを同じ文で断り、ほかの欄も書かない', async (id) => {
    const put = (triggerTagId: string) => api(`/api/scenarios/${id}`, 'PUT', { name: '書き換え', triggerTagId });
    const other = await put('tag-other');
    expect([other.status, other.body.error]).toEqual([400, 'タグが見つかりません。']);
    expect(await put('no-such-tag')).toEqual(other);
    expect(saved(id)).toEqual({ trigger_tag_id: null, name: id });
  });

  it('更新：使えるタグは保存でき、空にすると外れる', async () => {
    expect((await api('/api/scenarios/shared', 'PUT', { triggerTagId: 'tag-shop2' })).status).toBe(200);
    expect(saved('shared').trigger_tag_id).toBe('tag-shop2');
    expect((await api('/api/scenarios/store', 'PUT', { triggerTagId: 'tag-shop2' })).status).toBe(400);
    expect((await api('/api/scenarios/shared', 'PUT', { triggerTagId: '' })).status).toBe(200);
    expect(saved('shared').trigger_tag_id).toBeNull();
  });
});

describe('質問の選択肢の保存', () => {
  const update = (id: string, choice: Record<string, unknown>) => api(`/api/scenarios/${id}/steps/${id}-step`, 'PUT', { question: question(choice) });
  const create = (id: string, choice: Record<string, unknown>) =>
    api(`/api/scenarios/${id}/steps`, 'POST', { stepOrder: 5, delayMinutes: 0, messageType: 'text', messageContent: '本文', question: question(choice) });

  it.each(CHOICES)('%s：同じ統括の物は保存でき、別の統括の物と無い物は同じ結果で断る', async (_name, label, choice) => {
    expect((await update('shared', choice('shop2'))).status).toBe(200);
    const before = list('SELECT * FROM scenario_steps');
    for (const id of ['shared', 'store']) {
      for (const save of [update, create]) {
        const other = await save(id, choice('other'));
        expect(other).toMatchObject({ status: 422, body: { error: missing(label) } });
        expect(await save(id, choice('nowhere'))).toEqual(other);
      }
    }
    expect(list('SELECT * FROM scenario_steps')).toEqual(before);
  });
});

describe('持ち主の店の行が無い時', () => {
  it('その店自身の物は別の統括とみなさず、ほかの店の物だけを見分ける', async () => {
    insertResources('gone', 'acc-gone', DEFAULT_TENANT_ID);
    for (const [kind, prefix] of [['tag', 'tag'], ['scenario', 'scen'], ['template', 'tpl'], ['reminder', 'rem'], ['form', 'form']] as const) {
      expect(await findOtherTenantResource(testDb.db, 'acc-gone', [{ kind, id: `${prefix}-gone` }]), kind).toBeNull();
      expect(await findOtherTenantResource(testDb.db, 'acc-1', [{ kind, id: `${prefix}-gone` }]), kind).toBe(kind);
      expect(await findOtherTenantResource(testDb.db, 'acc-gone', [{ kind, id: `${prefix}-other` }]), kind).toBe(kind);
    }
  });
});

describe('公開', () => {
  const publish = (id: string) => api(`/api/scenarios/${id}/publish`, 'POST');
  const versions = () => list('SELECT id FROM scenario_versions');

  it.each([...ACTIONS.filter(([type]) => type !== 'common_var'), ['event_booking', 'イベント', (s: string) => ({ eventId: `event-${s}` })] as (typeof ACTIONS)[number]])(
    '保存済みの %s が別の統括の物なら公開しない', async (type, label, config) => {
      insertAction('shared', type, config('other'));
      expect(await publish('shared')).toMatchObject({ status: 422, body: { code: 'SCENARIO_REFERENCE_UNAVAILABLE', error: missing(label) } });
      expect(versions()).toEqual([]);
      run('UPDATE scenario_actions SET config_json = ?', JSON.stringify(config('shop2')));
      expect((await publish('shared')).status).toBe(200);
    });

  it.each(CHOICES)('保存済みの選択肢の%sが別の統括の物なら公開しない', async (_name, label, choice) => {
    run(`UPDATE scenario_steps SET question_json = ? WHERE id = 'shared-step'`, JSON.stringify(question(choice('other'))));
    expect(await publish('shared')).toMatchObject({ status: 422, body: { error: missing(label) } });
    expect(versions()).toEqual([]);
  });

  it('保存済みのきっかけ・到達した時のタグが別の統括の物なら公開しない', async () => {
    run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('t', 'shared', 'tag_added', 'tag-other')`);
    expect(await publish('shared')).toMatchObject({ status: 422, body: { error: missing('タグ') } });
    run('DELETE FROM scenario_triggers');
    run(`UPDATE scenario_steps SET on_reach_tag_id = 'tag-other' WHERE id = 'shared-step'`);
    expect(await publish('shared')).toMatchObject({ status: 422, body: { error: missing('タグ') } });
    run(`UPDATE scenario_steps SET on_reach_tag_id = NULL WHERE id = 'shared-step'`);
    expect((await publish('shared')).status).toBe(200);
  });

  describe('確かめてから書き込むまでに変わった時', () => {
    /** 公開の batch を流す直前に、ほかの人の変更を割り込ませる。 */
    const publishWithChange = async (id: string, change: string) => {
      const batch = testDb.db.batch.bind(testDb.db);
      const spy = vi.spyOn(testDb.db, 'batch').mockImplementationOnce(((statements: D1PreparedStatement[]) => { run(change); return batch(statements); }) as typeof batch);
      const result = await publish(id);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      return result;
    };
    const nothingWritten = () => {
      expect(versions()).toEqual([]);
      expect(list('SELECT version_id FROM scenario_publish_keys')).toEqual([]);
      expect(get(`SELECT current_published_version_id AS v FROM scenarios WHERE id = 'shared'`)).toEqual({ v: null });
    };

    it.each([
      ['通の到達タグ', `UPDATE scenario_steps SET on_reach_tag_id = 'tag-shop2' WHERE id = 'shared-step'`, `UPDATE tags SET line_account_id = 'acc-other' WHERE id = 'tag-shop2'`, 'タグ'],
      ['きっかけのタグ', `INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('t', 'shared', 'tag_added', 'tag-shop2')`, `UPDATE tags SET line_account_id = 'acc-other' WHERE id = 'tag-shop2'`, 'タグ'],
      ['対応マーク', `INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES ('a', 'shared', 'scenario_completed', 0, 'support_mark', '{"markId":"mark-shop2"}')`,
        `UPDATE support_mark_scopes SET tenant_id = 'tenant-other' WHERE mark_id = 'mark-shop2'`, '対応マーク'],
      ['シナリオの持ち主', `UPDATE scenario_steps SET on_reach_tag_id = 'tag-shop2' WHERE id = 'shared-step'`, `UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'shared'`, 'タグ'],
    ])('%sが別の統括の物になったら、版も公開の控えも残さない', async (_label, prepare, change, label) => {
      run(prepare);
      expect(await publishWithChange('shared', change)).toMatchObject({ status: 422, body: { error: missing(label) } });
      nothingWritten();
    });

    it('移動先が別の統括の物になったら、版も公開の控えも残さない', async () => {
      await publishScenarioVersion(testDb.db, 'scen-shop2', { staffId: null, idempotencyKey: 'target' });
      run(`DELETE FROM scenario_publish_keys`);
      run(`UPDATE scenarios SET on_complete_mode = 'move', on_complete_scenario_id = 'scen-shop2' WHERE id = 'shared'`);
      expect(await publishWithChange('shared', `UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'scen-shop2'`))
        .toMatchObject({ status: 422, body: { code: 'SCENARIO_MOVE_TARGET_INVALID' } });
      expect(list(`SELECT id FROM scenario_versions WHERE scenario_id = 'shared'`)).toEqual([]);
      expect(get(`SELECT current_published_version_id AS v FROM scenarios WHERE id = 'shared'`)).toEqual({ v: null });
    });
  });

  it('全店共通の物は、店のシナリオから公開できる', async () => {
    run(`INSERT INTO tags (id, name, line_account_id, normalized_name) VALUES ('tag-common', '共通', NULL, '共通')`);
    run(`UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'store'`);
    insertAction('store', 'tag', { op: 'add', tagIds: ['tag-common'] });
    await expect(publishScenarioVersion(testDb.db, 'store', { staffId: null, idempotencyKey: 'k' })).resolves.toMatchObject({ status: 'published' });
  });
});

describe('保存済みの設定の実行', () => {
  const friend = () => get<{ mark: string | null; tags: number; fields: number; scenarios: number }>(
    `SELECT support_mark_id AS mark, (SELECT COUNT(*) FROM friend_tags) AS tags, (SELECT COUNT(*) FROM friend_field_values) AS fields,
            (SELECT COUNT(*) FROM friend_scenarios) AS scenarios FROM friends WHERE id = 'friend-2'`);
  const complete = (scenarioId: string) => runScenarioActions(testDb.db, { scenarioId, hook: 'scenario_completed', friendId: 'friend-2' });
  const types = ACTIONS.filter(([type]) => ['tag', 'scenario', 'support_mark', 'friend_field'].includes(type));
  beforeEach(async () => {
    for (const id of ['scen-shop2', 'scen-other']) await publishScenarioVersion(testDb.db, id, { staffId: null, idempotencyKey: id });
  });

  it.each(types)('完了時の %s は、同じ統括の物だけ動く', async (type, _label, config) => {
    const before = friend();
    insertAction('shared', type, config('other'));
    await complete('shared');
    expect(friend()).toEqual(before);
    run('UPDATE scenario_actions SET config_json = ?', JSON.stringify(config('shop2')));
    await complete('shared');
    expect(friend()).not.toEqual(before);
  });

  it('別のシナリオを始めるアクションは、確かめた後に先が別の統括の物になったら、登録も読み終えた記録の削除もしない', async () => {
    insertAction('shared', 'scenario', { op: 'start', scenarioId: 'scen-shop2' });
    run(`INSERT INTO friend_scenarios (id, friend_id, scenario_id, status, started_at, updated_at) VALUES ('read', 'friend-2', 'scen-shop2', 'completed', '2026-01-01', '2026-01-01')`);
    const batch = testDb.db.batch.bind(testDb.db);
    const spy = vi.spyOn(testDb.db, 'batch').mockImplementationOnce(((statements: D1PreparedStatement[]) => {
      run(`UPDATE scenarios SET line_account_id = 'acc-other' WHERE id = 'scen-shop2'`);
      return batch(statements);
    }) as typeof batch);
    await complete('shared');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(list('SELECT id, status FROM friend_scenarios')).toEqual([{ id: 'read', status: 'completed' }]);
  });

  it('タグのフォルダに別の統括のタグが混ざっていても、同じ統括のタグだけ付ける', async () => {
    run(`INSERT INTO tag_groups (id, name, created_at, updated_at) VALUES ('group', 'まとめ', '2026-09-01', '2026-09-01')`);
    run(`UPDATE tags SET group_id = 'group'`);
    insertAction('shared', 'tag', { op: 'add', tagIds: [], folderId: 'group' });
    await complete('shared');
    expect(list('SELECT tag_id FROM friend_tags')).toEqual([{ tag_id: 'tag-shop2' }]);
  });

  it.each(['send_template', 'reminder', 'event_booking'])('%s も、別の統括の物なら動かさず失敗に数える', async (type) => {
    const config = { send_template: { templateId: 'tpl-other' }, reminder: { op: 'start', reminderId: 'rem-other' }, event_booking: { eventId: 'event-other', slotId: 's' } }[type]!;
    const row = { id: 'row', scenario_id: 'shared', hook: 'scenario_completed' as const, step_id: null, choice_index: null, sort_order: 0,
      action_type: type as 'reminder', config_json: JSON.stringify(config), condition_json: null, repeat_on_refire: 1 };
    const spy = vi.spyOn(testDb.db, 'prepare');
    expect(await runActionRows(testDb.db, [row], 'friend-2', { accountId: null })).toMatchObject({ executed: 0, failed: 1 });
    const sql = spy.mock.calls.map(([text]) => text);
    spy.mockRestore();
    // 送信・登録の処理へ入る前に止まるので、友だちの店を引く問い合わせまで進まない。
    expect(sql.filter((text) => /FROM friends/.test(text))).toEqual([]);
  });

  it.each(CHOICES.filter(([name]) => name !== 'フォーム'))('押された選択肢の%sは、同じ統括の物だけ動く', async (name, _label, choice) => {
    run(`INSERT INTO friend_tags (friend_id, tag_id) VALUES ('friend-2', 'tag-shop2'), ('friend-2', 'tag-other')`);
    const press = async (suffix: string) => {
      run('UPDATE scenario_steps SET question_json = ? WHERE id = ?', JSON.stringify(question(choice(suffix))), 'shared-step');
      run(`DELETE FROM messages_log`);
      run(`DELETE FROM workflow_steps`);
      await handleQuestionAnswer(testDb.db, { replyMessage: async () => ({}), pushMessage: async () => ({}) } as never,
        { id: 'friend-2', line_user_id: 'U-2' } as never, { kind: 'live', stepId: 'shared-step', choiceIndex: 0, lineAccountId: 'acc-2' } as never, undefined).catch(() => undefined);
      return { ...friend(), tagIds: list('SELECT tag_id FROM friend_tags ORDER BY 1'), started: list('SELECT scenario_id FROM friend_scenarios') };
    };
    if (name === '付けるタグ') run('DELETE FROM friend_tags');
    const before = { ...friend(), tagIds: list('SELECT tag_id FROM friend_tags ORDER BY 1'), started: [] };
    expect(await press('other')).toEqual(before);
    expect(await press('shop2')).not.toEqual(before);
  });

  it('店が分からない呼び出しは、統括を照合せずに動く', async () => {
    const row = { id: 'row', scenario_id: '', hook: 'scenario_completed' as const, step_id: null, choice_index: null, sort_order: 0,
      action_type: 'tag' as const, config_json: JSON.stringify({ op: 'add', tagIds: ['tag-other'] }), condition_json: null, repeat_on_refire: 1 };
    expect(await runActionRows(testDb.db, [row], 'friend-other')).toMatchObject({ executed: 1 });
    expect(list('SELECT tag_id FROM friend_tags')).toEqual([{ tag_id: 'tag-other' }]);
    const mark = { ...row, action_type: 'support_mark' as const, config_json: JSON.stringify({ markId: 'mark-other' }) };
    expect(await runActionRows(testDb.db, [mark], 'friend-other')).toMatchObject({ executed: 1 });
  });
});
