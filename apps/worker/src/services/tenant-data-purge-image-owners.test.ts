import { describe, expect, test } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge as runTenantDataPurge } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);

/*
 * 画像の持ち方（台帳の種類）ごとに、複数の会社が共有する配信の住所で使われた画像が、退会の順と途中の復帰の総当たりで
 * 消し過ぎず・残り過ぎないかを確かめる。
 * 台帳の種類は、持ち主の統括をたどる道の全部：店のメディア（店）・本部のメディア（本部の台帳）・メディアの版（親→本部の台帳）・
 * 問い合わせの添付（統括の列）・問い合わせの返信の添付（親→統括の列）・リッチメニューの画像（親→親→店）。
 * メディアの行は配信の口が読むので残し、ほかの台帳の行は消して、まだ使われる鍵だけを統括と鍵の残置台帳へ移す。
 * - 契約中の会社がいなくなれば、最後に台帳の行・残置台帳・店・本部の台帳・画像（R2）が全部0になる。
 * - 途中で契約に戻った会社がいる間は、共有の配信も、そこで使う画像も残る。消し終えた印が残ったまま戻っても同じ。
 * 外部キーを有効にした本物の SQLite に当てる。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

function bucket(objects: Set<string>): R2Bucket {
  return {
    delete: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
  } as unknown as R2Bucket;
}

/** 台帳の種類ごとの、画像の鍵と配信に書く住所。 */
const KINDS = {
  store: { key: (c: string) => `media/${c}/store.png`, url: (c: string) => `https://w.example/images/media/${c}/store.png` },
  hq: { key: (c: string) => `private/hq-media/${c}/hq.png`, url: (c: string) => `https://w.example/images/hq-media/${c}/hq.png` },
  version: { key: (c: string) => `media/${c}/v1.png`, url: (c: string) => `https://w.example/images/media/${c}/v1.png` },
  request: { key: (c: string) => `support/${c}/req.png`, url: (c: string) => `https://w.example/images/support/${c}/req.png` },
  message: { key: (c: string) => `support/${c}/msg.png`, url: (c: string) => `https://w.example/images/support/${c}/msg.png` },
  richMenu: { key: (c: string) => `richmenu/${c}/p.png`, url: (c: string) => `https://w.example/images/richmenu/${c}/p.png` },
} as const;
const SHARED_KINDS = Object.keys(KINDS) as Array<keyof typeof KINDS>;
const LEDGERS = ['media', 'media_versions', 'hq_media', 'hq_support_requests', 'hq_support_messages', 'rich_menu_pages', 'rich_menu_groups', 'line_accounts', 'hq_media_cleanup_jobs'];

interface World {
  sqlite: SqliteD1;
  objects: Set<string>;
}

function seedWorld(companies: string[]): World {
  const sqlite = createTestD1({ foreignKeys: true });
  const objects = new Set<string>();
  const run = (sql: string, ...args: unknown[]) => sqlite.raw.prepare(sql).run(...(args as never[]));
  const all = JSON.stringify(companies.map((c) => `acc-${c}`));
  for (const c of companies) {
    run(`INSERT INTO tenants (id, name, plan_status) VALUES (?, ?, 'canceled')`, c, `作り物の会社 ${c}`);
    run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES (?, ?, ?, 'token', 'secret', ?)`,
      `acc-${c}`, `channel-${c}`, `作り物の店 ${c}`, c);
    const media = (id: string, account: string | null, key: string) => {
      run(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key) VALUES (?, ?, 'image', 'a.png', 'image/png', 10, ?)`, id, account, key);
      objects.add(key);
    };
    media(`m-${c}-store`, `acc-${c}`, KINDS.store.key(c));
    media(`m-${c}-hq`, null, KINDS.hq.key(c));
    run(`INSERT INTO hq_media (id, tenant_id, media_id, source) VALUES (?, ?, ?, 'upload')`, `hm-${c}`, c, `m-${c}-hq`);
    // 版の元のメディア（住所では使わない）。版が残る間は持ち主をたどるために残る。
    media(`m-${c}-base`, null, `private/hq-media/${c}/base.png`);
    run(`INSERT INTO hq_media (id, tenant_id, media_id, source) VALUES (?, ?, ?, 'upload')`, `hm-${c}-base`, c, `m-${c}-base`);
    run(`INSERT INTO media_versions (id, media_id, version_no, r2_key, mime_type, size_bytes) VALUES (?, ?, 1, ?, 'image/png', 10)`,
      `mv-${c}`, `m-${c}-base`, KINDS.version.key(c));
    objects.add(KINDS.version.key(c));
    run(`INSERT INTO hq_support_requests (id, tenant_id, kind, subject, body, attachment_keys) VALUES (?, ?, 'usage', '作り物の件名', '作り物の本文', ?)`,
      `req-${c}`, c, JSON.stringify([KINDS.request.key(c)]));
    objects.add(KINDS.request.key(c));
    run(`INSERT INTO hq_support_messages (id, request_id, author_kind, body, attachment_keys) VALUES (?, ?, 'ops', '作り物の返信', ?)`,
      `msg-${c}`, `req-${c}`, JSON.stringify([KINDS.message.key(c)]));
    objects.add(KINDS.message.key(c));
    run(`INSERT INTO rich_menu_groups (id, account_id, name, chat_bar_text, size) VALUES (?, ?, '作り物のメニュー', 'メニュー', 'large')`, `rmg-${c}`, `acc-${c}`);
    run(`INSERT INTO rich_menu_pages (id, group_id, order_index, name, alias_id, image_r2_key) VALUES (?, ?, 0, '作り物のページ', ?, ?)`,
      `rmp-${c}`, `rmg-${c}`, `alias-${c}`, KINDS.richMenu.key(c));
    objects.add(KINDS.richMenu.key(c));
    // その会社だけの画像（どこからも使われない）。その会社の削除で消える。
    media(`m-${c}-own`, `acc-${c}`, `media/${c}/own.png`);
  }
  for (const c of companies) {
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
      VALUES (?, '作り物の配信', 'text', 'test', 'multi-account-dedup', ?, ?)`, `bc-${c}`, `acc-${c}`, all);
    run(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES (?, ?, 'A', ?, '2026-05-01')`,
      `v-${c}`, `bc-${c}`, JSON.stringify(SHARED_KINDS.map((kind) => ({ type: 'image', originalContentUrl: KINDS[kind].url(c) }))));
  }
  return { sqlite, objects };
}

function count(world: World, table: string, where = '1 = 1'): number {
  return (world.sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;
}

type Comeback = 'none' | 'contract' | 'mark-left';

/** 会社 c を退会させ、step の回で保存期限が切れるようにする。 */
function cancel(world: World, c: string, step: number): void {
  world.sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'canceled', retention_anchor_at = ? WHERE id = ?`).run(at(step * 10 - 91), c);
}

/**
 * 契約に戻す。contract は契約の口がする通りに削除の予定と印を空にする。
 * mark-left は印を空にし忘れた口を真似る（運営の免除に切り替えて印は残す）。
 */
function comeBack(world: World, c: string, how: Exclude<Comeback, 'none'>): void {
  const sql = how === 'contract'
    ? `UPDATE tenants SET plan_status = 'active', retention_anchor_at = NULL, purge_requested_at = NULL, data_purged_at = NULL WHERE id = ?`
    : `UPDATE tenants SET plan_status = 'exempt', trial_ends_at = NULL WHERE id = ?`;
  world.sqlite.raw.prepare(sql).run(c);
}

async function purgeAt(world: World, step: number): Promise<void> {
  for (let run = 0; run < 3; run += 1) await processTenantDataPurge({ DB: world.sqlite.db, IMAGES: bucket(world.objects) }, { now: at(step * 10) });
}

function expectSharedKept(world: World, companies: string[]): void {
  for (const c of companies) {
    expect(count(world, 'broadcasts', `id = 'bc-${c}'`), `bc-${c}`).toBe(1);
    expect(count(world, 'broadcast_variants', `broadcast_id = 'bc-${c}'`), `v-${c}`).toBe(1);
    for (const kind of SHARED_KINDS) expect(world.objects.has(KINDS[kind].key(c)), KINDS[kind].key(c)).toBe(true);
  }
}

function expectAllGone(world: World): void {
  for (const table of [...LEDGERS, 'broadcasts', 'broadcast_variants']) expect(count(world, table), table).toBe(0);
  expect([...world.objects]).toEqual([]);
}

const cases = [['a', 'b'], ['a', 'b', 'c']].flatMap((companies) => permutations(companies)).flatMap((order) =>
  (['none', 'contract', 'mark-left'] as const).map((comeback) => ({ order, comeback })));

describe('画像の持ち方 × 退会の順 × 途中の復帰', () => {
  test.each(cases)('退会の順 $order・最初の会社の復帰 $comeback', async ({ order, comeback }) => {
    const world = seedWorld(order);
    order.forEach((c, index) => cancel(world, c, index));

    await purgeAt(world, 0);
    const [first, ...rest] = order;
    expect(world.sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(first)).not.toEqual({ v: null });
    expect(world.objects.has(`media/${first}/own.png`)).toBe(false);
    // 最初の会社のメディアの行は、共有の配信が住所で使い、配信の口が読むので残り、持ち主をたどる店・本部の台帳も残る。
    // 問い合わせ・リッチメニューの行は消え、まだ使われる鍵だけが統括と鍵の残置台帳へ移る。
    expectSharedKept(world, order);
    expect(count(world, 'hq_media', `id = 'hm-${first}'`)).toBe(1);
    expect(count(world, 'hq_support_requests', `id = 'req-${first}'`)).toBe(0);
    expect(count(world, 'rich_menu_groups', `id = 'rmg-${first}'`)).toBe(0);
    const parked = (world.sqlite.raw.prepare(`SELECT keys_json FROM hq_media_cleanup_jobs WHERE tenant_id = ?`).all(first) as Array<{ keys_json: string }>)
      .flatMap((row) => JSON.parse(row.keys_json) as string[]);
    expect(parked.sort()).toEqual([KINDS.message.key(first), KINDS.request.key(first), KINDS.richMenu.key(first)].sort());

    if (comeback !== 'none') comeBack(world, first, comeback);
    for (let step = 1; step < order.length; step += 1) await purgeAt(world, step);
    for (const c of rest) expect(world.sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(c), c).not.toEqual({ v: null });
    expect(world.sqlite.raw.pragma('foreign_key_check')).toEqual([]);

    if (comeback === 'none') {
      await purgeAt(world, order.length);
      expectAllGone(world);
      return;
    }
    // 契約に戻った会社がいる間は、共有の配信も、そこで使う全部の会社の画像も残る（印が残ったままでも）。
    expectSharedKept(world, order);
    if (comeback === 'mark-left') return;

    // もう一度退会すると、その会社の削除と残りの片付けで、最後に全部が0になる。
    cancel(world, first, order.length);
    await purgeAt(world, order.length);
    await purgeAt(world, order.length + 1);
    expectAllGone(world);
  });
});

describe('店も本部のメディアも残らず、問い合わせの添付の鍵だけが残置台帳に残る会社', () => {
  test.each([['a', 'b'], ['b', 'a']])('問い合わせの添付だけを共有の配信で使う・退会の順 %s→%s', async (first, second) => {
    const sqlite = createTestD1({ foreignKeys: true });
    const objects = new Set<string>();
    const run = (sql: string, ...args: unknown[]) => sqlite.raw.prepare(sql).run(...(args as never[]));
    const world = { sqlite, objects };
    const companies = [first, second];
    const all = JSON.stringify(companies.map((c) => `acc-${c}`));
    for (const c of companies) {
      run(`INSERT INTO tenants (id, name, plan_status) VALUES (?, ?, 'canceled')`, c, `作り物の会社 ${c}`);
      run(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES (?, ?, ?, 'token', 'secret', ?)`,
        `acc-${c}`, `channel-${c}`, `作り物の店 ${c}`, c);
      run(`INSERT INTO hq_support_requests (id, tenant_id, kind, subject, body, attachment_keys) VALUES (?, ?, 'usage', '作り物の件名', '作り物の本文', ?)`,
        `req-${c}`, c, JSON.stringify([KINDS.request.key(c)]));
      objects.add(KINDS.request.key(c));
    }
    for (const c of companies) {
      run(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
        VALUES (?, '作り物の配信', 'text', 'test', 'multi-account-dedup', ?, ?)`, `bc-${c}`, `acc-${c}`, all);
      run(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES (?, ?, 'A', ?, '2026-05-01')`,
        `v-${c}`, `bc-${c}`, JSON.stringify([{ type: 'image', originalContentUrl: KINDS.request.url(c) }]));
    }
    cancel(world, first, 0);
    cancel(world, second, 1);
    await purgeAt(world, 0);
    // 最初の会社の店と問い合わせは消え、問い合わせの添付の鍵だけが統括と鍵の残置台帳に残る。
    expect(count(world, 'line_accounts', `tenant_id = '${first}'`)).toBe(0);
    expect(count(world, 'hq_support_requests', `id = 'req-${first}'`)).toBe(0);
    expect(count(world, 'hq_media_cleanup_jobs', `tenant_id = '${first}'`)).toBe(1);
    await purgeAt(world, 1);
    await purgeAt(world, 2);
    for (const table of ['hq_support_requests', 'hq_media_cleanup_jobs', 'line_accounts', 'broadcasts', 'broadcast_variants']) expect(count(world, table), table).toBe(0);
    expect([...objects]).toEqual([]);
  });
});
