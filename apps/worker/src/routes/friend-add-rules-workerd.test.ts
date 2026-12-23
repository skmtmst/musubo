import { createRequire } from 'node:module';
import { Hono } from 'hono';
import { archiveFormAtRevision, assignTagToGroup, setFormFolder, unarchiveFormAtRevision, updateForm } from '@line-crm/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Miniflare } from 'miniflare';
import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { localRestaurantD1 } from '../test-utils/restaurant-speed-d1.js';
import { friendAddRules } from './friend-add-rules.js';

let runtime: Miniflare;
let db: D1Database;
const accountId = 'friend-add-account';
const definition = {
  routeIds: [], scenarioId: null, messageType: 'text', messageText: '', timing: 'immediate',
  actions: [], friendCondition: '', activeFrom: null, activeUntil: null,
};

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  vi.stubEnv('MINIFLARE_WORKERD_PATH', require('workerd').default);
  const fixture = createTestD1();
  try {
    fixture.raw.prepare(
      "INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES(?, '店舗', 'channel', 'fixture-secret', 'fixture-token')",
    ).run(accountId);
    const native = await localRestaurantD1(fixture);
    runtime = native.runtime;
    db = native.db;
  } finally {
    fixture.raw.close();
  }
}, 120_000);

afterAll(async () => {
  await runtime?.dispose();
  vi.unstubAllEnvs();
});

async function request(method: string, path: string, body?: Record<string, unknown>, key: string = crypto.randomUUID(), database = db) {
  const tenant = await database.prepare('SELECT tenant_id FROM line_accounts WHERE id=?').bind(accountId).first<{ tenant_id: string }>();
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'owner', name: '管理者', role: 'owner', readOnly: false, tenantId: tenant!.tenant_id });
    await next();
  });
  app.route('/', friendAddRules);
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
    body: body ? JSON.stringify({ accountId, friendKind: 'first_time', priority: 1, definition, ...body }) : undefined,
  }, { DB: database } as Env['Bindings']);
}

async function row(id: string) {
  return db.prepare('SELECT name, folder_name, lock_version, status, archived_at FROM friend_add_rules WHERE id=?')
    .bind(id).first<{ name: string; folder_name: string | null; lock_version: number; status: string; archived_at: string | null }>();
}

async function create(folderName: string | null) {
  const response = await request('POST', '/api/friend-add-rules/drafts', { name: '初期設定', folderName });
  expect(response.status).toBe(201);
  const body = await response.json() as { data: { id: string; version: number } };
  return body.data.id;
}

describe('友だち追加のフォルダ変更を含む保存と保管（実D1）', () => {
  it('フォルダ変更の直後に返った版で続けて保存でき、古い版は競合する', async () => {
    const id = await create(null);
    const existing = '既存フォルダ';
    await db.prepare("INSERT INTO folders(id,kind,account_id,name) VALUES('existing-folder','friend_add_rule',?,?)").bind(accountId, existing).run();
    let version = (await row(id))!.lock_version;
    for (const [index, folderName] of [null, '新規フォルダ', '新規フォルダ', existing, null].entries()) {
      const name = `設定${index}`;
      const key = crypto.randomUUID();
      const prior = version;
      const body = { name, folderName, version: prior };
      const response = await request('PUT', `/api/friend-add-rules/${id}/draft`, body, key);
      expect(response.status, await response.clone().text()).toBe(200);
      const saved = await response.json() as { data: { version: number } };
      version = saved.data.version;
      expect(version).toBeGreaterThan(prior);
      expect(await row(id)).toMatchObject({ name, folder_name: folderName, lock_version: version });
      const replay = await request('PUT', `/api/friend-add-rules/${id}/draft`, body, key);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ data: { version } });
      const stale = await request('PUT', `/api/friend-add-rules/${id}/draft`, { ...body, name: '古い編集' });
      expect(stale.status).toBe(409);
      expect(await row(id)).toMatchObject({ name, folder_name: folderName, lock_version: version });
    }
  });

  it('同時保存で先に更新された場合は下書きの版も本文も上書きしない', async () => {
    const id = await create('競合用フォルダ');
    const version = (await row(id))!.lock_version;
    const before = await db.prepare('SELECT definition_snapshot, draft_save_idempotency_key FROM friend_add_rule_versions WHERE rule_id=?').bind(id).first();
    let raced = false;
    const racingDb = {
      ...db,
      batch: async (statements: D1PreparedStatement[]) => {
        if (!raced) {
          raced = true;
          await db.prepare("UPDATE friend_add_rules SET name='先に保存', lock_version=lock_version+1 WHERE id=?").bind(id).run();
        }
        return db.batch(statements);
      },
    } as D1Database;
    const response = await request('PUT', `/api/friend-add-rules/${id}/draft`, {
      name: '後から保存', folderName: null, version, definition: { ...definition, messageText: '後の本文' },
    }, crypto.randomUUID(), racingDb);
    expect(response.status).toBe(409);
    expect(raced).toBe(true);
    expect(await row(id)).toMatchObject({ name: '先に保存', folder_name: '競合用フォルダ', lock_version: version + 1 });
    expect(await db.prepare('SELECT definition_snapshot, draft_save_idempotency_key FROM friend_add_rule_versions WHERE rule_id=?').bind(id).first()).toEqual(before);
  });

  it.each([null, '新規保管フォルダ'])('保管はフォルダ %s の有無を問わず正しく成功する', async folderName => {
    const id = await create(folderName);
    const version = (await row(id))!.lock_version;
    const path = `/api/friend-add-rules/${id}?account_id=${accountId}`;
    const stale = await request('DELETE', `${path}&expected_version=${version + 1}&expected_status=draft`);
    expect(stale.status).toBe(409);
    expect(await row(id)).toMatchObject({ status: 'draft', archived_at: null });
    const archived = await request('DELETE', `${path}&expected_version=${version}&expected_status=draft`);
    expect(archived.status, await archived.clone().text()).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'archived', archived_at: expect.any(String) });
  });

  it('版を指定しない従来の保管も成功する', async () => {
    const id = await create('旧操作のフォルダ');
    const archived = await request('DELETE', `/api/friend-add-rules/${id}?account_id=${accountId}`);
    expect(archived.status, await archived.clone().text()).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'archived' });
  });
});


describe('他の定義でもトリガーによる更新を成功件数に数えない（実D1）', () => {
  it('フォームの移動・保管・復元が成功し、古い版では保管できない', async () => {
    await db.batch([
      db.prepare("INSERT INTO folders(id,kind,account_id,name) VALUES('form-folder','form',?,'フォーム')").bind(accountId),
      db.prepare("INSERT INTO forms(id,name,is_active) VALUES('form','回答',0)"),
      db.prepare("INSERT INTO form_accounts(form_id,line_account_id) VALUES('form',?)").bind(accountId),
    ]);
    expect(await setFormFolder(db, 'form', 'form-folder')).toBe(true);
    const before = await db.prepare("SELECT revision FROM forms WHERE id='form'").first<{ revision: number }>();
    expect(await archiveFormAtRevision(db, 'form', before!.revision - 1)).toBeNull();
    const archived = await archiveFormAtRevision(db, 'form', before!.revision);
    expect(archived).toMatchObject({ status: 'archived', revision: before!.revision + 1 });
    expect(await unarchiveFormAtRevision(db, 'form', archived!.revision)).toMatchObject({ status: 'active', revision: archived!.revision + 1 });
  });

  it('フォームの内容とフォルダを同時に保存し、古い版を拒否する', async () => {
    await db.batch([
      db.prepare("INSERT INTO folders(id,kind,account_id,name) VALUES('form-edit-folder','form',?,'編集')").bind(accountId),
      db.prepare("INSERT INTO forms(id,name,is_active) VALUES('form-edit','元の名前',0)"),
      db.prepare("INSERT INTO form_accounts(form_id,line_account_id) VALUES('form-edit',?)").bind(accountId),
      db.prepare("INSERT INTO staff_members(id,name,role,api_key) VALUES('form-editor','編集者','owner','fixture-form-editor')"),
    ]);
    const saved = await updateForm(db, 'form-edit', { name: '保存した名前', folderId: 'form-edit-folder' }, 1, 'form-editor');
    expect(saved).toMatchObject({ kind: 'updated', form: { name: '保存した名前', folder_id: 'form-edit-folder', content_revision: 2 } });
    expect(await updateForm(db, 'form-edit', { name: '古い編集' }, 1, 'form-editor')).toMatchObject({ kind: 'conflict' });
    expect(await db.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action='form.draft_saved' AND target_id='form-edit'").first()).toEqual({ count: 1 });
    expect(await updateForm(db, 'form-edit', { name: '次の編集', folderId: null }, 2)).toMatchObject({ kind: 'updated', form: { name: '次の編集', folder_id: null, content_revision: 3 } });
  });

  it('タグの移動・解除が成功し、存在しないフォルダへは移動できない', async () => {
    await db.batch([
      db.prepare("INSERT INTO folders(id,kind,account_id,name) VALUES('tag-folder','tag',?,'タグ')").bind(accountId),
      db.prepare("INSERT INTO tags(id,name,line_account_id) VALUES('tag','来店',?)").bind(accountId),
    ]);
    expect(await assignTagToGroup(db, 'tag', 'tag-folder')).toMatchObject({ folder_id: 'tag-folder' });
    expect(await assignTagToGroup(db, 'tag', 'missing')).toBeNull();
    expect(await assignTagToGroup(db, 'tag', null)).toMatchObject({ folder_id: null });
  });
});
