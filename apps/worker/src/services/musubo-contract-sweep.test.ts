import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';
import { sweepMusuboContracts } from './musubo-core-subscription.js';
import { ensureMusuboSubscription } from './musubo-subscription-reconciliation.js';

vi.mock('./musubo-subscription-reconciliation.js', () => ({ ensureMusuboSubscription: vi.fn() }));
vi.mock('./musubo-contract-items.js', async (original) => ({ ...await original<object>(), isCombinedContract: () => true }));
afterEach(() => { vi.clearAllMocks(); });

const condition = JSON.stringify({ sourceConditionId: 'normal', sourceVersion: 1, internalName: '通常条件',
  appliedAt: '2026-12-01', trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE });

function company(f: ReturnType<typeof createTestD1>, id: string, customer: string | null, updatedAt: string) {
  f.raw.prepare('INSERT INTO tenants (id,name,stripe_customer_id) VALUES (?,?,?)').run(id, id, customer);
  f.raw.prepare(`INSERT INTO musubo_tenant_billing (tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,
    billing_interval,status,first_line_activated_at,trial_last_free_date,first_charge_date,created_at,updated_at)
    VALUES (?,?,'{}','2026-12-01','month','trialing','2026-12-01','2099-01-01','2099-01-02',?,?)`).run(id, condition, updatedAt, updatedAt);
  f.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active)
    VALUES (?,?,?,'token','secret',?,1)`).run(`line-${id}`, `line-${id}`, id, id);
  f.raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,friend_count_measured_on,updated_at)
    VALUES (?,?,'active','2026-12-01',10,'2026-12-01','2026-12-01')`).run(`line-${id}`, id);
}
const pad = (n: number) => String(n).padStart(2, '0');
const contractOf = (f: ReturnType<typeof createTestD1>, id: string) => (f.raw.prepare(
  'SELECT core_subscription_id AS id FROM musubo_tenant_billing WHERE tenant_id=?').get(id) as { id: string | null }).id;

it('お支払いの準備がまだの会社が何社あっても、後から来た会社の契約を作り、失敗には数えない', async () => {
  const f = createTestD1();
  for (let n = 1; n <= 25; n += 1) company(f, `waiting-${pad(n)}`, null, `2026-12-01T00:00:${pad(n)}.000Z`);
  company(f, 'ready', 'cus_ready', '2026-12-20T00:00:00.000Z');
  vi.mocked(ensureMusuboSubscription).mockResolvedValue({ id: 'sub_ready' } as never);
  const env = { DB: f.db, STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core', STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' } as WorkerBindings;
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 0 });
  expect(contractOf(f, 'ready')).toBe('sub_ready');
  f.raw.close();
});

it('20社が続けて失敗しても、次の回で21社目の契約を作る', async () => {
  const f = createTestD1();
  for (let n = 1; n <= 20; n += 1) company(f, `broken-${pad(n)}`, `cus_broken_${n}`, `2026-12-01T00:00:${pad(n)}.000Z`);
  company(f, 'ready', 'cus_ready', '2026-12-20T00:00:00.000Z');
  vi.mocked(ensureMusuboSubscription).mockImplementation(async (_env, input) => {
    if (input.customerId !== 'cus_ready') throw new Error('provider unavailable');
    return { id: 'sub_ready' } as never;
  });
  const env = { DB: f.db, STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core', STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' } as WorkerBindings;
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 20, failed: 20 });
  expect(contractOf(f, 'ready')).toBeNull();
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 20, failed: 19 });
  expect(contractOf(f, 'ready')).toBe('sub_ready');
  expect(contractOf(f, 'broken-01')).toBeNull();
  f.raw.close();
});

it('時刻の書き方が日本時間と世界標準時で混ざっていても、いちばん長く待っている会社から作る', async () => {
  const f = createTestD1();
  company(f, 'later', 'cus_later', '2026-12-20T00:00:00.000Z');
  company(f, 'earlier', 'cus_earlier', '2026-12-20T08:00:00.000+09:00');
  const order: string[] = [];
  vi.mocked(ensureMusuboSubscription).mockImplementation(async (_env, input) => { order.push(input.customerId); return { id: `sub_${input.customerId}` } as never; });
  const env = { DB: f.db, STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core', STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' } as WorkerBindings;
  await sweepMusuboContracts(env);
  expect(order).toEqual(['cus_earlier', 'cus_later']);
  f.raw.close();
});
