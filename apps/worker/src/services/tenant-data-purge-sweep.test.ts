import { listTestR2Objects } from '../test-utils/r2-list.js';
import { describe, expect, test, vi } from 'vitest';
import {
  R2_KEY_REFERENCE_COLUMNS,
  RETENTION_FOREIGN_KEYS,
  RETENTION_TABLES,
  purgeTablesChildFirst,
  tenantScopeCondition,
  type R2KeyColumn,
} from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

/*
 * 削除対象の全ての表（645表）に、退会した統括2つ・契約中（削除要請だけ残る）・保存期限前の
 * 4つの統括の行を作り、「消しすぎ・消し残し・止まる」の3つを機械で数える。
 *
 * - 共有: 画像の鍵は「退会した統括と残る統括で共有」「退会した2つの統括で共有」に振り分ける。
 *   回答フォームは「退会した統括と契約中の統括」「退会した2つの統括」で共有する。
 *   全体の設定と共有フォームは、退会した統括の画像を住所で使う。
 * - 流し方: 順番に1本ずつ／2本を同時に（読み書きの順をばらばらにする）／途中で DB と R2 を失敗させる。
 *
 * 表や外部キーが migration で増えても、この試験は自動でそれを含む。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const at = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();
const NOW = at(0);

const TENANTS = {
  endedA: { planStatus: 'canceled', anchor: at(-200), requested: null },
  endedB: { planStatus: 'canceled', anchor: at(-150), requested: null },
  active: { planStatus: 'active', anchor: null, requested: at(-1) },
  retained: { planStatus: 'canceled', anchor: at(-10), requested: null },
} as const;
type Tenant = keyof typeof TENANTS;
const ENDED: Tenant[] = ['endedA', 'endedB'];
const ALL = Object.keys(TENANTS) as Tenant[];

/** shared は、統括をまたいだフォームの子として作った行（行が消えた後も、どちらのフォームの子かを覚えておく）。 */
interface Seeded { table: string; rowid: number; tenant: Tenant; shared?: 'sf-active' | 'sf-ended' }
interface ColumnInfo { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }

const KEYS_BY_TABLE = R2_KEY_REFERENCE_COLUMNS.reduce<Record<string, Array<R2KeyColumn & { index: number }>>>((acc, entry, index) => {
  (acc[entry.table] ??= []).push({ ...entry, index });
  return acc;
}, {});

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

class Seeder {
  private counter = 0;
  private readonly columnsCache = new Map<string, ColumnInfo[]>();
  private readonly parents = new Map<string, Record<string, unknown>>();
  readonly rows: Seeded[] = [];

  constructor(private readonly sqlite: SqliteD1) {}

  columns(table: string): ColumnInfo[] {
    let cached = this.columnsCache.get(table);
    if (!cached) {
      cached = this.sqlite.raw.prepare(`PRAGMA table_info("${table}")`).all() as ColumnInfo[];
      this.columnsCache.set(table, cached);
    }
    return cached;
  }

  /** 1列だけの一意の索引がある列。既定値のままだと2行目でぶつかるので、値を作って入れる。 */
  uniqueColumns(table: string): Set<string> {
    const found = new Set<string>();
    for (const index of this.sqlite.raw.prepare(`PRAGMA index_list("${table}")`).all() as Array<{ name: string; unique: number }>) {
      if (!index.unique) continue;
      const parts = this.sqlite.raw.prepare(`PRAGMA index_info("${index.name}")`).all() as Array<{ name: string }>;
      if (parts.length === 1) found.add(parts[0].name);
    }
    return found;
  }

  value(table: string, column: string): unknown {
    this.counter += 1;
    const type = this.columns(table).find((info) => info.name === column)?.type.toUpperCase() ?? '';
    if (/INT|REAL|FLOA|DOUB|NUM/.test(type)) return 1_000_000 + this.counter;
    return `fx${this.counter}-${column}`;
  }

  /** 今の作り終わりの位置。作るのを取り消す時に、行の一覧と使い回す親を一緒に戻す。 */
  mark(): { rows: number; parents: Map<string, Record<string, unknown>> } {
    return { rows: this.rows.length, parents: new Map(this.parents) };
  }

  reset(mark: { rows: number; parents: Map<string, Record<string, unknown>> }): void {
    this.rows.length = mark.rows;
    this.parents.clear();
    for (const [key, row] of mark.parents) this.parents.set(key, row);
  }

  /**
   * 表の行を統括ごとに1つだけ作り、使い回す（1店に1行の表でぶつからないように）。
   * 画像の鍵の列は共有の振り分けで埋め、一意の列でぶつかったら統括ごとに別の鍵にする。
   */
  ensure(table: string, tenant: Tenant, column?: string): Record<string, unknown> {
    const key = `${table}|${tenant}`;
    const known = this.parents.get(key);
    if (known) {
      if (column && known[column] == null) throw new Error(`${table}.${column} が空の行を使い回せない`);
      return known;
    }
    const scope = RETENTION_TABLES[table]?.scope;
    const fixed: Record<string, unknown> = {};
    if (column && scope?.column !== column) fixed[column] = this.value(table, column);
    let created: Record<string, unknown>;
    try {
      created = this.row(table, tenant, { ...keyValues(table, tenant, false), ...fixed });
    } catch (error) {
      if (!KEYS_BY_TABLE[table]) throw error;
      created = this.row(table, tenant, { ...keyValues(table, tenant, true), ...fixed });
    }
    this.parents.set(key, created);
    return created;
  }

  row(table: string, tenant: Tenant, fixed: Record<string, unknown> = {}): Record<string, unknown> {
    const values: Record<string, unknown> = { ...fixed };
    const scope = RETENTION_TABLES[table]?.scope;
    const account = `acc-${tenant}`;
    if (scope && !(scope.column in values)) {
      if (scope.by === 'tenant') values[scope.column] = tenant;
      else if (scope.by === 'lineAccount' || scope.by === 'hqMedia' || scope.by === 'broadcast') values[scope.column] = account;
      else if (scope.by === 'workflow') values[scope.column] = `tenant:${tenant}`;
      else if (scope.by === 'publicIngress') {
        values.kind = 'conversion_nonce';
        values[scope.column] = this.ensure('conversion_points', tenant, 'id').id;
      } else if (scope.by === 'parent') {
        values[scope.column] = this.ensure(scope.parent, tenant, scope.parentColumn)[scope.parentColumn];
      }
    }
    const columns = this.columns(table);
    const integerKey = columns.filter((info) => info.pk > 0).length === 1
      && columns.some((info) => info.pk > 0 && /^INTEGER$/i.test(info.type));
    const unique = this.uniqueColumns(table);
    for (const info of columns) {
      if (info.name in values) continue;
      if (info.pk > 0 && integerKey) continue;
      if (info.pk > 0 || (info.notnull && info.dflt_value === null) || (info.notnull && unique.has(info.name))) {
        values[info.name] = this.value(table, info.name);
      }
    }
    const names = Object.keys(values);
    const result = this.sqlite.raw
      .prepare(`INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...(names.map((name) => values[name]) as never[]));
    const row = this.sqlite.raw.prepare(`SELECT rowid AS purge_rowid, * FROM "${table}" WHERE rowid = ?`).get(result.lastInsertRowid) as Record<string, unknown>;
    this.rows.push({ table, rowid: Number(row.purge_rowid), tenant });
    return row;
  }
}

/** 鍵の列の値を、共有の振り分けに従って決める。unique は「共有できない列」用の、統括ごとに別の鍵。 */
function keyValues(table: string, tenant: Tenant, unique: boolean): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const entry of KEYS_BY_TABLE[table] ?? []) {
    const name = `${table}.${entry.column}`;
    let key: string;
    if (unique) key = `ku-${tenant}-${name}`;
    else if (entry.index % 2 === 0) {
      // 退会した統括と残る統括で共有する鍵。どちらの削除でも消してはいけない。
      key = tenant === 'endedA' || tenant === 'active' ? `ks-${name}` : `kr-${name}`;
    } else {
      // 退会した2つの統括で共有する鍵。両方の行が消えたら消す。
      key = ENDED.includes(tenant) ? `ke-${name}` : `ku-${tenant}-${name}`;
    }
    values[entry.column] = entry.json ? JSON.stringify([key]) : key;
    if (entry.when) values.subject_kind = 'form_file';
  }
  return values;
}

function keysOf(entry: R2KeyColumn, raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  if (!entry.json) return [raw];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

const SHARED_FORM_TABLES = ['form_versions', 'form_opens', 'form_test_tokens', 'form_capacity_claims'];

interface World {
  sqlite: SqliteD1;
  seeder: Seeder;
  objects: Set<string>;
  initial: Set<string>;
  seededTables: number;
  notSeeded: string[];
  sharedKeyColumns: number;
}

function buildWorld(musuboEnded = false): World {
  const sqlite = createTestD1({ foreignKeys: true });
  const raw = sqlite.raw;
  const seeder = new Seeder(sqlite);
  for (const tenant of ALL) {
    const state = TENANTS[tenant];
    raw.prepare('INSERT INTO tenants (id, name, plan_status, retention_anchor_at, purge_requested_at) VALUES (?, ?, ?, ?, ?)')
      .run(tenant, `作り物の統括 ${tenant}`, musuboEnded && ENDED.includes(tenant) ? 'exempt' : state.planStatus, state.anchor, state.requested);
    if (musuboEnded && ENDED.includes(tenant)) raw.prepare(`INSERT INTO musubo_tenant_billing
      (tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
      VALUES (?,'{}','month','ended',?,?)`).run(tenant, at(-200), at(-200));
    raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
      VALUES (?, ?, '作り物の店', 'token', 'secret', ?)`).run(`acc-${tenant}`, `channel-${tenant}`, tenant);
  }

  // 作るときだけ、外部キー・値の制約・追加時の仕掛けを止める。削除は本物の仕掛けのまま流す。
  raw.pragma('foreign_keys = OFF');
  raw.pragma('ignore_check_constraints = ON');
  const insertTriggers = (raw.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>)
    .filter((trigger) => /\b(BEFORE|AFTER|INSTEAD\s+OF)\s+INSERT\s+ON\b/i.test(trigger.sql));
  for (const trigger of insertTriggers) raw.exec(`DROP TRIGGER "${trigger.name}"`);

  const inScope = (row: Seeded) => {
    if (RETENTION_TABLES[row.table]?.category !== 'purge') return true;
    return Boolean(raw.prepare(`SELECT 1 FROM "${row.table}" WHERE rowid = ? AND ${tenantScopeCondition(row.table)}`).get(row.rowid, row.tenant));
  };

  let seededTables = 0;
  const notSeeded: string[] = [];
  for (const table of purgeTablesChildFirst()) {
    raw.exec('SAVEPOINT seed_table');
    const mark = seeder.mark();
    try {
      const made = ALL.map((tenant) => ({ table, tenant, rowid: Number(seeder.ensure(table, tenant).purge_rowid) }));
      if (![...made, ...seeder.rows.slice(mark.rows)].every(inScope)) throw new Error('not in scope');
      raw.exec('RELEASE seed_table');
      seededTables += 1;
    } catch (error) {
      seeder.reset(mark);
      raw.exec('ROLLBACK TO seed_table');
      raw.exec('RELEASE seed_table');
      notSeeded.push(`${table} (${(error as Error).message})`);
    }
  }
  // 共有の鍵（ks-・ke-）が実際に入った鍵の列の数。
  const sharedKeyColumns = R2_KEY_REFERENCE_COLUMNS.filter((entry) => raw
    .prepare(`SELECT 1 FROM "${entry.table}" WHERE "${entry.column}" LIKE '%ks-%' OR "${entry.column}" LIKE '%ke-%' LIMIT 1`).get()).length;

  // 統括をまたいだ回答フォーム。sf-active は契約中の統括と、sf-ended は退会した2つの統括と共有する。
  for (const [form, tenants] of [['sf-active', ['endedA', 'active']], ['sf-ended', ['endedA', 'endedB']]] as const) {
    raw.prepare(`INSERT INTO forms (id, name, og_image_url) VALUES (?, '作り物のフォーム', ?)`)
      .run(form, form === 'sf-active' ? 'https://w.example/images/url/form.png' : null);
    for (const tenant of tenants) raw.prepare('INSERT INTO form_accounts (form_id, line_account_id) VALUES (?, ?)').run(form, `acc-${tenant}`);
    for (const table of SHARED_FORM_TABLES) {
      seeder.row(table, tenants[0], { form_id: form });
      seeder.rows[seeder.rows.length - 1].shared = form;
    }
  }
  // 退会した統括の画像を、全体の設定と共有フォームが住所で使う。
  for (const [id, key] of [['url-global', 'url/global.png'], ['url-form', 'url/form.png']]) {
    raw.prepare(`INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key)
      VALUES (?, 'acc-endedA', 'image', 'a.png', 'image/png', 10, ?)`).run(id, key);
  }
  raw.prepare(`INSERT INTO nen_campaign_settings (campaign_key, label, category, title, image_url, created_at, updated_at)
    VALUES ('sweep', '作り物', 'column', '作り物', 'https://w.example/images/url%2Fglobal.png', ?, ?)`).run(NOW, NOW);

  for (const trigger of insertTriggers) raw.exec(trigger.sql);
  raw.pragma('ignore_check_constraints = OFF');
  raw.pragma('foreign_keys = ON');

  const objects = referencedKeys(sqlite);
  return { sqlite, seeder, objects, initial: new Set(objects), seededTables, notSeeded, sharedKeyColumns };
}

/** 今 DB の鍵の列が使っている鍵の全部。 */
function referencedKeys(sqlite: SqliteD1): Set<string> {
  const keys = new Set<string>();
  for (const entry of R2_KEY_REFERENCE_COLUMNS) {
    const where = entry.when ? ` WHERE ${entry.when('t')}` : '';
    for (const row of sqlite.raw.prepare(`SELECT "${entry.column}" AS v FROM "${entry.table}" AS t${where}`).all() as Array<{ v: unknown }>) {
      for (const key of keysOf(entry, row.v)) keys.add(key);
    }
  }
  return keys;
}

interface Tally {
  /** 消しすぎ: 残る統括・残す記録・共有して残る行が消えた数、まだ使う画像が消えた数。 */
  overRows: string[];
  overKeys: string[];
  /** 消し残し: 退会した統括の行が理由なく残った数、誰も使わない画像が残った数。 */
  leftRows: string[];
  leftKeys: string[];
  /** 止まる: 最後まで消し終わらない退会した統括、失敗の記録。 */
  stuck: string[];
  failures: number;
  runs: number;
}

function tally(world: World, runs: number): Tally {
  const raw = world.sqlite.raw;
  const exists = (row: Seeded) => Boolean(raw.prepare(`SELECT 1 FROM "${row.table}" WHERE rowid = ?`).get(row.rowid));
  const overRows: string[] = [];
  const leftRows: string[] = [];
  const keepEdges = (table: string) => RETENTION_FOREIGN_KEYS.filter((edge) => edge.parent === table
    && (['NO ACTION', 'RESTRICT', 'SET DEFAULT'].includes(edge.onDelete) || (edge.onDelete === 'CASCADE' && edge.child !== table)));
  for (const row of world.seeder.rows) {
    const category = RETENTION_TABLES[row.table]?.category;
    const present = exists(row);
    if (!ENDED.includes(row.tenant) || category === 'retain' || category === 'global' || row.shared === 'sf-active') {
      if (!present) overRows.push(`${row.tenant}:${row.table}${row.shared ? `:${row.shared}` : ''}`);
      continue;
    }
    if (!present) continue;
    // 退会した2つの統括だけで共有するフォームの子は、両方を消し終えたら残る理由が無い。
    if (row.shared === 'sf-ended') {
      leftRows.push(`${row.tenant}:${row.table}:sf-ended`);
      continue;
    }
    const values = raw.prepare(`SELECT * FROM "${row.table}" WHERE rowid = ?`).get(row.rowid) as Record<string, unknown>;
    const referenced = keepEdges(row.table).some((edge) => {
      const match = edge.columns.map((column) => `"${column}" = ?`).join(' AND ');
      const self = edge.child === row.table ? ' AND rowid <> ?' : '';
      const args = [...edge.parentColumns.map((column) => values[column]), ...(self ? [row.rowid] : [])];
      return Boolean(raw.prepare(`SELECT 1 FROM "${edge.child}" WHERE ${match}${self} LIMIT 1`).get(...(args as never[])));
    });
    if (!referenced) leftRows.push(`${row.tenant}:${row.table}`);
  }
  for (const form of ['sf-active']) if (!raw.prepare('SELECT 1 FROM forms WHERE id = ?').get(form)) overRows.push(`forms:${form}`);
  if (raw.prepare(`SELECT 1 FROM forms WHERE id = 'sf-ended'`).get()) leftRows.push('forms:sf-ended');

  const inUse = referencedKeys(world.sqlite);
  // 住所で使う画像: 全体の設定はいつも残る。共有フォームが残っていれば、その画像も残る。
  inUse.add('url/global.png');
  if (raw.prepare(`SELECT 1 FROM forms WHERE id = 'sf-active'`).get()) inUse.add('url/form.png');
  const overKeys = [...inUse].filter((key) => world.initial.has(key) && !world.objects.has(key));
  const leftKeys = [...world.objects].filter((key) => !inUse.has(key));

  const stuck = ENDED.filter((tenant) => !raw.prepare('SELECT 1 FROM tenants WHERE id = ? AND data_purged_at IS NOT NULL').get(tenant));
  const failures = (raw.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'tenant_data.purge_failed'`).get() as { n: number }).n;
  return { overRows, overKeys, leftRows, leftKeys, stuck, failures, runs };
}

function bucket(world: World, failRate = 0, next: () => number = Math.random): R2Bucket {
  return {list: async (options: R2ListOptions) => listTestR2Objects(world.objects, options),
    delete: vi.fn(async (keys: string | string[]) => {
      if (failRate > 0 && next() < failRate) throw new Error('R2 unavailable');
      for (const key of Array.isArray(keys) ? keys : [keys]) world.objects.delete(key);
    }),
  } as unknown as R2Bucket;
}

/** 文を流す前に、ばらばらの回数だけ制御を譲る（2本の削除の読み書きを入り混じらせる）。失敗も混ぜられる。 */
function unsteadyDb(base: D1Database, next: () => number, options: { failRate?: () => number } = {}): D1Database {
  const pause = async () => {
    const turns = Math.floor(next() * 4);
    for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    if ((options.failRate?.() ?? 0) > next()) throw new Error('D1 unavailable');
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
    get(target, prop, receiver) {
      if (prop === 'bind') return (...args: unknown[]) => wrap(target.bind(...args));
      if (prop === 'run' || prop === 'all' || prop === 'first' || prop === 'raw') {
        return async (...args: unknown[]) => {
          await pause();
          return (Reflect.get(target, prop, receiver) as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          await pause();
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

async function runUntilQuiet(env: { DB: D1Database; IMAGES: R2Bucket; TENANT_PERSONAL_DATA_PURGE_ENABLED?: string }, limit = 400): Promise<number> {
  for (let run = 1; run <= limit; run += 1) {
    const result = await processTenantDataPurge(env, { now: NOW });
    if (result.tenants === 0) return run;
  }
  return limit;
}

function report(name: string, world: World, result: Tally): void {
  // 数は REPORT に写す。試験の出力は静かにしてあるので、標準出力へ直接書く。
  process.stdout.write(`${JSON.stringify({
    sweep: name,
    purgeTables: purgeTablesChildFirst().length,
    seededTables: world.seededTables,
    notSeeded: world.notSeeded.length,
    sharedKeyColumns: world.sharedKeyColumns,
    rows: world.seeder.rows.length,
    keys: world.initial.size,
    overRows: result.overRows.length,
    overKeys: result.overKeys.length,
    leftRows: result.leftRows.length,
    leftKeys: result.leftKeys.length,
    stuck: result.stuck.length,
    failures: result.failures,
    runs: result.runs,
  })}\n`);
}

function expectClean(result: Tally): void {
  expect(result.overRows, '消しすぎ（行）').toEqual([]);
  expect(result.overKeys, '消しすぎ（画像）').toEqual([]);
  expect(result.leftRows, '消し残し（行）').toEqual([]);
  expect(result.leftKeys, '消し残し（画像）').toEqual([]);
  expect(result.stuck, '止まる').toEqual([]);
}

describe('全ての削除対象の表を、消しすぎ・消し残し・止まるの3つの目で総当たりする', () => {
  test.each([false, true])('順番に1本ずつ流す（musubo終了: %s）', async (musuboEnded) => {
    const world = buildWorld(musuboEnded);
    // 作れなかった表は理由ごと出す。増えたら作り方を足す。
    expect(world.seededTables, world.notSeeded.join('\n')).toBeGreaterThan(purgeTablesChildFirst().length * 0.9);
    const runs = await runUntilQuiet({ DB: world.sqlite.db, IMAGES: bucket(world), TENANT_PERSONAL_DATA_PURGE_ENABLED: musuboEnded ? 'true' : undefined });
    const result = tally(world, runs);
    report('serial', world, result);
    expectClean(result);
    expect(result.failures).toBe(0);
  }, 600_000);

  test('2本を同時に、読み書きの順をばらばらにして流す', async () => {
    for (const seed of [11, 29, 53, 97]) {
      const world = buildWorld();
      const next = random(seed);
      const env = { DB: unsteadyDb(world.sqlite.db, next), IMAGES: bucket(world) };
      // 2本目は、ばらばらの回数だけ遅れて始める（1本目がどこまで進んだ所で重なるかを変える）。
      const late = async () => {
        const turns = Math.floor(next() * 4000);
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        return processTenantDataPurge(env, { now: NOW });
      };
      let runs = 0;
      for (; runs < 400; runs += 1) {
        const [first, second] = await Promise.all([processTenantDataPurge(env, { now: NOW }), late()]);
        if (first.tenants === 0 && second.tenants === 0) break;
      }
      const result = tally(world, runs);
      report(`concurrent-${seed}`, world, result);
      expectClean(result);
    }
  }, 600_000);

  test('途中で DB と R2 を失敗させても、直った後に最後まで正しく消す', async () => {
    for (const seed of [7, 43]) {
      const world = buildWorld();
      const next = random(seed);
      let failRate = 0.02;
      const env = { DB: unsteadyDb(world.sqlite.db, next, { failRate: () => failRate }), IMAGES: bucket(world, 0.2, next) };
      let thrown = 0;
      for (let run = 0; run < 40; run += 1) {
        try { await processTenantDataPurge(env, { now: NOW }); } catch { thrown += 1; }
      }
      failRate = 0;
      const runs = 40 + await runUntilQuiet({ DB: world.sqlite.db, IMAGES: bucket(world) });
      const result = tally(world, runs);
      report(`flaky-${seed}`, world, { ...result, failures: result.failures + thrown });
      expectClean(result);
    }
  }, 600_000);
});
