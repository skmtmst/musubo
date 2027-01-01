import { listTestR2Objects } from '../test-utils/r2-list.js';
import { describe, expect, test, vi } from 'vitest';
import {
  RETENTION_FOREIGN_KEYS,
  RETENTION_R2_KEY_COLUMNS,
  RETENTION_TABLES,
  tenantScopeCondition,
  type RetentionForeignKey,
} from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

/*
 * 外部キー1本ずつに「親1行と、それを指す子1行」を作り、退会した統括を最後まで消せるかを
 * 機械的に確かめる。表や外部キーが migration で増えても、この試験は自動でそれを含む。
 *
 * 行は外部キーを切って作り（列の値は作り物）、削除は外部キーを有効にして流す。
 * 同じ形の行を「契約中」「保存期限の前」「契約中に戻って削除要請だけ残る」統括にも作り、
 * そちらの行と画像が1件も消えないことを同時に確かめる。
 */

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const jst = (offsetDays: number) => new Date(BASE + offsetDays * DAY).toISOString();
const NOW = jst(0);

type Row = Record<string, unknown> & { rowid: number };
interface Seeded { table: string; rowid: number; tenant: string; keys: string[] }
interface ColumnInfo { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }

const KEY_COLUMNS = RETENTION_R2_KEY_COLUMNS.reduce<Record<string, string[]>>((acc, entry) => {
  (acc[entry.table] ??= []).push(entry.column);
  return acc;
}, {});

/** 実際には起きない形の親子。理由を書いて、作る対象から外す。 */
const IMPOSSIBLE_EDGES: Record<string, string> = {
  // 固定の友だち項目は全店共通の行で、どの店のフォルダにも入らない（更新の仕掛けが止める）。
  'friend_fixed_fields.field_id': '固定の友だち項目は統括に属さない',
};

const KINDS = {
  ended: { planStatus: 'canceled', anchor: jst(-120), requested: null },
  active: { planStatus: 'active', anchor: null, requested: jst(-1) },
  retained: { planStatus: 'canceled', anchor: jst(-10), requested: null },
} as const;
type Kind = keyof typeof KINDS;

class Seeder {
  private counter = 0;
  private columnsCache = new Map<string, ColumnInfo[]>();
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

  value(table: string, column: string): unknown {
    this.counter += 1;
    const type = this.columns(table).find((info) => info.name === column)?.type.toUpperCase() ?? '';
    if (/INT|REAL|FLOA|DOUB|NUM/.test(type)) return 1_000_000 + this.counter;
    return `fx${this.counter}-${column}`;
  }

  /** 統括に属する行を1つ作る。所属の道すじの親が要る表は、親も作る。 */
  row(table: string, tenant: string, fixed: Record<string, unknown> = {}): Row {
    const values: Record<string, unknown> = { ...fixed };
    const scope = RETENTION_TABLES[table]?.scope;
    const account = `acc-${tenant}`;
    if (scope && !(scope.column in values)) {
      if (scope.by === 'tenant') values[scope.column] = tenant;
      else if (scope.by === 'lineAccount' || scope.by === 'hqMedia' || scope.by === 'broadcast') values[scope.column] = account;
      else if (scope.by === 'workflow') values[scope.column] = `tenant:${tenant}`;
      else if (scope.by === 'publicIngress') {
        values.kind = 'conversion_nonce';
        values[scope.column] = this.row('conversion_points', tenant).id;
      } else if (scope.by === 'parent') {
        values[scope.column] = this.row(scope.parent, tenant)[scope.parentColumn];
      }
    }
    // musubo の契約が終了以外なら統括を消さない。外部キー検証用の契約は終了にし、明示許可で削除できる状態にする。
    if (table === 'musubo_tenant_billing' && !('status' in values)) values.status = 'ended';
    const columns = this.columns(table);
    const integerKey = columns.filter((info) => info.pk > 0).length === 1
      && columns.some((info) => info.pk > 0 && /^INTEGER$/i.test(info.type));
    for (const info of columns) {
      if (info.name in values) continue;
      if (info.pk > 0 && integerKey) continue;
      if (info.pk > 0 || (info.notnull && info.dflt_value === null)) values[info.name] = this.value(table, info.name);
    }
    const names = Object.keys(values);
    const result = this.sqlite.raw
      .prepare(`INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...(names.map((name) => values[name]) as never[]));
    const row = this.sqlite.raw.prepare(`SELECT rowid AS rowid, * FROM "${table}" WHERE rowid = ?`).get(result.lastInsertRowid) as Row;
    const keys = (KEY_COLUMNS[table] ?? []).map((column) => row[column]).filter((key): key is string => typeof key === 'string' && key !== '');
    this.rows.push({ table, rowid: row.rowid, tenant, keys });
    return row;
  }

  /** 親1行と、それを指す子1行を作る。 */
  edge(edge: RetentionForeignKey, tenant: string): void {
    const parentScope = RETENTION_TABLES[edge.parent]?.scope;
    const parentFixed: Record<string, unknown> = {};
    for (const column of edge.parentColumns) {
      if (parentScope && parentScope.column === column && (parentScope.by === 'tenant')) parentFixed[column] = tenant;
      else if (parentScope && parentScope.column === column && parentScope.by !== 'parent') parentFixed[column] = `acc-${tenant}`;
      else parentFixed[column] = this.value(edge.parent, column);
    }
    const parent = this.row(edge.parent, tenant, parentFixed);
    const childFixed: Record<string, unknown> = {};
    edge.columns.forEach((column, index) => { childFixed[column] = parent[edge.parentColumns[index]]; });
    this.row(edge.child, tenant, childFixed);
  }
}

function inScope(sqlite: SqliteD1, table: string, rowid: number, tenant: string): boolean {
  if (RETENTION_TABLES[table]?.category !== 'purge') return true;
  const condition = tenantScopeCondition(table);
  return Boolean(sqlite.raw.prepare(`SELECT 1 FROM ${table} WHERE rowid = ? AND ${condition}`).get(rowid, tenant));
}

describe('外部キー1本ずつの親子を、退会した統括から最後まで消す', () => {
  test('全ての外部キーで止まらず、契約中・保存期限前・復帰した統括の行と画像は1件も消えない', async () => {
    const sqlite = createTestD1({ foreignKeys: true });
    const seeder = new Seeder(sqlite);
    const raw = sqlite.raw;

    // 作るときだけ、外部キー・値の制約・追加時の仕掛けを止める。削除は本物の仕掛けのまま流す。
    raw.pragma('foreign_keys = OFF');
    raw.pragma('ignore_check_constraints = ON');
    const insertTriggers = (raw.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>)
      .filter((trigger) => /\b(BEFORE|AFTER|INSTEAD\s+OF)\s+INSERT\s+ON\b/i.test(trigger.sql));
    for (const trigger of insertTriggers) raw.exec(`DROP TRIGGER "${trigger.name}"`);

    const edges = RETENTION_FOREIGN_KEYS.filter((edge) => RETENTION_TABLES[edge.parent]?.category === 'purge'
      && !IMPOSSIBLE_EDGES[`${edge.child}.${edge.columns.join(',')}`]);
    const groups: Array<{ used: Set<string> }> = [];
    const placed: Array<{ edge: RetentionForeignKey; group: number }> = [];
    const notPlaced: string[] = [];
    const ensureGroup = (index: number) => {
      while (groups.length <= index) {
        const group = groups.length;
        for (const kind of Object.keys(KINDS) as Kind[]) {
          const tenant = `${kind}-${group}`;
          const state = KINDS[kind];
          raw.prepare('INSERT INTO tenants (id, name, plan_status, retention_anchor_at, purge_requested_at) VALUES (?, ?, ?, ?, ?)')
            .run(tenant, `作り物の統括 ${tenant}`, state.planStatus, state.anchor, state.requested);
          raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
            VALUES (?, ?, '作り物の店', 'token', 'secret', ?)`).run(`acc-${tenant}`, `channel-${tenant}`, tenant);
        }
        groups.push({ used: new Set() });
      }
    };
    for (const edge of edges) {
      let done = false;
      let lastError = '';
      for (let group = 0; group < 400 && !done; group += 1) {
        ensureGroup(group);
        const used = groups[group].used;
        if (used.has(edge.child) || used.has(edge.parent)) continue;
        raw.exec('SAVEPOINT seed_edge');
        const mark = seeder.rows.length;
        try {
          for (const kind of Object.keys(KINDS) as Kind[]) seeder.edge(edge, `${kind}-${group}`);
          const fresh = seeder.rows.slice(mark);
          const scoped = fresh.every((row) => inScope(sqlite, row.table, row.rowid, row.tenant));
          if (!scoped) throw new Error('not in scope');
          raw.exec('RELEASE seed_edge');
          used.add(edge.child);
          used.add(edge.parent);
          placed.push({ edge, group });
          done = true;
        } catch (error) {
          lastError = (error as Error).message;
          seeder.rows.length = mark;
          raw.exec('ROLLBACK TO seed_edge');
          raw.exec('RELEASE seed_edge');
          if (lastError === 'not in scope') break;
        }
      }
      if (!done) notPlaced.push(`${edge.child}.${edge.columns.join(',')} -> ${edge.parent} (${lastError})`);
    }

    for (const trigger of insertTriggers) raw.exec(trigger.sql);
    raw.pragma('foreign_keys = ON');

    // 作れなかった外部キーは理由ごと出す。増えたら作り方を足す。
    expect(placed.length, notPlaced.join('\n')).toBeGreaterThan(edges.length * 0.95);

    const objects = new Set(seeder.rows.flatMap((row) => row.keys));
    const images = {list: async (options: R2ListOptions) => listTestR2Objects(objects, options),  delete: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }) } as unknown as R2Bucket;

    const started = Date.now();
    let runs = 0;
    for (; runs < 400; runs += 1) {
      // 模擬のmusubo契約行も含むので、承認された削除として全外部キーを検証する。
      const result = await processTenantDataPurge({ DB: sqlite.db, IMAGES: images, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, { now: NOW });
      if (result.tenants === 0) break;
    }
    const elapsed = Date.now() - started;

    const failures = raw.prepare(`SELECT tenant_id, after_json FROM audit_events WHERE action = 'tenant_data.purge_failed'`).all();
    expect(failures).toEqual([]);
    const ended = groups.map((_, group) => `ended-${group}`);
    const unfinished = ended.filter((tenant) => !raw.prepare('SELECT 1 FROM tenants WHERE id = ? AND data_purged_at IS NOT NULL').get(tenant));
    expect(unfinished).toEqual([]);

    const exists = (row: Seeded) => Boolean(raw.prepare(`SELECT 1 FROM "${row.table}" WHERE rowid = ?`).get(row.rowid));
    // 契約中・保存期限前・復帰した統括: 行も画像も全部残る。
    const otherLost = seeder.rows.filter((row) => !row.tenant.startsWith('ended-') && !exists(row)).map((row) => `${row.tenant}:${row.table}`);
    expect(otherLost).toEqual([]);
    const otherKeysLost = seeder.rows.filter((row) => !row.tenant.startsWith('ended-')).flatMap((row) => row.keys).filter((key) => !objects.has(key));
    expect(otherKeysLost).toEqual([]);

    // 退会した統括: 残す記録は全部残る。消す表の行は、残す理由（まだ指されている）が無ければ全部消える。
    // 連鎖で消す外部キーでも、指している子の行が残っていれば親を残す理由になる（子の行も同じ確かめを受ける）。
    const keepEdges = (table: string) => RETENTION_FOREIGN_KEYS.filter((edge) => edge.parent === table
      && (['NO ACTION', 'RESTRICT', 'SET DEFAULT'].includes(edge.onDelete)
        || (edge.onDelete === 'CASCADE' && edge.child !== table)));
    const leftovers: string[] = [];
    const kept: Record<string, number> = {};
    for (const row of seeder.rows.filter((entry) => entry.tenant.startsWith('ended-'))) {
      const category = RETENTION_TABLES[row.table]?.category;
      if (category === 'retain') {
        if (!exists(row)) leftovers.push(`retain lost: ${row.table}`);
        continue;
      }
      if (category !== 'purge' || !exists(row)) continue;
      const values = raw.prepare(`SELECT * FROM "${row.table}" WHERE rowid = ?`).get(row.rowid) as Record<string, unknown>;
      // 招待の設定待ちも代理店の本人ログインを保持する。staff_idは外部キーではない。
      const agencyLogin = row.table === 'staff_members' && values.is_active === 1
        && Boolean(raw.prepare("SELECT 1 FROM agencies WHERE staff_id=? AND status='active'").get(values.id as string));
      const referenced = agencyLogin || keepEdges(row.table).some((edge) => {
        const match = edge.columns.map((column) => `"${column}" = ?`).join(' AND ');
        const self = edge.child === row.table ? ' AND rowid <> ?' : '';
        const args = [...edge.parentColumns.map((column) => values[column]), ...(self ? [row.rowid] : [])];
        return Boolean(raw.prepare(`SELECT 1 FROM "${edge.child}" WHERE ${match}${self} LIMIT 1`).get(...(args as never[])));
      });
      if (!referenced) leftovers.push(`left without reason: ${row.table}`);
      else kept[row.table] = (kept[row.table] ?? 0) + 1;
      if (row.keys.some((key) => !objects.has(key))) leftovers.push(`image removed but row kept: ${row.table}`);
    }
    expect(leftovers).toEqual([]);
    const endedKeysLeft = seeder.rows
      .filter((row) => row.tenant.startsWith('ended-') && !exists(row))
      .flatMap((row) => row.keys)
      .filter((key) => objects.has(key));
    expect(endedKeysLeft).toEqual([]);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM tenant_purge_guard').get()).toEqual({ n: 0 });

    console.info(JSON.stringify({ edges: edges.length, placed: placed.length, notPlaced, groups: groups.length, runs, elapsed, kept }));
  }, 600_000);
});
