import { MULTI_ACCOUNT_SCOPES, RETENTION_FOREIGN_KEYS, RETENTION_TABLES, SHARED_PARENT_SCOPES, type RetentionScope } from '@line-crm/db';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { MEDIA_REFERENCE_SOURCES } from '../features/media/index.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge as runTenantDataPurge, PURGE_URL_REFERENCES } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);

/*
 * 複数の統括にまたがって残る行（共有の配信・イベント・フォームと、その子）を、退会後の削除が
 * 行ごと残し、住所で使う画像の実体（R2）も残すこと。外部キーを有効にした本物の SQLite に当てる。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();
const NOW = at(0);

function bucket(objects: Set<string>): R2Bucket {
  return {
    delete: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }),
  } as unknown as R2Bucket;
}

describe('複数の統括にまたがって残る行と、その画像', () => {
  let sqlite: SqliteD1;

  beforeEach(() => {
    sqlite = createTestD1({ foreignKeys: true });
  });

  function seedTenant(id: string, state: { planStatus?: string; anchor?: string | null; purgeRequestedAt?: string | null; purgedAt?: string } = {}): void {
    sqlite.raw
      .prepare(`INSERT INTO tenants (id, name, plan_status, retention_anchor_at, purge_requested_at, data_purged_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, `作り物の統括 ${id}`, state.planStatus ?? 'canceled',
        state.anchor === undefined ? at(-120) : state.anchor, state.purgeRequestedAt ?? null, state.purgedAt ?? null);
    sqlite.raw
      .prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
        VALUES (?, ?, ?, 'token', 'secret', ?)`)
      .run(`acc-${id}`, `channel-${id}`, `作り物の店 ${id}`, id);
  }

  function seedMedia(id: string, key: string, tenant = 'ended'): void {
    sqlite.raw.prepare(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key)
      VALUES (?, ?, 'image', 'a.png', 'image/png', 10, ?)`).run(id, `acc-${tenant}`, key);
  }

  function seedBroadcast(id: string, lineAccountId: string | null, accounts: string[], content = 'test'): void {
    sqlite.raw.prepare(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
      VALUES (?, '作り物の配信', 'text', ?, 'multi-account-dedup', ?, ?)`).run(id, content, lineAccountId, JSON.stringify(accounts));
  }

  function seedEvent(id: string, lineAccountId: string, accounts: string[], ogImageUrl: string | null = null): void {
    sqlite.raw.prepare(`INSERT INTO events (id, name, line_account_id, target_type, account_ids, og_image_url)
      VALUES (?, '作り物の催し', ?, 'multi-account-dedup', ?, ?)`).run(id, lineAccountId, JSON.stringify(accounts), ogImageUrl);
    sqlite.raw.prepare(`INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity)
      VALUES (?, ?, '2026-07-01T10:00', '2026-07-01T11:00', 10)`).run(`slot-${id}`, id);
  }

  function count(table: string, where = '1 = 1', ...args: unknown[]): number {
    return (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...(args as never[])) as { n: number }).n;
  }

  function failures(tenant: string): unknown[] {
    return sqlite.raw.prepare(`SELECT after_json FROM audit_events WHERE action = 'tenant_data.purge_failed' AND tenant_id = ?`).all(tenant);
  }

  async function purge(objects: Set<string>, runs = 3): Promise<void> {
    for (let run = 0; run < runs; run += 1) await processTenantDataPurge({ DB: sqlite.db, IMAGES: bucket(objects) }, { now: NOW });
  }

  test('残る共有の配信の子（文面の候補）が住所で使う画像は、R2 から消さない', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    seedMedia('m-variant', 'media/ended/variant-only.png');
    seedMedia('m-own', 'media/ended/own.png');
    seedBroadcast('b-shared', null, ['acc-ended', 'acc-active']);
    sqlite.raw.prepare(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at)
      VALUES ('v-shared', 'b-shared', 'A', ?, ?)`).run(JSON.stringify([{ type: 'image', originalContentUrl: 'https://w.example/images/media/ended/variant-only.png' }]), NOW);
    const objects = new Set(['media/ended/variant-only.png', 'media/ended/own.png']);

    await purge(objects);

    expect(failures('ended')).toEqual([]);
    expect(count('broadcasts', "id = 'b-shared'")).toBe(1);
    expect(count('broadcast_variants', "id = 'v-shared'")).toBe(1);
    expect([...objects]).toEqual(['media/ended/variant-only.png']);
  });

  test('退会した会社の店が主でも、契約中の別の会社の店が入った配信・イベントは子と画像ごと残す', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    seedMedia('m-bc', 'media/ended/bc.png');
    seedMedia('m-ev', 'media/ended/ev.png');
    seedBroadcast('b-mixed', 'acc-ended', ['acc-ended', 'acc-active'], 'https://w.example/images/media%2Fended%2Fbc.png');
    sqlite.raw.prepare(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at)
      VALUES ('v-mixed', 'b-mixed', 'A', '[]', ?)`).run(NOW);
    seedEvent('e-mixed', 'acc-ended', ['acc-ended', 'acc-active'], 'https://w.example/images/media/ended/ev.png');
    seedBroadcast('b-own', 'acc-ended', ['acc-ended']);
    seedEvent('e-own', 'acc-ended', ['acc-ended']);
    const objects = new Set(['media/ended/bc.png', 'media/ended/ev.png']);

    await purge(objects);

    expect(failures('ended')).toEqual([]);
    expect(count('broadcasts', "id = 'b-mixed'")).toBe(1);
    expect(count('broadcast_variants', "id = 'v-mixed'")).toBe(1);
    expect(count('events', "id = 'e-mixed'")).toBe(1);
    expect(count('event_slots', "event_id = 'e-mixed'")).toBe(1);
    expect(count('broadcasts', "id = 'b-own'")).toBe(0);
    expect(count('events', "id = 'e-own'")).toBe(0);
    expect(count('event_slots', "event_id = 'e-own'")).toBe(0);
    expect([...objects].sort()).toEqual(['media/ended/bc.png', 'media/ended/ev.png']);
    expect(sqlite.raw.pragma('foreign_key_check')).toEqual([]);
  });

  test('契約中の会社だけの催しや、まだ指されているので残す退会した会社の催しが住所で使う画像は、R2 から消さない', async () => {
    seedTenant('ended');
    seedTenant('active', { planStatus: 'active', anchor: null });
    seedMedia('m-used', 'media/ended/used-by-active.png');
    seedMedia('m-kept', 'media/ended/kept-event.png');
    // 契約中の会社だけの催しが、退会した会社の画像を住所で使う。
    seedEvent('e-active', 'acc-active', ['acc-active'], 'https://w.example/images/media/ended/used-by-active.png');
    // 退会した会社だけの催しを、契約中の会社のお客さまの予約が指していて、催しは残る。
    seedEvent('e-kept', 'acc-ended', ['acc-ended'], 'https://w.example/images/media/ended/kept-event.png');
    sqlite.raw.prepare(`INSERT INTO friends (id, line_user_id, line_account_id) VALUES ('fr-active', 'U-active', 'acc-active')`).run();
    sqlite.raw.prepare(`INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, status, requested_at)
      VALUES ('bk-active', 'acc-active', 'e-kept', 'slot-e-kept', 'fr-active', 'confirmed', ?)`).run(NOW);
    const objects = new Set(['media/ended/used-by-active.png', 'media/ended/kept-event.png']);

    await purge(objects);

    expect(failures('ended')).toEqual([]);
    expect(count('events', "id IN ('e-active', 'e-kept')")).toBe(2);
    expect([...objects].sort()).toEqual(['media/ended/kept-event.png', 'media/ended/used-by-active.png']);
  });

  test('ほかに入っている店が、消し終えた会社の店か、もう無い店だけなら、配信・イベントも消す', async () => {
    seedTenant('ended');
    seedTenant('gone', { purgedAt: at(-10) });
    seedBroadcast('b-gone', 'acc-ended', ['acc-ended', 'acc-gone', 'acc-missing']);
    seedBroadcast('b-null-gone', null, ['acc-ended', 'acc-gone']);
    seedEvent('e-gone', 'acc-ended', ['acc-ended', 'acc-gone', 'acc-missing']);

    await purge(new Set());

    expect(failures('ended')).toEqual([]);
    expect(count('broadcasts', "id IN ('b-gone', 'b-null-gone')")).toBe(0);
    expect(count('events', "id = 'e-gone'")).toBe(0);
  });

  test('監査の理由は、早期削除の要請が来ている時だけ immediate、未来・読めない要請のまま保存期限で消す時は expired', async () => {
    seedTenant('future', { purgeRequestedAt: '2099-01-01T00:00:00+09:00' });
    seedTenant('broken', { purgeRequestedAt: 'not-a-date' });
    seedTenant('asked', { anchor: at(-1), purgeRequestedAt: at(-1) });
    seedTenant('both', { purgeRequestedAt: at(-1) });
    seedTenant('plain');

    await purge(new Set(), 2);

    const reasons = Object.fromEntries((sqlite.raw.prepare('SELECT tenant_id, reason FROM tenant_data_purge_audit').all() as
      Array<{ tenant_id: string; reason: string }>).map((row) => [row.tenant_id, row.reason]));
    expect(reasons).toEqual({ future: 'expired', broken: 'expired', asked: 'immediate', both: 'immediate', plain: 'expired' });
  });
});

/** 分類表の親子のたどり方だけから、複数の統括にまたがって残り得る表（共有の根と、その子孫）を求める。 */
function sharedDescendants(): Set<string> {
  const roots = new Set([...SHARED_PARENT_SCOPES, ...Object.keys(MULTI_ACCOUNT_SCOPES)]);
  const found = new Set<string>();
  for (const table of Object.keys(RETENTION_TABLES)) {
    const seen = new Set<string>();
    let current: string | undefined = table;
    while (current && !seen.has(current)) {
      if (roots.has(current)) { found.add(table); break; }
      seen.add(current);
      const scope: RetentionScope | undefined = RETENTION_TABLES[current]?.scope;
      current = scope?.by === 'parent' ? scope.parent : undefined;
    }
  }
  return found;
}

describe('住所で画像を使う列の確かめ漏れ', () => {
  const urlTables = new Set(MEDIA_REFERENCE_SOURCES.filter((source) => (source.text?.length ?? 0) + (source.coveredText?.length ?? 0) > 0)
    .map((source) => source.table));
  const checked = new Map(PURGE_URL_REFERENCES.checked.map((entry) => [entry.table, entry]));

  test('共有して残り得る表で住所を持つ物は、全て残る行を確かめる', () => {
    const shared = [...sharedDescendants()].filter((table) => RETENTION_TABLES[table]?.category === 'purge' && urlTables.has(table)).sort();
    expect(shared).toEqual(['broadcast_variants', 'broadcasts', 'events', 'form_versions', 'forms']);
    for (const table of shared) expect(checked.get(table)?.rows, table).toBeTruthy();
  });

  test('複数の店を持つ住所の元（accountIds）は、残す記録・基盤か、共有の根かその子孫', () => {
    const descendants = sharedDescendants();
    for (const source of MEDIA_REFERENCE_SOURCES.filter((entry) => entry.accountIds)) {
      const category = RETENTION_TABLES[source.table]?.category;
      expect(category !== 'purge' || descendants.has(source.table), source.table).toBe(true);
    }
  });

  test('確かめない表は、統括ごとに消え、共有の根の子孫ではない', () => {
    const descendants = sharedDescendants();
    for (const table of PURGE_URL_REFERENCES.unchecked) {
      expect(RETENTION_TABLES[table]?.category, table).toBe('purge');
      expect(descendants.has(table), table).toBe(false);
    }
  });

  test('共有して残り得る行を外部キーで指すだけの子は、自分の持ち主で消え、その一覧を固定する', () => {
    // 親の行が残っても、子の行は子の持ち主（店・ウェビナー）の統括が消える時だけ消える。増えたらここで決め直す。
    const descendants = sharedDescendants();
    const viaShared = [...new Set(RETENTION_FOREIGN_KEYS
      .filter((edge) => descendants.has(edge.parent) && !descendants.has(edge.child)
        && RETENTION_TABLES[edge.child]?.category === 'purge' && urlTables.has(edge.child))
      .map((edge) => edge.child))].sort();
    expect(viaShared).toEqual(['webinar_ctas', 'webinar_editor_settings']);
    for (const table of viaShared) expect(PURGE_URL_REFERENCES.unchecked, table).toContain(table);
  });

  test('住所で画像を使う列の数（増えたら、確かめるかどうかをここで決め直す）', () => {
    const checkedColumns = PURGE_URL_REFERENCES.checked.reduce((sum, entry) => sum + entry.columns.length, 0);
    expect({ tables: PURGE_URL_REFERENCES.checked.length + PURGE_URL_REFERENCES.unchecked.length, checkedColumns, urlTables: urlTables.size })
      .toEqual({ tables: 71, checkedColumns: 29, urlTables: 71 });
  });
});
