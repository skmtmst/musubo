import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PERSONAL_DATA_COLUMNS, personalEmptyValue, personalTenantScope } from './personal-data-columns.js';

it('JSONの既定値またはCHECKがある消去対象列は、NULLか同じ型の空JSONにする', () => {
  const db = new Database(':memory:');
  const invalid: string[] = [];
  try {
    db.exec(readFileSync(join(import.meta.dirname, '../bootstrap.sql'), 'utf8'));
    for (const [table, columns] of Object.entries(PERSONAL_DATA_COLUMNS)) {
      if (table === 'billing_invoice_archives' || !personalTenantScope(table, '?')) continue;
      const ddl = db.prepare< [string], {sql:string}>('SELECT sql FROM sqlite_master WHERE type=\'table\' AND name=?').get(table)!.sql;
      for (const column of db.prepare<[], {name:string;notnull:number;dflt_value:string|null}>(`PRAGMA table_info("${table}")`).all()) {
        const decision = columns[column.name];
        if (decision.action !== 'clear' && decision.action !== 'invoice') continue;
        let defaultType: 'array' | 'object' | null = null;
        if (column.dflt_value) {
          const value = db.prepare(`SELECT ${column.dflt_value} AS value`).get() as {value:unknown};
          try {
            const parsed: unknown = typeof value.value === 'string' ? JSON.parse(value.value) : null;
            if (parsed && typeof parsed === 'object') defaultType = Array.isArray(parsed) ? 'array' : 'object';
          } catch { /* 文字列・日時の既定値はJSONではない。 */ }
        }
        const checked = new RegExp(`\\bjson_valid\\s*\\(\\s*["\x60\\[]?${column.name}["\x60\\]]?\\s*\\)`, 'i').test(ddl);
        if (!defaultType && !checked) continue;
        const value = db.prepare(`SELECT ${personalEmptyValue(decision.empty!)} AS value`).get() as {value:unknown};
        if (value.value === null && !column.notnull) continue;
        try {
          const parsed: unknown = typeof value.value === 'string' ? JSON.parse(value.value) : null;
          const type = Array.isArray(parsed) ? 'array' : parsed && typeof parsed === 'object' ? 'object' : null;
          if (!type || (defaultType && type !== defaultType)) invalid.push(`${table}.${column.name}: ${decision.empty} → ${defaultType ?? 'JSON'}`);
        } catch { invalid.push(`${table}.${column.name}: ${decision.empty} → ${defaultType ?? 'JSON'}`); }
      }
    }
    expect(invalid, 'JSONの列を空文字にしない。既定値・CHECKと台帳の空値を確認してください。').toEqual([]);
  } finally { db.close(); }
});
