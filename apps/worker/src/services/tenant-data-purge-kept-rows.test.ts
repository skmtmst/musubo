import { describe, expect, test } from 'vitest';
import {
  PURGE_KEPT_ROWS,
  PURGE_KEY_LEDGER,
  purgeKeptLedgerTables,
  R2_KEY_REFERENCE_COLUMNS,
  RETENTION_TABLES,
  purgeLedgerTables,
} from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge as runTenantDataPurge } from './tenant-data-purge.js';
const processTenantDataPurge = (env: Parameters<typeof runTenantDataPurge>[0], options?: Parameters<typeof runTenantDataPurge>[1]) =>
  runTenantDataPurge({ ...env, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, options);
import { pruneHqMediaCleanupJobs } from './hq-media-cleanup-alerts.js';
import { runHqMediaMaintenance } from './hq-media-maintenance.js';

/*
 * 1社の削除の後に残してよい物は、画像の鍵と持ち主の会社を示す行と、相手の会社の配信に画像を出すのに要る行だけ。
 * それ以外の行は0行、残す行も残してよい列の一覧の外は空でなければならない。
 *
 * 画像の鍵を持つ削除対象の表（台帳）を分類表から全部拾い、所属（scope）と外部キーの親を作り物の行でたどって植える。
 * 鍵は全部、契約中の相手の会社も宛先に入る共有の配信の住所で使う（画像は残る側）。
 * - 1社目の削除の後：植えた1社目の行は、残してよい表の行で残してよい列のほかが空のものを除いて0行。画像は全部残る。
 * - 2社目も消えた後：植えた行も、鍵だけの残置台帳も、画像も全部0。
 * 台帳の表を足すと、ここで自動で植えられて確かめられる（残してよい列の一覧に無ければ赤になる）。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();

/** 削除の後も行を残してよい表と、残してよい列。ほかの列は削除の時に空になる。 */
const KEPT_COLUMNS: Record<string, readonly string[]> = Object.fromEntries(Object.entries(PURGE_KEPT_ROWS).map(([table, rule]) => [table, rule.keep]));

/** 種類によって鍵を持つ列（when 付き）を、鍵を持つ種類にする値。 */
const KEY_KIND: Record<string, Record<string, string>> = {
  media_file_scans: { subject_kind: 'generic_image' },
};

type Row = Record<string, unknown>;
interface Column { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }
interface ForeignKey { id: number; table: string; from: string; to: string | null }
interface Seeded { table: string; where: string; args: unknown[] }

function bucket(objects: Set<string>): R2Bucket {
  return {
    delete: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
  } as unknown as R2Bucket;
}

/** 1社分の作り物の行を、所属と外部キーの親をたどって植える。 */
class Planter {
  private counter = 0;
  private readonly parents = new Map<string, Row>();
  readonly seeded: Seeded[] = [];

  constructor(
    private readonly sqlite: SqliteD1,
    readonly tenant: string,
    readonly store: string,
    private readonly fill: Record<string, readonly string[]>,
  ) {}

  private columns(table: string): Column[] {
    return this.sqlite.raw.prepare(`PRAGMA table_info(${table})`).all() as Column[];
  }

  private foreignKeys(table: string): ForeignKey[][] {
    const rows = this.sqlite.raw.prepare(`PRAGMA foreign_key_list(${table})`).all() as ForeignKey[];
    const groups = new Map<number, ForeignKey[]>();
    for (const row of rows) groups.set(row.id, [...(groups.get(row.id) ?? []), row]);
    return [...groups.values()];
  }

  private withoutRowid(table: string): boolean {
    const row = this.sqlite.raw.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as { sql: string };
    return /WITHOUT\s+ROWID/i.test(row.sql);
  }

  /** 表の行を1つ（その会社の物）。無ければ作る。 */
  parent(table: string, stack: ReadonlySet<string>): Row {
    if (table === 'tenants') return this.sqlite.raw.prepare('SELECT * FROM tenants WHERE id = ?').get(this.tenant) as Row;
    if (table === 'line_accounts') return this.sqlite.raw.prepare('SELECT * FROM line_accounts WHERE id = ?').get(this.store) as Row;
    const known = this.parents.get(table);
    if (known) return known;
    const row = this.insert(table, {}, stack);
    this.parents.set(table, row);
    return row;
  }

  insert(table: string, overrides: Row, stack: ReadonlySet<string> = new Set()): Row {
    const values: Row = { ...overrides };
    const inner = new Set([...stack, table]);
    const scope = RETENTION_TABLES[table]?.scope;
    if (scope && !(scope.column in values)) {
      if (scope.by === 'tenant') values[scope.column] = this.tenant;
      else if (scope.by === 'lineAccount' || scope.by === 'hqMedia') values[scope.column] = this.store;
      else if (scope.by === 'parent' && !inner.has(scope.parent)) values[scope.column] = this.parent(scope.parent, inner)[scope.parentColumn];
    }
    const columns = this.columns(table);
    const notNull = new Set(columns.filter((column) => column.notnull).map((column) => column.name));
    // 必須の親が輪になる時は、その列に作り物の値を入れ、外部キーの確かめを外して植える。
    let unresolved = false;
    for (const group of this.foreignKeys(table)) {
      if (group.every((edge) => edge.from in values)) continue;
      const target = group[0].table;
      const required = group.some((edge) => notNull.has(edge.from));
      const purge = RETENTION_TABLES[target]?.category === 'purge';
      const fixed = target === 'tenants' || target === 'line_accounts';
      // 任意の親は、削除対象の表を2段までたどる（個人情報を持つ親の行が残らないかを確かめる）。必須の親は全部たどる。
      if (!fixed && !required && (!purge || stack.size > 1)) continue;
      if (!fixed && inner.has(target)) {
        if (required) unresolved = true;
        continue;
      }
      const row = this.parent(target, inner);
      for (const edge of group) values[edge.from] ??= row[edge.to ?? 'id'];
    }
    for (const column of columns) {
      if (column.name in values) continue;
      const integer = /INT/i.test(column.type);
      if (column.pk && integer) continue;
      const wanted = column.pk > 0 || (column.notnull && column.dflt_value === null) || this.fill[table]?.includes(column.name);
      if (!wanted) continue;
      this.counter += 1;
      values[column.name] = integer || /REAL|NUM|FLOA|DOUB/i.test(column.type) ? this.counter : `作り物-${this.tenant}-${table}-${column.name}-${this.counter}`;
    }
    const names = Object.keys(values);
    if (unresolved) this.sqlite.raw.pragma('foreign_keys = OFF');
    const info = this.sqlite.raw.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...(names.map((name) => values[name]) as never[]));
    if (unresolved) this.sqlite.raw.pragma('foreign_keys = ON');
    let seeded: Seeded;
    if (this.withoutRowid(table)) {
      const keys = columns.filter((column) => column.pk).map((column) => column.name);
      seeded = { table, where: keys.map((key) => `${key} IS ?`).join(' AND '), args: keys.map((key) => values[key]) };
    } else {
      seeded = { table, where: 'rowid = ?', args: [info.lastInsertRowid] };
    }
    this.seeded.push(seeded);
    return this.sqlite.raw.prepare(`SELECT * FROM ${table} WHERE ${seeded.where}`).get(...(seeded.args as never[])) as Row;
  }
}

interface World {
  sqlite: SqliteD1;
  objects: Set<string>;
  planters: Record<string, Planter>;
  keys: Record<string, string[]>;
  /** 鍵ごとの、鍵を持つ台帳の表。 */
  owners: Record<string, string>;
  /** 会社ごとの、台帳の表ごとに植えた行。 */
  ledgerRows: Record<string, Array<{ table: string; row: Row }>>;
}

/** 会社ごとに、全部の台帳の行（と所属・外部キーの親）を植え、全部の鍵を共有の配信の住所で使う。 */
function plantWorld(companies: string[]): World {
  const sqlite = createTestD1({ foreignKeys: true });
  // 作り物の行は、検査（CHECK）と書き込みの見張り（trigger）を外して植え、植え終えたら見張りを戻してから消す。
  sqlite.raw.pragma('ignore_check_constraints = ON');
  const triggers = sqlite.raw.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger'`).all() as Array<{ name: string; sql: string }>;
  for (const trigger of triggers) sqlite.raw.exec(`DROP TRIGGER ${trigger.name}`);
  const objects = new Set<string>();
  const run = (sql: string, ...args: unknown[]) => sqlite.raw.prepare(sql).run(...(args as never[]));
  const fill = Object.fromEntries(Object.entries(KEPT_COLUMNS).map(([table, keep]) => [
    table,
    (sqlite.raw.prepare(`PRAGMA table_info(${table})`).all() as Column[]).map((column) => column.name).filter((name) => !keep.includes(name)),
  ]));
  const planters: Record<string, Planter> = {};
  const keys: Record<string, string[]> = {};
  const owners: Record<string, string> = {};
  const ledgerRows: Record<string, Array<{ table: string; row: Row }>> = {};
  for (const c of companies) {
    run(`INSERT INTO tenants (id, name, plan_status) VALUES (?, ?, 'canceled')`, c, `作り物の会社 ${c}`);
    const lineAccount: Row = { id: `acc-${c}`, channel_id: `channel-${c}`, tenant_id: c };
    for (const name of ['name', 'channel_access_token', 'channel_secret', ...(fill.line_accounts ?? [])]) lineAccount[name] ??= `作り物-${c}-${name}`;
    lineAccount.channel_id = `channel-${c}`;
    const names = Object.keys(lineAccount);
    run(`INSERT INTO line_accounts (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...names.map((name) => lineAccount[name]));
    const planter = new Planter(sqlite, c, `acc-${c}`, fill);
    planter.seeded.push({ table: 'line_accounts', where: 'id = ?', args: [`acc-${c}`] });
    keys[c] = [];
    ledgerRows[c] = [];
    const keyOf = (table: string, column: string, variant = '') => {
      const key = `ledger/${c}/${table}-${column}${variant}.png`;
      keys[c].push(key);
      owners[key] = table;
      objects.add(key);
      return key;
    };
    for (const table of [...purgeLedgerTables()].sort()) {
      const overrides: Row = { ...(KEY_KIND[table] ?? {}) };
      for (const entry of R2_KEY_REFERENCE_COLUMNS.filter((item) => item.table === table)) {
        const key = keyOf(table, entry.column);
        overrides[entry.column] = entry.json ? JSON.stringify([key]) : key;
      }
      ledgerRows[c].push({ table, row: planter.insert(table, overrides) });
    }
    // 本部のメディア（店に属さず、本部の台帳が持ち主を示す）。
    const hqMedia = planter.insert('media', { line_account_id: null, r2_key: keyOf('media', 'r2_key', '-hq') });
    planter.insert('hq_media', { media_id: hqMedia.id, tenant_id: c, source: 'upload' });
    planters[c] = planter;
  }
  const all = JSON.stringify(companies.map((c) => `acc-${c}`));
  const urls = companies.flatMap((c) => keys[c]).map((key) => ({ type: 'image', originalContentUrl: `https://w.example/images/${key}` }));
  for (const c of companies) {
    run(`INSERT INTO broadcasts (id, title, message_type, message_content, target_type, line_account_id, account_ids)
      VALUES (?, '作り物の配信', 'text', 'test', 'multi-account-dedup', ?, ?)`, `bc-${c}`, `acc-${c}`, all);
    run(`INSERT INTO broadcast_variants (id, broadcast_id, variant_key, messages_json, created_at) VALUES (?, ?, 'A', ?, '2026-05-01')`,
      `v-${c}`, `bc-${c}`, JSON.stringify(urls));
  }
  sqlite.raw.pragma('ignore_check_constraints = OFF');
  for (const trigger of triggers) sqlite.raw.exec(trigger.sql);
  return { sqlite, objects, planters, keys, owners, ledgerRows };
}

function cancel(world: World, c: string, step: number): void {
  world.sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'canceled', retention_anchor_at = ? WHERE id = ?`).run(at(step * 10 - 91), c);
}

async function purgeAt(world: World, step: number): Promise<void> {
  for (let run = 0; run < 3; run += 1) await processTenantDataPurge({ DB: world.sqlite.db, IMAGES: bucket(world.objects) }, { now: at(step * 10) });
}

function remaining(world: World, c: string): Array<{ table: string; row: Row }> {
  return world.planters[c].seeded
    .filter((seeded) => RETENTION_TABLES[seeded.table]?.category === 'purge')
    .map((seeded) => ({ table: seeded.table, row: world.sqlite.raw.prepare(`SELECT * FROM ${seeded.table} WHERE ${seeded.where}`).get(...(seeded.args as never[])) as Row | undefined }))
    .filter((found): found is { table: string; row: Row } => found.row !== undefined);
}

/** 残った行のうち、残してよい表でない物と、残してよい列のほかに中身が残る物。 */
function contentLeft(world: World, c: string): string[] {
  return remaining(world, c).flatMap(({ table, row }) => {
    const keep = KEPT_COLUMNS[table];
    if (!keep) return [`${table}（行が残る）`];
    return Object.entries(row).filter(([name, value]) => !keep.includes(name) && value !== null && value !== '').map(([name]) => `${table}.${name}`);
  });
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

type Comeback = 'none' | 'contract' | 'mark-left' | 'musubo';

/**
 * 最初の会社を契約に戻す。contract は契約の口がする通りに削除の予定と印を空にする。
 * mark-left は印を空にし忘れた口を真似る（運営の免除にして印は残す）。musubo は印を残したまま musubo の契約（無料期間中）を持つ。
 */
function comeBack(world: World, c: string, how: Exclude<Comeback, 'none'>): void {
  const raw = world.sqlite.raw;
  if (how === 'contract') raw.prepare(`UPDATE tenants SET plan_status = 'active', retention_anchor_at = NULL, purge_requested_at = NULL, data_purged_at = NULL WHERE id = ?`).run(c);
  if (how === 'mark-left') raw.prepare(`UPDATE tenants SET plan_status = 'exempt' WHERE id = ?`).run(c);
  if (how === 'musubo') {
    raw.prepare(`INSERT INTO musubo_tenant_billing (tenant_id, pricing_snapshot_json, billing_interval, status, created_at, updated_at)
      VALUES (?, '{}', 'month', 'trialing', '2026-06-02', '2026-06-02')`).run(c);
  }
}

function expectPurged(world: World, c: string): void {
  expect(world.sqlite.raw.prepare('SELECT data_purged_at AS v FROM tenants WHERE id = ?').get(c), c).not.toEqual({ v: null });
  expect(contentLeft(world, c), c).toEqual([]);
}

function expectAllGone(world: World, companies: string[]): void {
  for (const c of companies) expect(remaining(world, c).map(({ table }) => table), c).toEqual([]);
  expect(world.sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${PURGE_KEY_LEDGER}`).get()).toEqual({ n: 0 });
  expect([...world.objects].sort()).toEqual([]);
  expect(world.sqlite.raw.pragma('foreign_key_check')).toEqual([]);
}

const cases = [['a', 'b'], ['a', 'b', 'c']].flatMap((companies) => permutations(companies)).flatMap((order) =>
  (['none', 'contract', 'mark-left', 'musubo'] as const).map((comeback) => ({ order, comeback })));

describe('1社の削除の後は、鍵と会社の識別と配信に要る列のほかは0行か空', () => {
  test('全部の台帳の種類を共有の配信で使う・最初の会社の削除の後に残る物', async () => {
    const world = plantWorld(['a', 'b']);
    cancel(world, 'a', 0);
    cancel(world, 'b', 1);

    await purgeAt(world, 0);
    expectPurged(world, 'a');
    // 画像は相手の会社の配信が使うので全部残る。
    for (const key of [...world.keys.a, ...world.keys.b]) expect(world.objects.has(key), key).toBe(true);
    // 行を残す台帳（配信の口が読む行・鍵の台帳）の行は残り、行を残さない台帳の鍵は統括と鍵だけの残置台帳へ移る。
    for (const { table, row } of world.ledgerRows.a.filter((entry) => purgeKeptLedgerTables().has(entry.table))) {
      expect(world.sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`).get(row.id), table).toEqual({ n: 1 });
    }
    const parked = (world.sqlite.raw.prepare(`SELECT keys_json FROM ${PURGE_KEY_LEDGER} WHERE tenant_id = 'a' AND id LIKE 'tenant-purge:%'`).all() as Array<{ keys_json: string }>)
      .flatMap((row) => JSON.parse(row.keys_json) as string[]);
    expect(parked.sort()).toEqual(world.keys.a.filter((key) => !purgeKeptLedgerTables().has(world.owners[key])).sort());

    await purgeAt(world, 1);
    await purgeAt(world, 2);
    expectPurged(world, 'b');
    expectAllGone(world, ['a', 'b']);
  });

  test.each(cases)('退会の順 $order・最初の会社の復帰 $comeback', async ({ order, comeback }) => {
    const world = plantWorld(order);
    order.forEach((c, index) => cancel(world, c, index));
    const [first, ...rest] = order;

    await purgeAt(world, 0);
    expectPurged(world, first);
    if (comeback !== 'none') comeBack(world, first, comeback);
    for (let step = 1; step < order.length; step += 1) {
      await purgeAt(world, step);
      expectPurged(world, order[step]);
    }
    for (const c of rest) expect(contentLeft(world, c), c).toEqual([]);

    if (comeback === 'none') {
      await purgeAt(world, order.length);
      expectAllGone(world, order);
      return;
    }
    // 契約に戻った会社がいる間は、共有の配信で使う全部の会社の画像が残る（印が残ったままでも）。
    for (const key of order.flatMap((c) => world.keys[c])) expect(world.objects.has(key), key).toBe(true);
    if (comeback !== 'contract') return;
    // もう一度退会すると、その会社の削除と残りの片付けで、最後に全部が0になる。
    cancel(world, first, order.length);
    await purgeAt(world, order.length);
    await purgeAt(world, order.length + 1);
    expectPurged(world, first);
    expectAllGone(world, order);
  });

  test('鍵の残置台帳の行は、本部の画像の片付けの実行・古い予定の剪定のどれにも拾われず、契約に戻っても鍵が残る', async () => {
    const world = plantWorld(['a', 'b']);
    cancel(world, 'a', 0);
    await purgeAt(world, 0);
    const parked = () => (world.sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM ${PURGE_KEY_LEDGER} WHERE tenant_id = 'a' AND id LIKE 'tenant-purge:%'`).get() as { n: number }).n;
    const before = parked();
    expect(before).toBeGreaterThan(0);
    // ずっと前に置かれた行として、契約に戻った統括（片付けを止めない）で、剪定と片付けを回す。
    world.sqlite.raw.prepare(`UPDATE ${PURGE_KEY_LEDGER} SET created_at = '2000-01-01T00:00:00.000Z', next_attempt_at = '2000-01-01T00:00:00.000Z' WHERE tenant_id = 'a'`).run();
    world.sqlite.raw.prepare(`UPDATE tenants SET plan_status = 'exempt', data_purged_at = NULL, retention_anchor_at = NULL WHERE id = 'a'`).run();
    const later = new Date('2030-01-01T00:00:00.000Z');
    await pruneHqMediaCleanupJobs(world.sqlite.db, later);
    for (let run = 0; run < 3; run += 1) await runHqMediaMaintenance({ DB: world.sqlite.db, IMAGES: bucket(world.objects) }, { now: later });
    expect(parked()).toBe(before);
    for (const key of world.keys.a) expect(world.objects.has(key), key).toBe(true);
  });
});
