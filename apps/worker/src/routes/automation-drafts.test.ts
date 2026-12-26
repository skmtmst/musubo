import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../worker-env';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite';
import { automations } from './automations';

function app(db: D1Database, staff: AuthenticatedStaff) {
  const hono = new Hono<Env>();
  hono.use('*', async (c, next) => {
    c.env = { DB: db } as Env['Bindings'];
    c.set('staff', staff);
    await next();
  });
  hono.route('/', automations);
  return hono;
}

/** 札（`<版の行のid>.<中身の指紋>`）から、DBの行のidだけを取り出す。 */
function versionRowId(revision: string): string {
  return revision.slice(0, revision.lastIndexOf('.'));
}

describe('オートメーション下書きAPI', () => {
  let testDb: SqliteD1;
  const admin: AuthenticatedStaff = {
    id: 'admin-1',
    name: '管理者',
    role: 'admin',
    readOnly: false,
    tenantId: 'tenant-1',
    permissionKeys: [],
  };

  beforeEach(() => {
    testDb = createTestD1();
    testDb.raw.prepare("INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1')").run();
    testDb.raw.prepare("INSERT INTO tenants (id, name) VALUES ('tenant-2', '統括2')").run();
    testDb.raw.prepare(
      `INSERT INTO line_accounts
         (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
       VALUES ('account-1', 'channel-1', '店舗1', '', '', 1, 'tenant-1')`,
    ).run();
    testDb.raw.prepare(
      `INSERT INTO line_accounts
         (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
       VALUES ('account-2', 'channel-2', '店舗2', '', '', 1, 'tenant-2')`,
    ).run();
  });

  it('担当者の/automations権限をWorkerで再確認する', async () => {
    const staff: AuthenticatedStaff = {
      ...admin,
      id: 'staff-1',
      name: '担当者',
      role: 'staff',
    };
    const denied = await app(testDb.db, staff)
      .request('/api/automation-templates?account_id=account-1');
    expect(denied.status).toBe(403);

    const allowed = await app(testDb.db, { ...staff, permissionKeys: ['/automations'] })
      .request('/api/automation-templates?account_id=account-1');
    expect(allowed.status).toBe(200);
  });

  /*
   * 下書き作成は /automations の権限キーで判定し、権限を持つ staff も正規の入口から作成できることを確かめる。
   */
  it('権限キーを持つ担当者は下書きを作成でき、持たない担当者は作れない', async () => {
    const staff: AuthenticatedStaff = {
      ...admin,
      id: 'staff-1',
      name: '担当者',
      role: 'staff',
      permissionKeys: ['/automations'],
    };
    const denied = await app(testDb.db, { ...staff, permissionKeys: [] })
      .request('/api/automation-templates/welcome-scenario/drafts?account_id=account-1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-staff-denied' }),
      });
    expect(denied.status).toBe(403);

    const allowed = await app(testDb.db, staff)
      .request('/api/automation-templates/welcome-scenario/drafts?account_id=account-1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-staff-allowed' }),
      });
    expect(allowed.status).toBe(201);
    await expect(allowed.json()).resolves.toMatchObject({ success: true });
  });

  it('1人テストは閲覧権限と実行権限を別々に再確認する', async () => {
    const staff: AuthenticatedStaff = {
      ...admin,
      id: 'staff-1',
      name: '担当者',
      role: 'staff',
      permissionKeys: ['/automations'],
    };
    const denied = await app(testDb.db, staff).request(
      '/api/automations/missing/test?account_id=account-1',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    expect(denied.status).toBe(403);

    const allowed = await app(testDb.db, {
      ...staff,
      permissionKeys: ['/automations', 'automation.definition.test'],
    }).request(
      '/api/automations/missing/test?account_id=account-1',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    expect(allowed.status).toBe(422);
  });

  it('管理者は選択中アカウントに非公開の下書きを作成して取得できる', async () => {
    const adminApp = app(testDb.db, admin);
    const created = await adminApp.request(
      '/api/automation-templates/welcome-scenario/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-admin-create' }),
      },
    );
    expect(created.status).toBe(201);
    const createdBody = await created.json() as {
      data: { id: string; draftVersionId: string };
    };

    const fetched = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
    );
    expect(fetched.status).toBe(200);
    await expect(fetched.json()).resolves.toMatchObject({
      success: true,
      data: {
        id: createdBody.data.id,
        draftVersionId: createdBody.data.draftVersionId,
        eventType: 'friend_add',
      },
    });
    expect(testDb.raw.prepare(
      'SELECT line_account_id, status, current_published_version_id, created_by FROM automation_definitions',
    ).get()).toEqual({
      line_account_id: 'account-1',
      status: 'draft',
      current_published_version_id: null,
      created_by: 'admin-1',
    });
  });

  it('接続済みのイベント・日時きっかけだけを下書きへ保存する', async () => {
    testDb.raw.prepare(
      `INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '会員', 'account-1')`,
    ).run();
    testDb.raw.prepare(
      `INSERT INTO friends
         (id, line_user_id, display_name, line_account_id, metadata, created_at, updated_at)
       VALUES ('friend-1', 'U-friend-1', '田中さん', 'account-1', '{}', datetime('now'), datetime('now'))`,
    ).run();
    const adminApp = app(testDb.db, admin);
    const created = await adminApp.request(
      '/api/automation-templates/welcome-scenario/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-events-1' }),
      },
    );
    const createdBody = await created.json() as { data: { id: string; draftVersionId: string } };
    const cases: Array<[string, Record<string, unknown>]> = [
      ['form_submitted', {}],
      ['link_clicked', {}],
      ['calendar_booked', {}],
      ['datetime', { at: '2099-01-01T09:00:00+09:00', friendIds: ['friend-1'] }],
      ['daily', { time: '09:00', friendIds: ['friend-1'] }],
      ['weekly', { time: '09:00', weekdays: [1, 3], friendIds: ['friend-1'] }],
    ];
    // 札には中身の指紋が入っているので、保存するたびに新しくなる。
    // 前の札を使い回すと「別の人が更新した」として弾かれるのが正しい。
    let revision = createdBody.data.draftVersionId;
    for (const [eventType, triggerConfig] of cases) {
      const response = await adminApp.request(
        `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedDraftVersionId: revision,
            name: '接続済みきっかけ',
            eventType,
            triggerConfig,
            conditions: { operator: 'AND', rules: [{ type: 'is_following', value: true }] },
            actions: [{ id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
          }),
        },
      );
      expect(response.status, eventType).toBe(200);
      const savedBody = await response.json() as { data: { draftVersionId: string } };
      expect(savedBody.data.draftVersionId, eventType).not.toBe(revision);
      revision = savedBody.data.draftVersionId;
      expect(testDb.raw.prepare(
        `SELECT trigger_type FROM automation_versions WHERE id = ?`,
      ).get(versionRowId(revision))).toEqual({ trigger_type: eventType });
    }
    const unsupported = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: revision,
          name: '未接続', eventType: 'unfollow', triggerConfig: {},
          actions: [{ id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
        }),
      },
    );
    expect(unsupported.status).toBe(422);
    await expect(unsupported.json()).resolves.toMatchObject({ code: 'trigger_unsupported' });
  });

  it('複数の処理を保存し、確認した下書きだけを動作中として公開する', async () => {
    testDb.raw.prepare(
      `INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '会員', 'account-1')`,
    ).run();
    const adminApp = app(testDb.db, admin);
    const created = await adminApp.request(
      '/api/automation-templates/received-message-tag/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-multi-actions' }),
      },
    );
    const createdBody = await created.json() as { data: { id: string; draftVersionId: string } };
    const updated = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: createdBody.data.draftVersionId,
          name: '注文後の案内', eventType: 'ec.order.confirmed', triggerConfig: {}, conditions: {},
          actions: [
            { id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' },
            { id: 'message', type: 'send_message', params: { content: 'ありがとうございます' }, onFailure: 'stop' },
          ],
        }),
      },
    );
    expect(updated.status).toBe(200);
    const updatedBody = await updated.json() as { data: { draftVersionId: string } };

    // 見ていない中身をそのまま公開させない。保存前の札では公開できない。
    const stale = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}/publish?account_id=account-1`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedDraftVersionId: createdBody.data.draftVersionId, activate: true }),
      },
    );
    expect(stale.status).toBe(409);
    expect(testDb.raw.prepare(
      `SELECT status FROM automation_definitions WHERE id = ?`,
    ).get(createdBody.data.id)).toEqual({ status: 'draft' });

    const published = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}/publish?account_id=account-1`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedDraftVersionId: updatedBody.data.draftVersionId, activate: true }),
      },
    );
    expect(published.status).toBe(200);
    await expect(published.json()).resolves.toMatchObject({
      success: true,
      data: { id: createdBody.data.id, versionId: versionRowId(updatedBody.data.draftVersionId), status: 'active' },
    });
    expect(testDb.raw.prepare(
      `SELECT status, current_draft_version_id, current_published_version_id
         FROM automation_definitions WHERE id = ?`,
    ).get(createdBody.data.id)).toEqual({
      status: 'active', current_draft_version_id: null,
      current_published_version_id: versionRowId(updatedBody.data.draftVersionId),
    });
  });

  /*
   * 保存後の人数確認で失敗しないよう、保存口で buildSegmentWhere と同じ計算可能性まで検査する。
   */
  it('計算できない形の条件は保存で断り、下書きの版も進めない', async () => {
    testDb.raw.prepare(
      `INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '会員', 'account-1')`,
    ).run();
    const adminApp = app(testDb.db, admin);
    const created = await adminApp.request(
      '/api/automation-templates/received-message-tag/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-broken-cond' }),
      },
    );
    const createdBody = await created.json() as { data: { id: string; draftVersionId: string } };

    // 古い画面が書いていた形。計算側は { text, targets } を期待する。
    const broken = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: createdBody.data.draftVersionId,
          name: '壊れた条件の下書き', eventType: 'message_received', triggerConfig: {},
          conditions: { operator: 'AND', rules: [{ type: 'name', value: '田中' }] },
          actions: [{ id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
        }),
      },
    );
    expect(broken.status).toBe(422);
    await expect(broken.json()).resolves.toMatchObject({ code: 'condition_invalid' });
    // 版は作られていない（副作用の前に止まっている）。
    expect(testDb.raw.prepare(
      `SELECT COUNT(*) AS count FROM automation_versions WHERE automation_id = ?`,
    ).get(createdBody.data.id)).toEqual({ count: 1 });

    // 正本の形なら保存できて、人数確認にもそのまま乗る。
    const saved = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: createdBody.data.draftVersionId,
          name: '名前で絞る', eventType: 'message_received', triggerConfig: {},
          conditions: {
            operator: 'AND',
            rules: [{ type: 'name', value: { text: '田中', targets: ['display'] } }],
          },
          actions: [{ id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
        }),
      },
    );
    expect(saved.status).toBe(200);
    const savedBody = await saved.json() as { data: { draftVersionId: string } };
    const preview = await adminApp.request(
      `/api/automations/${createdBody.data.id}/audience-preview?account_id=account-1`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId: savedBody.data.draftVersionId }),
      },
    );
    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({ success: true });
  });

  it('壊れた条件が残っている下書きは公開も断る', async () => {
    testDb.raw.prepare(
      `INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '会員', 'account-1')`,
    ).run();
    const adminApp = app(testDb.db, admin);
    const created = await adminApp.request(
      '/api/automation-templates/received-message-tag/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-broken-publish' }),
      },
    );
    const createdBody = await created.json() as { data: { id: string; draftVersionId: string } };
    const updated = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: createdBody.data.draftVersionId,
          name: '公開する下書き', eventType: 'message_received', triggerConfig: {},
          conditions: {},
          actions: [{ id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
        }),
      },
    );
    const updatedBody = await updated.json() as { data: { draftVersionId: string } };

    // 古い保存口を通った下書きを再現するため、保存済みの条件を直接壊す。
    testDb.raw.prepare(
      `UPDATE automation_versions SET condition_config = ? WHERE id = ?`,
    ).run(
      JSON.stringify({ operator: 'AND', rules: [{ type: 'name', value: '田中' }] }),
      versionRowId(updatedBody.data.draftVersionId),
    );

    // 札は中身の指紋を含むので、壊したあとの版の札を取り直す。
    const fetched = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
    );
    const fetchedBody = await fetched.json() as { data: { draftVersionId: string } };
    const published = await adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}/publish?account_id=account-1`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedDraftVersionId: fetchedBody.data.draftVersionId, activate: true }),
      },
    );
    expect(published.status).toBe(422);
    await expect(published.json()).resolves.toMatchObject({ code: 'condition_invalid' });
    expect(testDb.raw.prepare(
      `SELECT status FROM automation_definitions WHERE id = ?`,
    ).get(createdBody.data.id)).toEqual({ status: 'draft' });
  });

  it('別統括のアカウントは存在も明かさない', async () => {
    const response = await app(testDb.db, admin)
      .request('/api/automation-templates/welcome-scenario/drafts?account_id=account-2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-other-tenant' }),
      });
    expect(response.status).toBe(404);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS count FROM automation_definitions').get())
      .toEqual({ count: 0 });
  });

  /*
   * 新規作成の冪等鍵。
   * 同じ操作の再試行だけが同じ下書きへ戻る。別の新規作成（＝別の鍵）は
   * 別の下書きを作り、前の下書きへ戻って上書きしない。
   * 鍵が無い呼び出しは「別の操作」と見分けられないので 422 で断る。
   */
  it('操作の鍵が無い・形が違う呼び出しは422で断り、下書きは作らない', async () => {
    const adminApp = app(testDb.db, admin);
    const missing = await adminApp.request(
      '/api/automation-templates/welcome-scenario/drafts?account_id=account-1',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    expect(missing.status).toBe(422);
    await expect(missing.json()).resolves.toMatchObject({ code: 'operation_key_invalid' });

    const bad = await adminApp.request(
      '/api/automation-templates/welcome-scenario/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'x' }),
      },
    );
    expect(bad.status).toBe(422);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS count FROM automation_definitions').get())
      .toEqual({ count: 0 });
  });

  it('同じ鍵の再試行は同じ下書きを返し、別の鍵は別の下書きを作る', async () => {
    const adminApp = app(testDb.db, admin);
    const post = (operationKey: string) => adminApp.request(
      '/api/automation-templates/welcome-scenario/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey }),
      },
    );

    const first = await post('op-retry-same');
    expect(first.status).toBe(201);
    const firstBody = await first.json() as { data: { id: string; draftVersionId: string } };

    // ダブルクリック・通信やり直し（同じ操作）は1件に収まる。
    const retry = await post('op-retry-same');
    expect(retry.status).toBe(201);
    const retryBody = await retry.json() as { data: { id: string; draftVersionId: string } };
    expect(retryBody.data).toEqual(firstBody.data);

    // 一覧からの「もう一度新規」（別の操作）は別の下書きを作る。
    const second = await post('op-another-new');
    expect(second.status).toBe(201);
    const secondBody = await second.json() as { data: { id: string } };
    expect(secondBody.data.id).not.toBe(firstBody.data.id);

    expect(testDb.raw.prepare(
      "SELECT COUNT(*) AS count FROM automation_definitions WHERE status = 'draft'",
    ).get()).toEqual({ count: 2 });
  });

  /*
   * 意図しない曜日に動かないよう、毎週の曜日は0〜6の整数の重複なし配列だけを受け付け、空・文字列・小数・範囲外・重複を断る。
   */
  it('毎週の曜日は空・文字・範囲外・重複を断り正しい配列だけを通す', async () => {
    testDb.raw.prepare(
      `INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '会員', 'account-1')`,
    ).run();
    testDb.raw.prepare(
      `INSERT INTO friends
         (id, line_user_id, display_name, line_account_id, metadata, created_at, updated_at)
       VALUES ('friend-1', 'U-friend-1', '田中さん', 'account-1', '{}', datetime('now'), datetime('now'))`,
    ).run();
    const adminApp = app(testDb.db, admin);
    const created = await adminApp.request(
      '/api/automation-templates/received-message-tag/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-weekday-strict' }),
      },
    );
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { data: { id: string; draftVersionId: string } };
    const revision = createdBody.data.draftVersionId;
    const put = (weekdays: unknown) => adminApp.request(
      `/api/automation-drafts/${createdBody.data.id}?account_id=account-1`,
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: revision,
          name: '毎週の曜日', eventType: 'weekly',
          triggerConfig: { time: '09:00', weekdays, friendIds: ['friend-1'] },
          conditions: {},
          actions: [{ id: 'tag', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
        }),
      },
    );
    // 空の要素由来の0が混ざる前の形・あり得ない値はすべて断る。
    const bad: Array<[string, unknown]> = [
      ['空のままの文字列', ''],
      ['余分なカンマ付きの文字列', '1,3,'],
      ['空配列', []],
      ['空文字の要素', ['1', '']],
      ['文字列の要素', ['1', '3']],
      ['小数の要素', [1, 3.5]],
      ['範囲外（7）', [1, 7]],
      ['範囲外（-1）', [-1, 3]],
      ['範囲外の日曜の裏番号', [1, 3, 0, 8]],
      ['重複', [1, 1, 3]],
    ];
    for (const [label, weekdays] of bad) {
      const response = await put(weekdays);
      expect(response.status, label).toBe(422);
      await expect(response.json(), label).resolves.toMatchObject({ code: 'trigger_config_invalid' });
    }
    // 正しい配列は通り、小さい順に整えて保存する。
    const saved = await put([3, 1]);
    expect(saved.status).toBe(200);
    const savedBody = await saved.json() as { data: { draftVersionId: string } };
    const stored = testDb.raw.prepare(
      `SELECT trigger_config AS config FROM automation_versions WHERE id = ?`,
    ).get(versionRowId(savedBody.data.draftVersionId)) as { config: string };
    expect(JSON.parse(stored.config)).toEqual({ time: '09:00', weekdays: [1, 3], friendIds: ['friend-1'] });
  });

  it('保存済みの未編集手順と文章以外のメッセージは未変更のまま保持し、新規追加や改変は断る', async () => {
    testDb.raw.prepare(
      `INSERT INTO tags (id, name, line_account_id) VALUES ('tag-1', '会員', 'account-1'), ('tag-2', '別タグ', 'account-1')`,
    ).run();
    const initialActions = [
      { id: 'step-1', type: 'add_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' },
      { id: 'step-2', type: 'remove_tag', params: { tagId: 'tag-1' }, onFailure: 'continue' },
      { id: 'step-3', type: 'future_step', params: { futureKey: 'keep-value' }, onFailure: 'continue' },
      {
        id: 'step-4',
        type: 'send_message',
        params: {
          messageType: 'image',
          content: JSON.stringify({
            originalContentUrl: 'https://example.com/guide.jpg',
            previewImageUrl: 'https://example.com/guide-preview.jpg',
          }),
          altText: '写真のご案内',
        },
        onFailure: 'stop',
      },
      {
        id: 'step-5',
        type: 'send_message',
        params: {
          messageType: 'text',
          content: 'ご来店ありがとうございます',
          altText: 'お礼の通知文',
        },
        onFailure: 'continue',
      },
    ];
    testDb.raw.prepare(
      `INSERT INTO automation_definitions
         (id, line_account_id, name, status, current_published_version_id, created_at, updated_at)
       VALUES ('def-saved-steps', 'account-1', '保存済み手順ルール', 'active', 'ver-pub-1', datetime('now'), datetime('now'))`,
    ).run();
    testDb.raw.prepare(
      `INSERT INTO automation_versions
         (id, automation_id, version_number, status, trigger_type, trigger_config, condition_config, action_config, created_at)
       VALUES ('ver-pub-1', 'def-saved-steps', 1, 'published', 'friend_add', '{}', '{}', ?, datetime('now'))`,
    ).run(JSON.stringify(initialActions));

    const adminApp = app(testDb.db, admin);
    const opened = await adminApp.request(
      '/api/automations/def-saved-steps/draft?account_id=account-1',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    expect(opened.status).toBe(201);

    const fetched = await adminApp.request('/api/automation-drafts/def-saved-steps?account_id=account-1');
    expect(fetched.status).toBe(200);
    const fetchedBody = await fetched.json() as {
      data: { draftVersionId: string; actions: typeof initialActions };
    };
    expect(fetchedBody.data.actions).toEqual(initialActions);

    // 1. 新規下書きへ対象外の手順を新しく送った場合は 422 で断る
    const fresh = await adminApp.request(
      '/api/automation-templates/received-message-tag/drafts?account_id=account-1',
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationKey: 'op-reject-new-unsupported' }),
      },
    );
    const freshBody = await fresh.json() as { data: { id: string; draftVersionId: string } };
    const freshRejected = await adminApp.request(
      `/api/automation-drafts/${freshBody.data.id}?account_id=account-1`,
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: freshBody.data.draftVersionId,
          name: '新規対象外',
          eventType: 'friend_add',
          triggerConfig: {},
          conditions: {},
          actions: [{ id: 'step-2', type: 'remove_tag', params: { tagId: 'tag-1' }, onFailure: 'stop' }],
        }),
      },
    );
    expect(freshRejected.status).toBe(422);
    await expect(freshRejected.json()).resolves.toMatchObject({ code: 'action_unsupported' });

    // 2. 保存済みの対象外手順でも params や onFailure を書き換えた場合は 422 で断る
    const tampered = await adminApp.request(
      '/api/automation-drafts/def-saved-steps?account_id=account-1',
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: fetchedBody.data.draftVersionId,
          name: '改変の拒否確認',
          eventType: 'friend_add',
          triggerConfig: {},
          conditions: {},
          actions: initialActions.map((step) =>
            step.id === 'step-2' ? { ...step, params: { tagId: 'tag-2' } } : step,
          ),
        }),
      },
    );
    expect(tampered.status).toBe(422);
    await expect(tampered.json()).resolves.toMatchObject({ code: 'action_unsupported' });

    // 3. 保存済みの対象外手順を変えずにルール名や通常手順を更新した場合は保存でき、全項目が保たれる
    const updatedActions = initialActions.map((step) =>
      step.id === 'step-5'
        ? { ...step, params: { ...step.params, content: 'いつもご来店ありがとうございます' } }
        : step,
    );
    const saved = await adminApp.request(
      '/api/automation-drafts/def-saved-steps?account_id=account-1',
      {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedDraftVersionId: fetchedBody.data.draftVersionId,
          name: '保存済み手順ルール（更新）',
          eventType: 'friend_add',
          triggerConfig: {},
          conditions: {},
          actions: updatedActions,
        }),
      },
    );
    expect(saved.status).toBe(200);
    const savedBody = await saved.json() as { data: { draftVersionId: string } };
    const stored = testDb.raw.prepare(
      `SELECT action_config AS config FROM automation_versions WHERE id = ?`,
    ).get(versionRowId(savedBody.data.draftVersionId)) as { config: string };
    expect(JSON.parse(stored.config)).toEqual(updatedActions);
  });
});
