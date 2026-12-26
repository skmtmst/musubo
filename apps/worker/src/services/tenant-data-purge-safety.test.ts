import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge as runTenantDataPurge } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);

/*
 * 退会後の削除が、残すと決めた物・ほかの統括の物・まだ使われている画像を壊さないこと。
 *
 * 外部キーを有効にした本物の SQLite に当てる。同時に走る別の削除や、途中での契約復帰は、
 * 画像の削除や読み出しの途中に差し込んで再現する。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();
const NOW = at(0);

type Bucket = R2Bucket & { delete: ReturnType<typeof vi.fn> };

function bucket(objects: Set<string>, before?: (keys: string[]) => void): Bucket {
  return {
    delete: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      before?.(list);
      for (const key of list) objects.delete(key);
    }),
  } as unknown as Bucket;
}

describe('退会後の削除が、残す物を壊さない', () => {
  let sqlite: SqliteD1;

  beforeEach(() => {
    sqlite = createTestD1({ foreignKeys: true });
  });

  function seedTenant(id: string, state: { planStatus?: string; anchor?: string | null } = {}): void {
    sqlite.raw
      .prepare(`INSERT INTO tenants (id, name, plan_status, retention_anchor_at) VALUES (?, ?, ?, ?)`)
      .run(id, `作り物の統括 ${id}`, state.planStatus ?? 'canceled', state.anchor === undefined ? at(-120) : state.anchor);
    sqlite.raw
      .prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
        VALUES (?, ?, ?, 'token', 'secret', ?)`)
      .run(`acc-${id}`, `channel-${id}`, `作り物の店 ${id}`, id);
  }

  function seedStaff(tenant: string, id: string): void {
    sqlite.raw.prepare(`INSERT INTO staff_members (id, name, role, api_key, tenant_id) VALUES (?, '作り物の担当', 'admin', ?, ?)`)
      .run(id, `key-${id}`, tenant);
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

  async function purgeUntilQuiet(env: { IMAGES?: R2Bucket; DB?: D1Database }, runs = 8) {
    const results = [];
    for (let run = 0; run < runs; run += 1) {
      const result = await processTenantDataPurge({ DB: env.DB ?? sqlite.db, IMAGES: env.IMAGES }, { now: NOW });
      results.push(result);
      if (result.tenants === 0) break;
    }
    return results;
  }

  /** 指定した文を読んだ直後・流す直前に手を差し込む D1。 */
  function watchedDb(hooks: { match: RegExp; afterAll?: () => void; failPrepare?: boolean }[]): D1Database {
    const base = sqlite.db;
    const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => {
      const hook = hooks.find((entry) => entry.match.test(sql));
      if (!hook) return statement;
      return new Proxy(statement, {
        get(target, prop, receiver) {
          if (prop === 'bind') return (...args: unknown[]) => wrap(sql, target.bind(...args));
          if (prop === 'all') {
            return async (...args: unknown[]) => {
              if (hook.failPrepare) throw new Error('D1 unavailable');
              const result = await (target.all as (...a: unknown[]) => Promise<unknown>)(...args);
              hook.afterAll?.();
              return result;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };
    return new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'prepare') return (sql: string) => wrap(sql, target.prepare(sql));
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  test('担当者を消す時、代理ログインの記録をたどって残す監査記録とほかの統括の記録まで消さない', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    seedStaff('ended', 's-ended');
    for (const tenant of ['ended', 'active']) {
      sqlite.raw.prepare(`INSERT INTO impersonation_sessions (id, staff_id, tenant_id) VALUES (?, 's-ended', ?)`).run(`imp-${tenant}`, tenant);
      sqlite.raw.prepare(`INSERT INTO pii_reveal_logs (id, impersonation_session_id, staff_id, tenant_id, reason)
        VALUES (?, ?, 's-ended', ?, '作り物の理由')`).run(`pii-${tenant}`, `imp-${tenant}`, tenant);
    }

    await purgeUntilQuiet({ IMAGES: bucket(new Set()) });

    expect(lastFailure('ended')).toBeNull();
    expect(count('pii_reveal_logs')).toBe(2);
    expect(count('impersonation_sessions', "id = 'imp-active'")).toBe(1);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('運営マスターとその招待は残し、退会した店の担当者のセッションと Stripe 接続は消す', async () => {
    seedTenant('ended');
    seedStaff('ended', 's-pa');
    seedStaff('ended', 's-invited');
    seedStaff('ended', 's-plain');
    sqlite.raw.prepare(`INSERT INTO platform_admins (staff_id) VALUES ('s-pa')`).run();
    sqlite.raw.prepare(`INSERT INTO platform_admin_invites (id, staff_id, email, token_hash, expires_at, created_at)
      VALUES ('inv-1', 's-invited', 'owner@example.invalid', 'hash-1', ?, ?)`).run(NOW, NOW);
    sqlite.raw.prepare(`INSERT INTO admin_sessions (token_hash, staff_id, expires_at) VALUES ('sess-1', 's-plain', ?)`).run(NOW);
    sqlite.raw.prepare(`INSERT INTO booking_payment_connections (line_account_id, provider, provider_account_id, connected_at)
      VALUES ('acc-ended', 'stripe', 'acct_fake01', ?)`).run(NOW);

    await purgeUntilQuiet({ IMAGES: bucket(new Set()) });

    expect(lastFailure('ended')).toBeNull();
    expect(count('platform_admins', "staff_id = 's-pa'")).toBe(1);
    expect(count('platform_admin_invites', "id = 'inv-1'")).toBe(1);
    expect(count('admin_sessions')).toBe(0);
    expect(count('staff_members', "id = 's-plain'")).toBe(0);
    expect(count('booking_payment_connections')).toBe(0);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  function seedImagemaps(tenant: string, rows: number): Set<string> {
    const objects = new Set<string>();
    const insert = sqlite.raw.prepare('INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)');
    for (let index = 0; index < rows; index += 1) {
      const key = `imagemaps/${tenant}/${index}.png`;
      insert.run(`im-${tenant}-${index}`, `acc-${tenant}`, key, NOW);
      objects.add(key);
    }
    return objects;
  }

  test('画像を消している間に別の削除が先の行を消しても、画像を消していない行を消さない', async () => {
    seedTenant('ended');
    const objects = seedImagemaps('ended', 250);
    let other = true;
    const images = bucket(objects, () => {
      if (!other) return;
      other = false;
      // 同時に走ったもう1本が、同じ先頭200行の画像と行を先に消し終えた状態。
      sqlite.raw.prepare(`DELETE FROM imagemap_images WHERE rowid IN (SELECT rowid FROM imagemap_images ORDER BY rowid LIMIT 200)`).run();
    });

    await purgeUntilQuiet({ IMAGES: images });

    expect(count('imagemap_images')).toBe(0);
    expect([...objects]).toEqual([]);
  });

  test('画像を片付けた後で行の鍵が変わっても、新しい鍵の画像を消すまで行を消さない', async () => {
    seedTenant('ended');
    const objects = seedImagemaps('ended', 3);
    let changed = false;
    const images = bucket(objects, () => {
      if (changed) return;
      changed = true;
      sqlite.raw.prepare(`UPDATE imagemap_images SET r2_key = 'imagemaps/ended/new.png' WHERE id = 'im-ended-1'`).run();
      objects.add('imagemaps/ended/new.png');
    });

    await purgeUntilQuiet({ IMAGES: images });

    expect(count('imagemap_images')).toBe(0);
    expect([...objects]).toEqual([]);
  });

  test('読んだ鍵と行の値が合わず1行も消せない時は、同じ所を回り続けずにその回を止める', async () => {
    seedTenant('ended');
    // 文字でない値の鍵は、読んだ値と行の値を突き合わせても一致しない。
    sqlite.raw.prepare('INSERT INTO imagemap_images (id, line_account_id, r2_key, created_at) VALUES (?, ?, ?, ?)')
      .run('im-bin', 'acc-ended', Buffer.from('imagemaps/bin.png'), NOW);

    // 回り続けた時に試験が止まらなくならないよう、流した文の数に天井を付けて数える。
    let prepared = 0;
    const counted = new Proxy(sqlite.db, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            prepared += 1;
            if (prepared > 20_000) throw new Error('too many statements');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const result = await processTenantDataPurge({ DB: counted, IMAGES: bucket(new Set()) }, { now: NOW });

    expect(prepared).toBeLessThan(5_000);
    expect(result.completed).toBe(0);
    expect(count('imagemap_images')).toBe(1);
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NULL")).toBe(1);
  }, 10_000);

  test('ほかの統括がまだ使う画像は消さず、最後に使う行が消える時に消す', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    for (const tenant of ['ended', 'active']) {
      sqlite.raw.prepare(`INSERT INTO rich_menu_groups (id, account_id, name, chat_bar_text, size) VALUES (?, ?, '作り物', 'メニュー', 'large')`)
        .run(`g-${tenant}`, `acc-${tenant}`);
      sqlite.raw.prepare(`INSERT INTO rich_menu_pages (id, group_id, order_index, name, alias_id, image_r2_key) VALUES (?, ?, 0, '作り物', ?, 'shared/richmenu.png')`)
        .run(`p-${tenant}`, `g-${tenant}`, `alias-${tenant}`);
    }
    const objects = new Set(['shared/richmenu.png']);

    await purgeUntilQuiet({ IMAGES: bucket(objects) });
    expect(count('rich_menu_pages', "id = 'p-ended'")).toBe(0);
    expect(count('rich_menu_pages', "id = 'p-active'")).toBe(1);
    expect([...objects]).toEqual(['shared/richmenu.png']);

    sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'canceled', retention_anchor_at = ? WHERE id = 'active'`).run(at(-120));
    await purgeUntilQuiet({ IMAGES: bucket(objects) });
    expect(count('rich_menu_pages')).toBe(0);
    expect([...objects]).toEqual([]);
  });

  test('残した素材と同じ鍵の版を消しても、素材の画像は消さない', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    sqlite.raw.prepare(`INSERT INTO media (id, kind, filename, mime_type, size_bytes, r2_key, line_account_id)
      VALUES ('m-1', 'image', 'a.png', 'image/png', 10, 'media/shared.png', 'acc-ended')`).run();
    sqlite.raw.prepare(`INSERT INTO media_versions (id, media_id, version_no, r2_key, mime_type, size_bytes)
      VALUES ('mv-1', 'm-1', 1, 'media/shared.png', 'image/png', 10)`).run();
    // ほかの統括の公開の記録が素材を指すので、素材の行は残る。
    sqlite.raw.prepare(`INSERT INTO hq_media_publications (id, tenant_id, media_id, r2_key, source_key, size_bytes)
      VALUES ('pub-1', 'active', 'm-1', 'hq/published.png', 'media/shared.png', 10)`).run();
    const objects = new Set(['media/shared.png', 'hq/published.png']);

    await purgeUntilQuiet({ IMAGES: bucket(objects) });

    expect(count('media', "id = 'm-1'")).toBe(1);
    expect(objects.has('media/shared.png')).toBe(true);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('まだ使われているかを確かめる問い合わせが失敗したら、画像も行も消さずに止める', async () => {
    seedTenant('ended');
    const objects = seedImagemaps('ended', 2);
    const images = bucket(objects);
    const db = watchedDb([{ match: /purge_key_use/, failPrepare: true }]);

    const [first] = await purgeUntilQuiet({ IMAGES: images, DB: db }, 1);

    expect(first.completed).toBe(0);
    expect(images.delete).not.toHaveBeenCalled();
    expect(count('imagemap_images')).toBe(2);
    expect(lastFailure('ended')).toMatchObject({ table: 'imagemap_images', failureCode: 'r2_check_failed' });
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NULL")).toBe(1);
  });

  test('鍵を読んだ後に契約へ戻ったら、画像を消さない', async () => {
    seedTenant('ended');
    const objects = seedImagemaps('ended', 1);
    const images = bucket(objects);
    let reactivated = false;
    const db = watchedDb([{
      match: /SELECT imagemap_images\.(rowid|r2_key)/,
      afterAll: () => {
        if (reactivated) return;
        reactivated = true;
        sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'active' WHERE id = 'ended'`).run();
      },
    }]);

    await purgeUntilQuiet({ IMAGES: images, DB: db }, 1);

    expect(reactivated).toBe(true);
    expect(images.delete).not.toHaveBeenCalled();
    expect(count('imagemap_images')).toBe(1);
    expect([...objects]).toEqual(['imagemaps/ended/0.png']);
    expect(count('tenants', "id = 'ended' AND data_purged_at IS NULL")).toBe(1);
  });

  test.each([
    ['UTC 表記で 89日18時間前', at(-89.75), 0],
    ['UTC 表記で 90日と1時間前', at(-90 - 1 / 24), 1],
    ['読めない時刻', '1999/xx/yy', 0],
  ])('解約の起点が %s なら、消すかどうかを正しく決める', async (_name, anchor, expected) => {
    seedTenant('ended', { anchor });
    sqlite.raw.prepare('INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)').run('f-1', 'line-f-1', 'acc-ended');

    const [first] = await purgeUntilQuiet({ IMAGES: bucket(new Set()) }, 1);

    expect(first.tenants).toBe(expected);
    expect(count('friends')).toBe(1 - expected);
  });

  test.each([
    ['UTC 表記で 1時間後に体験が終わる', at(1 / 24), 0],
    ['読めない時刻', 'zzz', 0],
  ])('無料体験の終わりが %s なら、起点を入れない', async (_name, trialEndsAt, expected) => {
    sqlite.raw.prepare(`INSERT INTO tenants (id, name, plan_status, trial_ends_at) VALUES ('trial', '作り物の統括', 'trialing', ?)`).run(trialEndsAt);

    const [first] = await purgeUntilQuiet({ IMAGES: bucket(new Set()) }, 1);

    expect(first.anchoredTrials).toBe(expected);
  });
});
