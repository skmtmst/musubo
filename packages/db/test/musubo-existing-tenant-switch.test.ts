import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE, DEFAULT_TENANT_ID, type AppliedMusuboCondition } from '@line-crm/shared';
import { asD1 } from './d1-test-helper.js';
import { planExistingTenantMusuboSwitch, switchExistingTenantToMusubo } from '../src/musubo-existing-tenant.js';
import { getMusuboTenantBilling, musuboLineConnectionAllowed } from '../src/musubo-tenant-billing.js';

const migration756 = readFileSync(new URL('../migrations/756_musubo_pricing_onboarding.sql', import.meta.url), 'utf8');
const migration769 = readFileSync(new URL('../migrations/769_musubo_contracted_linked_slots.sql', import.meta.url), 'utf8');

const snapshot: AppliedMusuboCondition = {
  sourceConditionId: 'condition-normal', sourceVersion: 1, internalName: '通常', appliedAt: '2026-12-07',
  trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0, discountEndsOn: null,
  schedule: { ...DEFAULT_MUSUBO_PRICE_SCHEDULE },
};
const NOW = '2026-12-07T20:00:00.000+09:00';

let raw: Database.Database;
let db: D1Database;

function addLine(id: string, tenantId: string | null, options: { active?: number; archived?: boolean; friends?: number; blocked?: number } = {}) {
  raw.prepare(`INSERT INTO line_accounts(id,name,tenant_id,is_active,archived_at,created_at) VALUES (?,?,?,?,?,?)`)
    .run(id, `店 ${id}`, tenantId, options.active ?? 1, options.archived ? '2026-11-01' : null, `2026-01-01T00:00:0${id.slice(-1)}`);
  for (let index = 0; index < (options.friends ?? 0); index += 1) {
    raw.prepare(`INSERT INTO friends(id,line_account_id,is_following) VALUES (?,?,1)`).run(`${id}-f${index}`, id);
  }
  for (let index = 0; index < (options.blocked ?? 0); index += 1) {
    raw.prepare(`INSERT INTO friends(id,line_account_id,is_following) VALUES (?,?,0)`).run(`${id}-b${index}`, id);
  }
}

beforeEach(() => {
  raw = new Database(':memory:');
  raw.pragma('foreign_keys=ON');
  raw.exec(`
    CREATE TABLE tenants(id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      plan_key TEXT, plan_status TEXT NOT NULL DEFAULT 'exempt', trial_ends_at TEXT, plan_updated_at TEXT,
      stripe_customer_id TEXT, stripe_subscription_id TEXT, signup_device_marker TEXT, created_at TEXT, updated_at TEXT,
      retention_anchor_at TEXT, purge_requested_at TEXT, data_purged_at TEXT);
    CREATE TABLE line_accounts(id TEXT PRIMARY KEY, name TEXT NOT NULL, tenant_id TEXT,
      is_active INTEGER NOT NULL DEFAULT 1, archived_at TEXT, created_at TEXT);
    CREATE TABLE friends(id TEXT PRIMARY KEY, line_account_id TEXT, is_following INTEGER NOT NULL);
    CREATE TABLE registration_applications(id TEXT PRIMARY KEY, status TEXT NOT NULL, tenant_id TEXT);
  `);
  raw.exec(migration756);
  raw.exec(migration769);
  raw.prepare(`INSERT INTO tenants(id,name,plan_key,plan_status) VALUES ('tenant-shed','運営の会社','pro','exempt')`).run();
  raw.prepare(`INSERT INTO tenants(id,name,plan_key,plan_status) VALUES ('tenant-other','別の会社','light','exempt')`).run();
  db = asD1(raw);
});
afterEach(() => { raw.close(); });

const billingRows = () => raw.prepare('SELECT COUNT(*) AS count FROM musubo_tenant_billing').get() as { count: number };
const usageRows = () => raw.prepare('SELECT line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,friend_count_measured_on,contracted_linked_slots FROM musubo_line_usage ORDER BY line_account_id').all();

describe('今ある統括を新料金へ移す', () => {
  it('下見は何も書かず、稼働中のLINE・ブロックを除いた友だち・無料期間・見積もりを返す', async () => {
    addLine('line-1', 'tenant-shed', { friends: 3, blocked: 2 });
    addLine('line-2', 'tenant-shed', { friends: 1 });
    addLine('line-3', 'tenant-shed', { active: 0, friends: 9 });
    addLine('line-4', 'tenant-shed', { archived: true, friends: 9 });
    addLine('line-5', 'tenant-other', { friends: 9 });
    const result = await planExistingTenantMusuboSwitch(db, { tenantId: 'tenant-shed', snapshot, interval: 'month', now: NOW });
    expect(result).toMatchObject({ ok: true, plan: {
      tenantId: 'tenant-shed', tenantName: '運営の会社', interval: 'month',
      lines: [
        { id: 'line-1', name: '店 line-1', friendCountExcludingBlocked: 3 },
        { id: 'line-2', name: '店 line-2', friendCountExcludingBlocked: 1 },
      ],
      friendCountExcludingBlocked: 4,
      activationDate: '2026-12-07', trialLastFreeDate: '2027-01-05', firstChargeDate: '2027-01-06',
    } });
    // 2個：1個目 5,900 ＋ 2個目 7,900 ＋ 統括 5,500
    expect(result.ok && result.plan.price.monthlyTotalYen).toBe(19_300);
    expect(billingRows().count).toBe(0);
    expect(usageRows()).toEqual([]);
  });

  it('実行は契約の記録1行と、稼働中のLINEごとの利用の記録を1回で入れ、無料期間を始める', async () => {
    addLine('line-1', 'tenant-shed', { friends: 3, blocked: 2 });
    addLine('line-2', 'tenant-shed', { friends: 1 });
    addLine('line-3', 'tenant-shed', { active: 0 });
    addLine('line-5', 'tenant-other', { friends: 9 });
    const result = await switchExistingTenantToMusubo(db, {
      tenantId: 'tenant-shed', snapshot, interval: 'month', now: NOW, expectedLineIds: ['line-2', 'line-1'],
    });
    expect(result.ok).toBe(true);
    const billing = await getMusuboTenantBilling(db, 'tenant-shed');
    expect(billing).toMatchObject({
      tenant_id: 'tenant-shed', application_id: null, quote_id: null, billing_interval: 'month', status: 'trialing',
      first_line_activated_at: NOW, trial_last_free_date: '2027-01-05', first_charge_date: '2027-01-06',
      pricing_consented_at: NOW, core_subscription_id: null, options_subscription_id: null,
    });
    expect(JSON.parse(billing!.pricing_snapshot_json)).toEqual(snapshot);
    expect(JSON.parse(billing!.pricing_selection_json!)).toMatchObject({
      selection: { lineCount: 2, friendCountExcludingBlocked: 4, googleBusinessCount: 1, instagramCount: 1, interval: 'month' },
      price: { monthlyTotalYen: 19_300 }, conditionId: 'condition-normal', conditionVersion: 1,
      source: 'existing_tenant_switch',
    });
    expect(usageRows()).toEqual([
      { line_account_id: 'line-1', tenant_id: 'tenant-shed', status: 'active', activated_at: NOW,
        friend_count_excluding_blocked: 3, friend_count_measured_on: '2026-12-07', contracted_linked_slots: 1 },
      { line_account_id: 'line-2', tenant_id: 'tenant-shed', status: 'active', activated_at: NOW,
        friend_count_excluding_blocked: 1, friend_count_measured_on: '2026-12-07', contracted_linked_slots: 1 },
    ]);
    expect(raw.prepare(`SELECT plan_key,plan_status,trial_ends_at FROM tenants WHERE id='tenant-shed'`).get())
      .toEqual({ plan_key: 'musubo', plan_status: 'exempt', trial_ends_at: null });
    // ほかの統括は変えない。
    expect(raw.prepare(`SELECT plan_key,plan_status FROM tenants WHERE id='tenant-other'`).get())
      .toEqual({ plan_key: 'light', plan_status: 'exempt' });
    expect(await getMusuboTenantBilling(db, 'tenant-other')).toBeNull();
    // 切り替えた後のLINEの追加は、新料金の「支払いの確認が要る」扱いになる。
    expect(await musuboLineConnectionAllowed(db, 'tenant-shed')).toBe('requires_payment');
  });

  it('顧客データを消し終えた統括を移すと、削除の予定と消し終えた印を空にして契約中に戻す', async () => {
    raw.prepare(`UPDATE tenants SET plan_status='canceled',retention_anchor_at='2026-08-01T00:00:00+09:00',
      purge_requested_at='2026-09-01T00:00:00+09:00',data_purged_at='2026-11-01T00:00:00+09:00' WHERE id IN ('tenant-shed','tenant-other')`).run();
    addLine('line-1', 'tenant-shed', { friends: 1 });
    const result = await switchExistingTenantToMusubo(db, {
      tenantId: 'tenant-shed', snapshot, interval: 'month', now: NOW, expectedLineIds: ['line-1'],
    });
    expect(result.ok).toBe(true);
    expect(raw.prepare(`SELECT plan_status,retention_anchor_at,purge_requested_at,data_purged_at FROM tenants WHERE id='tenant-shed'`).get())
      .toEqual({ plan_status: 'exempt', retention_anchor_at: null, purge_requested_at: null, data_purged_at: null });
    // ほかの統括の印は変えない。
    expect(raw.prepare(`SELECT data_purged_at FROM tenants WHERE id='tenant-other'`).get())
      .toEqual({ data_purged_at: '2026-11-01T00:00:00+09:00' });
  });

  it('統括の指定が無いLINE（最初の統括のもの）も、その統括の分として数える', async () => {
    raw.prepare(`INSERT INTO tenants(id,name) VALUES (?,'最初の統括')`).run(DEFAULT_TENANT_ID);
    addLine('line-1', null, { friends: 2 });
    const result = await switchExistingTenantToMusubo(db, {
      tenantId: DEFAULT_TENANT_ID, snapshot, interval: 'month', now: NOW, expectedLineIds: ['line-1'],
    });
    expect(result.ok).toBe(true);
    expect(usageRows()).toHaveLength(1);
  });

  it('2回目は何も書かず、切り替え済みと返す', async () => {
    addLine('line-1', 'tenant-shed', { friends: 3 });
    const input = { tenantId: 'tenant-shed', snapshot, interval: 'month' as const, now: NOW, expectedLineIds: ['line-1'] };
    expect((await switchExistingTenantToMusubo(db, input)).ok).toBe(true);
    expect(await switchExistingTenantToMusubo(db, { ...input, now: '2026-12-08T09:00:00.000+09:00' }))
      .toEqual({ ok: false, reason: 'already_switched' });
    expect(await planExistingTenantMusuboSwitch(db, input)).toEqual({ ok: false, reason: 'already_switched' });
    expect(billingRows().count).toBe(1);
    expect(usageRows()).toHaveLength(1);
    expect((await getMusuboTenantBilling(db, 'tenant-shed'))?.first_line_activated_at).toBe(NOW);
  });

  it('下見のあとで稼働中のLINEが変わっていたら、何も書かない', async () => {
    addLine('line-1', 'tenant-shed');
    addLine('line-2', 'tenant-shed');
    for (const expectedLineIds of [['line-1'], ['line-1', 'line-9'], ['line-1', 'line-2', 'line-3']]) {
      expect(await switchExistingTenantToMusubo(db, { tenantId: 'tenant-shed', snapshot, interval: 'month', now: NOW, expectedLineIds }))
        .toEqual({ ok: false, reason: 'changed' });
    }
    expect(billingRows().count).toBe(0);
    expect(usageRows()).toEqual([]);
    expect(raw.prepare(`SELECT plan_key FROM tenants WHERE id='tenant-shed'`).get()).toEqual({ plan_key: 'pro' });
  });

  it('前の統括の利用の記録が残っているLINEは、下見に出し、その記録をこの統括の記録に置き換える', async () => {
    addLine('line-1', 'tenant-shed', { friends: 2 });
    addLine('line-2', 'tenant-shed', { friends: 1 });
    raw.prepare(`INSERT INTO musubo_line_usage(line_account_id,tenant_id,status,activated_at,ended_at,billed_linked_slots,contracted_linked_slots,updated_at)
      VALUES ('line-2','tenant-other','ended','2026-11-01T00:00:00.000+09:00','2026-11-20T00:00:00.000+09:00',2,3,'2026-11-20T00:00:00.000+09:00')`).run();
    const input = { tenantId: 'tenant-shed', snapshot, interval: 'month' as const, now: NOW };
    const preview = await planExistingTenantMusuboSwitch(db, input);
    expect(preview.ok && preview.plan.carriedOver).toEqual([
      { lineId: 'line-2', lineName: '店 line-2', fromTenantId: 'tenant-other', status: 'ended' },
    ]);

    // 下見に出ていない置き換えはしない
    expect(await switchExistingTenantToMusubo(db, { ...input, expectedLineIds: ['line-1', 'line-2'] }))
      .toEqual({ ok: false, reason: 'changed' });
    expect(billingRows().count).toBe(0);

    const result = await switchExistingTenantToMusubo(db, {
      ...input, expectedLineIds: ['line-1', 'line-2'], expectedCarriedOverLineIds: ['line-2'],
    });
    expect(result.ok).toBe(true);
    expect(billingRows().count).toBe(1);
    expect(usageRows()).toEqual([
      { line_account_id: 'line-1', tenant_id: 'tenant-shed', status: 'active', activated_at: NOW,
        friend_count_excluding_blocked: 2, friend_count_measured_on: '2026-12-07', contracted_linked_slots: 1 },
      { line_account_id: 'line-2', tenant_id: 'tenant-shed', status: 'active', activated_at: NOW,
        friend_count_excluding_blocked: 1, friend_count_measured_on: '2026-12-07', contracted_linked_slots: 1 },
    ]);
    expect(raw.prepare(`SELECT ended_at,billed_linked_slots FROM musubo_line_usage WHERE line_account_id='line-2'`).get())
      .toEqual({ ended_at: null, billed_linked_slots: 0 });
  });

  it.each([
    ['tenant_missing', () => undefined, 'tenant-none'],
    ['no_active_line', () => { addLine('line-1', 'tenant-shed', { active: 0 }); }, 'tenant-shed'],
    ['legacy_subscription', () => {
      addLine('line-1', 'tenant-shed');
      raw.prepare(`UPDATE tenants SET stripe_subscription_id='sub_old' WHERE id='tenant-shed'`).run();
    }, 'tenant-shed'],
    ['needs_individual_quote', () => {
      for (let index = 0; index < 11; index += 1) addLine(`line-a${index}`, 'tenant-shed');
    }, 'tenant-shed'],
  ] as const)('%s のときは下見も実行も断り、何も書かない', async (reason, arrange, tenantId) => {
    arrange();
    expect(await planExistingTenantMusuboSwitch(db, { tenantId, snapshot, interval: 'month', now: NOW }))
      .toEqual({ ok: false, reason });
    expect(await switchExistingTenantToMusubo(db, { tenantId, snapshot, interval: 'month', now: NOW, expectedLineIds: ['line-1'] }))
      .toEqual({ ok: false, reason });
    expect(billingRows().count).toBe(0);
    expect(usageRows()).toEqual([]);
  });

  it('7個のLINEは、1個目＋2〜5個目＋6〜7個目＋統括で見積もる', async () => {
    for (let index = 1; index <= 7; index += 1) addLine(`line-${index}`, 'tenant-shed', { friends: 1 });
    const result = await planExistingTenantMusuboSwitch(db, { tenantId: 'tenant-shed', snapshot, interval: 'month', now: NOW });
    // 5,900 ＋ 7,900×4 ＋ 6,900×2 ＋ 統括 5,500
    expect(result.ok && result.plan.price.monthlyTotalYen).toBe(56_800);
  });
});
