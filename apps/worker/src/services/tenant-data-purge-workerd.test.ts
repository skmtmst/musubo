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
  mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("ok")}}', d1Databases: ['DB'], d1Persist: false });
  db = await mf.getD1Database('DB') as unknown as D1Database;
  const sql = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8');
  const statements = sql.split('\n').filter((line) => !line.trimStart().startsWith('--')).reduce<string[]>((result, line) => {
    result[result.length - 1] += `\n${line}`;
    if (line.trimEnd().endsWith(';')) result.push('');
    return result;
  }, ['']).map((statement) => statement.trim()).filter(Boolean);
  for (let index = 0; index < statements.length; index += 50) {
    await db.batch(statements.slice(index, index + 50).map((statement) => db.prepare(statement)));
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
  const images = { delete: vi.fn(async (keys: string | string[]) => {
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
