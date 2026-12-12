import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { apiContractMiddleware } from '../middleware/api-contract.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import eventsRoutes from './events.js';
import { scenarios as scenariosRoutes } from './scenarios.js';

const liffAuthMocks = vi.hoisted(() => ({
  verifyCallerLineUserId: vi.fn(),
}));

vi.mock('../services/liff-auth.js', () => ({
  verifyCallerLineUserId: liffAuthMocks.verifyCallerLineUserId,
}));

const owner: AuthenticatedStaff = {
  id: 'owner-1',
  name: 'オーナー',
  role: 'owner',
  readOnly: false,
  tenantId: 'ten-1',
};

const REQUIRED_QUESTIONS = [
  { id: 'q_text', label: 'アレルギー', type: 'text', required: true, options: null },
  { id: 'q_area', label: '連絡事項', type: 'textarea', required: true, options: null },
  { id: 'q_radio', label: '参加方法', type: 'radio', required: true, options: ['会場', 'オンライン'] },
  { id: 'q_check', label: '希望資料', type: 'checkbox', required: true, options: ['入門', '実践'] },
  { id: 'q_opt', label: '任意メモ', type: 'text', required: false, options: null },
  { id: 'q_opt_radio', label: '任意選択', type: 'radio', required: false, options: ['朝', '夜'] },
];

function createApp(db: D1Database) {
  const app = new Hono<Env>();
  app.use('*', apiContractMiddleware);
  app.use('*', async (c, next) => {
    c.env = { DB: db } as Env['Bindings'];
    c.set('staff', owner);
    await next();
  });
  app.route('/', eventsRoutes);
  app.route('/', scenariosRoutes);
  return app;
}

describe('イベント申込の必須質問・選択肢検証と欄ごとのエラー応答', () => {
  let testDb: SqliteD1;

  beforeEach(() => {
    testDb = createTestD1();
    const { raw } = testDb;
    raw.exec(`
      INSERT INTO tenants (id, name) VALUES ('ten-1', '統括1');
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, liff_id, tenant_id)
      VALUES ('acc-a', 'ch-a', '公式A', '', 'sec-a', 1, 'liff-a', 'ten-1');
    `);
    insertFriend(raw, 'f-1', {
      line_account_id: 'acc-a',
      line_user_id: 'U-1',
      is_following: 1,
    });
    raw.prepare(
      `INSERT INTO events (id, line_account_id, name, is_published, lifecycle_status, questions_json)
       VALUES ('ev-req', 'acc-a', '必須質問あり相談会', 1, 'published', ?),
              ('ev-opt', 'acc-a', '任意質問のみ相談会', 1, 'published', ?)`,
    ).run(
      JSON.stringify(REQUIRED_QUESTIONS),
      JSON.stringify([{ id: 'q_opt', label: '任意メモ', type: 'text', required: false, options: null }]),
    );
    raw.exec(`
      INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity, is_active, sort_order)
      VALUES ('slot-1', 'ev-req', '2099-06-01T10:00:00Z', '2099-06-01T11:00:00Z', 10, 1, 0),
             ('slot-opt', 'ev-opt', '2099-06-01T10:00:00Z', '2099-06-01T11:00:00Z', 10, 1, 0);
      INSERT INTO scenarios (id, name, trigger_type, is_active, delivery_mode, line_account_id)
      VALUES ('scn-a', '案内シナリオ', 'manual', 1, 'relative', 'acc-a');
    `);
    liffAuthMocks.verifyCallerLineUserId.mockResolvedValue('U-1');
  });

  afterEach(() => {
    testDb.raw.close();
    vi.restoreAllMocks();
  });

  async function postLiffBooking(eventId: string, body: Record<string, unknown>, idemKey: string) {
    const app = createApp(testDb.db);
    return app.request(`/api/liff/events/${eventId}/bookings?liffId=liff-a`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'Bearer token-1',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(body),
    });
  }

  it.each([
    [
      '無回答（answers 未指定）',
      { slot_id: 'slot-1' },
      ['answers.q_text', 'answers.q_area', 'answers.q_radio', 'answers.q_check'],
    ],
    [
      '文字・複数行・単一選択・複数選択がすべて空白だけ',
      {
        slot_id: 'slot-1',
        answers: {
          q_text: '   ',
          q_area: '\n\t  ',
          q_radio: '   ',
          q_check: ['   ', ''],
        },
      },
      ['answers.q_text', 'answers.q_area', 'answers.q_radio', 'answers.q_check'],
    ],
    [
      '単一選択が選択肢に無い値',
      {
        slot_id: 'slot-1',
        answers: {
          q_text: 'なし',
          q_area: '特になし',
          q_radio: '電話参加',
          q_check: ['入門'],
        },
      },
      ['answers.q_radio'],
    ],
    [
      '複数選択に選択肢に無い値が含まれる',
      {
        slot_id: 'slot-1',
        answers: {
          q_text: 'なし',
          q_area: '特になし',
          q_radio: '会場',
          q_check: ['入門', '上級'],
        },
      },
      ['answers.q_check'],
    ],
  ])('LIFFイベント申込で%sのとき400とfieldErrorsを返し予約を作らない', async (_label, payload, expectedFields) => {
    const res = await postLiffBooking('ev-req', payload, crypto.randomUUID());
    expect(res.status).toBe(400);
    const json = (await res.json()) as {
      success: boolean;
      error: { code: string; message: string; fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(json.success).toBe(false);
    expect(json.error.fieldErrors.map((f) => f.field)).toEqual(expectedFields);
    for (const item of json.error.fieldErrors) {
      expect(item.message.length).toBeGreaterThan(0);
    }
    const count = testDb.raw.prepare('SELECT COUNT(*) AS c FROM event_bookings').get() as { c: number };
    expect(count.c).toBe(0);
  });

  it('必須質問に正しく答え、任意質問が未回答の場合は従来どおり201で回答の形を保って保存する', async () => {
    const answers = {
      q_text: 'なし',
      q_area: 'よろしくお願いします',
      q_radio: 'オンライン',
      q_check: ['入門', '実践'],
    };
    const res = await postLiffBooking('ev-req', { slot_id: 'slot-1', answers }, 'idem-ok');
    expect(res.status).toBe(201);
    const row = testDb.raw
      .prepare('SELECT status, answer_snapshot_json FROM event_bookings WHERE event_id = ?')
      .get('ev-req') as { status: string; answer_snapshot_json: string };
    expect(row).toEqual({
      status: 'confirmed',
      answer_snapshot_json: JSON.stringify(answers),
    });
  });

  it('シナリオのイベント申込アクション保存でも必須質問が無回答・空白・選択肢外なら400とfieldErrorsを返す', async () => {
    const app = createApp(testDb.db);

    for (const config of [
      { eventId: 'ev-req', op: 'register' },
      {
        eventId: 'ev-req',
        op: 'register',
        answers: { q_text: '  ', q_area: 'ok', q_radio: '会場', q_check: ['入門'] },
      },
      {
        eventId: 'ev-req',
        op: 'register',
        answers: { q_text: 'ok', q_area: 'ok', q_radio: '選択肢外', q_check: ['入門'] },
      },
    ]) {
      const res = await app.request('/api/scenarios/scn-a/actions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hook: 'scenario_completed',
          actionType: 'event_booking',
          config,
        }),
      });
      expect(res.status).toBe(400);
      const json = (await res.json()) as {
        success: boolean;
        error: { fieldErrors: Array<{ field: string; message: string }> };
      };
      expect(json.success).toBe(false);
      expect(json.error.fieldErrors.length).toBeGreaterThan(0);
    }

    const draftRes = await app.request('/api/scenarios/scn-a/draft', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        lineAccountId: 'acc-a',
        expectedVersion: 0,
        afterActions: [
          {
            id: 'act-1',
            hook: 'scenario_completed',
            stepId: null,
            choiceKey: null,
            type: 'event_booking',
            params: { eventId: 'ev-req', op: 'register' },
            condition: null,
            onFailure: 'continue',
            sortOrder: 0,
          },
        ],
      }),
    });
    expect(draftRes.status).toBe(400);
    const draftJson = (await draftRes.json()) as {
      success: boolean;
      error: { fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(draftJson.success).toBe(false);
    expect(draftJson.error.fieldErrors.map((f) => f.field)).toContain('afterActions.0.params.eventId');

    // 取消操作と任意質問のみのイベントは保存できる
    const cancelRes = await app.request('/api/scenarios/scn-a/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hook: 'scenario_completed',
        actionType: 'event_booking',
        config: { eventId: 'ev-req', op: 'cancel' },
      }),
    });
    expect(cancelRes.status).toBe(200);

    const optRes = await app.request('/api/scenarios/scn-a/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        hook: 'scenario_completed',
        actionType: 'event_booking',
        config: { eventId: 'ev-opt', op: 'register' },
      }),
    });
    expect(optRes.status).toBe(200);
    const createdAction = (await optRes.json()) as { data: { id: string } };

    // 既存アクションを必須質問ありイベントへPUTで変更しようとしても400とfieldErrorsを返し元の設定を保つ
    const putRes = await app.request(`/api/scenarios/scn-a/actions/${createdAction.data.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { eventId: 'ev-req', op: 'register' },
      }),
    });
    expect(putRes.status).toBe(400);
    const putJson = (await putRes.json()) as {
      success: boolean;
      error: { fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(putJson.success).toBe(false);
    expect(putJson.error.fieldErrors.map((f) => f.field)).toContain('config.eventId');
  });
});
