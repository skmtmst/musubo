/* 実route＋実SQLite。予約したときに値を固定した配信の数え方を守る。 */
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { test, expect } from 'vitest';

const { createTestD1 } = await import('../test-utils/d1-sqlite.js');
const { contents } = await import('./contents.js');
const { authMiddleware } = await import('../middleware/auth.js');

const PINNED = JSON.stringify({
  executionAt: '2026-12-01T03:00:00.000Z', fixedAt: 'reservation',
  accounts: { 'acc-a': { values: { shop_hours: '10-19' }, entries: [{ id: 'cv-1', varKey: 'shop_hours', version: 1, value: '10-19', source: 'primary' }] } },
});
const STARTED = JSON.stringify({
  executionAt: '2026-11-30T03:00:00.000Z',
  accounts: { 'acc-a': { values: { shop_hours: '10-19' }, entries: [{ id: 'cv-1', varKey: 'shop_hours', version: 1, value: '10-19', source: 'primary' }] } },
});

function setup() {
  const t = createTestD1({ loginPolicy: 'off' });
  const raw = t.raw;
  raw.prepare('INSERT OR IGNORE INTO tenants (id, name) VALUES (?, ?)').run(DEFAULT_TENANT_ID, 'T');
  raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('acc-a','ch-a','A','t','s',1,?)`).run(DEFAULT_TENANT_ID);
  raw.prepare(`INSERT INTO staff_members (id, name, role, access_level, api_key, permission_keys, account_scope, tenant_id)
    VALUES ('owner-1','o','owner','full','key-owner','["/contents/vars"]','all',?)`).run(DEFAULT_TENANT_ID);
  raw.prepare(`INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
    VALUES ('cv-1','acc-a','営業時間','shop_hours','text','10-19',1)`).run();
  const broadcast = raw.prepare(`INSERT INTO broadcasts
      (id, title, message_type, message_content, target_type, status, scheduled_at, line_account_id, common_var_snapshot, common_var_snapshot_at)
    VALUES (?, ?, 'text', '営業時間は{{var.shop_hours}}です', 'all', ?, '2026-12-01T03:00:00.000Z', 'acc-a', ?, ?)`);
  broadcast.run('bc-pinned', '予約して固定した配信', 'scheduled', PINNED, '2026-12-01T03:00:00.000Z');
  broadcast.run('bc-legacy', '固定の無い予約', 'scheduled', null, null);
  broadcast.run('bc-started', '送り始めた配信', 'sending', STARTED, '2026-11-30T03:00:00.000Z');

  const app = new Hono<any>();
  app.use('*', authMiddleware);
  app.route('/', contents);
  const env = { DB: t.db } as any;
  const req = (path: string, init?: RequestInit) =>
    app.request(path, { ...init, headers: { Authorization: 'Bearer key-owner', ...(init?.headers ?? {}) } }, env);
  return { t, req };
}

type Item = { name: string; status: string; blocksDeletion: boolean; fixedAtReservation: boolean; changesOnSave?: boolean; currentPreview: string; nextPreview?: string | null };

test('値を変える確認では、予約して固定した配信を予約中に数えたまま、変わらない側として別に返す', async () => {
  const { t, req } = setup();
  const res = await req('/api/common-vars/cv-1/impact-preview?accountId=acc-a', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'acc-a', nextValue: '11-20' }),
  });
  expect(res.status).toBe(200);
  const { data } = await res.json() as { data: { blockingTotal: number; sendingFixedTotal: number; reservationFixedTotal: number; items: Item[] } };
  expect(data).toMatchObject({ blockingTotal: 2, sendingFixedTotal: 1, reservationFixedTotal: 1 });
  const byName = Object.fromEntries(data.items.map((item) => [item.name, item]));
  expect(byName['予約して固定した配信']).toMatchObject({
    status: '配信予約中', blocksDeletion: true, fixedAtReservation: true, changesOnSave: false,
    nextPreview: byName['予約して固定した配信'].currentPreview,
  });
  expect(byName['固定の無い予約']).toMatchObject({ status: '配信予約中', fixedAtReservation: false, changesOnSave: true });
  expect(byName['送り始めた配信']).toMatchObject({ fixedAtReservation: false, changesOnSave: false });
  t.raw.close();
});

test('消す確認では、予約して固定した配信も送られなくなるので止める側に残す', async () => {
  const { t, req } = setup();
  const res = await req('/api/common-vars/cv-1/delete-impact?accountId=acc-a');
  expect(res.status).toBe(200);
  const { data } = await res.json() as { data: { canDelete: boolean; blockingTotal: number; reservationFixedTotal: number; items: Item[] } };
  expect(data).toMatchObject({ canDelete: false, blockingTotal: 2, reservationFixedTotal: 1 });
  expect(data.items.find((item) => item.name === '予約して固定した配信')).toMatchObject({ blocksDeletion: true, fixedAtReservation: true });
  t.raw.close();
});

test('同じ予約に別項目だけ固定があり対象項目が固定外なら、固定済み扱いにならない', async () => {
  const { t, req } = setup();
  t.raw.prepare(`INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
    VALUES ('cv-hours','acc-a','営業時間','business_hours','text','10-18',1)`).run();
  const partialPin = JSON.stringify({
    executionAt: '2026-12-01T03:00:00.000Z', fixedAt: 'reservation',
    accounts: { 'acc-a': { values: { shop_hours: '10-19' }, entries: [{ id: 'cv-1', varKey: 'shop_hours', version: 1, value: '10-19', source: 'primary' }] } },
  });
  t.raw.prepare(`INSERT INTO broadcasts
      (id, title, message_type, message_content, target_type, status, scheduled_at, line_account_id, common_var_snapshot, common_var_snapshot_at)
    VALUES ('bc-partial', '併用予約', 'text', '{{var.shop_hours}} {{var.business_hours}}', 'all', 'scheduled', '2026-12-01T03:00:00.000Z', 'acc-a', ?, '2026-12-01T03:00:00.000Z')`)
    .run(partialPin);

  const res = await req('/api/common-vars/cv-hours/impact-preview?accountId=acc-a', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'acc-a', nextValue: '11-20' }),
  });
  expect(res.status).toBe(200);
  const { data } = await res.json() as { data: { reservationFixedTotal: number; items: Item[] } };
  expect(data.reservationFixedTotal).toBe(0);
  expect(data.items.find((item) => item.name === '併用予約')).toMatchObject({
    fixedAtReservation: false,
    changesOnSave: true,
  });
  t.raw.close();
});

test('値を変える確認の文は、お客さまに届く言葉で前後を見せ、値そのものは保存の形で返す', async () => {
  const { t, req } = setup();
  t.raw.prepare(`UPDATE common_vars SET type='boolean', value='true' WHERE id='cv-1'`).run();
  t.raw.prepare(`UPDATE broadcasts SET message_content='駐車場は{{var.shop_hours}}です https://example.com/?p={{var.shop_hours}}' WHERE id='bc-legacy'`).run();
  const res = await req('/api/common-vars/cv-1/impact-preview?accountId=acc-a', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'acc-a', nextValue: 'false' }),
  });
  const { data } = await res.json() as { data: { variable: { currentValue: string; nextValue: string }; items: Item[] } };
  expect(data.variable).toMatchObject({ currentValue: 'true', nextValue: 'false' });
  expect(data.items.find((item) => item.name === '固定の無い予約')).toMatchObject({
    currentPreview: '駐車場ははいです https://example.com/?p=true',
    nextPreview: '駐車場はいいえです https://example.com/?p=false',
  });
  t.raw.close();
});
