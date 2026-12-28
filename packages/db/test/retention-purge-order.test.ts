import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  GLOBAL_CASCADE_DECISIONS,
  PURGE_CYCLE_BREAKS,
  PURGE_KEPT_ROWS,
  R2_KEY_REFERENCE_COLUMNS,
  RETENTION_FOREIGN_KEYS,
  RETENTION_TABLES,
  orderPurgeTables,
  ownerTraceLinks,
  purgeKeepReferencedCondition,
  purgeTableReferencesItself,
  purgeTablesChildFirst,
  scopePassesSharingRoot,
} from '../src/data-retention-tables.js';
import {
  RETENTION_FOREIGN_KEYS_PATH,
  extractRetentionForeignKeys,
  formatRetentionForeignKeys,
} from '../scripts/generate-retention-foreign-keys.mjs';

/*
 * 退会後の顧客データ削除の「消す順番」と「まだ指されている行を残す条件」の見張り。
 *
 * 順番は bootstrap.sql の外部キーから組み立てる。migration で表や外部キーが増えたら、
 * 一覧の作り直し忘れ・親が子より先に来る組・知らない輪のどれかでここが落ちる。
 */

const packageRoot = join(import.meta.dirname, '..');
// 画像の鍵を持つ削除対象の表（台帳）。鍵の列の一覧から、ここで組み立て直す。
// 行を残す台帳（PURGE_KEPT_ROWS にある台帳）。ほかの台帳は鍵を残置台帳へ移して行を消す。
const ledgerTables = new Set(R2_KEY_REFERENCE_COLUMNS.map((entry) => entry.table)
  .filter((table) => RETENTION_TABLES[table]?.category === 'purge' && PURGE_KEPT_ROWS[table]));
let sqlite: Database.Database;

interface Edge { child: string; parent: string; columns: string[]; onDelete: string }
let schemaEdges: Edge[];

beforeAll(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(packageRoot, 'bootstrap.sql'), 'utf8'));
  // JSON ではなく、bootstrap.sql を流した SQLite から直接読む。
  schemaEdges = Object.entries(extractRetentionForeignKeys(sqlite) as Record<string, Array<[string, string, string, string]>>)
    .flatMap(([child, edges]) => edges.map(([parent, columns, , onDelete]) => ({ child, parent, columns: columns.split(','), onDelete })));
});

const isPurge = (table: string) => RETENTION_TABLES[table]?.category === 'purge';
const isBreak = (edge: Edge) => PURGE_CYCLE_BREAKS.some((cut) => cut.table === edge.parent && cut.referrer === edge.child
  && cut.columns.some((column) => edge.columns.includes(column)));

describe('削除の順番を外部キーから作る', () => {
  it('外部キーの一覧が bootstrap.sql と一致する（作り直し忘れを落とす）', () => {
    const expected = formatRetentionForeignKeys(extractRetentionForeignKeys(sqlite));
    expect(
      readFileSync(RETENTION_FOREIGN_KEYS_PATH, 'utf8') === expected,
      'pnpm --filter @line-crm/db generate:retention-fk で data-retention-foreign-keys.json を作り直してください',
    ).toBe(true);
    expect(RETENTION_FOREIGN_KEYS.length).toBe(schemaEdges.length);
  });

  it('消す表どうしの外部キーで、親が子より先に来る組は0', () => {
    const order = purgeTablesChildFirst();
    const at = new Map(order.map((table, index) => [table, index]));
    const wrong = schemaEdges
      .filter((edge) => edge.child !== edge.parent && isPurge(edge.child) && isPurge(edge.parent) && !isBreak(edge))
      .filter((edge) => at.get(edge.parent)! < at.get(edge.child)!)
      .map((edge) => `${edge.parent} が ${edge.child}.${edge.columns.join(',')} (${edge.onDelete}) より先`);
    expect(wrong).toEqual([]);
    expect(order.length).toBe(Object.values(RETENTION_TABLES).filter((entry) => entry.category === 'purge').length);
  });

  it('消してはいけない仕掛けのある表は、親の連鎖で消えない（親より先に消し、輪の切り方にも使わない）', () => {
    const deleteHeader = /^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[^\s]+)\s+(?:BEFORE|AFTER)\s+DELETE\b/i;
    const guarded = new Set((sqlite.prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%tenant_purge_guard%'").all() as Array<{ tbl_name: string; sql: string }>)
      .filter(row => deleteHeader.test(row.sql)).map(row => row.tbl_name));
    expect(guarded.size).toBeGreaterThan(10);
    expect([...guarded].sort()).toEqual([
      'action_score_rule_versions',
      'analytics_funnel_versions',
      'analytics_saved_analysis_versions',
      'auto_reply_versions',
      'automation_versions',
      'common_action_binding_migration_events',
      'common_action_versions',
      'conversion_points',
      'friend_add_routing_versions',
      'friend_add_rule_versions',
      'hq_template_distribution_results',
      'hq_template_distribution_runs',
      'hq_template_owned_r2_keys',
      'hq_templates',
      'mileage_redemption_attempts',
      'mileage_redemption_step_deliveries',
      'mileage_redemptions',
      'mileage_reward_versions',
      'reminder_version_steps',
      'reminder_versions',
      'scenario_versions',
    ]);
    const order = purgeTablesChildFirst();
    const at = new Map(order.map((table, index) => [table, index]));
    const wrong = schemaEdges
      .filter((edge) => guarded.has(edge.child) && edge.onDelete === 'CASCADE' && isPurge(edge.parent) && edge.child !== edge.parent)
      .filter((edge) => isBreak(edge) || at.get(edge.parent)! < at.get(edge.child)!)
      .map((edge) => `${edge.child}.${edge.columns.join(',')} -> ${edge.parent}`);
    expect(wrong).toEqual([]);
  });

  it('保存した分析は、結果 → 版 → 分析の順に消す', () => {
    const order = purgeTablesChildFirst();
    expect(order.indexOf('analytics_saved_analysis_snapshots')).toBeLessThan(order.indexOf('analytics_saved_analysis_versions'));
    expect(order.indexOf('analytics_saved_analysis_versions')).toBeLessThan(order.indexOf('analytics_saved_analyses'));
    expect(order.indexOf('lesson_memberships')).toBeLessThan(order.indexOf('friends'));
    expect(order.indexOf('affiliates')).toBeLessThan(order.indexOf('friends'));
    expect(order.indexOf('messages_log')).toBeLessThan(order.indexOf('friends'));
  });

  it('輪の切り方は実在する外部キーだけで、空にしない物は SQLite が自分で始末できる動きに限る', () => {
    for (const cut of PURGE_CYCLE_BREAKS) {
      const edges = schemaEdges.filter((edge) => edge.parent === cut.table && edge.child === cut.referrer
        && cut.columns.some((column) => edge.columns.includes(column)));
      expect(edges.length, `${cut.referrer}.${cut.columns.join(',')} -> ${cut.table}`).toBeGreaterThan(0);
      if (!cut.clear) {
        for (const edge of edges) expect(['SET NULL', 'CASCADE'], `${edge.child}.${edge.columns.join(',')}`).toContain(edge.onDelete);
      } else {
        const columns = sqlite.prepare(`PRAGMA table_info(${cut.referrer})`).all() as Array<{ name: string; notnull: number }>;
        for (const column of cut.columns) expect(columns.find((info) => info.name === column)?.notnull, `${cut.referrer}.${column}`).toBe(0);
      }
    }
  });

  it('切り方の無い輪があれば、関わる表の名前を付けて投げる', () => {
    expect(orderPurgeTables(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']])).toEqual(['a', 'b', 'c']);
    expect(orderPurgeTables(['c', 'b', 'a'], [])).toEqual(['a', 'b', 'c']);
    expect(() => orderPurgeTables(['a', 'b', 'c'], [['a', 'b'], ['b', 'a'], ['c', 'a']])).toThrow(/a, b/);
  });
});

describe('まだ指されている行を残す条件', () => {
  it('残す記録・残すと決めた基盤の表・行を残し得る子が指す行は、拒む外部キーでも連鎖で消す外部キーでも残す', () => {
    // 子は親より先に消し終えている。親を消す時にまだ残っている子は、子が残すと決めた行か別の統括の行なので、
    // 連鎖で消すと残す記録が2段先で消えたり、別の統括の行が消えたりする。
    const missing: string[] = [];
    for (const edge of schemaEdges) {
      if (!isPurge(edge.parent) || edge.child === edge.parent || isBreak(edge)) continue;
      const category = RETENTION_TABLES[edge.child]?.category;
      const scope = RETENTION_TABLES[edge.child]?.scope;
      const tiedToParent = !!scope && edge.columns.length === 1 && scope.column === edge.columns[0]
        && ((scope.by === 'parent' && scope.parent === edge.parent) || (scope.by === 'lineAccount' && edge.parent === 'line_accounts'));
      const childMayRemain = category === 'retain'
        || (category === 'global' && (GLOBAL_CASCADE_DECISIONS[edge.child]?.keep ?? true))
        || (category === 'purge' && (scopePassesSharingRoot(edge.child) || purgeKeepReferencedCondition(edge.child) !== '' || !tiedToParent
          // 画像の台帳として残す表と、台帳の持ち主をたどる表も、行を残すことがある。
          || ledgerTables.has(edge.child) || ownerTraceLinks().has(edge.child)));
      const keeps = ['NO ACTION', 'RESTRICT', 'SET DEFAULT'].includes(edge.onDelete)
        || (edge.onDelete === 'CASCADE' && childMayRemain);
      const condition = purgeKeepReferencedCondition(edge.parent);
      const present = condition.includes(`FROM ${edge.child} AS purge_ref WHERE ${edge.columns.map((column) => `purge_ref.${column} =`)[0]}`);
      if (keeps !== present) missing.push(`${edge.child}.${edge.columns.join(',')} -> ${edge.parent} (${edge.onDelete}, ${category})`);
    }
    expect(missing).toEqual([]);
  });

  it('担当者は、代理ログインの記録・運営マスター・その招待が指す間は残し、ログイン中の印では残さない', () => {
    const condition = purgeKeepReferencedCondition('staff_members');
    expect(condition).toContain('FROM impersonation_sessions AS purge_ref');
    expect(condition).toContain('FROM platform_admins AS purge_ref');
    expect(condition).toContain('FROM platform_admin_invites AS purge_ref');
    expect(condition).not.toContain('FROM admin_sessions AS purge_ref');
    expect(purgeKeepReferencedCondition('line_accounts')).not.toContain('FROM booking_payment_connections AS purge_ref');
  });

  it('全ての消す表で、条件を足しても SQLite が受け付け、統括IDの ? は増えない', () => {
    const failures: string[] = [];
    for (const table of purgeTablesChildFirst()) {
      const condition = purgeKeepReferencedCondition(table);
      expect(condition.includes('?'), table).toBe(false);
      try {
        sqlite.prepare(`SELECT COUNT(*) FROM ${table} WHERE 1 = 1${condition}`).get();
      } catch (error) {
        failures.push(`${table}: ${(error as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('同じ表の行を指して消すと拒まれる表だけ、指す側から順に消す', () => {
    expect(purgeTableReferencesItself('messages_log')).toBe(true);
    expect(purgeTableReferencesItself('mileage_ledger')).toBe(true);
    // 消すと SQLite が空にする/一緒に消すだけの表は、順番を気にしない。
    expect(purgeTableReferencesItself('inbox_notes')).toBe(false);
    expect(purgeTableReferencesItself('folders')).toBe(false);
    expect(purgeTableReferencesItself('friends')).toBe(false);
  });
});
