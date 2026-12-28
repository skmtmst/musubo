import { afterEach, expect, it } from 'vitest';
import { personalAssignments, tenantDueForPurgeCondition, tenantDueForPurgeParams } from '@line-crm/db';
import { gapFixture } from '../test-utils/gap1.js';
import { grantEntitlement } from '../features/booking/booking-entitlements.js';
import { operateStorePass } from '../features/booking/store-pass-operations.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

const opened: ReturnType<typeof gapFixture>[] = [];
afterEach(() => { for (const d of opened.splice(0)) d.raw.close(); });
async function fixture() {
  const d = gapFixture(); opened.push(d); d.raw.pragma('foreign_keys=ON');
  d.raw.exec(`INSERT INTO rt_organizations(id,account_id,name,tenant_id) VALUES('org','a','店','t');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','本店','main','a');
    INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,created_by,created_at,idempotency_key,request_json,target_kind,store_id,status)
      VALUES('plan','a','ticket','券',1000,2,180,'o','2026-12-01','plan','{}','store_checkout','store','on_sale');`);
  const entitlement = await grantEntitlement(d.db, 'a', 'o', 'grant', { planId: 'plan', friendId: 'f', reason: '店頭', validFrom: new Date().toISOString() });
  const input = { account: 'a', store: 'store', friend: 'f', entitlement: entitlement.data.id, actor: 'device', operator: 'o', key: 'original-key', original: null };
  await operateStorePass(d.db, input);
  d.raw.exec("UPDATE tenants SET plan_status='canceled',retention_anchor_at='2020-01-01' WHERE id='t'");
  return { d, input };
}
function guard(d: ReturnType<typeof gapFixture>, tenant = 't', table = 'booking_store_pass_operations') {
  d.raw.prepare('INSERT INTO tenant_purge_guard(tenant_id,table_name) VALUES(?,?)').run(tenant, table);
}
function clear(d: ReturnType<typeof gapFixture>) {
  d.raw.exec(`UPDATE booking_store_pass_operations SET ${personalAssignments('booking_store_pass_operations')}`);
}
it.each(['canceled', 'trial', 'exempt', 'early'])( '正本が消去を許す会社はトリガーでも消去できる: %s', async kind => {
  const { d } = await fixture();
  if (kind === 'trial') d.raw.exec("UPDATE tenants SET plan_status='trialing',trial_ends_at='2020-01-01' WHERE id='t'");
  if (kind === 'exempt') d.raw.exec("UPDATE tenants SET plan_status='exempt' WHERE id='t'; INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at) VALUES('t','{}','month','ended','2020-01-01','2020-01-01')");
  if (kind === 'early') d.raw.exec("UPDATE tenants SET retention_anchor_at='2999-01-01',purge_requested_at='2020-01-01' WHERE id='t'");
  expect(d.raw.prepare(`SELECT count(*) AS n FROM tenants t WHERE t.id='t' AND ${tenantDueForPurgeCondition('t')}`).get(...tenantDueForPurgeParams(new Date().toISOString()))).toEqual({ n: 1 });
  guard(d); expect(() => clear(d)).not.toThrow();
});
it('消去対象の個人列だけ消し、残数と枚数と履歴の内部参照を変えない', async () => {
  const { d } = await fixture(); guard(d);
  const before = d.raw.prepare('SELECT * FROM booking_store_pass_operations').get() as Record<string, unknown>;
  const entitlement = d.raw.prepare('SELECT * FROM booking_entitlements').get();
  clear(d);
  const after = d.raw.prepare('SELECT * FROM booking_store_pass_operations').get() as Record<string, unknown>;
  expect(after).toMatchObject({ friend_id: null, friend_id_history: '', actor_id: '', operator_staff_id: '', request_json: '{}' });
  expect(after.request_key).toMatch(/^purged:[0-9a-f]{32}$/);
  for (const key of ['id','line_account_id','store_id','entitlement_id','action','original_id','remaining_before','remaining_after','created_at']) expect(after[key]).toEqual(before[key]);
  expect(d.raw.prepare('SELECT * FROM booking_entitlements').get()).toEqual(entitlement);
});
it.each(['missing','otherTenant','otherTable','active','notDue','finished','liveContract','resuming'])(
  '対象外のguard・会社では消去を拒み行を保つ: %s', async kind => {
    const { d } = await fixture();
    if (kind !== 'missing') guard(d, kind === 'otherTenant' ? 'other' : 't', kind === 'otherTable' ? 'booking_entitlements' : 'booking_store_pass_operations');
    if (kind === 'otherTenant') d.raw.exec("UPDATE tenants SET plan_status='canceled',retention_anchor_at='2020-01-01' WHERE id='other'");
    if (kind === 'active') d.raw.exec("UPDATE tenants SET plan_status='active' WHERE id='t'");
    if (kind === 'notDue') d.raw.exec("UPDATE tenants SET retention_anchor_at='2999-01-01' WHERE id='t'");
    if (kind === 'finished') d.raw.exec("UPDATE tenants SET data_purged_at='2026-01-01' WHERE id='t'");
    if (kind === 'resuming') d.raw.exec("UPDATE tenants SET plan_status='canceled' WHERE id='t'");
    if (kind === 'liveContract' || kind === 'resuming') d.raw.exec(`INSERT INTO musubo_tenant_billing(tenant_id,status,pricing_snapshot_json,billing_interval,created_at,updated_at${kind === 'resuming' ? ',resumption_requested_at,resumption_consented_at,resumption_line_account_id,resumption_friend_count,resumption_friend_measured_on,resumption_offer_json' : ''}) VALUES('t','${kind === 'resuming' ? 'ended' : 'active'}','{}','month','2026-01-01','2026-01-01'${kind === 'resuming' ? ",'2026-12-01','2026-12-01','a',0,'2026-12-01','{}'" : ''})`);
    const before = d.raw.prepare('SELECT * FROM booking_store_pass_operations').all();
    expect(() => clear(d)).toThrow('store_pass_history_immutable');
    expect(d.raw.prepare('SELECT * FROM booking_store_pass_operations').all()).toEqual(before);
  });
it('通常のUPDATEとDELETEはguardの有無を問わず拒み、消去に枚数変更を混ぜられない', async () => {
  const { d } = await fixture();
  for (const guarded of [false, true]) {
    if (guarded) guard(d);
    expect(() => d.raw.exec("UPDATE booking_store_pass_operations SET actor_id='changed'")).toThrow();
    expect(() => d.raw.exec('DELETE FROM booking_store_pass_operations')).toThrow();
    expect(() => d.raw.exec(`UPDATE booking_store_pass_operations SET ${personalAssignments('booking_store_pass_operations')},remaining_before=3,remaining_after=2`)).toThrow();
  }
});
it('退会消去を最後まで実行し、別会社は保ち、元の操作の再送で二重に減らない', async () => {
  const { d, input } = await fixture();
  d.raw.exec("INSERT INTO booking_sales_disclosures(line_account_id,seller_name,responsible_name,address,phone,email,refund_policy,updated_at) VALUES('a','seller','person','address','phone','email','policy','2026-12-01'),('b','other','other','other','other','other','other','2026-12-01')");
  const otherDisclosure = d.raw.prepare("SELECT * FROM booking_sales_disclosures WHERE line_account_id='b'").get();
  const other = d.raw.prepare("SELECT * FROM line_accounts WHERE id='b'").get();
  const counts = d.raw.prepare('SELECT remaining,issued_count,issuing_store_id,limited_validity FROM booking_entitlements').all();
  const result = await processTenantDataPurge({ DB: d.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' });
  expect(result, JSON.stringify(d.raw.prepare("SELECT after_json FROM audit_events WHERE action='tenant_data.purge_failed'").all())).toMatchObject({ completed: 1, failedTenants: 0 });
  expect(d.raw.prepare('SELECT friend_id,friend_id_history,actor_id,operator_staff_id,request_json FROM booking_store_pass_operations').get())
    .toEqual({ friend_id: null, friend_id_history: '', actor_id: '', operator_staff_id: '', request_json: '{}' });
  expect(d.raw.prepare("SELECT * FROM line_accounts WHERE id='b'").get()).toEqual(other);
  expect(d.raw.prepare("SELECT * FROM booking_sales_disclosures WHERE line_account_id='a'").get()).toBeUndefined();
  expect(d.raw.prepare("SELECT * FROM booking_sales_disclosures WHERE line_account_id='b'").get()).toEqual(otherDisclosure);
  await expect(operateStorePass(d.db, input)).rejects.toThrow('store_pass_unavailable');
  expect(d.raw.prepare('SELECT remaining,issued_count,issuing_store_id,limited_validity FROM booking_entitlements').all()).toEqual(counts);
  expect(d.raw.prepare('SELECT count(*) n FROM booking_store_pass_operations').get()).toEqual({ n: 1 });
  expect(d.raw.pragma('foreign_key_check')).toEqual([]);
});

it('複数の操作でも照合値を消せ、一意制約と再実行後の枚数を保つ', async () => {
  const { d, input } = await fixture();
  d.raw.exec("UPDATE tenants SET plan_status='active' WHERE id='t'");
  await operateStorePass(d.db, { ...input, key: 'second-key' });
  d.raw.exec("UPDATE tenants SET plan_status='canceled' WHERE id='t'");
  guard(d); clear(d); clear(d);
  const rows = d.raw.prepare('SELECT request_key FROM booking_store_pass_operations').all() as { request_key: string }[];
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map(row => row.request_key)).size).toBe(2);
  expect(rows.every(row => /^purged:[0-9a-f]{32}$/.test(row.request_key))).toBe(true);
  expect(d.raw.prepare('SELECT remaining,issued_count FROM booking_entitlements').get()).toEqual({ remaining: 0, issued_count: 2 });
});

it('消去途中に友だちが残っていても元のキーの再送で二重に減らない', async () => {
  const { d, input } = await fixture(); guard(d); clear(d);
  expect(d.raw.prepare("SELECT id FROM friends WHERE id='f'").get()).toEqual({ id: 'f' });
  await expect(operateStorePass(d.db, input)).rejects.toThrow('store_pass_unavailable');
  expect(d.raw.prepare('SELECT remaining FROM booking_entitlements').get()).toEqual({ remaining: 1 });
  expect(d.raw.prepare('SELECT count(*) n FROM booking_store_pass_operations').get()).toEqual({ n: 1 });
});
it('店舗が別会社に付け替わっても保持プランの個人項目だけを消せる', async () => {
  const { d } = await fixture();
  d.raw.exec("UPDATE rt_stores SET line_account_id='b' WHERE id='store'");
  const result = await processTenantDataPurge({ DB: d.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' });
  expect(result).toMatchObject({ completed: 1, failedTenants: 0 });
  expect(d.raw.prepare("SELECT name,price,count,store_id FROM booking_pass_plans WHERE id='plan'").get())
    .toEqual({ name: '', price: 1000, count: 2, store_id: 'store' });
});
it.each(['missing', 'otherTenant', 'changedPrice'])('プランの消去例外はguard不足と他社と金額変更を拒む: %s', async kind => {
  const { d } = await fixture();
  d.raw.exec("UPDATE rt_stores SET line_account_id='b' WHERE id='store'; UPDATE tenants SET plan_status='canceled',retention_anchor_at='2020-01-01' WHERE id='other'");
  if (kind !== 'missing') guard(d, kind === 'otherTenant' ? 'other' : 't', 'booking_pass_plans');
  const before = d.raw.prepare('SELECT * FROM booking_pass_plans').all();
  expect(() => d.raw.exec(`UPDATE booking_pass_plans SET ${personalAssignments('booking_pass_plans')}${kind === 'changedPrice' ? ',price=price+1' : ''}`)).toThrow('invalid_store_scope');
  expect(d.raw.prepare('SELECT * FROM booking_pass_plans').all()).toEqual(before);
});
it('個人消去を無効にして退会を終えた会社も承認後に再処理できる', async () => {
  const { d } = await fixture();
  d.raw.exec("INSERT INTO booking_sales_disclosures(line_account_id,seller_name,responsible_name,address,phone,email,refund_policy,updated_at) VALUES('a','seller','person','address','phone','email','policy','2026-12-01'); UPDATE booking_pass_plans SET line_sales_enabled=1 WHERE id='plan'");
  expect(await processTenantDataPurge({ DB: d.db })).toMatchObject({ completed: 1, failedTenants: 0 });
  const { data_purged_at: previousPurgedAt } = d.raw.prepare("SELECT data_purged_at FROM tenants WHERE id='t'").get() as { data_purged_at: string };
  const now = new Date(Date.parse(previousPurgedAt) + 1000).toISOString();
  expect(await processTenantDataPurge({ DB: d.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' }, { now, reprocessApproval: { tenantId: 't', previousPurgedAt } }))
    .toMatchObject({ completed: 1, failedTenants: 0 });
  expect(d.raw.prepare('SELECT friend_id_history,actor_id FROM booking_store_pass_operations').get()).toEqual({ friend_id_history: '', actor_id: '' });
});

it('返金・Stripe接続・料金同意・見積承認が揃った会社も日時と金額を保って消去を完了する', async () => {
  const { d } = await fixture();
  d.raw.exec(`INSERT INTO booking_payments(id,line_account_id,amount,provider,idempotency_key,created_at,updated_at,status,refunded_amount) VALUES('payment','a',1000,'stripe','payment','2026-01-01','2026-01-01','refunded',1000);
    INSERT INTO booking_payment_refunds(id,payment_id,line_account_id,idempotency_key,amount,reason,actor_id,actor_label,notification_status,created_at)
      VALUES('refund','payment','a','refund',1000,'private','o','private','not_requested','2026-01-01');
    INSERT INTO booking_payment_booking_links(id,payment_id,line_account_id,reason,actor_id,actor_label,created_at) VALUES('link','payment','a','private','o','private','2026-01-01');
    INSERT INTO booking_stripe_connect_states(line_account_id,state_hash,staff_id,session_hash,status,expires_at) VALUES('a',printf('%064d',1),'o',printf('%064d',2),'finished','2026-01-01');
    INSERT INTO registration_applications(id,company_name,contact_name,email,phone,referral_source,tenant_id,created_at,updated_at) VALUES('application','private','private','private','private','private','t','2026-01-01','2026-01-01');
    INSERT INTO musubo_individual_quotes(id,application_id,tenant_id,revision,status,final_prices_json,customer_summary_json,expires_at,created_by,created_at,accepted_at,accepted_by)
      VALUES('quote','application','t',1,'accepted','{}','{}','2027-01-01','private','2026-01-01','2026-01-02','private');
    INSERT INTO musubo_tenant_billing(tenant_id,application_id,quote_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,billing_interval,status,resumption_offer_json,resumption_consented_at,created_at,updated_at)
      VALUES('t','application','quote','{}','{"name":"private"}','2026-01-01','month','ended','{"email":"private"}','2026-02-01','2026-01-01','2026-01-01');`);
  expect(await processTenantDataPurge({ DB: d.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' })).toMatchObject({ completed: 1, failedTenants: 0 });
  expect(d.raw.prepare('SELECT amount,reason,created_at FROM booking_payment_refunds').get()).toEqual({ amount: 1000, reason: '消去済み', created_at: '2026-01-01' });
  expect(d.raw.prepare('SELECT reason FROM booking_payment_booking_links').get()).toEqual({ reason: '消去済み' });
  const state = d.raw.prepare('SELECT state_hash,session_hash FROM booking_stripe_connect_states').get() as { state_hash: string; session_hash: string };
  expect(state.state_hash).toMatch(/^purged:[0-9a-f]{57}$/); expect(state.session_hash).toMatch(/^purged:[0-9a-f]{57}$/);
  expect(d.raw.prepare('SELECT pricing_consented_at,resumption_consented_at,pricing_selection_json,resumption_offer_json,status FROM musubo_tenant_billing').get())
    .toEqual({ pricing_consented_at: '2026-01-01', resumption_consented_at: '2026-02-01', pricing_selection_json: '{}', resumption_offer_json: '{}', status: 'ended' });
  expect(d.raw.prepare('SELECT accepted_at,accepted_by,status FROM musubo_individual_quotes').get()).toEqual({ accepted_at: '2026-01-02', accepted_by: '消去済み', status: 'accepted' });
  expect(d.raw.pragma('foreign_key_check')).toEqual([]);
});
