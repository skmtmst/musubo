import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { scenarios } from '../routes/scenarios.js';
import { reminders } from '../routes/reminders.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const KEY = 'copy-owner-key';
let testDb: SqliteD1;
/** batch の直前に割り込む編集や、途中の文の失敗を差し込む。 */
let beforeBatch: ((statements: D1PreparedStatement[]) => D1PreparedStatement[] | void) | null = null;

const run = (sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).run(...args);
const get = <T>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).get(...args) as T;

function database(): D1Database {
  return new Proxy(testDb.db, {
    get(target, key) {
      if (key !== 'batch') return Reflect.get(target, key);
      return (statements: D1PreparedStatement[]) => target.batch(beforeBatch?.(statements) ?? statements);
    },
  });
}

async function api(path: string, method: string, body?: unknown, headers?: Record<string, string>) {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.route('/', scenarios);
  app.route('/', reminders);
  const response = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: database(), WORKER_URL: 'https://worker.example.com', API_KEY: 'unused' } as unknown as Env['Bindings']);
  return { status: response.status, body: (response.status < 500 ? await response.json() : {}) as { data: Record<string, unknown>; error?: string; reason?: string; code?: string } };
}

const all = (...rules: unknown[]) => ({ operator: 'AND', rules });
const mark = (id: string) => ({ type: 'support_mark', value: { markIds: [id], exclude: false } });
const form = (id: string) => ({ type: 'form_answered', value: id });
const field = (id: string) => ({ type: 'friend_field', value: { fieldId: id, op: 'exists' } });
const tag = { type: 'tag_exists', value: 'tag-1' };

const audience = all(mark('mark-old'), tag);
const stepTarget = all(form('form-old'));
const actionCondition = all(field('field-old'));

beforeEach(() => {
  beforeBatch = null;
  testDb = createTestD1({ loginPolicy: 'off' });
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  for (const n of [1, 2]) {
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, ?, ?, 'token', 'secret', ?, 1)`, `acc-${n}`, `ch-${n}`, `店${n}`, DEFAULT_TENANT_ID);
  }
  run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level)
       VALUES ('owner-1', 'owner', 'owner', ?, 1, 'active', ?, '[]', 'full')`, KEY, DEFAULT_TENANT_ID);
  run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('tag-1', '常連', '#00aa00', 'acc-1', '常連')`);
  // mark-other は店1の保管済みだが、複製元の条件には入っていない。mark-shop2 は店2の保管済み。
  for (const [id, account] of [['mark-old', 'acc-1'], ['mark-other', 'acc-1'], ['mark-shop2', 'acc-2']]) {
    run(`INSERT INTO support_marks (id, name, color, archived_at) VALUES (?, ?, '#444444', '2026-09-10T00:00:00Z')`, id, id);
    run(`INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at) VALUES (?, ?, ?, '2026-09-01')`, id, DEFAULT_TENANT_ID, account);
  }
  run(`INSERT INTO forms (id, name, status, archived_at) VALUES ('form-old', '旧アンケート', 'archived', '2026-09-10T00:00:00Z')`);
  run(`INSERT INTO form_accounts (form_id, line_account_id) VALUES ('form-old', 'acc-1')`);
  run(`INSERT INTO friend_fields (id, name, field_key, type, status) VALUES ('field-old', '旧項目', 'old_field', 'text', 'archived')`);
  run(`INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at) VALUES ('field-old', ?, 'acc-1', '2026-09-01')`, DEFAULT_TENANT_ID);
});

function insertScenario(id: string, account: string, active: number) {
  run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active, audience_condition_json)
       VALUES (?, ?, 'manual', ?, ?, ?)`, id, id, account, active, JSON.stringify(audience));
  run(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content, target_condition_json)
       VALUES (?, ?, 1, 0, 'text', '1通目', ?)`, `${id}-step`, id, JSON.stringify(stepTarget));
  run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json, condition_json)
       VALUES (?, ?, 'scenario_completed', 0, 'tag', '{"op":"add","tagIds":["tag-1"]}', ?)`, `${id}-action`, id, JSON.stringify(actionCondition));
}

const markAction = (markId: string) => ({ actionType: 'support_mark', config: { markId } });
const fieldAction = (fieldId: string) => ({ actionType: 'friend_field', config: { fieldId, op: 'set', value: '済' } });
const question = (...actions: Array<ReturnType<typeof markAction> | ReturnType<typeof fieldAction>>) =>
  ({ text: '選んでください', tapMode: 'single', choices: [{ label: 'はい', behavior: 'action', actions: actions.map((a) => ({ ...a, onFailure: 'continue' })) }] });
const setSourceActions = (...actions: Array<ReturnType<typeof markAction> | ReturnType<typeof fieldAction>>) => {
  run(`DELETE FROM scenario_actions WHERE scenario_id = 'source'`);
  actions.forEach((a, i) => run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json)
    VALUES (?, 'source', 'scenario_completed', ?, ?, ?)`, `source-config-${i}`, i, a.actionType, JSON.stringify(a.config)));
};

const newKey = () => crypto.randomUUID();
const duplicate = (id: string, key: string = newKey(), name = 'コピー') =>
  api(`/api/scenarios/${id}/duplicate`, 'POST', { name }, { 'Idempotency-Key': key });
const revisionOf = (id: string) => get<{ n: number }>('SELECT content_revision AS n FROM scenarios WHERE id = ?', id).n;
const duplicateStep = (id: string, stepId: string, key: string = newKey(), expectedContentRevision: unknown = revisionOf(id)) =>
  api(`/api/scenarios/${id}/steps/${stepId}/duplicate`, 'POST', { expectedContentRevision }, { 'Idempotency-Key': key });
const list = <T = Record<string, unknown>>(sql: string, ...args: unknown[]) => testDb.raw.prepare(sql).all(...args) as T[];
/** 複製で増える表の中身をそのまま取り、何も残らないことを比べる。 */
const snapshot = () => JSON.stringify([
  'scenarios', 'scenario_steps', 'scenario_actions', 'scenario_triggers', 'template_references', 'operation_request_receipts',
  'reminders', 'reminder_versions', 'reminder_version_steps',
].map((table) => list(`SELECT * FROM ${table} ORDER BY 1, 2, 3`)));
const orders = (id: string) => list<{ id: string; step_order: number; next: number | null }>(
  'SELECT id, step_order, next_step_on_false AS next FROM scenario_steps WHERE scenario_id = ? ORDER BY step_order', id);
/** 条件が保管済みを指す3か所を、同じ条件へ差し替える。 */
const setConditions = (id: string, condition: unknown) => {
  const json = JSON.stringify(condition);
  run('UPDATE scenarios SET audience_condition_json = ? WHERE id = ?', json, id);
  run('UPDATE scenario_steps SET target_condition_json = ? WHERE scenario_id = ?', json, id);
  run('UPDATE scenario_actions SET condition_json = ? WHERE scenario_id = ?', json, id);
};


describe('シナリオの複製', () => {
  it('保管済みを引き継いで停止中で作り、編集と公開ができる。新しく足す保管済みは断る', async () => {
    insertScenario('source', 'acc-1', 1);
    const value = question(markAction('mark-old'), fieldAction('field-old'));
    run('INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content, question_json) VALUES (?, ?, 2, ?, ?, ?)', 'source-q', 'source', 'text', '質問', JSON.stringify(value));
    run(`INSERT INTO scenario_actions (id, scenario_id, hook, step_id, choice_index, sort_order, action_type, config_json) VALUES ('source-mark', 'source', 'choice_selected', 'source-q', 0, 3, 'support_mark', '{"markId":"mark-old"}')`);
    run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('source-trigger', 'source', 'tag_added', 'tag-1')`);
    const before = [revisionOf('source'), orders('source')];

    const copied = await duplicate('source');
    expect(copied.status).toBe(201);
    const id = copied.body.data.id as string;
    expect(copied.body.data).toMatchObject({ name: 'コピー', isActive: false, lineAccountId: 'acc-1', audienceCondition: audience });
    expect([revisionOf('source'), orders('source')]).toEqual(before);
    const steps = list<Record<string, unknown>>('SELECT * FROM scenario_steps WHERE scenario_id = ? ORDER BY step_order', id);
    expect(steps.map((step) => [step.step_order, step.message_content])).toEqual([[1, '1通目'], [2, '質問']]);
    expect(JSON.parse(steps[0].target_condition_json as string)).toEqual(stepTarget);
    expect(list('SELECT hook, step_id, choice_index, sort_order, action_type FROM scenario_actions WHERE scenario_id = ? ORDER BY sort_order', id)).toEqual([
      { hook: 'scenario_completed', step_id: null, choice_index: null, sort_order: 0, action_type: 'tag' },
      { hook: 'choice_selected', step_id: steps[1].id, choice_index: 0, sort_order: 3, action_type: 'support_mark' },
    ]);
    expect(list('SELECT kind, tag_id FROM scenario_triggers WHERE scenario_id = ?', id)).toEqual([{ kind: 'tag_added', tag_id: 'tag-1' }]);
    expect(get('SELECT COUNT(*) AS n FROM friend_scenarios WHERE scenario_id = ?', id)).toEqual({ n: 0 });

    const put = (path: string, body: unknown) => api(`/api/scenarios/${id}${path}`, 'PUT', body);
    const [tagAction, markRow] = list<{ id: string }>('SELECT id FROM scenario_actions WHERE scenario_id = ? ORDER BY sort_order', id);
    expect((await put('', { audienceCondition: all(mark('mark-old')) })).status).toBe(200);
    expect((await put(`/steps/${steps[0].id}`, { targetCondition: all(form('form-old'), tag) })).status).toBe(200);
    expect((await put(`/steps/${steps[1].id}`, { question: { ...value, text: '選び直してください' } })).status).toBe(200);
    expect((await put(`/actions/${tagAction.id}`, { condition: all(field('field-old'), tag) })).status).toBe(200);
    expect((await put(`/actions/${markRow.id}`, { config: { markId: 'mark-old' } })).status).toBe(200);
    expect((await put('', { audienceCondition: all(mark('mark-old'), mark('mark-other')) })).body.reason).toBe('archived');
    expect((await put(`/steps/${steps[0].id}`, { targetCondition: all(mark('mark-old')) })).body.reason).toBe('archived');
    expect((await put(`/steps/${steps[1].id}`, { question: question(markAction('mark-other')) })).status).toBe(422);
    expect((await put(`/actions/${tagAction.id}`, { condition: all(mark('mark-old')) })).body.reason).toBe('archived');
    expect((await put(`/actions/${markRow.id}`, { config: { markId: 'mark-other' } })).status).toBe(400);

    run('DELETE FROM scenario_steps WHERE id = ?', steps[1].id);
    expect((await api(`/api/scenarios/${id}/publish`, 'POST', {}, { 'Idempotency-Key': 'copy-publish-0001' })).status).toBe(200);
  });

  it('全体の設定と、通の時刻・分岐・吹き出し・下書きの別まで写す', async () => {
    run(`INSERT INTO folders (id, name, kind) VALUES ('folder-1', 'フォルダ', 'scenario')`);
    insertScenario('next', 'acc-1', 0);
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET description = '説明', trigger_type = 'tag_added', trigger_tag_id = 'tag-1', delivery_mode = 'absolute_time', allow_concurrent = 0,
      folder_id = 'folder-1', on_complete_mode = 'move', on_complete_scenario_id = 'next', stopped_reason = '元の記録' WHERE id = 'source'`);
    const bubbles = JSON.stringify([{ messageType: 'text', messageContent: '1つ目' }, { messageType: 'text', messageContent: '2つ目' }]);
    run(`UPDATE scenario_steps SET offset_days = 2, delivery_time = '20:00', on_reach_tag_id = 'tag-1', after_send = 'pause', is_draft = 1,
      condition_type = 'tag_exists', condition_value = 'tag-1', next_step_on_false = 3, message_bubbles_json = ? WHERE id = 'source-step'`, bubbles);
    const copied = await duplicate('source');
    expect(copied.status).toBe(201);
    const id = copied.body.data.id as string;
    expect(get('SELECT * FROM scenarios WHERE id = ?', id)).toMatchObject({
      description: '説明', trigger_type: 'tag_added', trigger_tag_id: 'tag-1', delivery_mode: 'absolute_time', allow_concurrent: 0, folder_id: 'folder-1',
      on_complete_mode: 'move', on_complete_scenario_id: 'next', stopped_reason: null, is_active: 0, current_published_version_id: null,
    });
    expect(get('SELECT * FROM scenario_steps WHERE scenario_id = ?', id)).toMatchObject({
      offset_days: 2, delivery_time: '20:00', offset_minutes: null, on_reach_tag_id: 'tag-1', after_send: 'pause', is_draft: 1,
      condition_type: 'tag_exists', condition_value: 'tag-1', next_step_on_false: 3, message_bubbles_json: bubbles,
    });
  });

  it.each(['配信対象', '各通', 'アクションの条件', 'アクションの中身', '質問'])('%s：元に入っていても削除済み・別の店の項目は、理由を返して何も残さない', async (place) => {
    insertScenario('source', 'acc-1', 1);
    for (const [markId, reason] of [['mark-deleted', '見つかりません'], ['mark-shop2', '対応マーク']]) {
      const json = JSON.stringify(all(mark(markId)));
      if (place === '配信対象') run(`UPDATE scenarios SET audience_condition_json = ? WHERE id = 'source'`, json);
      if (place === '各通') run(`UPDATE scenario_steps SET target_condition_json = ? WHERE scenario_id = 'source'`, json);
      if (place === 'アクションの条件') run(`UPDATE scenario_actions SET condition_json = ? WHERE scenario_id = 'source'`, json);
      if (place === 'アクションの中身') setSourceActions(markAction(markId));
      if (place === '質問') run(`UPDATE scenario_steps SET question_json = ? WHERE scenario_id = 'source'`, JSON.stringify(question(markAction(markId))));
      const before = snapshot();
      const refused = await duplicate('source');
      expect(refused.status).toBe(422);
      expect(refused.body.error).toContain(reason);
      expect(snapshot()).toBe(before);
    }
  });

  it('読めない条件・別の店のタグが付いた開始のきっかけは、落とさずに断る', async () => {
    insertScenario('source', 'acc-1', 1);
    run(`UPDATE scenarios SET audience_condition_json = '{broken' WHERE id = 'source'`);
    const before = snapshot();
    expect((await duplicate('source')).status).toBe(422);
    expect(snapshot()).toBe(before);
    setConditions('source', audience);
    run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('tag-shop2', '店2', '#00aa00', 'acc-2', '店2')`);
    run(`INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES ('bad-trigger', 'source', 'tag_added', 'tag-shop2')`);
    expect((await duplicate('source')).body.error).toContain('開始のきっかけ');
  });

  it('画面が複製元の ID を送っても、保管済みを足す根拠にはならない', async () => {
    insertScenario('source', 'acc-1', 1);
    setSourceActions(markAction('mark-old'));
    run(`INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active) VALUES ('plain', '普通の下書き', 'manual', 'acc-1', 0)`);
    const from = { copiedFromScenarioId: 'source', copiedFromStepId: 'source-step' };
    const step = { stepOrder: 1, delayMinutes: 0, messageType: 'text', messageContent: '1通目' };
    const before = snapshot();
    const refused = [
      await api('/api/scenarios/plain', 'PUT', { audienceCondition: audience, ...from }),
      await api('/api/scenarios/plain/steps', 'POST', { ...step, targetCondition: stepTarget, ...from }),
      await api('/api/scenarios/source/steps', 'POST', { ...step, stepOrder: 2, targetCondition: stepTarget, ...from }),
      await api('/api/scenarios/plain/steps', 'POST', { ...step, question: question(markAction('mark-old')), ...from }),
      await api('/api/scenarios/plain/actions', 'POST', { hook: 'scenario_completed', actionType: 'tag', config: { op: 'add', tagIds: ['tag-1'] }, condition: audience, ...from }),
      await api('/api/scenarios/plain/actions', 'POST', { hook: 'scenario_completed', ...markAction('mark-old'), ...from }),
    ];
    expect(refused.map((result) => result.status)).toEqual([422, 422, 422, 422, 422, 400]);
    expect(snapshot()).toBe(before);
  });

  it('同じ操作の鍵で送り直すと同じコピーを返し、2つ作らない。別の内容・消したコピーは断る', async () => {
    insertScenario('source', 'acc-1', 1);
    const key = newKey();
    const first = await duplicate('source', key);
    const count = () => get<{ n: number }>('SELECT COUNT(*) AS n FROM scenarios').n;
    expect(count()).toBe(2);
    // 返事が届かなかった間に元が編集されていても、作り終えたコピーを返す。
    run(`UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = 'source'`);
    const again = await duplicate('source', key);
    expect([again.status, again.body.data.id, count()]).toEqual([200, first.body.data.id, 2]);
    expect((await duplicate('source', key, '別の名前')).status).toBe(409);
    expect((await duplicate('source', newKey())).status).toBe(201);
    run('DELETE FROM scenarios WHERE id = ?', first.body.data.id);
    expect((await duplicate('source', key)).status).toBe(410);
    expect(count()).toBe(2);
  });

  it('同じ鍵の2つの送信が重なっても、コピーは1つ', async () => {
    insertScenario('source', 'acc-1', 1);
    const key = newKey();
    const results = await Promise.all([duplicate('source', key), duplicate('source', key)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results[0].body.data.id).toBe(results[1].body.data.id);
    expect(get('SELECT COUNT(*) AS n FROM scenarios')).toEqual({ n: 2 });
  });

  it('書き込みの直前に同じ鍵の送信が先に終わっていたら、先のコピーを返して何も足さない', async () => {
    insertScenario('source', 'acc-1', 1);
    insertScenario('rival', 'acc-1', 0);
    const key = newKey();
    const hash = createHash('sha256').update(JSON.stringify({ id: 'source', name: 'コピー' })).digest('hex');
    let settled = '';
    interruptWrite(() => {
      run(`INSERT INTO operation_request_receipts (action, actor_id, idempotency_key, request_hash, resource_id, created_at)
        VALUES ('scenario_duplicate:acc-1', 'owner-1', ?, ?, 'rival', '2026-09-01')`, key, hash);
      settled = snapshot();
    });
    const result = await duplicate('source', key);
    expect([result.status, result.body.data.id]).toEqual([200, 'rival']);
    expect(snapshot()).toBe(settled);
  });

  it.each([
    ['テンプレート', 'template_id', 'template-2'],
    ['届いたときに付けるタグ', 'on_reach_tag_id', 'tag-2'],
  ])('通の%sが別の店のものなら、シナリオも通も理由を返して何も残さない', async (label, column, value) => {
    insertScenario('source', 'acc-1', 1);
    run(`INSERT INTO templates (id, name, message_type, message_content, line_account_id) VALUES ('template-2', '店2の文', 'text', '本文', 'acc-2')`);
    run(`INSERT INTO tags (id, name, color, line_account_id, normalized_name) VALUES ('tag-2', '店2', '#00aa00', 'acc-2', '店2')`);
    run(`UPDATE scenario_steps SET ${column} = ? WHERE id = 'source-step'`, value);
    const before = snapshot();
    for (const refused of [await duplicate('source'), await duplicateStep('source', 'source-step')]) {
      expect([refused.status, refused.body.error]).toEqual([422, expect.stringContaining(`${label}が見つかりません`)]);
    }
    expect(snapshot()).toBe(before);
  });

  it.each([undefined, '', 'not-a-uuid'])('操作の鍵が無い・形が違う（%s）なら作らない', async (key) => {
    insertScenario('source', 'acc-1', 1);
    const before = snapshot();
    const refused = await api('/api/scenarios/source/duplicate', 'POST', { name: 'コピー' }, key === undefined ? undefined : { 'Idempotency-Key': key });
    expect(refused.status).toBe(400);
    expect(snapshot()).toBe(before);
  });

  it.each(['', '   ', 'あ'.repeat(61)])('名前が空・長すぎるなら作らない', async (name) => {
    insertScenario('source', 'acc-1', 1);
    const before = snapshot();
    expect((await duplicate('source', newKey(), name)).status).toBe(400);
    expect(snapshot()).toBe(before);
  });
});

/** 読み取りの後、書き込みの直前に1回だけ割り込む。 */
const interruptWrite = (edit: () => void) => {
  beforeBatch = (statements) => {
    if (statements.length < 5) return;
    beforeBatch = null;
    edit();
  };
};
/** 書き込みの n 番目に、必ず失敗する文を差し込む。 */
const failAt = (index: number) => {
  beforeBatch = (statements) => {
    if (statements.length < 5) return;
    beforeBatch = null;
    return [...statements.slice(0, index), testDb.db.prepare('INSERT INTO scenarios (id) VALUES (NULL)'), ...statements.slice(index)];
  };
};

const changes: Array<[string, () => void]> = [
  ['元の編集', () => run(`UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = 'source'`)],
  ['店の付け替え', () => run(`UPDATE scenarios SET line_account_id = 'acc-2' WHERE id = 'source'`)],
  ['元の削除', () => { run(`DELETE FROM scenario_steps WHERE scenario_id = 'source'`); run(`DELETE FROM scenarios WHERE id = 'source'`); }],
  ['スタッフの停止', () => run(`UPDATE staff_members SET is_active = 0 WHERE id = 'owner-1'`)],
  ['閲覧のみへの変更', () => run(`UPDATE staff_members SET access_level = 'read_only' WHERE id = 'owner-1'`)],
  ['役割の変更', () => run(`UPDATE staff_members SET role = 'staff' WHERE id = 'owner-1'`)],
  ['細かい権限の変更', () => run(`UPDATE staff_members SET permission_keys = '["/scenarios"]' WHERE id = 'owner-1'`)],
  ['権限のまとまりの変更', () => run(`UPDATE staff_members SET role_bundle = 'view_only' WHERE id = 'owner-1'`)],
  ['担当の店の変更', () => run(`UPDATE staff_members SET account_scope = 'accounts' WHERE id = 'owner-1'`)],
];

describe.each([
  ['シナリオの複製', () => duplicate('source')],
  ['この通の複製', () => duplicateStep('source', 'source-step')],
])('%s：全部できるか、何も残らないか', (_label, start) => {
  beforeEach(() => {
    insertScenario('source', 'acc-1', 1);
    run(`INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content) VALUES ('source-2', 'source', 2, 'text', '2通目')`);
  });

  it.each(changes)('読んだ後の%sで、何も書かずに 409 を返す', async (_name, edit) => {
    let edited = '';
    interruptWrite(() => { edit(); edited = snapshot(); });
    const refused = await start();
    expect(edited).not.toBe('');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/[ぁ-ん]/);
    expect(snapshot()).toBe(edited);
  });

  it('途中のどの文が失敗しても、何も残らない', async () => {
    let size = 0;
    beforeBatch = (statements) => {
      if (statements.length < 5) return;
      size = statements.length;
      return [...statements, testDb.db.prepare('INSERT INTO scenarios (id) VALUES (NULL)')];
    };
    const before = snapshot();
    expect((await start()).status).toBeGreaterThanOrEqual(500);
    expect(size).toBeGreaterThan(4);
    expect(snapshot()).toBe(before);
    for (let index = 0; index < size; index += 1) {
      failAt(index);
      expect((await start()).status).toBeGreaterThanOrEqual(500);
      expect(beforeBatch).toBeNull();
      expect(snapshot()).toBe(before);
    }
    expect((await start()).status).toBe(201);
  });
});

describe('権限と店の境界', () => {
  const as = (id: string, columns: Record<string, unknown>) => {
    run(`UPDATE staff_members SET api_key = 'unused-key' WHERE id = 'owner-1'`);
    run(`INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level, account_scope)
      VALUES (?, ?, 'staff', ?, 1, 'active', ?, ?, ?, ?)`, id, id, KEY, DEFAULT_TENANT_ID, JSON.stringify(columns.keys ?? []), columns.access ?? 'full', columns.scope ?? 'all');
  };
  const both = async () => [(await duplicate('source')).status, (await duplicateStep('source', 'source-step')).status];

  it('編集できない人・閲覧のみの人・担当外の店は断り、何も残さない', async () => {
    insertScenario('source', 'acc-1', 1);
    const before = snapshot();
    as('no-permission', {});
    expect(await both()).toEqual([403, 403]);
    run('DELETE FROM staff_members WHERE id = ?', 'no-permission');
    as('viewer', { access: 'read_only', keys: ['/scenarios', 'scenario.definition.edit'] });
    expect(await both()).toEqual([403, 403]);
    run('DELETE FROM staff_members WHERE id = ?', 'viewer');
    as('other-store', { scope: 'accounts', keys: ['/scenarios', 'scenario.definition.edit'] });
    run(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('other-store', 'acc-2', '2026-09-01')`);
    expect(await both()).toEqual([404, 404]);
    expect(snapshot()).toBe(before);
  });

  it('担当の店の編集できるスタッフは複製できる', async () => {
    insertScenario('source', 'acc-1', 1);
    as('editor', { scope: 'accounts', keys: ['/scenarios', 'scenario.definition.edit'] });
    run(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('editor', 'acc-1', '2026-09-01')`);
    expect(await both()).toEqual([201, 201]);
  });

  it.each([
    ['担当の店から外れた', `DELETE FROM staff_account_scopes WHERE staff_id = 'editor'`],
    ['担当の範囲が変わった', `UPDATE staff_members SET account_scope = 'all' WHERE id = 'editor'`],
  ])('読んだ後に%s人の複製は、何も書かずに 409 を返す', async (_label, sql) => {
    insertScenario('source', 'acc-1', 1);
    as('editor', { scope: 'accounts', keys: ['/scenarios', 'scenario.definition.edit'] });
    for (const start of [() => duplicate('source'), () => duplicateStep('source', 'source-step')]) {
      run(`UPDATE staff_members SET account_scope = 'accounts' WHERE id = 'editor'`);
      run(`INSERT OR IGNORE INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('editor', 'acc-1', '2026-09-01')`);
      const before = snapshot();
      interruptWrite(() => run(sql));
      expect((await start()).status).toBe(409);
      expect(beforeBatch).toBeNull();
      expect(snapshot()).toBe(before);
    }
  });
});

describe('この通の複製', () => {
  beforeEach(() => {
    insertScenario('source', 'acc-1', 1);
    for (const [order, next] of [[2, 3], [3, 1], [5, 9]]) {
      run('INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content, next_step_on_false) VALUES (?, ?, ?, ?, ?, ?)', `s${order}`, 'source', order, 'text', `${order}通目`, next);
    }
    run(`UPDATE scenario_steps SET next_step_on_false = 2, question_json = ? WHERE id = 'source-step'`, JSON.stringify(question(markAction('mark-old'))));
  });

  it('すぐ下に写し、後ろの番号と分岐先を一緒にずらす。保管済みは引き継ぐ', async () => {
    const revision = revisionOf('source');
    const copied = await duplicateStep('source', 'source-step');
    expect(copied.status).toBe(201);
    const id = copied.body.data.id as string;
    expect(copied.body.data).toMatchObject({ scenarioId: 'source', stepOrder: 2, messageContent: '1通目', targetCondition: stepTarget });
    expect(orders('source')).toEqual([
      { id: 'source-step', step_order: 1, next: 3 }, { id, step_order: 2, next: 3 },
      { id: 's2', step_order: 3, next: 4 }, { id: 's3', step_order: 4, next: 1 }, { id: 's5', step_order: 6, next: 9 },
    ]);
    expect(revisionOf('source')).toBe(revision + 1);
    expect(get(`SELECT is_active FROM scenarios WHERE id = 'source'`)).toEqual({ is_active: 1 });
  });

  it('画面が見ていた版が古い・版を送らないなら、並び順を変えずに断る', async () => {
    const stale = revisionOf('source');
    const reordered = await api('/api/scenarios/source/steps/reorder', 'POST', { orders: [{ stepId: 's2', stepOrder: 3 }, { stepId: 's3', stepOrder: 2 }] });
    expect(reordered.status).toBe(200);
    const before = snapshot();
    expect((await duplicateStep('source', 'source-step', newKey(), stale)).status).toBe(409);
    for (const bad of [null, 0, '1', 1.5]) expect((await duplicateStep('source', 'source-step', newKey(), bad)).status).toBe(400);
    expect(snapshot()).toBe(before);
  });

  it('返事だけ失われて送り直しても、同じ通を返して並び順を動かさない', async () => {
    const key = newKey();
    const first = await duplicateStep('source', 'source-step', key);
    const after = snapshot();
    const again = await duplicateStep('source', 'source-step', key);
    expect([again.status, again.body.data.id]).toEqual([200, first.body.data.id]);
    expect((await duplicateStep('source', 's2', key)).status).toBe(409);
    expect(snapshot()).toBe(after);
    run('DELETE FROM scenario_steps WHERE id = ?', first.body.data.id);
    expect((await duplicateStep('source', 'source-step', key)).status).toBe(410);
  });

  it('同じ鍵の2つの送信が重なっても、増える通は1つ', async () => {
    const key = newKey(), revision = revisionOf('source');
    const results = await Promise.all([1, 2].map(() => duplicateStep('source', 'source-step', key, revision)));
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(orders('source')).toHaveLength(5);
  });

  it('別のシナリオの通は写せない', async () => {
    insertScenario('neighbor', 'acc-1', 1);
    const before = snapshot();
    expect((await duplicateStep('source', 'neighbor-step')).status).toBe(404);
    expect(snapshot()).toBe(before);
  });

  it.each([['mark-deleted', 'missing'], ['mark-shop2', 'cross_account']])('元の通に入っていても %s は理由を返し、番号もずらさない', async (markId, reason) => {
    setConditions('source', all(mark(markId)));
    const before = snapshot();
    expect((await duplicateStep('source', 'source-step')).body.reason).toBe(reason);
    expect(snapshot()).toBe(before);
  });
});

describe('大きいシナリオ', () => {
  it('通150・アクション150を1回で写し、束縛100・1文100KBを超えない', async () => {
    insertScenario('source', 'acc-1', 1);
    for (let n = 2; n <= 150; n += 1) {
      run('INSERT INTO scenario_steps (id, scenario_id, step_order, message_type, message_content) VALUES (?, ?, ?, ?, ?)', `big-${n}`, 'source', n, 'text', '本文'.repeat(1000));
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, step_id, sort_order, action_type, config_json) VALUES (?, 'source', 'step_sent', ?, 0, 'tag', '{"op":"add","tagIds":["tag-1"]}')`, `big-a-${n}`, `big-${n}`);
    }
    const prepare = vi.spyOn(testDb.db, 'prepare');
    const copied = await duplicate('source');
    expect(copied.status).toBe(201);
    expect(get('SELECT COUNT(*) AS n FROM scenario_steps WHERE scenario_id = ?', copied.body.data.id)).toEqual({ n: 150 });
    expect(get('SELECT COUNT(*) AS n FROM scenario_actions WHERE scenario_id = ?', copied.body.data.id)).toEqual({ n: 150 });
    expect(Math.max(...prepare.mock.calls.map(([sql]) => sql.length))).toBeLessThan(100_000);
  });

  it('1回の問い合わせの上限に収まらない量は、書く前に理由を返して断る', async () => {
    insertScenario('source', 'acc-1', 1);
    for (let n = 0; n < 400; n += 1) {
      run(`INSERT INTO scenario_actions (id, scenario_id, hook, sort_order, action_type, config_json) VALUES (?, 'source', 'scenario_completed', ?, 'tag', ?)`, `many-${n}`, n, JSON.stringify({ op: 'add', tagIds: ['tag-1'], note: n }));
    }
    const before = snapshot();
    const refused = await duplicate('source');
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain('多すぎる');
    expect(snapshot()).toBe(before);
  });
});

const settings = (condition: unknown, account = 'acc-1') => ({
  name: '元のリマインダ', lineAccountId: account, triggerType: 'manual', deliveryMode: 'time', targetCondition: condition,
  stopConditions: {},
  steps: [{ stableStepId: 's-1', offsetMinutes: 0, offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: 'ご案内', targetCondition: {}, action: {} }],
});

async function sourceReminder(condition: unknown = audience) {
  const created = await api('/api/reminders/drafts', 'POST', settings(all()));
  expect(created.status).toBe(201);
  const id = created.body.data.reminderId as string;
  run(`UPDATE reminder_versions SET settings_snapshot = json_set(settings_snapshot, '$.targetCondition', json(?)) WHERE reminder_id = ?`,
    JSON.stringify(condition), id);
  return id;
}
const duplicateReminder = (id: string, key: string = newKey(), name = 'リマインダのコピー') =>
  api(`/api/reminders/${id}/duplicate`, 'POST', { name }, { 'Idempotency-Key': key });

describe('リマインダの複製', () => {
  it('保管済みを引き継いだ下書きを作り、編集と公開ができる', async () => {
    const copied = await duplicateReminder(await sourceReminder());
    expect(copied.status).toBe(201);
    const id = copied.body.data.reminderId as string;
    expect(copied.body.data).toMatchObject({ status: 'draft', settings: { name: 'リマインダのコピー', targetCondition: audience, steps: [{ messageContent: 'ご案内' }] } });
    expect(get('SELECT name, is_active, current_published_version_id AS published FROM reminders WHERE id = ?', id)).toEqual({ name: 'リマインダのコピー', is_active: 0, published: null });

    expect((await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'))))).status).toBe(200);
    const added = await api(`/api/reminders/${id}/draft`, 'PUT', settings(all(mark('mark-old'), mark('mark-other'))));
    expect(added.status).toBe(422);
    expect(added.body.error).toContain('保管済みの対応マーク');
    // テスト送信だけは済んだことにして、公開の口をそのまま通す。
    run(`UPDATE reminder_versions SET last_test_status = 'succeeded' WHERE reminder_id = ?`, id);
    expect((await api(`/api/reminders/${id}/publish`, 'POST')).body).toMatchObject({ success: true, data: { status: 'published' } });
  });

  it('新しく作る口へ複製元の ID を送っても、保管済みを足す根拠にはならない', async () => {
    const source = await sourceReminder(), before = snapshot();
    expect((await api('/api/reminders/drafts', 'POST', { ...settings(audience), copiedFromReminderId: source })).status).toBe(422);
    expect(snapshot()).toBe(before);
  });

  it.each([['mark-deleted', '見つかりません'], ['mark-shop2', '別のLINEアカウント']])('元に入っていても %s は理由を返して何も残さない', async (id, reason) => {
    const source = await sourceReminder(all(mark(id))), before = snapshot();
    const refused = await duplicateReminder(source);
    expect([refused.status, refused.body.error]).toEqual([422, expect.stringContaining(reason)]);
    expect(snapshot()).toBe(before);
  });

  it('読んだ後に別の店へ移ったら、何も書かずに断る', async () => {
    const source = await sourceReminder();
    let edited = '';
    beforeBatch = (statements) => {
      if (statements.length < 4) return;
      beforeBatch = null;
      run(`UPDATE reminders SET line_account_id = 'acc-2' WHERE id = ?`, source);
      edited = snapshot();
    };
    expect((await duplicateReminder(source)).status).toBe(409);
    expect(snapshot()).toBe(edited);
  });

  it('同じ鍵なら同じ下書きを返す。読んだ後に下書きが変わったら何も書かずに断る', async () => {
    const source = await sourceReminder(), key = newKey();
    const first = await duplicateReminder(source, key);
    const again = await duplicateReminder(source, key);
    expect([again.status, again.body.data.reminderId]).toEqual([200, first.body.data.reminderId]);
    let edited = '';
    beforeBatch = (statements) => {
      if (statements.length < 4) return;
      beforeBatch = null;
      run(`UPDATE reminder_versions SET updated_at = '2099-01-01' WHERE reminder_id = ?`, source);
      edited = snapshot();
    };
    expect((await duplicateReminder(source)).status).toBe(409);
    expect(snapshot()).toBe(edited);
  });
});
