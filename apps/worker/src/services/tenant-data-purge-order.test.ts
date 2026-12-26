import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge as runTenantDataPurge } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);

/*
 * 退会後の顧客データ削除が、途中の表で止まらず最後まで進むこと。
 *
 * 外部キーを有効にした本物の SQLite に当てる。D1 も外部キーを守るので、
 * 親を子より先に消すと本番でも同じ所で拒まれる。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const jst = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();
const NOW = jst(0);

type Bucket = R2Bucket & { delete: ReturnType<typeof vi.fn> };

function bucket(objects: Set<string>, fail?: (keys: string[]) => boolean): Bucket {
  return {
    delete: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      if (fail?.(list)) throw new Error('R2 unavailable');
      for (const key of list) objects.delete(key);
    }),
  } as unknown as Bucket;
}

describe('退会後の削除が最後まで進む', () => {
  let sqlite: SqliteD1;

  beforeEach(() => {
    sqlite = createTestD1({ foreignKeys: true });
  });

  function seedTenant(id: string, state: { planStatus?: string; anchor?: string | null } = {}): void {
    sqlite.raw
      .prepare(`INSERT INTO tenants (id, name, plan_status, retention_anchor_at) VALUES (?, ?, ?, ?)`)
      .run(id, `作り物の統括 ${id}`, state.planStatus ?? 'canceled', state.anchor === undefined ? jst(-120) : state.anchor);
    sqlite.raw
      .prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
        VALUES (?, ?, ?, 'token', 'secret', ?)`)
      .run(`acc-${id}`, `channel-${id}`, `作り物の店 ${id}`, id);
  }

  function seedFriend(tenant: string, id: string): void {
    sqlite.raw.prepare('INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)').run(id, `line-${id}`, `acc-${tenant}`);
  }

  function count(table: string, where = '1 = 1', ...args: unknown[]): number {
    return (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...(args as never[])) as { n: number }).n;
  }

  function lastFailure(tenant: string): Record<string, unknown> | null {
    const row = sqlite.raw
      .prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed' AND tenant_id = ? ORDER BY rowid DESC LIMIT 1`)
      .get(tenant) as { after_json: string } | undefined;
    return row ? JSON.parse(row.after_json) : null;
  }

  async function purgeUntilQuiet(env: { IMAGES?: R2Bucket }, runs = 6) {
    const results = [];
    for (let run = 0; run < runs; run += 1) {
      const result = await processTenantDataPurge({ DB: sqlite.db, ...env }, { now: NOW });
      results.push(result);
      if (result.tenants === 0) break;
    }
    return results;
  }

  function seedSavedAnalysis(tenant: string, index: number): void {
    const account = `acc-${tenant}`;
    sqlite.raw.prepare(`INSERT INTO analytics_saved_analyses (id, line_account_id, name, kind, created_by_name, created_at, updated_at)
      VALUES (?, ?, '作り物の分析', 'cross', '作り物の担当', ?, ?)`).run(`sa-${tenant}-${index}`, account, NOW, NOW);
    sqlite.raw.prepare(`INSERT INTO analytics_saved_analysis_versions (id, saved_analysis_id, line_account_id, version_number, definition_json, created_at)
      VALUES (?, ?, ?, 1, '{}', ?)`).run(`sv-${tenant}-${index}`, `sa-${tenant}-${index}`, account, NOW);
    sqlite.raw.prepare(`INSERT INTO analytics_saved_analysis_snapshots (id, saved_analysis_id, analysis_version_id, line_account_id, source_kind,
      source_result_id, period_from, period_to, time_zone, data_cutoff_at, state, result_json, created_at)
      VALUES (?, ?, ?, ?, 'cross', 'r', 'a', 'b', 'Asia/Tokyo', 'c', 'available', '{}', ?)`)
      .run(`ss-${tenant}-${index}`, `sa-${tenant}-${index}`, `sv-${tenant}-${index}`, account, NOW);
  }

  test('保存した分析が1件あっても、版と結果から順に消して最後まで進む', async () => {
    seedTenant('ended');
    seedSavedAnalysis('ended', 1);
    seedFriend('ended', 'f-ended');
    const [first] = await purgeUntilQuiet({ IMAGES: bucket(new Set()) });
    expect(lastFailure('ended')).toBeNull();
    expect(first.completed).toBe(1);
    for (const table of ['analytics_saved_analysis_snapshots', 'analytics_saved_analysis_versions', 'analytics_saved_analyses', 'friends', 'line_accounts']) {
      expect(count(table), table).toBe(0);
    }
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NOT NULL")).toBe(1);
    expect(count('tenant_purge_guard')).toBe(0);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test.each([
    ['レッスン会員', (tenant: string) => sqlite.raw.prepare(`INSERT INTO lesson_memberships (id, line_account_id, friend_id, joined_at, updated_at)
      VALUES ('lesson-1', ?, 'f-ended', ?, ?)`).run(`acc-${tenant}`, NOW, NOW), 'lesson_memberships'],
    ['友だちに紐づいた紹介者', (tenant: string) => sqlite.raw.prepare(`INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id)
      VALUES ('affiliate-1', '作り物の紹介者', 'CODE-1', 'f-ended', ?, ?)`).run(tenant, `acc-${tenant}`), 'affiliates'],
  ])('%sがいても、友だちより先に消して最後まで進む', async (_name, seedChild, childTable) => {
    seedTenant('ended');
    seedFriend('ended', 'f-ended');
    seedChild('ended');
    const [first] = await purgeUntilQuiet({ IMAGES: bucket(new Set()) });
    expect(lastFailure('ended')).toBeNull();
    expect(first.completed).toBe(1);
    expect(count(childTable)).toBe(0);
    expect(count('friends')).toBe(0);
    expect(count('line_accounts')).toBe(0);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('途中の表で落ちても、次の回に同じ所から続けて最後まで消し、別の統括は残す', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    for (const tenant of ['ended', 'active']) {
      seedFriend(tenant, `f-${tenant}`);
      seedSavedAnalysis(tenant, 1);
      sqlite.raw.prepare(`INSERT INTO lesson_memberships (id, line_account_id, friend_id, joined_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`).run(`lesson-${tenant}`, `acc-${tenant}`, `f-${tenant}`, NOW, NOW);
    }
    let thrown = false;
    const DB = new Proxy(sqlite.db, { get(target, prop) {
      if (prop === 'prepare') return (sql: string) => {
        if (!thrown && /DELETE FROM analytics_saved_analysis_versions\b/.test(sql)) {
          thrown = true;
          throw new Error('作り物の通信断');
        }
        return target.prepare(sql);
      };
      return Reflect.get(target, prop);
    }});
    const first = await processTenantDataPurge({ DB, IMAGES: bucket(new Set()) }, { now: NOW });
    expect(thrown).toBe(true);
    expect(first.completed).toBe(0);
    expect(count('analytics_saved_analysis_versions', "line_account_id = 'acc-ended'")).toBe(1);
    const next = new Date(BASE + 6 * 60 * 60 * 1000).toISOString();
    const second = await processTenantDataPurge({ DB, IMAGES: bucket(new Set()) }, { now: next });
    expect(second.completed).toBe(1);
    for (const table of ['analytics_saved_analysis_snapshots', 'analytics_saved_analysis_versions', 'analytics_saved_analyses', 'lesson_memberships', 'friends']) {
      expect(count(table, "line_account_id = 'acc-ended'"), table).toBe(0);
      expect(count(table, "line_account_id = 'acc-active'"), table).toBe(1);
    }
    expect(count('line_accounts')).toBe(1);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('訂正したメッセージは訂正の側から順に消し、1文の上限をまたいでも止まらず、連鎖で数えずに消さない', async () => {
    seedTenant('ended');
    seedFriend('ended', 'f-ended');
    const message = sqlite.raw.prepare(`INSERT INTO messages_log (id, friend_id, direction, message_type, content, line_account_id, correction_of_message_id)
      VALUES (?, 'f-ended', 'outgoing', 'text', '作り物の本文', 'acc-ended', ?)`);
    sqlite.raw.transaction(() => {
      for (let index = 0; index < 300; index += 1) message.run(`original-${index}`, null);
      for (let index = 0; index < 300; index += 1) message.run(`correction-${index}`, `original-${index}`);
    })();
    const first = await processTenantDataPurge({ DB: sqlite.db, IMAGES: bucket(new Set()) }, { now: NOW });
    expect(lastFailure('ended')).toBeNull();
    expect(first.completed).toBe(1);
    expect(count('messages_log')).toBe(0);
    // 友だち1人 + メッセージ600件 + 店1つ。親の連鎖で消えた行は数に入らないので、ずれたら連鎖で消している。
    expect(first.deletedRows).toBe(602);
  });

  test('友だち400人×メッセージ500件でも、親の連鎖でまとめて消さず、1回の上限を守る', async () => {
    seedTenant('ended');
    const friend = sqlite.raw.prepare('INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)');
    const message = sqlite.raw.prepare(`INSERT INTO messages_log (id, friend_id, direction, message_type, content, line_account_id)
      VALUES (?, ?, 'incoming', 'text', '作り物の本文', 'acc-ended')`);
    sqlite.raw.transaction(() => {
      for (let f = 0; f < 400; f += 1) {
        friend.run(`f${f}`, `line-f${f}`, 'acc-ended');
        for (let m = 0; m < 500; m += 1) message.run(`m${f}-${m}`, `f${f}`);
      }
    })();
    const before = count('messages_log') + count('friends');
    const first = await processTenantDataPurge({ DB: sqlite.db, IMAGES: bucket(new Set()) }, { now: NOW });
    const removed = before - (count('messages_log') + count('friends'));
    expect(first.deletedRows).toBeLessThanOrEqual(5000);
    // 数えた件数と実際に消えた件数が一致する = 連鎖で数えずに消える行が無い。
    expect(removed).toBe(first.deletedRows);
    expect(count('friends')).toBe(400);
  });

  test.each([
    ['R2 の削除に失敗した', 'fail'],
    ['保管場所の割り当てが無い', 'unbound'],
  ] as const)('画像の鍵を持つどの表でも、%s時は行を残して止め、監査に件数と理由だけ残す', async (_name, mode) => {
    seedTenant('ended');
    const insert = sqlite.raw.prepare('INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)');
    for (let index = 0; index < 3; index += 1) insert.run(`im-${index}`, 'acc-ended', `imagemaps/ended/${index}.png`, NOW);
    const objects = new Set(['imagemaps/ended/0.png', 'imagemaps/ended/1.png', 'imagemaps/ended/2.png']);
    let failing = true;
    const images = bucket(objects, () => failing);
    const first = await processTenantDataPurge({ DB: sqlite.db, ...(mode === 'fail' ? { IMAGES: images } : {}) }, { now: NOW });
    expect(first.completed).toBe(0);
    expect(first.failedTenants).toBe(1);
    expect(count('imagemap_images')).toBe(3);
    expect(count('line_accounts')).toBe(1);
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NULL")).toBe(1);
    const failure = lastFailure('ended');
    expect(failure).toMatchObject({ table: 'imagemap_images', failureCode: mode === 'fail' ? 'r2_delete_failed' : 'r2_unavailable', failedObjects: 3 });
    expect(JSON.stringify(failure)).not.toContain('imagemaps/');
    expect(JSON.stringify(failure)).not.toContain('作り物');

    failing = false;
    const next = new Date(BASE + 6 * 60 * 60 * 1000).toISOString();
    const second = await processTenantDataPurge({ DB: sqlite.db, IMAGES: images }, { now: next });
    expect(second.completed).toBe(1);
    expect(count('imagemap_images')).toBe(0);
    expect([...objects]).toEqual([]);
  });

  test('画像の削除で止まった統括が3つあっても、ほかの統括の削除は次の回に進む', async () => {
    for (const id of ['a', 'b', 'c', 'd']) {
      seedTenant(id, { anchor: jst(-130 + id.charCodeAt(0) - 97) });
      sqlite.raw.prepare('INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)')
        .run(`im-${id}`, `acc-${id}`, `imagemaps/${id}.png`, NOW);
    }
    const objects = new Set(['imagemaps/a.png', 'imagemaps/b.png', 'imagemaps/c.png', 'imagemaps/d.png']);
    const images = bucket(objects, (keys) => keys.some((key) => key !== 'imagemaps/d.png'));
    const first = await processTenantDataPurge({ DB: sqlite.db, IMAGES: images }, { now: NOW });
    expect(first.failedTenants).toBe(3);
    const next = new Date(BASE + 6 * 60 * 60 * 1000).toISOString();
    const second = await processTenantDataPurge({ DB: sqlite.db, IMAGES: images }, { now: next });
    expect(second.completed).toBe(1);
    expect(count('tenants', "id = 'd' AND data_purged_at IS NOT NULL")).toBe(1);
    expect(count('imagemap_images', "id IN ('im-a','im-b','im-c')")).toBe(3);
    expect([...objects].sort()).toEqual(['imagemaps/a.png', 'imagemaps/b.png', 'imagemaps/c.png']);
  });

  test('削除の途中で統括が復帰したら、その後の行も画像も1件も消さず、削除済みの印も付けない', async () => {
    seedTenant('ended');
    seedFriend('ended', 'f-ended');
    sqlite.raw.prepare(`INSERT INTO media (id, kind, filename, mime_type, size_bytes, r2_key, line_account_id)
      VALUES ('media-ended', 'image', 'a.png', 'image/png', 10, 'media/ended/a.png', 'acc-ended')`).run();
    sqlite.raw.prepare('INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)')
      .run('im-ended', 'acc-ended', 'imagemaps/ended.png', NOW);
    const objects = new Set(['media/ended/a.png', 'imagemaps/ended.png']);
    const images = bucket(objects);
    const tables = ['friends', 'media', 'imagemap_images', 'line_accounts'];
    let atRevival: Record<string, number> | null = null;
    let objectsAtRevival: string[] = [];
    let callsAtRevival = 0;
    const DB = new Proxy(sqlite.db, { get(target, prop) {
      if (prop === 'prepare') return (sql: string) => {
        // 友だちを消す直前に、別の処理が統括を契約中に戻す。
        if (!atRevival && /DELETE FROM friends\b/.test(sql)) {
          sqlite.raw.prepare("UPDATE tenants SET plan_status = 'active', retention_anchor_at = NULL WHERE id = 'ended'").run();
          atRevival = Object.fromEntries(tables.map((table) => [table, count(table)]));
          objectsAtRevival = [...objects].sort();
          callsAtRevival = images.delete.mock.calls.length;
        }
        return target.prepare(sql);
      };
      return Reflect.get(target, prop);
    }});
    await processTenantDataPurge({ DB, IMAGES: images }, { now: NOW });
    expect(atRevival).not.toBeNull();
    expect(atRevival!.friends).toBe(1);
    expect(Object.fromEntries(tables.map((table) => [table, count(table)]))).toEqual(atRevival);
    expect([...objects].sort()).toEqual(objectsAtRevival);
    expect(images.delete.mock.calls.length).toBe(callsAtRevival);
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NULL")).toBe(1);
  });

  test.each([
    ['消し終えたかを確かめる直前', /^SELECT 1 AS due FROM tenants\b/],
    ['削除済みの印を付ける直前', /^UPDATE tenants SET data_purged_at\b/],
  ])('最後の表まで来た後、%sに契約へ戻ったら、消し終えた扱いにも削除済みの印にもしない', async (_name, at) => {
    seedTenant('ended');
    seedFriend('ended', 'f-ended');
    let revived = false;
    const DB = new Proxy(sqlite.db, { get(target, prop) {
      if (prop === 'prepare') return (sql: string) => {
        if (!revived && at.test(sql.trim())) {
          revived = true;
          sqlite.raw.prepare("UPDATE tenants SET plan_status = 'active', retention_anchor_at = NULL WHERE id = 'ended'").run();
        }
        return target.prepare(sql);
      };
      return Reflect.get(target, prop);
    }});
    const result = await processTenantDataPurge({ DB, IMAGES: bucket(new Set()) }, { now: NOW });
    expect(revived).toBe(true);
    expect(result.completed).toBe(0);
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NULL")).toBe(1);
    if (String(at).includes('due')) expect(count('tenant_data_purge_audit', "tenant_id = 'ended' AND finished_at IS NOT NULL")).toBe(0);
  });
});
