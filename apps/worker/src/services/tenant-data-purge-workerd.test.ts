import { listTestR2Objects } from '../test-utils/r2-list.js';
import { inspectPersonalDataMarkers } from '@line-crm/db/test/personal-data-markers.js';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { processTenantDataPurge } from './tenant-data-purge.js';

/*
 * 退会後の削除を、手元の workerd の D1 でも最後まで流す。
 *
 * 手元の SQLite と違い、D1 は式の深さ（100段）・複合SELECTの項数・トリガーの入れ子に
 * 上限がある。外部キーから組み立てた長い条件が、その上限に当たらないことを確かめる。
 */

const NOW = '2026-06-01T00:00:00.000Z';
let mf: Miniflare;
let db: D1Database;

beforeAll(async () => {
  mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ['DB','AGENCY_DB'], d1Persist: false });
  db = await mf.getD1Database('DB') as unknown as D1Database;
  const sql = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8');
  const statements = sql.split('\n').filter((line) => !line.trimStart().startsWith('--')).reduce<string[]>((result, line) => {
    result[result.length - 1] += `\n${line}`;
    if (line.trimEnd().endsWith(';')) result.push('');
    return result;
  }, ['']).map((statement) => statement.trim()).filter(Boolean);
  for(const database of [db,await mf.getD1Database('AGENCY_DB') as unknown as D1Database]) {
    for (let index = 0; index < statements.length; index += 50) {
      await database.batch(statements.slice(index, index + 50).map((statement) => database.prepare(statement)));
    }
  }
}, 180_000);

afterAll(async () => { await mf?.dispose(); });

async function seed(tenant: string, planStatus: string, anchor: string | null): Promise<void> {
  const account = `acc-${tenant}`;
  const friend = `f-${tenant}`;
  await db.batch([
    db.prepare('INSERT INTO tenants (id, name, plan_status, retention_anchor_at) VALUES (?, ?, ?, ?)').bind(tenant, `作り物の統括 ${tenant}`, planStatus, anchor),
    db.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
      VALUES (?, ?, '作り物の店', 'token', 'secret', ?)`).bind(account, `channel-${tenant}`, tenant),
    db.prepare('INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)').bind(friend, `line-${tenant}`, account),
    db.prepare(`INSERT INTO lesson_memberships (id, line_account_id, friend_id, joined_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(`lesson-${tenant}`, account, friend, NOW, NOW),
    db.prepare(`INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id) VALUES (?, '作り物の紹介者', ?, ?, ?, ?)`)
      .bind(`affiliate-${tenant}`, `CODE-${tenant}`, friend, tenant, account),
    db.prepare(`INSERT INTO analytics_saved_analyses (id, line_account_id, name, kind, created_by_name, created_at, updated_at)
      VALUES (?, ?, '作り物の分析', 'cross', '作り物の担当', ?, ?)`).bind(`sa-${tenant}`, account, NOW, NOW),
    db.prepare(`INSERT INTO analytics_saved_analysis_versions (id, saved_analysis_id, line_account_id, version_number, definition_json, created_at)
      VALUES (?, ?, ?, 1, '{}', ?)`).bind(`sv-${tenant}`, `sa-${tenant}`, account, NOW),
    db.prepare(`INSERT INTO analytics_saved_analysis_snapshots (id, saved_analysis_id, analysis_version_id, line_account_id, source_kind,
      source_result_id, period_from, period_to, time_zone, data_cutoff_at, state, result_json, created_at)
      VALUES (?, ?, ?, ?, 'cross', 'r', 'a', 'b', 'Asia/Tokyo', 'c', 'available', '{}', ?)`).bind(`ss-${tenant}`, `sa-${tenant}`, `sv-${tenant}`, account, NOW),
    db.prepare(`INSERT INTO messages_log (id, friend_id, direction, message_type, content, line_account_id) VALUES (?, ?, 'outgoing', 'text', '作り物の本文', ?)`)
      .bind(`m-${tenant}`, friend, account),
    db.prepare(`INSERT INTO messages_log (id, friend_id, direction, message_type, content, line_account_id, correction_of_message_id)
      VALUES (?, ?, 'outgoing', 'text', '作り物の本文', ?, ?)`).bind(`mc-${tenant}`, friend, account, `m-${tenant}`),
    db.prepare('INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)').bind(`im-${tenant}`, account, `imagemaps/${tenant}.png`, NOW),
  ]);
}

async function count(table: string, where: string, ...args: unknown[]): Promise<number> {
  return (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).bind(...args).first<{ n: number }>())!.n;
}

it('workerd の D1 でも、分析・レッスン会員・紹介者・訂正のある統括を最後まで消し、契約中の統括は残す', async () => {
  await seed('ended', 'canceled', '2026-01-01T00:00:00.000Z');
  await seed('active', 'active', null);
  const objects = new Set(['imagemaps/ended.png', 'imagemaps/active.png']);
  const images = {list: async (options: R2ListOptions) => listTestR2Objects(objects, options),  delete: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
  }) } as unknown as R2Bucket;

  const result = await processTenantDataPurge({ DB: db, IMAGES: images }, { now: NOW });
  const failure = await db.prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed'`).first<{ after_json: string }>();
  expect(failure).toBeNull();
  expect(result.completed).toBe(1);
  for (const table of ['friends', 'lesson_memberships', 'messages_log', 'analytics_saved_analyses', 'analytics_saved_analysis_versions', 'imagemap_images']) {
    expect(await count(table, 'line_account_id = ?', 'acc-ended'), table).toBe(0);
    expect(await count(table, 'line_account_id = ?', 'acc-active'), table).toBeGreaterThan(0);
  }
  expect(await count('affiliates', 'tenant_id = ?', 'ended')).toBe(0);
  expect(await count('line_accounts', 'tenant_id = ?', 'ended')).toBe(0);
  expect([...objects]).toEqual(['imagemaps/active.png']);
}, 180_000);

it('workerd の D1 でも、共有の画像・残す監査記録・運営マスターを残し、1文の長さと変数の数は上限の内に収まる', async () => {
  await seed('ended2', 'canceled', '2026-01-01T00:00:00+09:00');
  await seed('active2', 'active', null);
  await db.batch([
    db.prepare(`INSERT INTO staff_members (id, name, role, api_key, tenant_id) VALUES ('s-ended2', '作り物の担当', 'admin', 'key-s-ended2', 'ended2')`),
    db.prepare(`INSERT INTO staff_members (id, name, role, api_key, tenant_id) VALUES ('s-pa2', '作り物の担当', 'admin', 'key-s-pa2', 'ended2')`),
    db.prepare(`INSERT INTO platform_admins (staff_id) VALUES ('s-pa2')`),
    db.prepare(`INSERT INTO impersonation_sessions (id, staff_id, tenant_id) VALUES ('imp-active2', 's-ended2', 'active2')`),
    db.prepare(`INSERT INTO pii_reveal_logs (id, impersonation_session_id, staff_id, tenant_id, reason) VALUES ('pii-active2', 'imp-active2', 's-ended2', 'active2', '作り物の理由')`),
    ...['ended2', 'active2'].flatMap((tenant) => [
      db.prepare(`INSERT INTO rich_menu_groups (id, account_id, name, chat_bar_text, size) VALUES (?, ?, '作り物', 'メニュー', 'large')`).bind(`g-${tenant}`, `acc-${tenant}`),
      db.prepare(`INSERT INTO rich_menu_pages (id, group_id, order_index, name, alias_id, image_r2_key) VALUES (?, ?, 0, '作り物', ?, 'shared/richmenu2.png')`)
        .bind(`p-${tenant}`, `g-${tenant}`, `alias-${tenant}`),
    ]),
  ]);
  const objects = new Set(['imagemaps/ended2.png', 'imagemaps/active2.png', 'shared/richmenu2.png']);
  const images = {list: async (options: R2ListOptions) => listTestR2Objects(objects, options),  delete: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
  }) } as unknown as R2Bucket;
  // 流した文の長さと ? の数を測る（D1 は1文 100KB・変数 100 個まで）。
  let longest = 0;
  let mostBinds = 0;
  const measured = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          longest = Math.max(longest, new TextEncoder().encode(sql).length);
          mostBinds = Math.max(mostBinds, (sql.match(/\?/g) ?? []).length);
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const result = await processTenantDataPurge({ DB: measured, IMAGES: images }, { now: NOW });
  const failure = await db.prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed' AND tenant_id = 'ended2'`).first<{ after_json: string }>();
  expect(failure).toBeNull();
  expect(result.completed).toBe(1);
  expect(await count('rich_menu_pages', 'id = ?', 'p-ended2')).toBe(0);
  expect(await count('rich_menu_pages', 'id = ?', 'p-active2')).toBe(1);
  expect(await count('pii_reveal_logs', 'id = ?', 'pii-active2')).toBe(1);
  expect(await count('impersonation_sessions', 'id = ?', 'imp-active2')).toBe(1);
  expect(await count('platform_admins', 'staff_id = ?', 's-pa2')).toBe(1);
  expect([...objects].sort()).toEqual(['imagemaps/active2.png', 'shared/richmenu2.png']);
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThan(100_000);
  expect(mostBinds).toBeLessThanOrEqual(100);
}, 180_000);

it('workerd の D1 でも、共有のフォームとその子・住所で使う画像を残し、問い合わせの添付の画像は消す', async () => {
  await seed('ended3', 'canceled', '2026-01-01T00:00:00+09:00');
  await seed('active3', 'active', null);
  await db.batch([
    db.prepare(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key)
      VALUES ('m-url3', 'acc-ended3', 'image', 'a.png', 'image/png', 10, 'media/url3.png')`),
    db.prepare(`INSERT INTO forms (id, name, og_image_url) VALUES ('f-shared3', '作り物のフォーム', 'https://w.example/images/media/url3.png')`),
    db.prepare(`INSERT INTO form_accounts (form_id, line_account_id) VALUES ('f-shared3', 'acc-ended3'), ('f-shared3', 'acc-active3')`),
    db.prepare(`INSERT INTO form_opens (id, form_id) VALUES ('open-shared3', 'f-shared3')`),
    db.prepare(`INSERT INTO hq_support_requests (id, tenant_id, kind, subject, body, attachment_keys)
      VALUES ('req-ended3', 'ended3', 'usage', '作り物の件名', '作り物の本文', '["support/ended3.png"]')`),
  ]);
  const objects = new Set(['imagemaps/ended3.png', 'imagemaps/active3.png', 'media/url3.png', 'support/ended3.png']);
  const images = {list: async (options: R2ListOptions) => listTestR2Objects(objects, options),  delete: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
  }) } as unknown as R2Bucket;
  let longest = 0;
  let mostBinds = 0;
  const measured = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          longest = Math.max(longest, new TextEncoder().encode(sql).length);
          mostBinds = Math.max(mostBinds, (sql.match(/\?/g) ?? []).length);
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const result = await processTenantDataPurge({ DB: measured, IMAGES: images }, { now: NOW });
  const failure = await db.prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed' AND tenant_id = 'ended3'`).first<{ after_json: string }>();
  expect(failure).toBeNull();
  expect(result.completed).toBe(1);
  expect(await count('forms', 'id = ?', 'f-shared3')).toBe(1);
  expect(await count('form_versions', 'form_id = ?', 'f-shared3')).toBe(1);
  expect(await count('form_opens', 'form_id = ?', 'f-shared3')).toBe(1);
  // 残る共有のフォームだけが住所で使う画像は、鍵の台帳として行も残す（フォームが消える時に画像も消す）。
  expect(await count('media', 'id = ?', 'm-url3')).toBe(1);
  expect([...objects].sort()).toEqual(['imagemaps/active3.png', 'media/url3.png']);
  expect(longest).toBeLessThan(100_000);
  expect(mostBinds).toBeLessThanOrEqual(100);
}, 180_000);

it('workerd の D1 でも、共有の配信が使う個人情報の添付は行を消して鍵だけ残置台帳へ移し、残すメディアの行は中身を空にする', async () => {
  await seed('ended4', 'canceled', '2026-01-01T00:00:00+09:00');
  await seed('active4', 'active', null);
  const urls = ['media/url4.png', 'private/form-files/ended4/passport.png'].map((key) => ({ type: 'image', originalContentUrl: `https://w.example/images/${key}` }));
  await db.batch([
    db.prepare(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key, uploaded_by, usage_consent_note)
      VALUES ('m-url4', 'acc-ended4', 'image', 'a.png', 'image/png', 10, 'media/url4.png', '作り物の担当', '作り物の同意のメモ')`),
    db.prepare(`INSERT INTO forms (id, name) VALUES ('form-4', '作り物のフォーム')`),
    db.prepare(`INSERT INTO form_accounts (form_id, line_account_id) VALUES ('form-4', 'acc-ended4')`),
    db.prepare(`INSERT INTO form_submissions (id, form_id, friend_id, data) VALUES ('sub-4', 'form-4', 'f-ended4', '{"name":"作り物の名前","phone":"000-0000-0000"}')`),
    db.prepare(`INSERT INTO form_submission_files (id, line_account_id, form_id, block_id, friend_id, submission_id, file_kind, side, r2_key, filename, mime_type, size_bytes, scan_id, created_at)
      VALUES ('file-4', 'acc-ended4', 'form-4', 'b', 'f-ended4', 'sub-4', 'identity', 'front', 'private/form-files/ended4/passport.png', 'p.png', 'image/png', 10, 'scan-4', ?)`).bind(NOW),
    db.prepare(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
      VALUES ('bc-4', '作り物の配信', 'text', 'test', 'multi-account-dedup', 'acc-active4', '["acc-ended4","acc-active4"]')`),
    db.prepare(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES ('v-4', 'bc-4', 'A', ?, '2026-05-01')`)
      .bind(JSON.stringify(urls)),
  ]);
  const objects = new Set(['imagemaps/ended4.png', 'imagemaps/active4.png', 'media/url4.png', 'private/form-files/ended4/passport.png']);
  const images = {list: async (options: R2ListOptions) => listTestR2Objects(objects, options),  delete: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
  }) } as unknown as R2Bucket;

  const result = await processTenantDataPurge({ DB: db, IMAGES: images }, { now: NOW });
  const failure = await db.prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed' AND tenant_id = 'ended4'`).first<{ after_json: string }>();
  expect(failure).toBeNull();
  expect(result.completed).toBe(1);
  expect(await count('form_submission_files', 'id = ?', 'file-4')).toBe(0);
  expect(await count('form_submissions', 'id = ?', 'sub-4')).toBe(0);
  expect(await count('friends', 'id = ?', 'f-ended4')).toBe(0);
  expect(await db.prepare(`SELECT keys_json FROM hq_media_cleanup_jobs WHERE tenant_id = 'ended4'`).all()).toMatchObject({
    results: [{ keys_json: '["private/form-files/ended4/passport.png"]' }],
  });
  expect(await db.prepare(`SELECT uploaded_by, usage_consent_note, r2_key FROM media WHERE id = 'm-url4'`).first())
    .toEqual({ uploaded_by: null, usage_consent_note: null, r2_key: 'media/url4.png' });
  expect([...objects].sort()).toEqual(['imagemaps/active4.png', 'media/url4.png', 'private/form-files/ended4/passport.png']);
}, 180_000);

it('workerdの実DDLで個人項目を消し、全文字列点検で期限前の請求控えだけが残る', async () => {
  await db.batch([
    db.prepare(`INSERT INTO tenants(id,name,contact_email,legal_company_name,company_address,plan_status,retention_anchor_at)
      VALUES('personal-ended','workerd-marker-name','workerd-marker-email','workerd-marker-company','workerd-marker-address','canceled','2026-01-01')`),
    db.prepare(`INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret)
      VALUES('personal-account','personal-ended','workerd-marker-store','workerd-marker-channel','workerd-marker-token','workerd-marker-secret')`),
    db.prepare(`INSERT INTO billing_invoices(id,tenant_id,amount_due,amount_paid,amount_refunded,created_at,synced_at,hosted_invoice_url)
      VALUES('personal-invoice','personal-ended',200,200,10,'2026-01-01','2026-01-01','workerd-marker-url')`),
    db.prepare(`INSERT INTO audit_events(id,tenant_id,category,action,result,before_json,after_json,reason,created_at)
      VALUES('personal-audit','personal-ended','business','fixture.updated','success','{"name":"workerd-marker-before"}','{"name":"workerd-marker-after"}','workerd-marker-reason','2026-01-01')`),
    db.prepare(`INSERT INTO hq_support_requests(id,tenant_id,staff_name,staff_email,kind,subject,body)
      VALUES('personal-support','personal-ended','workerd-marker-contact','workerd-marker-support-email','other','workerd-marker-subject','workerd-marker-body')`),
  ]);
  expect((await processTenantDataPurge({DB:db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW})).completed).toBe(1);
  expect(await db.prepare("SELECT amount_due,amount_paid,amount_refunded,hosted_invoice_url FROM billing_invoices WHERE id='personal-invoice'").first())
    .toEqual({amount_due:200,amount_paid:200,amount_refunded:10,hosted_invoice_url:null});
  expect(await db.prepare("SELECT action,result,before_json,after_json,reason,created_at FROM audit_events WHERE id='personal-audit'").first())
    .toEqual({action:'fixture.updated',result:'success',before_json:null,after_json:null,reason:null,created_at:'2026-01-01'});
  const matches: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await inspectPersonalDataMarkers(db, ['workerd-marker-'], offset);
    matches.push(...page.matches.map(row => `${row.table}.${row.column}`));
    offset = page.nextOffset;
  }
  expect(matches.sort()).toEqual(['billing_invoice_archives.address','billing_invoice_archives.company_name']);
}, 180_000);

it('実D1でも一人の会社を消し、未払いを残して支払い後の次の回でログインを消す',async()=>{
  // 先行試験の残置候補が定期処理の枠を使わないよう、専用DBで検証する。
  const db=await mf.getD1Database('AGENCY_DB') as unknown as D1Database;
  const {syncAgencyRewards,recordAgencyPayout}=await import('@line-crm/db');
  await db.batch([
    db.prepare("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES('agency-company','test','canceled','2025-01-01')"),
    db.prepare("INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('agency-ref','test','canceled','2026-05-01')"),
    db.prepare("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES('agency-store','agency-company','test','agency-channel','test','test')"),
    db.prepare("INSERT INTO staff_members(id,tenant_id,name,email,role,api_key,line_user_id) VALUES('agency-person','agency-company','test','test@example.invalid','owner','agency-key','agency-line')"),
    db.prepare("INSERT INTO agencies(id,name,contact_name,email,status,link_code,staff_id,invite_accepted_at,created_by,created_at,updated_at) VALUES('agency-d1','test','test','test@example.invalid','stopped','0123456789','agency-person','2025-01-01','ops','2025-01-01','2025-01-01')"),
    db.prepare("INSERT INTO tenant_agency_assignments(id,tenant_id,agency_id,effective_month,reason,created_by,created_at) VALUES('agency-link','agency-ref','agency-d1','2025-01','test','ops','2025-01-01')"),
    db.prepare("INSERT INTO agency_reward_patterns(id,name,created_by,created_at) VALUES('agency-pattern','test','ops','2025-01-01')"),
    db.prepare("INSERT INTO agency_reward_pattern_terms(id,pattern_id,rate_permille,base,effective_month,reason,created_by,created_by_name,created_at) VALUES('agency-term','agency-pattern',100,'basic','2025-01','test','ops','test','2025-01-01')"),
    db.prepare("INSERT INTO agency_reward_choices(id,agency_id,pattern_id,effective_month,reason,created_by,created_by_name,created_at) VALUES('agency-choice','agency-d1','agency-pattern','2025-01','test','ops','test','2025-01-01')"),
    db.prepare("INSERT INTO billing_invoices(id,tenant_id,status,amount_due,amount_paid,currency,paid_at,synced_at,created_at) VALUES('agency-invoice','agency-ref','paid',1100,1100,'jpy','2026-04-01T00:00:00Z','2026-04-01T00:00:00Z','2026-04-01T00:00:00Z')"),
  ]);
  expect(await syncAgencyRewards(db,new Date(NOW))).toMatchObject({added:1});
  const env={DB:db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'};
  await processTenantDataPurge(env,{now:NOW});
  expect(await db.prepare("SELECT line_user_id FROM staff_members WHERE id='agency-person'").first()).toEqual({line_user_id:'agency-line'});
  expect((await db.prepare("SELECT data_purged_at FROM tenants WHERE id='agency-company'").first<{data_purged_at:string}>())?.data_purged_at).toBeTruthy();
  expect(await db.prepare("SELECT count(*) AS n FROM line_accounts WHERE id='agency-store' AND channel_access_token IS NOT NULL").first()).toEqual({n:0});
  const reward=await db.prepare("SELECT month,reward_yen FROM agency_reward_entries WHERE invoice_id='agency-invoice'").first<{month:string;reward_yen:number}>();
  expect(await recordAgencyPayout(db,{agencyId:'agency-d1',month:reward!.month,amountYen:reward!.reward_yen,paidOn:'2026-06-01',staffId:'ops'})).toBe(true);
  await processTenantDataPurge(env,{now:NOW});
  expect(await db.prepare("SELECT id FROM staff_members WHERE id='agency-person'").first()).toBeNull();
}, 180_000);
