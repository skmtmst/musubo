import unproven from '../test/fixtures/personal-data-unproven-tables.json';
import staffReferences from '../test/fixtures/personal-data-staff-references.json';
import reviewedClearColumns from '../test/fixtures/personal-data-reviewed-clear-columns.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PERSONAL_DATA_COLUMNS, personalAssignments, personalTenantScope } from './personal-data-columns.js';
import { RETENTION_TABLES, PURGE_KEPT_ROWS, purgeKeepReferencedCondition, ownerTraceKeepCondition, scopePassesSharingRoot } from './data-retention-tables.js';
import textColumns from './personal-data-text-columns.json';
import constraints from '../test/fixtures/personal-data-marker-constraints.json';
import kept from '../test/fixtures/personal-data-retained-text.json';
import { assertMarkerConstraints, checkExpressions, personalDataMarkerMatrix, retainedMarkerColumns } from './personal-data-matrix.js';

const root = join(import.meta.dirname, '..');
let db: Database.Database;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
beforeAll(() => {
  db = new Database(':memory:');
  db.exec(readFileSync(join(root, 'bootstrap.sql'), 'utf8'));
});
afterAll(() => db.close());

it('残り得る全表・全列が分類済みで、削除された列も台帳に残らない', () => {
  const expected = Object.keys(RETENTION_TABLES).filter(table => RETENTION_TABLES[table].category !== 'purge'
    || purgeKeepReferencedCondition(table) || ownerTraceKeepCondition(table) || scopePassesSharingRoot(table) || PURGE_KEPT_ROWS[table]);
  expect(Object.keys(PERSONAL_DATA_COLUMNS).sort()).toEqual(expected.sort());
  for (const [table, columns] of Object.entries(PERSONAL_DATA_COLUMNS)) {
    const actual = db.prepare<[], { name: string; type: string }>(`PRAGMA table_info(${quote(table)})`).all();
    expect(Object.keys(columns).sort(), table).toEqual(actual.map(c => c.name).sort());
    for (const column of actual) {
      const entry = columns[column.name];
      expect(entry.type, `${table}.${column.name}`).toBe(column.type);
      expect(['keep', 'clear', 'invoice', 'definition', 'shared']).toContain(entry.action);
      expect(entry.reason.length).toBeGreaterThan(0);
      if (entry.action === 'clear' || entry.action === 'invoice') expect(entry.empty).toBeDefined();
    }
  }
});

it('読むだけの残存検査は、保持対象以外も含めた実DBの全TEXT列を網羅する', () => {
  const actual: Record<string, string[]> = {};
  for (const { name } of db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    const columns = db.prepare<[], { name: string; type: string }>(`PRAGMA table_info(${quote(name)})`).all()
      .filter(c => c.type === 'TEXT').map(c => c.name);
    actual[name] = columns;
  }
  expect(textColumns).toEqual(actual);
});

it('制約一覧の余分・不足・理由の差を拒む', () => {
  const matrix = personalDataMarkerMatrix(db);
  expect(matrix).toHaveLength(Object.values(PERSONAL_DATA_COLUMNS).flatMap(c => Object.values(c)).filter(c => c.type === 'TEXT').length);
  assertMarkerConstraints(matrix, constraints);
  const insertable = matrix.find(c => !c.reasons.length)!;
  expect(() => assertMarkerConstraints(matrix, [...constraints, { ...insertable, reasons: ['CHECK'] }])).toThrow();
  expect(() => assertMarkerConstraints(matrix, constraints.slice(1))).toThrow();
  expect(() => assertMarkerConstraints(matrix, [{ ...constraints[0], reasons: ['手動'] }, ...constraints.slice(1)])).toThrow();
});

it('CHECKの括弧と複合FKを検出し、参照される親の列も除外理由を持つ', () => {
  expect(checkExpressions("CREATE TABLE x(a TEXT CHECK(a IN ('a)', 'b''(')), b TEXT CHECK(length(b)>0))"))
    .toEqual(["a IN ('a)', 'b''(')", 'length(b)>0']);
  const matrix = personalDataMarkerMatrix(db);
  expect(matrix.find(c => c.table === 'booking_monthly_contracts' && c.column === 'id')?.reasons).toContain('FK');
  expect(matrix.find(c => c.table === 'booking_monthly_cycles' && c.column === 'month_key')?.reasons).toEqual(['CHECK', '日時']);
  expect(matrix.find(c => c.table === 'tenants' && c.column === 'contact_email')?.reasons).toEqual([]);
});

it('全TEXTの変換投影で、保持一覧の増減と個人項目の消し残しを検出する', () => {
  expect(retainedMarkerColumns()).toEqual(kept);
  const projection = new Database(':memory:');
  const surviving: string[] = [];
  const invoiceExceptions: string[] = [];
  try {
    for (const [table, columns] of Object.entries(PERSONAL_DATA_COLUMNS)) {
      const entries = Object.entries(columns);
      // 変換だけの試験用投影。本物の制約・所属・保護の試験はWorkerの実DDL/workerdで別に行う。
      projection.exec(`CREATE TABLE ${quote(table)} (${entries.map(([name]) => quote(name)).join(',')})`);
      const values = entries.map(([name, entry]) => entry.type === 'TEXT' ? `marker:${table}.${name}` : 17);
      projection.prepare(`INSERT INTO ${quote(table)} VALUES (${entries.map(() => '?').join(',')})`).run(...values);
      const assignments = personalAssignments(table);
      if (assignments) projection.exec(`UPDATE ${quote(table)} SET ${assignments}`);
      const row = projection.prepare(`SELECT * FROM ${quote(table)}`).get() as Record<string, unknown>;
      for (const [name, entry] of entries) {
        if (entry.type === 'TEXT' && row[name] === `marker:${table}.${name}`) surviving.push(`${table}.${name}`);
        if (table === 'billing_invoice_archives' && entry.action === 'invoice') invoiceExceptions.push(`${table}.${name}`);
      }
      if (assignments) projection.exec(`UPDATE ${quote(table)} SET ${assignments}`);
      expect(projection.prepare(`SELECT * FROM ${quote(table)}`).get(), table).toEqual(row);
    }
    // 控えの宛名4列だけは期限前に残る。期限後の消去・再送の復元防止は実DDLの控え試験で確認。
    expect(invoiceExceptions.sort()).toEqual(['billing_invoice_archives.address', 'billing_invoice_archives.company_name', 'billing_invoice_archives.contact_name', 'billing_invoice_archives.line_items_json']);
    expect(surviving.sort()).toEqual([...kept, ...invoiceExceptions].sort());
  } finally { projection.close(); }
});

it('所属を証明できない表と担当者参照の増減を検出する', () => {
  expect(Object.keys(PERSONAL_DATA_COLUMNS).filter(t=>!personalTenantScope(t,'?')).sort()).toEqual(unproven);
  const refs=new Set<string>(['staff_members.assigned_line_account_id']);
  for(const {name} of db.prepare<[],{name:string}>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()){
    for(const fk of db.prepare<[],{table:string;from:string}>(`PRAGMA foreign_key_list(${quote(name)})`).all())if(fk.table==='staff_members')refs.add(`${name}.${fk.from}`);
    for(const c of db.prepare<[],{name:string}>(`PRAGMA table_info(${quote(name)})`).all())if(/(^|_)staff(_member)?_id$/.test(c.name))refs.add(`${name}.${c.name}`);
  }
  expect([...refs].sort()).toEqual(staffReferences);
});

it('分類の再生成だけでは、個人列を残す側へ変更できない', () => {
  const actual=Object.entries(PERSONAL_DATA_COLUMNS).flatMap(([t,cs])=>Object.entries(cs).filter(([,c])=>c.action==='clear').map(([c])=>`${t}.${c}`)).sort();
  // 生成スクリプトの出力とは独立した、人が確認した個人列の一覧。
  expect(actual).toEqual(reviewedClearColumns);
});
