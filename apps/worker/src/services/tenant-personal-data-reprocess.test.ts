import { afterEach, beforeEach, expect, it } from 'vitest';
import { inspectTenantPersonalData } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

const NOW = '2026-12-01T00:00:00.000Z';
const PREVIOUS = '2026-06-01T00:00:00.000Z';
const approval = {tenantId: 'ended', previousPurgedAt: PREVIOUS};
let s: ReturnType<typeof createTestD1>;
beforeEach(() => {
  s = createTestD1({foreignKeys: true, now: () => new Date(NOW)});
  s.raw.prepare(`INSERT INTO tenants(id,name,contact_email,plan_status,retention_anchor_at,data_purged_at)
    VALUES('ended','private-company','private-mail','canceled','2026-01-01',?)`).run(PREVIOUS);
});
afterEach(() => s.raw.close());
const row = () => s.raw.prepare("SELECT name,contact_email,data_purged_at FROM tenants WHERE id='ended'").get();
const enabled = () => ({DB: s.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true'});

it('既処理会社は件数一覧で再承認待ちに分け、通常cronでは個人項目を空にしない', async () => {
  expect(await inspectTenantPersonalData(s.db, 'ended', NOW)).toMatchObject({due: false, targetKind: 'reapproval_required', previousPurgedAt: PREVIOUS});
  const before = row();
  expect((await processTenantDataPurge(enabled(), {now: NOW})).completed).toBe(0);
  expect(row()).toEqual(before);
});

it.each(['disabled', 'wrongTenant', 'staleApproval', 'restored', 'musuboLive', 'futureStamp', 'sameStamp', 'notExpired', 'newTrial'])(
  '個別承認の条件が欠けたら完了印を戻さない: %s', async kind => {
    if (kind === 'restored') s.raw.exec("UPDATE tenants SET plan_status='active' WHERE id='ended'");
    if (kind === 'notExpired') s.raw.exec("UPDATE tenants SET retention_anchor_at='2026-11-01' WHERE id='ended'");
    if (kind === 'newTrial') s.raw.exec("UPDATE tenants SET plan_status='trialing',trial_ends_at='2026-11-01' WHERE id='ended'");
    if (kind === 'musuboLive') s.raw.exec(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,billing_interval,status,created_at,updated_at)
      VALUES('ended','{}','{}','2026-01-01','month','active','2026-01-01','2026-01-01')`);
    if (kind === 'futureStamp') s.raw.exec("UPDATE tenants SET data_purged_at='2027-01-01' WHERE id='ended'");
    if (kind === 'sameStamp') s.raw.prepare("UPDATE tenants SET data_purged_at=? WHERE id='ended'").run(NOW);
    const before = row();
    const reprocessApproval = kind === 'wrongTenant' ? {...approval,tenantId: 'missing'}
      : kind === 'staleApproval' ? {...approval,previousPurgedAt: '2026-05-01'}
      : kind === 'futureStamp' ? {...approval,previousPurgedAt: '2027-01-01'}
      : kind === 'sameStamp' ? {...approval,previousPurgedAt: NOW} : approval;
    const result = await processTenantDataPurge(kind === 'disabled' ? {DB:s.db} : enabled(), {now: NOW,reprocessApproval});
    expect(result).toMatchObject({completed: 0, reprocessAccepted: false});
    expect(row()).toEqual(before);
  });

it('会社と前回完了印が合う承認で1回だけ再処理し、他社と金額を維持する', async () => {
  s.raw.exec(`INSERT INTO tenants(id,name,plan_status,data_purged_at) VALUES('other','other-company','canceled','2026-05-01');
    INSERT INTO billing_invoices(id,tenant_id,amount_due,amount_paid,amount_refunded,created_at,synced_at,hosted_invoice_url)
    VALUES('invoice','ended',100,100,0,'2026-01-01','2026-01-01','private-url');`);
  const result = await processTenantDataPurge(enabled(), {now: NOW,reprocessApproval: approval});
  expect(result).toMatchObject({completed: 1,reprocessAccepted: true});
  expect(row()).toMatchObject({name: '',contact_email: null});
  expect((row() as {data_purged_at: string}).data_purged_at).not.toBe(PREVIOUS);
  expect(s.raw.prepare("SELECT name FROM tenants WHERE id='other'").get()).toEqual({name: 'other-company'});
  expect(s.raw.prepare('SELECT amount_due,amount_paid,hosted_invoice_url FROM billing_invoices').get()).toEqual({amount_due:100,amount_paid:100,hosted_invoice_url:null});
  const after = row();
  expect(await processTenantDataPurge(enabled(), {now: NOW,reprocessApproval: approval})).toMatchObject({completed: 0,reprocessAccepted:false});
  expect(row()).toEqual(after);
});

it('明示承認後の途中失敗は未完了のまま残り、次の通常実行で続けられる', async () => {
  s.raw.exec("CREATE TRIGGER fixture_failure BEFORE UPDATE OF name ON tenants WHEN NEW.id='ended' BEGIN SELECT RAISE(ABORT,'fixture_failure'); END");
  expect(await processTenantDataPurge(enabled(), {now:NOW,reprocessApproval:approval})).toMatchObject({completed:0,reprocessAccepted:true});
  expect(row()).toEqual({name:'private-company',contact_email:'private-mail',data_purged_at:null});
  s.raw.exec('DROP TRIGGER fixture_failure');
  expect((await processTenantDataPurge(enabled(), {now:NOW})).completed).toBe(1);
});
