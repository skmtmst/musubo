import { afterEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { hqCouponCounts } from './coupon-counts.js';

const dbs: { raw: { close(): void } }[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.raw.close(); });

function setup() {
  const db = createTestD1();
  dbs.push(db);
  db.raw.exec("INSERT INTO tenants(id,name) VALUES ('tenant','統括'),('other','別')");
  /* 数え方だけを見る試験。配布の記録を直接入れるので、配布の手順の見張り（引き金）は外す。 */
  for (const { name } of db.raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='hq_template_distribution_results'").all() as { name: string }[]) db.raw.exec(`DROP TRIGGER "${name}"`);
  db.raw.exec('PRAGMA foreign_keys=OFF');
  for (const [id, tenant] of [['a', 'tenant'], ['b', 'tenant'], ['x', 'other']]) db.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES (?,?,?,'f','f',?)").run(id, id, id, tenant);
  const result = (run: string, template: string, account: string, finished: string, asset: string | null, status = 'succeeded') => db.raw.prepare(`INSERT INTO hq_template_distribution_results(run_id,tenant_id,template_id,template_version_id,target_account_id,preflight_id,idempotency_fingerprint,snapshot_token,status,finished_at,target_asset_id)
    VALUES (?,?,?,'v',?,?,?,'s',?,?,?)`).run(run, account === 'x' ? 'other' : 'tenant', template, account, `${run}-${account}`, `${run}-${account}`, status, finished, asset);
  let n = 0;
  const receipt = (asset: string, account: string) => db.raw.prepare("INSERT INTO coupon_receipts(id,line_account_id,asset_id,friend_id,source,asset_name,payload_snapshot,created_at,received_at) VALUES (?,?,?,?,'broadcast','c','{}','t','t')").run(`r${++n}`, account, asset, `f${n}`);
  const use = (asset: string, account: string, revoked: string | null = null) => db.raw.prepare("INSERT INTO coupon_redemptions(id,asset_id,friend_id,line_account_id,incoming_event_id,used_at,use_number,payload_snapshot,revoked_at) VALUES (?,?,?,?,?,'t',1,'{}',?)").run(`u${++n}`, asset, `f${n}`, account, `e${n}`, revoked);
  return { db, result, receipt, use };
}

describe('統括のクーポンの「配った数」「使われた数」', () => {
  it('配った先のクーポンの受け取りと使用（取り消しを除く）を合計する', async () => {
    const { db, result, receipt, use } = setup();
    result('run1', 't1', 'a', '2026-12-01T00:00:00Z', 'asset-a');
    result('run1', 't1', 'b', '2026-12-01T00:00:00Z', 'asset-b');
    receipt('asset-a', 'a'); receipt('asset-a', 'a'); receipt('asset-b', 'b');
    use('asset-a', 'a'); use('asset-b', 'b', '2026-12-02T00:00:00Z');
    const counts = await hqCouponCounts(db.db, 'tenant', ['t1']);
    expect(counts.get('t1')).toEqual({ received_count: 3, used_count: 1 });
  });
  it('記録の無い配布が最後の配布として残っているときは数えない（「—」）', async () => {
    const { db, result } = setup();
    result('run1', 't1', 'a', '2026-12-01T00:00:00Z', null);
    result('run2', 't1', 'b', '2026-12-02T00:00:00Z', 'asset-b');
    expect((await hqCouponCounts(db.db, 'tenant', ['t1'])).get('t1')).toEqual({ received_count: null, used_count: null });
  });
  it('同じアカウントに配り直して記録ができたら、そのクーポンで数える。失敗した配布・ほかの統括は見ない', async () => {
    const { db, result, receipt } = setup();
    result('run1', 't1', 'a', '2026-12-01T00:00:00Z', null);
    result('run2', 't1', 'a', '2026-12-03T00:00:00Z', 'asset-a2');
    result('run3', 't1', 'b', '2026-12-04T00:00:00Z', null, 'failed');
    result('run4', 't1', 'x', '2026-12-04T00:00:00Z', null);
    receipt('asset-a2', 'a');
    expect((await hqCouponCounts(db.db, 'tenant', ['t1'])).get('t1')).toEqual({ received_count: 1, used_count: 0 });
  });
  it('まだ配っていないものは 0', async () => {
    const { db } = setup();
    expect((await hqCouponCounts(db.db, 'tenant', ['t9'])).get('t9')).toEqual({ received_count: 0, used_count: 0 });
  });
});
