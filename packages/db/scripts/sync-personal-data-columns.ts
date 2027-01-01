import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import {
  RETENTION_TABLES, PURGE_KEPT_ROWS, purgeKeepReferencedCondition,
  ownerTraceKeepCondition, scopePassesSharingRoot,
} from '../src/data-retention-tables.js';

type ColumnDecision = { action: string; reason: string; type: string; [key: string]: unknown };
type ColumnLedger = Record<string, Record<string, ColumnDecision>>;
const packageRoot = join(import.meta.dirname, '..');
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function writeChangedJson(path: string, value: object): void {
  const previous = readFileSync(path, 'utf8');
  // 判断も並びも変わらない場合は、元の空白を含めてファイルをそのまま残す。
  if (isDeepStrictEqual(JSON.parse(previous), value)) return;
  const lines = Object.entries(value).map(([name, entry]) => `  ${JSON.stringify(name)}: ${JSON.stringify(entry)}`);
  writeFileSync(path, `{\n${lines.join(',\n')}\n}\n`);
}

/** bootstrapだけをメモリ内で読む。既存の判断を引き継ぎ、未知の列は人の確認を待つ。 */
export function syncPersonalDataColumns(root = packageRoot): void {
  const db = new Database(':memory:');
  try {
    db.exec(readFileSync(join(root, 'bootstrap.sql'), 'utf8'));
    const previous = JSON.parse(readFileSync(join(root, 'src/personal-data-columns.json'), 'utf8')) as ColumnLedger;
    const ledger: ColumnLedger = {};
    const text: Record<string, string[]> = {};
    const targets = new Set(Object.keys(RETENTION_TABLES).filter(table => RETENTION_TABLES[table].category !== 'purge'
      || purgeKeepReferencedCondition(table) || ownerTraceKeepCondition(table) || scopePassesSharingRoot(table) || PURGE_KEPT_ROWS[table]));
    for (const { name } of db.prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all()) {
      const columns = db.prepare<[], { name: string; type: string }>(`PRAGMA table_info(${quote(name)})`).all();
      text[name] = columns.filter(column => column.type === 'TEXT').map(column => column.name);
      // 保持区分そのものが未登録の表も、確認済みとして素通りさせない。
      if (targets.has(name) || !Object.hasOwn(RETENTION_TABLES, name)) {
        ledger[name] = Object.fromEntries(columns.map(column => [column.name, previous[name]?.[column.name]
          ? { ...previous[name][column.name], type: column.type }
          : { action: 'REVIEW_REQUIRED', reason: '実際の書込み・制約・所属を確認して分類する', type: column.type }]));
      }
    }
    writeChangedJson(join(root, 'src/personal-data-columns.json'), ledger);
    writeChangedJson(join(root, 'src/personal-data-text-columns.json'), text);
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  syncPersonalDataColumns();
  console.log('台帳を同期しました。差分の判断・試験の手順: packages/db/PERSONAL-DATA-LEDGER.md');
}
