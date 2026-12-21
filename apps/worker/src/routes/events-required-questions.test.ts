import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { apiContractMiddleware } from '../middleware/api-contract.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import eventsRoutes from './events.js';
import { scenarios as scenariosRoutes } from './scenarios.js';
import { templates as templatesRoutes } from './templates.js';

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
  { id: 'q_opt_check', label: '任意複数', type: 'checkbox', required: false, options: ['X', 'Y'] },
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
  app.route('/', templatesRoutes);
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

  it.each([false,true])('申込直前に券必須へ変わったら予約・通知・待ち登録を止める: 満席=%s', async full => {
    const original = testDb.db.batch.bind(testDb.db);
    let switched=false;
    vi.spyOn(testDb.db,'batch').mockImplementation(async statements => {
      if (!switched) {
        switched=true;
        if(full)testDb.raw.exec("UPDATE events SET waitlist_enabled=1; UPDATE event_slots SET classroom_capacity=0");
        testDb.raw.exec(`INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,allow_without_pass,status,created_by,created_at,idempotency_key,request_json)
          VALUES('race-pass','acc-a','ticket','券',0,1,30,'[]',0,'on_sale','operator','2026-01-01','race-pass','{}');`);
      }
      return original(statements);
    });
    const res=await postLiffBooking('ev-opt',{slot_id:'slot-opt'},'race-pass');
    expect(switched).toBe(true);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({error:{code:'pass_required'}});
    expect(testDb.raw.prepare('SELECT * FROM event_bookings').all()).toHaveLength(0);
    expect(testDb.raw.prepare('SELECT * FROM event_booking_reminders').all()).toHaveLength(0);
    expect(testDb.raw.prepare('SELECT * FROM event_waitlist').all()).toHaveLength(0);
  });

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

  it('必須質問に正しく答え、任意質問が未回答または既存の文字列配列・文字列の場合は従来どおり201で回答の形を保って保存する', async () => {
    const answers = {
      q_text: 'なし',
      q_area: 'よろしくお願いします',
      q_radio: 'オンライン',
      q_check: ['入門', '実践'],
      q_opt_check: [' '],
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

  it('LIFF申込のINSERT直前に必須質問が追加・変更された場合も予約を作らず400とfieldErrorsを返す', async () => {
    const prepare = testDb.db.prepare.bind(testDb.db);
    let mutated = false;
    vi.spyOn(testDb.db, 'prepare').mockImplementation((sql) => {
      if (!mutated && sql.includes('INSERT INTO event_bookings')) {
        mutated = true;
        testDb.raw
          .prepare(`UPDATE events SET questions_json = ? WHERE id = 'ev-opt'`)
          .run(JSON.stringify(REQUIRED_QUESTIONS));
      }
      return prepare(sql);
    });

    const res = await postLiffBooking('ev-opt', { slot_id: 'slot-opt' }, crypto.randomUUID());
    expect(res.status).toBe(400);
    const json = (await res.json()) as {
      success: boolean;
      error: { code: string; fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(json.success).toBe(false);
    expect(json.error.fieldErrors.map((f) => f.field)).toEqual([
      'answers.q_text',
      'answers.q_area',
      'answers.q_radio',
      'answers.q_check',
    ]);
    expect((testDb.raw.prepare('SELECT COUNT(*) AS c FROM event_bookings').get() as { c: number }).c).toBe(0);
  });

  it('満席のキャンセル待ちINSERT直前に必須質問が追加された場合も待ち登録せず400とfieldErrorsを返す', async () => {
    testDb.raw.exec(`
      UPDATE events SET waitlist_enabled = 1 WHERE id = 'ev-opt';
      UPDATE event_slots SET capacity = 1 WHERE id = 'slot-opt';
    `);
    insertFriend(testDb.raw, 'f-2', {
      line_account_id: 'acc-a',
      line_user_id: 'U-2',
      is_following: 1,
    });
    testDb.raw.exec(`
      INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, status, requested_at, identity_key, party_size)
      VALUES ('b-full', 'acc-a', 'ev-opt', 'slot-opt', 'f-2', 'confirmed', '2026-01-01T00:00:00Z', 'solo:f-2', 1);
    `);

    const prepare = testDb.db.prepare.bind(testDb.db);
    let mutated = false;
    vi.spyOn(testDb.db, 'prepare').mockImplementation((sql) => {
      if (!mutated && sql.includes('INSERT OR IGNORE INTO event_waitlist')) {
        mutated = true;
        testDb.raw
          .prepare(`UPDATE events SET questions_json = ? WHERE id = 'ev-opt'`)
          .run(JSON.stringify(REQUIRED_QUESTIONS));
      }
      return prepare(sql);
    });

    const res = await postLiffBooking('ev-opt', { slot_id: 'slot-opt' }, crypto.randomUUID());
    expect(res.status).toBe(400);
    const json = (await res.json()) as {
      success: boolean;
      error: { code: string; fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(json.success).toBe(false);
    expect(json.error.fieldErrors.map((f) => f.field)).toContain('answers.q_text');
    expect((testDb.raw.prepare('SELECT COUNT(*) AS c FROM event_waitlist').get() as { c: number }).c).toBe(0);
  });

  it('LIFF申込のINSERT直前に任意質問だけが追加された場合は409に誤判定せず201で成立する', async () => {
    const prepare = testDb.db.prepare.bind(testDb.db);
    let mutated = false;
    vi.spyOn(testDb.db, 'prepare').mockImplementation((sql) => {
      if (!mutated && sql.includes('INSERT INTO event_bookings')) {
        mutated = true;
        testDb.raw
          .prepare(`UPDATE events SET questions_json = ? WHERE id = 'ev-opt'`)
          .run(
            JSON.stringify([
              { id: 'q_opt', label: '任意メモ', type: 'text', required: false, options: null },
              { id: 'q_opt2', label: '追加の任意欄', type: 'text', required: false, options: null },
            ]),
          );
      }
      return prepare(sql);
    });

    const res = await postLiffBooking('ev-opt', { slot_id: 'slot-opt' }, crypto.randomUUID());
    expect(res.status).toBe(201);
    expect((testDb.raw.prepare('SELECT COUNT(*) AS c FROM event_bookings').get() as { c: number }).c).toBe(1);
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

    // ステップの質問選択肢アクション保存（POST/PUT）でも必須質問不備なら400と欄別fieldErrorsを返す
    const stepCreateBadRes = await app.request('/api/scenarios/scn-a/steps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stepOrder: 1,
        delayMinutes: 0,
        messageType: 'text',
        messageContent: '参加確認',
        question: {
          text: '参加しますか？',
          tapMode: 'single',
          choices: [
            {
              label: '申し込む',
              behavior: 'action',
              actions: [
                {
                  actionType: 'event_booking',
                  config: {
                    eventId: 'ev-req',
                    op: 'register',
                    answers: { q_text: 'ok', q_area: 'ok', q_radio: '選択肢外', q_check: ['入門'] },
                  },
                  onFailure: 'continue',
                },
              ],
            },
          ],
        },
      }),
    });
    expect(stepCreateBadRes.status).toBe(400);
    const stepCreateBadJson = (await stepCreateBadRes.json()) as {
      success: boolean;
      error: { fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(stepCreateBadJson.success).toBe(false);
    expect(stepCreateBadJson.error.fieldErrors.map((f) => f.field)).toContain(
      'question.choices.0.actions.0.config.answers.q_radio',
    );

    const stepCreateOkRes = await app.request('/api/scenarios/scn-a/steps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stepOrder: 1,
        delayMinutes: 0,
        messageType: 'text',
        messageContent: '参加確認',
      }),
    });
    expect(stepCreateOkRes.status).toBe(201);
    const createdStep = (await stepCreateOkRes.json()) as { data: { id: string } };

    const stepUpdateBadRes = await app.request(`/api/scenarios/scn-a/steps/${createdStep.data.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: {
          text: '参加しますか？',
          tapMode: 'single',
          choices: [
            {
              label: '申し込む',
              behavior: 'action',
              actions: [
                {
                  actionType: 'event_booking',
                  config: { eventId: 'ev-req', op: 'register' },
                  onFailure: 'continue',
                },
              ],
            },
          ],
        },
      }),
    });
    expect(stepUpdateBadRes.status).toBe(400);
    const stepUpdateBadJson = (await stepUpdateBadRes.json()) as {
      success: boolean;
      error: { fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(stepUpdateBadJson.error.fieldErrors.map((f) => f.field)).toContain(
      'question.choices.0.actions.0.config.eventId',
    );

    const templateCreateBadRes = await app.request('/api/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: 'acc-a',
        name: 'イベント申込質問テンプレ',
        messageType: 'text',
        messageContent: '参加しますか？',
        question: {
          text: '参加しますか？',
          tapMode: 'single',
          choices: [
            {
              label: '申し込む',
              behavior: 'action',
              actions: [
                {
                  actionType: 'event_booking',
                  config: { eventId: 'ev-req', op: 'register' },
                  onFailure: 'continue',
                },
              ],
            },
          ],
        },
      }),
    });
    expect(templateCreateBadRes.status).toBe(400);
    const templateCreateBadJson = (await templateCreateBadRes.json()) as {
      success: boolean;
      error: { fieldErrors: Array<{ field: string; message: string }> };
    };
    expect(templateCreateBadJson.error.fieldErrors.map((f) => f.field)).toContain(
      'question.choices.0.actions.0.config.eventId',
    );
  });
});
