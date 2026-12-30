/** D1の式の深さを全表の書込入口で確かめ、保存の実処理も通す。 */
import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { afterAll, expect, test } from 'vitest';
import { Hono } from 'hono';
import { updateBroadcast, updateBroadcastStatus } from '@line-crm/db';
import { paymentSettingResponse } from '../routes/booking-payment-settings.js';
import { styles } from '../routes/styles-routes-2.js';
import eventsRoutes from '../routes/events.js';
import type { Env } from '../worker-env.js';

const root = new URL('../../../../packages/db/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), 'utf8');
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const migration = read('migrations/865_trigger_depth_limits.sql');
const names = ['ab_block_active_edit', 'ab_block_standard_send', 'booking_monthly_slot_reschedule',
  'event_entitlement_month_change', 'event_payment_scope_update', 'inbox_response_sample_capture', 'style_slot_capacity_update'];
const engines: Miniflare[] = [];
afterAll(async () => { await Promise.all(engines.map(mf => mf.dispose())); });

type Definition = { type: string; name: string; sql: string };
function catalog(raw: Database.Database): Definition[] {
  const rows = raw.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all() as Definition[];
  const virtual = rows.filter(row => /^CREATE VIRTUAL/i.test(row.sql)).map(row => row.name);
  const order: Record<string, number> = { table: 0, view: 1, index: 2, trigger: 3 };
  return rows.filter(row => !virtual.some(name => row.name.startsWith(name + '_')))
    .sort((a, b) => order[a.type] - order[b.type]);
}
let replayImage: Buffer | undefined;
function replay(): Database.Database {
  if (replayImage) return new Database(replayImage);
  const raw = new Database(':memory:');
  raw.exec(read('schema.sql'));
  const files = readdirSync(new URL('migrations/', root)).filter(name => name.endsWith('.sql'))
    .sort((a, b) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b));
  for (const file of files) {
    if (Number(file.split('_')[0]) >= 865) continue;
    for (const sql of read('migrations/' + file).split(/;\s*(?:\r?\n|$)/).map(part => part.trim()).filter(Boolean)) {
      try { raw.exec(sql); } catch (error) {
        if (!/duplicate column name|already exists/i.test(String(error))) throw new Error(`${file}: ${String(error)}`);
      }
    }
  }
  replayImage = raw.serialize();
  return raw;
}
async function open(raw: Database.Database): Promise<D1Database> {
  const mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ['DB'] });
  engines.push(mf);
  const db = await mf.getD1Database('DB') as unknown as D1Database;
  const definitions = catalog(raw);
  for (let i = 0; i < definitions.length; i += 80) {
    await db.batch(definitions.slice(i, i + 80).map(row => db.prepare(row.sql)));
  }
  return db;
}
async function apply(db: D1Database, sql: string) {
  for (const statement of sql.split(/;\s*(?:\r?\n|$)/).map(part => part.trim()).filter(Boolean)) await db.prepare(statement).run();
}
async function scan(db: D1Database, raw: Database.Database, only?: string[]) {
  // D1 は同じ文の準備結果を使い回すので、調べ直す時は文を変える。
  const tag = only ? ' /* recheck */' : '';
  const tables = catalog(raw).filter(row => row.type === 'table' && (!only || only.includes(row.name)));
  const operations: string[] = [];
  for (const { name } of tables) {
    const columns = (await db.prepare(`PRAGMA table_xinfo(${quote(name)})`).all<{ name: string; hidden: number }>()).results.filter(c => c.hidden === 0);
    operations.push(
      `INSERT INTO ${quote(name)} (${columns.map(c => quote(c.name)).join(',')}) VALUES (${columns.map(() => 'NULL').join(',')})`,
      `DELETE FROM ${quote(name)} WHERE 0`,
      ...columns.map(c => `UPDATE ${quote(name)} SET ${quote(c.name)}=${quote(c.name)} WHERE 0`),
    );
  }
  const failures: string[] = [];
  for (let i = 0; i < operations.length; i += 50) {
    const group = operations.slice(i, i + 50);
    try { await db.batch(group.map(sql => db.prepare('EXPLAIN ' + sql + tag))); } catch {
      for (const sql of group) {
        try { await db.prepare('EXPLAIN ' + sql + tag).run(); } catch (error) { failures.push(`${sql}: ${String(error)}`); }
      }
    }
  }
  return { count: operations.length, failures };
}

test('全表のINSERT・各列UPDATE・DELETEがD1で準備でき、深い定義を戻すと検出する', async () => {
  const raw = new Database(':memory:'); raw.exec(read('bootstrap.sql'));
  const db = await open(raw);
  const started = Date.now();
  const result = await scan(db, raw);
  console.info('D1 scan', result.count, 'operations', Date.now() - started, 'ms');
  expect(result.failures).toEqual([]);
  expect(result.count).toBeGreaterThan(10_000);
  const old = replay();
  for (const row of catalog(old).filter(row => names.includes(row.name))) {
    await db.prepare(`DROP TRIGGER ${quote(row.name)}`).run();
    await db.prepare(row.sql).run();
  }
  old.close();
  expect((await scan(db, raw, ['event_slots'])).failures.length).toBeGreaterThan(0);
  await expect(db.prepare('EXPLAIN UPDATE event_slots SET starts_at=starts_at').all()).rejects.toThrow('maximum depth 100');
  raw.close();
  await apply(db, migration);
  await expect(db.prepare('EXPLAIN UPDATE event_slots SET starts_at=starts_at').all()).resolves.toBeDefined();
}, 180_000);

async function seed(db: D1Database) {
  await db.batch([
    "INSERT INTO tenants(id,name) VALUES('t','試験'),('other','別会社')",
    "INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('a','t','a','店','dummy','dummy'),('b','other','b','別店','dummy','dummy')",
    "INSERT INTO friends(id,line_user_id,line_account_id) VALUES('f','Uf','a')",
    "INSERT INTO staff_members(id,name,email,api_key,role,tenant_id) VALUES('owner','担当','test@example.invalid','dummy','owner','t')",
    "INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id) VALUES('bc','配信','text','旧本文','all','a')",
    "INSERT INTO events(id,line_account_id,name) VALUES('ev','a','イベント')",
    "INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,classroom_capacity,online_capacity) VALUES('slot','ev','2099-01-01T00:00:00Z','2099-01-01T01:00:00Z',10,5,5)",
    "INSERT INTO chats(id,friend_id,created_at,updated_at,pending_since) VALUES('chat','f','2026-12-30T00:00:00Z','2026-12-30T00:00:00Z','2026-12-30T00:00:00Z')",
  ].map(sql => db.prepare(sql)));
}

test.each(['bootstrap', 'migrations'])('%sから配信・枠・支払い・返信の実処理を保存できる', async source => {
  const raw = source === 'bootstrap' ? new Database(':memory:') : replay();
  if (source === 'bootstrap') raw.exec(read('bootstrap.sql'));
  const db = await open(raw); raw.close();
  if (source === 'migrations') await apply(db, migration);
  await seed(db);
  expect(await updateBroadcast(db, 'bc', { message_content: '新本文', message_bubbles_json: '[]', message_options_json: '{}' }, 1)).not.toBeNull();
  await updateBroadcastStatus(db, 'bc', 'scheduled');
  await updateBroadcastStatus(db, 'bc', 'draft');
  expect(await db.prepare("SELECT message_content,status FROM broadcasts WHERE id='bc'").first()).toEqual({ message_content: '新本文', status: 'draft' });
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: '担当', role: 'owner', tenantId: 't', readOnly: false }); await next(); });
  app.route('/', styles);
  app.route('/', eventsRoutes);
  app.put('/payment/:field', c => paymentSettingResponse(c, db, { kind: 'event', id: 'ev', account: 'a' }, c.req.param('field') as 'mode' | 'unitPrice'));
  const request = (path: string, body: unknown, method = 'PUT') => app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { DB: db } as Env['Bindings']);
  const slot = await request('/api/dashboard/style/classes/slot?account_id=a', { expectedVersion: 1, classroomCapacity: 8, onlineCapacity: 9 }, 'PATCH');
  expect([slot.status, await slot.json()]).toMatchObject([200, { success: true }]);
  const time = await request('/api/events/admin/events/ev/slots/slot?account_id=a', { expectedVersion: 2, starts_at: '2099-01-02T00:00:00Z', ends_at: '2099-01-02T01:00:00Z' });
  expect(time.status, await time.text()).toBe(200);
  expect(await db.prepare("SELECT starts_at,version FROM event_slots WHERE id='slot'").first()).toEqual({ starts_at: '2099-01-02T00:00:00Z', version: 3 });
  expect((await request('/payment/mode', { mode: 'onsite', expectedVersion: 0 })).status).toBe(200);
  expect((await request('/payment/unitPrice', { unitPrice: 1000, expectedVersion: 1 })).status).toBe(200);
  expect((await request('/payment/mode', { mode: 'none', expectedVersion: 2 })).status).toBe(200);
  expect(await db.prepare("SELECT mode,unit_price,version FROM event_payment_settings WHERE event_id='ev'").first()).toEqual({ mode: 'none', unit_price: 1000, version: 3 });
  await db.prepare("INSERT INTO messages_log(id,friend_id,line_account_id,direction,message_type,content,created_at) VALUES('received','f','a','incoming','text','受信','2026-12-30T00:00:00Z')").run();
  await db.prepare("UPDATE chats SET first_response_at='2026-12-30T00:05:00Z' WHERE id='chat'").run();
  expect(await db.prepare("SELECT minutes FROM inbox_response_samples WHERE chat_id='chat'").first()).toEqual({ minutes: 5 });
  await db.batch([
    "INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','a','試験','t')",
    "INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','店','one','a'),('store-other','org','別店','two','b')",
    "INSERT INTO rt_google_connections(id,store_id,sort_order,connected_at) VALUES('first','store',0,NULL),('second','store',1,'2026-01-01'),('foreign','store-other',0,NULL)",
    "INSERT INTO account_settings(id,line_account_id,key,value) VALUES('primary','a','sns.google.primary_connection','{}')",
  ].map(sql => db.prepare(sql)));
  for (const primary of ['second', 'missing', 'foreign', null]) {
    await db.prepare("UPDATE account_settings SET value=? WHERE id='primary'").bind(JSON.stringify({ data: { connectionId: primary } })).run();
    const id = `chat-${primary}`;
    await db.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES(?,?,'a')").bind(id, `U-${id}`).run();
    await db.prepare("INSERT INTO chats(id,friend_id,created_at,updated_at,pending_since) VALUES(?,?,'2026-12-30T00:00:00Z','2026-12-30T00:00:00Z','2026-12-30T00:00:00Z')").bind(id, id).run();
    await db.prepare("UPDATE chats SET first_response_at='2026-12-30T00:05:00Z' WHERE id=?").bind(id).run();
    const sample = await db.prepare("SELECT minutes,settled,schedule_snapshot_json FROM inbox_response_samples WHERE chat_id=?").bind(id).first<{ minutes: number; settled: number; schedule_snapshot_json: string }>();
    expect(sample?.minutes).toBe(5); expect(sample?.settled).toBe(0);
    expect(JSON.parse(sample!.schedule_snapshot_json).google.id).toBe(primary === 'second' ? 'second' : 'first');
  }

}, 60_000);

test('退会条件・別会社・列の変更を組み合わせても既存の守りと同じ結果になる', () => {
  const before = replay(), after = new Database(':memory:'); after.exec(read('bootstrap.sql'));
  const fixture = new Database(':memory:');
  for (const table of catalog(after).filter(row => row.type === 'table')) {
    const columns = after.prepare(`PRAGMA table_xinfo(${quote(table.name)})`).all() as { name: string; type: string }[];
    fixture.exec(`CREATE TABLE ${quote(table.name)} (${columns.map(c => `${quote(c.name)} ${c.type || 'TEXT'}`).join(',')})`);
  }
  for (const view of catalog(after).filter(row => row.type === 'view')) fixture.exec(view.sql);
  const put = (table: string, row: Record<string, unknown>) => fixture.prepare(`INSERT INTO ${quote(table)} (${Object.keys(row).map(quote).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  const contexts = ['active', 'eligible', 'other-company', 'purged', 'retained', 'resuming', 'expired-trial', 'ended-exempt', 'shared-live', 'shared-purged', 'orphan-main', 'no-business-guard', 'active-contract', 'bound-monthly'] as const;
  let comparisons = 0, allowed = 0, blocked = 0;
  for (const name of names.filter(name => name !== 'inbox_response_sample_capture')) {
    const oldSql = (before.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name) as { sql: string }).sql;
    const newSql = (after.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name) as { sql: string }).sql;
    for (const context of contexts) {
      for (const change of ['same', 'clear', 'change']) {
        const run = (sql: string) => {
          fixture.exec('SAVEPOINT scenario');
          try {
            put('tenants', { id: 't', plan_status: context === 'expired-trial' ? 'trialing' : context === 'ended-exempt' ? 'exempt' : context === 'active' ? 'active' : 'canceled', trial_ends_at: '2000-01-01', purge_requested_at: context === 'retained' ? null : '2000-01-01', retention_anchor_at: context === 'retained' ? '2999-01-01' : '2000-01-01', data_purged_at: context === 'purged' ? '2020-01-01' : null });
            put('tenants', { id: 'other', plan_status: context === 'shared-purged' ? 'canceled' : 'active', data_purged_at: context === 'shared-purged' ? '2020-01-01' : null });
            put('tenant_purge_guard', { tenant_id: context === 'other-company' ? 'other' : 't', table_name: name.startsWith('ab_') ? 'broadcasts' : name.startsWith('event_payment') ? 'event_payment_settings' : 'event_slots' });
            if (context === 'resuming' || context === 'ended-exempt' || context === 'active-contract') put('musubo_tenant_billing', { tenant_id: 't', status: context === 'active-contract' ? 'active' : 'ended', resumption_requested_at: context === 'resuming' ? '2026-01-01' : null });
            put('line_accounts', { id: 'a', tenant_id: 't' }); put('line_accounts', { id: 'b', tenant_id: 'other' });
            put('events', { id: 'ev', line_account_id: context === 'orphan-main' ? 'gone' : 'a', account_ids: JSON.stringify(context.startsWith('shared-') ? ['a', 'b'] : ['a']) });
            put('broadcasts', { id: 'bc', line_account_id: 'a', title: 'title', message_content: 'body', status: 'draft' });
            if (context !== 'no-business-guard') put('broadcast_ab_tests', { broadcast_id: 'bc', status: 'testing' });
            put('event_slots', { id: 'slot', event_id: 'ev', starts_at: '2027-02-01', classroom_capacity: 1, online_capacity: 1, client_key: 'private' });
            put('event_booking_entitlement_uses', { slot_id: 'slot', entitlement_id: 'pass', returned_at: null, period_start: '2027-01-01', period_end: '2027-02-01' });
            put('booking_monthly_rights', { entitlement_id: 'pass' });
            put('booking_entitlements', { id: 'pass', kind: 'monthly', valid_from: '2027-01-01', expires_at: '2027-02-01' });
            put('event_bookings', { slot_id: 'slot', participation_mode: 'classroom', party_size: 5, status: 'confirmed' });
            put('event_payment_settings', { event_id: 'ev', line_account_id: 'b', mode: 'none' });
            if (context === 'bound-monthly') {
              put('booking_monthly_contracts', { id: 'contract', account_id: 'a', friend_id: 'f', class_kind: 'event', class_id: 'ev' });
              put('booking_monthly_cycles', { id: 'cycle', period_start: '2027-01-01', service_start: '2027-01-01', service_end: '2027-02-01' });
              fixture.exec("UPDATE booking_monthly_rights SET contract_id='contract',cycle_id='cycle'; UPDATE event_slots SET starts_at='2027-01-15'");
            }
            if (context === 'no-business-guard') fixture.exec("DELETE FROM event_booking_entitlement_uses; DELETE FROM event_bookings; UPDATE event_payment_settings SET line_account_id='a'");
            fixture.exec(sql);
            const update = name === 'ab_block_active_edit'
              ? `UPDATE broadcasts SET message_content=${change === 'same' ? 'message_content' : change === 'clear' ? "''" : "'changed'"}`
              : name === 'ab_block_standard_send' ? "UPDATE broadcasts SET status='scheduled'"
              : name === 'event_payment_scope_update' ? `UPDATE event_payment_settings SET mode=${change === 'change' ? "'onsite'" : 'mode'}`
              : name === 'style_slot_capacity_update' ? `UPDATE event_slots SET classroom_capacity=${change === 'change' ? '0' : 'classroom_capacity'}${change === 'clear' ? ',client_key=NULL' : ''}`
              : `UPDATE event_slots SET starts_at=${change === 'change' ? "'2027-03-01'" : 'starts_at'}${change === 'clear' ? ',client_key=NULL' : ''}`;
            try { fixture.exec(update); return 'allowed'; } catch (error) { return String(error); }
          } finally { fixture.exec('ROLLBACK TO scenario; RELEASE scenario'); }
        };
        const expected = run(oldSql), actual = run(newSql);
        expect(actual, `${name} ${context} ${change}`).toBe(expected);
        comparisons++; if (actual === 'allowed') allowed++; else { expect(actual).toMatch(/SqliteError: (ab_test_active|ab_test_requires_test_transport|entitlement_unavailable|entitlement_month_change|event_payment_scope_mismatch|style_mode_capacity_full)/); blocked++; }
      }
    }
  }
  console.info('guard comparisons', comparisons, 'allowed', allowed, 'blocked', blocked);
  expect(allowed).toBeGreaterThan(0); expect(blocked).toBeGreaterThan(0);
  fixture.close(); before.close(); after.close();
}, 60_000);
