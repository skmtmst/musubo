import { describe, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge as runTenantDataPurge } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);

/*
 * 複数の会社にまたがる配信・イベント・フォームを、会社が1社ずつ退会して消える順の総当たりで確かめる。
 * - 契約中の会社がいなければ、どの順でも最後に行と画像（R2）が0になる（残り過ぎない）。
 * - 契約中の会社がいれば、共有の行・子・画像は全部残り、退会した会社だけの物は消える（消し過ぎない）。
 * 外部キーを有効にした本物の SQLite に当てる。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

function bucket(objects: Set<string>, failFirst = false): R2Bucket {
  let failed = !failFirst;
  return {
    delete: vi.fn(async (keys: string | string[]) => {
      if (!failed) { failed = true; throw new Error('一時的な失敗'); }
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }),
  } as unknown as R2Bucket;
}

interface World {
  sqlite: SqliteD1;
  objects: Set<string>;
}

/** ended の会社を順に退会させ、live（契約中）がいればその店も一覧に入れる。 */
function seedWorld(ended: string[], live: string | null): World {
  const sqlite = createTestD1({ foreignKeys: true });
  const objects = new Set<string>();
  const run = (sql: string, ...args: unknown[]) => sqlite.raw.prepare(sql).run(...(args as never[]));
  const companies = live ? [...ended, live] : ended;
  for (const company of companies) {
    run(`INSERT INTO tenants (id, name, plan_status, retention_anchor_at) VALUES (?, ?, ?, ?)`,
      company, `作り物の会社 ${company}`, company === live ? 'active' : 'canceled', null);
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES (?, ?, ?, 'token', 'secret', ?)`,
      `acc-${company}`, `channel-${company}`, `作り物の店 ${company}`, company);
    for (const kind of ['ev', 'bc', 'null', 'form', 'own']) {
      const key = `media/${company}/${kind}.png`;
      run(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key) VALUES (?, ?, 'image', 'a.png', 'image/png', 10, ?)`,
        `m-${company}-${kind}`, `acc-${company}`, key);
      objects.add(key);
    }
  }
  const all = JSON.stringify(companies.map((company) => `acc-${company}`));
  const url = (company: string, kind: string) => `https://w.example/images/media/${company}/${kind}.png`;
  for (const company of companies) {
    run(`INSERT INTO events (id, name, line_account_id, target_type, account_ids, og_image_url, current_published_version_id)
      VALUES (?, '作り物の催し', ?, 'multi-account-dedup', ?, ?, ?)`, `ev-${company}`, `acc-${company}`, all, url(company, 'ev'), `evv-${company}`);
    run(`INSERT INTO event_slots (id, event_id, starts_at, ends_at) VALUES (?, ?, '2026-07-01T10:00', '2026-07-01T11:00')`, `slot-${company}`, `ev-${company}`);
    run(`INSERT INTO event_versions (id, event_id, line_account_id, version_number, snapshot_json, approval_deadline_hours, published_at)
      VALUES (?, ?, ?, 1, '{}', 24, '2026-05-01')`, `evv-${company}`, `ev-${company}`, `acc-${company}`);
    run(`INSERT INTO event_payment_settings (event_id, line_account_id, mode, unit_price, updated_by, updated_at)
      VALUES (?, ?, 'onsite', 1000, 'staff', '2026-05-01')`, `ev-${company}`, `acc-${company}`);
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
      VALUES (?, '作り物の配信', 'text', 'test', 'multi-account-dedup', ?, ?)`, `bc-${company}`, `acc-${company}`, all);
    run(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES (?, ?, 'A', ?, '2026-05-01')`,
      `v-${company}`, `bc-${company}`, JSON.stringify([{ type: 'image', originalContentUrl: url(company, 'bc') }]));
    // その会社だけの催し（どの順でも、その会社の削除で消える）。
    run(`INSERT INTO events (id, name, line_account_id, account_ids, og_image_url) VALUES (?, '作り物の自分だけの催し', ?, ?, ?)`,
      `own-${company}`, `acc-${company}`, JSON.stringify([`acc-${company}`]), url(company, 'own'));
  }
  run(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
    VALUES ('bc-null', '作り物の配信', 'text', 'test', 'multi-account-dedup', NULL, ?)`, all);
  run(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES ('v-null', 'bc-null', 'A', ?, '2026-05-01')`,
    JSON.stringify(companies.map((company) => ({ type: 'image', originalContentUrl: url(company, 'null') }))));
  run(`INSERT INTO forms (id, name, og_image_url) VALUES ('f-shared', '作り物のフォーム', ?)`, url(companies[0], 'form'));
  for (const company of companies) run(`INSERT INTO form_accounts (form_id, line_account_id) VALUES ('f-shared', ?)`, `acc-${company}`);
  return { sqlite, objects };
}

function count(world: World, table: string, where = '1 = 1'): number {
  return (world.sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;
}

/** 会社を order の順に1社ずつ退会させる（10日ずつずらし、各回で2回ずつ回す）。flaky は最初の画像の削除を一度失敗させる。 */
async function purgeInOrder(world: World, order: string[], flaky = false): Promise<void> {
  for (const [index, company] of order.entries()) {
    world.sqlite.raw.prepare(`UPDATE tenants SET retention_anchor_at = ? WHERE id = ?`).run(at(index * 10 - 91), company);
  }
  for (let step = 0; step < order.length + 1; step += 1) {
    for (let run = 0; run < 2; run += 1) {
      await processTenantDataPurge({ DB: world.sqlite.db, IMAGES: bucket(world.objects, flaky && step === 0 && run === 0) }, { now: at(step * 10) });
    }
  }
}

const SHARED_TABLES = ['events', 'event_slots', 'event_versions', 'event_payment_settings', 'broadcasts', 'broadcast_variants', 'forms'];

const cases = [
  ...permutations(['a', 'b']).map((order) => ({ order, live: null as string | null, flaky: false })),
  ...permutations(['a', 'b', 'c']).map((order) => ({ order, live: null as string | null, flaky: false })),
  ...permutations(['a', 'b']).map((order) => ({ order, live: 'live', flaky: false })),
  ...permutations(['a', 'b', 'c']).map((order) => ({ order, live: 'live', flaky: false })),
  { order: ['a', 'b'], live: null, flaky: true },
  { order: ['b', 'a', 'c'], live: null, flaky: true },
  { order: ['a', 'b'], live: 'live', flaky: true },
];

describe('複数の会社にまたがる物を、退会の順の総当たりで消す', () => {
  test.each(cases)('退会の順 $order・契約中 $live・途中で止まる $flaky', async ({ order, live, flaky }) => {
    const world = seedWorld(order, live);

    await purgeInOrder(world, order, flaky);

    for (const company of order) {
      expect(world.sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(company), company).not.toEqual({ v: null });
      expect(count(world, 'events', `id = 'own-${company}'`), `own-${company}`).toBe(0);
      expect(world.objects.has(`media/${company}/own.png`), `media/${company}/own.png`).toBe(false);
    }
    expect(world.sqlite.raw.pragma('foreign_key_check')).toEqual([]);
    if (!live) {
      // 残り過ぎない：行も画像も店も0。
      for (const table of [...SHARED_TABLES, 'form_accounts', 'media', 'line_accounts']) expect(count(world, table), table).toBe(0);
      expect([...world.objects]).toEqual([]);
      return;
    }
    // 消し過ぎない：共有の行と子が全部残り、共有の行が使う画像も残る。
    const companies = [...order, live];
    for (const company of companies) {
      expect(count(world, 'events', `id = 'ev-${company}'`), `ev-${company}`).toBe(1);
      expect(count(world, 'event_slots', `event_id = 'ev-${company}'`), `slot-${company}`).toBe(1);
      expect(count(world, 'event_versions', `event_id = 'ev-${company}'`), `evv-${company}`).toBe(1);
      expect(count(world, 'event_payment_settings', `event_id = 'ev-${company}'`), `pay-${company}`).toBe(1);
      expect(count(world, 'broadcasts', `id = 'bc-${company}'`), `bc-${company}`).toBe(1);
      expect(count(world, 'broadcast_variants', `broadcast_id = 'bc-${company}'`), `v-${company}`).toBe(1);
      for (const kind of ['ev', 'bc', 'null']) expect(world.objects.has(`media/${company}/${kind}.png`), `media/${company}/${kind}.png`).toBe(true);
    }
    expect(count(world, 'broadcasts', "id = 'bc-null'")).toBe(1);
    expect(count(world, 'broadcast_variants', "broadcast_id = 'bc-null'")).toBe(1);
    expect(count(world, 'forms', "id = 'f-shared'")).toBe(1);
    expect(world.objects.has(`media/${companies[0]}/form.png`)).toBe(true);
    for (const company of order.slice(1)) expect(world.objects.has(`media/${company}/form.png`), `media/${company}/form.png`).toBe(false);
  }, 120_000);
});

/** 最初の会社を、消し終えた印を残したまま契約に戻す（印を空にし忘れた口を真似る）。 */
const MARK_LEFT_COMEBACKS: Record<string, (world: World, company: string) => void> = {
  '運営の免除に切り替え': (world, company) => {
    world.sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'exempt' WHERE id = ?`).run(company);
  },
  '無料体験をもう一度始める': (world, company) => {
    world.sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'trialing', trial_ends_at = ? WHERE id = ?`).run(at(400), company);
  },
  'musubo の契約が無料期間中': (world, company) => {
    world.sqlite.raw.prepare(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
      VALUES (?, '{}', 'month', 'trialing', ?, ?)`).run(company, at(5), at(5));
  },
};

describe('消し終えた印が残ったまま契約に戻った会社は、生きている会社として扱う', () => {
  test.each(Object.keys(MARK_LEFT_COMEBACKS).flatMap((how) => [['a', 'b'], ['b', 'a']].map((order) => ({ how, order }))))(
    '$how・退会の順 $order', async ({ how, order }) => {
      const world = seedWorld(order, null);
      const [first, second] = order;
      world.sqlite.raw.prepare(`UPDATE tenants SET retention_anchor_at = ? WHERE id = ?`).run(at(-91), first);
      for (let run = 0; run < 2; run += 1) await processTenantDataPurge({ DB: world.sqlite.db, IMAGES: bucket(world.objects) }, { now: at(0) });
      expect(world.sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(first)).not.toEqual({ v: null });

      MARK_LEFT_COMEBACKS[how](world, first);
      world.sqlite.raw.prepare(`UPDATE tenants SET retention_anchor_at = ? WHERE id = ?`).run(at(-81), second);
      for (let run = 0; run < 3; run += 1) await processTenantDataPurge({ DB: world.sqlite.db, IMAGES: bucket(world.objects) }, { now: at(10) });
      expect(world.sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(second)).not.toEqual({ v: null });

      // 共有のイベントとその版・支払いの設定・配信は、戻った会社のために全部残り、使う画像も残る。
      for (const company of order) {
        expect(count(world, 'events', `id = 'ev-${company}'`), `ev-${company}`).toBe(1);
        expect(count(world, 'event_versions', `event_id = 'ev-${company}'`), `evv-${company}`).toBe(1);
        expect(count(world, 'event_payment_settings', `event_id = 'ev-${company}'`), `pay-${company}`).toBe(1);
        expect(count(world, 'broadcasts', `id = 'bc-${company}'`), `bc-${company}`).toBe(1);
        for (const kind of ['ev', 'bc', 'null']) expect(world.objects.has(`media/${company}/${kind}.png`), `media/${company}/${kind}.png`).toBe(true);
      }
      expect(count(world, 'broadcasts', "id = 'bc-null'")).toBe(1);
      expect(world.sqlite.raw.pragma('foreign_key_check')).toEqual([]);
    }, 120_000);
});

describe('旧プランの状態は解約でも、musubo の契約が続く会社', () => {
  test.each(['awaiting_first_line', 'trialing', 'active', 'past_due'])('musubo の契約が %s なら、保存期限を過ぎても自分のデータを消さず、無料体験切れの起点も入れない', async (status) => {
    const sqlite = createTestD1({ foreignKeys: true });
    const run = (sql: string, ...args: unknown[]) => sqlite.raw.prepare(sql).run(...(args as never[]));
    run(`INSERT INTO tenants (id, name, plan_key, plan_status, retention_anchor_at) VALUES ('live', '作り物の会社', 'standard', 'canceled', ?)`, at(-200));
    run(`INSERT INTO tenants (id, name, plan_status, trial_ends_at) VALUES ('trial', '作り物の会社', 'trialing', ?)`, at(-200));
    for (const tenant of ['live', 'trial']) {
      run(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
        VALUES (?, '{}', 'month', ?, '2026-01-01', '2026-01-01')`, tenant, status);
      run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES (?, ?, '作り物の店', 'token', 'secret', ?)`,
        `acc-${tenant}`, `channel-${tenant}`, tenant);
      run(`INSERT INTO friends (id, line_user_id, line_account_id) VALUES (?, ?, ?)`, `f-${tenant}`, `line-${tenant}`, `acc-${tenant}`);
    }
    const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: bucket(new Set()) }, { now: at(0) });
    expect(result).toMatchObject({ anchoredTrials: 0, tenants: 0, completed: 0 });
    expect(sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM friends`).get()).toEqual({ n: 2 });
    expect(sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM line_accounts WHERE tenant_id IN ('live', 'trial')`).get()).toEqual({ n: 2 });
    expect(sqlite.raw.prepare(`SELECT id, retention_anchor_at, data_purged_at FROM tenants WHERE id IN ('live', 'trial') ORDER BY id`).all())
      .toEqual([{ id: 'live', retention_anchor_at: at(-200), data_purged_at: null }, { id: 'trial', retention_anchor_at: null, data_purged_at: null }]);
  });
});
