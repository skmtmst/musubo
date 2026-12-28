import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { PERSONAL_DATA_COLUMNS, personalAssignments, personalClearColumns, personalEmptyValue, personalTenantScope } from '../src/personal-data-columns.js';
import { RETENTION_TABLES, PURGE_KEPT_ROWS } from '../src/data-retention-tables.js';
import { checkExpressions } from '../src/personal-data-matrix.js';

function schema() {
  const db = new Database(':memory:');
  db.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8'));
  return db;
}
it('保持する表の消去値は実DDLの単独CHECKをすべて満たす', () => {
  const db = schema();
  try {
    const failures: string[] = [];
    const mixedTables = new Set<string>();
    for (const [table, columns] of Object.entries(PERSONAL_DATA_COLUMNS)) {
      if ((RETENTION_TABLES[table]?.category === 'purge' && !PURGE_KEPT_ROWS[table]) || !personalTenantScope(table, '?')) continue;
      const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as { sql: string }).sql;
      const clear = new Map(personalClearColumns(table));
      for (const expression of checkExpressions(sql)) {
        const identifiers = new Set(expression.replace(/'(?:''|[^'])*'/g, '').match(/[A-Za-z_][A-Za-z_0-9]*/g) ?? []);
        const used = Object.keys(columns).filter(column => identifiers.has(column));
        if (!used.some(column => clear.has(column))) continue;
        if (!used.every(column => clear.has(column))) { mixedTables.add(table); continue; }
        const projection = used.map(column => `${personalEmptyValue(clear.get(column)!.empty!)} AS "${column}"`).join(',');
        const result = db.prepare(`SELECT (${expression}) AS valid FROM (SELECT ${projection})`).get() as { valid: number | null };
        if (result.valid === 0) failures.push(`${table}: ${expression}`);
      }
    }
    expect(failures).toEqual([]);
    // 複合条件を素通りさせず、下の実行試験で行を用意した表との増減を検出する。
    expect([...mixedTables].sort()).toEqual(['booking_monthly_contracts', 'musubo_individual_quotes', 'musubo_tenant_billing']);
  } finally { db.close(); }
});

it('保留中の月謝契約も、実DDLで許された行の状態と金額を保って消せる', () => {
  const source = schema();
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=OFF');
    const { sql } = source.prepare("SELECT sql FROM sqlite_master WHERE name='booking_monthly_contracts'").get() as { sql: string };
    // この試験はCHECK単独を調べる。退会のトリガーはWorkerの動作試験で検査する。
    db.exec(sql);
    db.exec(`INSERT INTO booking_monthly_contracts(id,tenant_id,account_id,friend_id,class_kind,class_id,plan_id,plan_version,name,amount,timezone,consent_version,consented_at,connected_account,connection_identity,service_state,service_reason,request_key,request_json,created_at,updated_at)
      VALUES('contract','ended','account','friend','menu','class','plan',1,'name',1000,'Asia/Tokyo','1','2026-01-01','acct_internal','identity','review_hold','private','key','{}','2026-01-01','2026-01-01');`);
    db.exec(`UPDATE booking_monthly_contracts SET ${personalAssignments('booking_monthly_contracts')}`);
    expect(db.prepare('SELECT amount,service_state,service_reason,consented_at FROM booking_monthly_contracts').get())
      .toEqual({ amount: 1000, service_state: 'review_hold', service_reason: '消去済み', consented_at: '2026-01-01' });
  } finally { db.close(); source.close(); }
});
it('同意ずみ料金と承認済み・未承認見積の実在する行を消去しても日時と状態を保つ', () => {
  const db = schema();
  try {
    db.pragma('foreign_keys=OFF');
    db.exec(`INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES('ended','ended','canceled','2020-01-01');
      INSERT INTO tenant_purge_guard(tenant_id,table_name) VALUES('ended','musubo_individual_quotes');
      INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,billing_interval,status,resumption_offer_json,resumption_consented_at,created_at,updated_at)
      VALUES('ended','{"name":"private"}','{"name":"private"}','2026-01-01','month','ended','{"email":"private"}','2026-02-01','2026-01-01','2026-02-01');
      INSERT INTO musubo_individual_quotes(id,application_id,tenant_id,revision,status,final_prices_json,customer_summary_json,expires_at,created_by,created_at,accepted_at,accepted_by)
      VALUES('accepted','application','ended',1,'accepted','{}','{}','2027-01-01','private','2026-01-01','2026-01-02','private'),
            ('draft','application','ended',2,'draft','{}','{}','2027-01-01','private','2026-01-01',NULL,NULL);`);
    expect(() => db.exec(`UPDATE musubo_tenant_billing SET ${personalAssignments('musubo_tenant_billing')}`)).not.toThrow();
    db.exec("DELETE FROM tenant_purge_guard");
    expect(() => db.exec(`UPDATE musubo_individual_quotes SET ${personalAssignments('musubo_individual_quotes')}`)).toThrow();
    db.exec("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES('other','other','canceled','2020-01-01'); INSERT INTO tenant_purge_guard VALUES('other','musubo_individual_quotes')");
    expect(() => db.exec(`UPDATE musubo_individual_quotes SET ${personalAssignments('musubo_individual_quotes')}`)).toThrow();
    db.exec("DELETE FROM tenant_purge_guard; INSERT INTO tenant_purge_guard VALUES('ended','musubo_individual_quotes')");
    expect(() => db.exec(`UPDATE musubo_individual_quotes SET ${personalAssignments('musubo_individual_quotes')},expires_at='2099-01-01'`)).toThrow(/quote.*immutable/);
    expect(() => db.exec(`UPDATE musubo_individual_quotes SET ${personalAssignments('musubo_individual_quotes')}`)).not.toThrow();
    expect(db.prepare('SELECT pricing_consented_at,resumption_consented_at,status,pricing_selection_json,resumption_offer_json FROM musubo_tenant_billing').get())
      .toEqual({ pricing_consented_at: '2026-01-01', resumption_consented_at: '2026-02-01', status: 'ended', pricing_selection_json: '{}', resumption_offer_json: '{}' });
    expect(db.prepare('SELECT accepted_at,accepted_by,status FROM musubo_individual_quotes ORDER BY revision').all())
      .toEqual([{ accepted_at: '2026-01-02', accepted_by: '消去済み', status: 'accepted' }, { accepted_at: null, accepted_by: null, status: 'draft' }]);
  } finally { db.close(); }
});
