import { expect, it, vi } from 'vitest';
import { PERSONAL_DATA_COLUMNS, PURGE_KEPT_ROWS, RETENTION_TABLES, getFormById, personalTenantScope } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { clearTenantPersonalRows } from './tenant-personal-data-purge.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { serializeForm, serializePublicForm } from '../routes/forms-definition-stopped-public-form-response.js';

it('台帳の全対象表を実際に点検し、見本の無い表も一段飛ばしたら検出する', async () => {
  const s = createTestD1({foreignKeys:true});
  // 本物のSQLiteで実行されたSQLを記録する。prepareしただけの表は数えない。
  const executed: string[] = [];
  const original = s.raw.prepare.bind(s.raw);
  const spy = vi.spyOn(s.raw, 'prepare').mockImplementation((sql: string) => {
    const statement = original(sql);
    const get = statement.get.bind(statement);
    statement.get = (...params: unknown[]) => {
      const result = get(...params);
      const table = /^SELECT 1 FROM (\w+) WHERE /.exec(sql)?.[1];
      if (table) executed.push(table);
      return result;
    };
    return statement;
  });
  try {
    // 行が無い場合も全表のSQLを通す。台帳の対象選択関数自体は期待値に使わない。
    for (const phase of ['before','after','tenant'] as const) {
      const begin=executed.length;
      expect(await clearTenantPersonalRows(s.db,'coverage-absent-tenant','2026-12-26',phase,
        async () => { throw new Error('行が無いDBで更新が始まった'); })).toMatchObject({finished:true});
      if(phase==='before')expect(executed[begin]).toBe('staff_members');
    }
    const expected = Object.entries(PERSONAL_DATA_COLUMNS).filter(([table,columns]) =>
      table !== 'billing_invoice_archives'
      && Object.values(columns).some(column => column.action === 'clear' || column.action === 'invoice')
      && personalTenantScope(table,'?') !== null
      && (RETENTION_TABLES[table]?.category !== 'purge' || !PURGE_KEPT_ROWS[table] || table === 'line_accounts'))
      .map(([table]) => table).sort();
    expect(expected).toContain('booking_audit_logs');
    // 担当者は前段で代理店の権限を先に狭め、後段で残った行の個人欄を再点検する。
    expect(executed.filter(table=>table==='staff_members')).toHaveLength(2);
    expect(executed.sort()).toEqual([...expected,'staff_members'].sort());
    const once=executed.filter(table=>table!=='staff_members');
    expect(new Set(once).size).toBe(once.length);
  } finally { spy.mockRestore(); s.raw.close(); }
});

it('他社のウェビナーが参照するフォームは消去後も管理画面・公開画面用に読み出せる', async () => {
  const s = createTestD1({foreignKeys:true});
  try {
    s.raw.exec(`INSERT INTO tenants(id,name,plan_status,retention_anchor_at)
      VALUES('ended','ended','canceled','2026-01-01'),('live','live','active',NULL);
      INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret)
      VALUES('a','ended','a','a','a','a'),('b','live','b','b','b','b');
      INSERT INTO forms(id,name,fields) VALUES('form','private-form','[{"name":"private","label":"private"}]');
      INSERT INTO form_accounts(form_id,line_account_id) VALUES('form','a');
      INSERT INTO webinars(id,account_id,title,slug,created_at,updated_at) VALUES('webinar','b','live webinar','live-webinar','2026-01-01','2026-01-01');
      INSERT INTO webinar_ctas(id,webinar_id,at_seconds,kind,title,button_label,form_id,created_at,updated_at)
      VALUES('cta','webinar',0,'form','live title','live button','form','2026-01-01','2026-01-01');`);
    const before = s.raw.prepare("SELECT * FROM webinar_ctas WHERE id='cta'").get();
    expect(await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},
      {now:'2026-12-26T00:00:00Z'})).toMatchObject({completed:1,failedTenants:0});
    const form = await getFormById(s.db, 'form');
    expect(form?.fields).toBe('[]');
    expect(serializeForm(form!).fields).toEqual([]);
    expect(serializePublicForm(form!).fields).toEqual([]);
    expect(s.raw.prepare("SELECT * FROM webinar_ctas WHERE id='cta'").get()).toEqual(before);
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  } finally { s.raw.close(); }
});
