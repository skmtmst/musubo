import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import { gapFixture, gapApp, gapCall, gapOwner } from '../../test-utils/gap1.js';
import { restaurantPayments } from '../../routes/restaurant-payments.js';
import { restaurantTest } from '../../routes/restaurant-test.js';
import { bookingStripeWebhook } from '../../routes/booking-stripe-webhook.js';
import { recoverRestaurantPayments } from './recovery.js';
import { deleteCustomerData } from '../../services/customer-data-deletion.js';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';

const baseEnv = {
  DEPLOY_ENV: 'staging',
  RESTAURANT_TEST_ENABLED: 'true',
  BOOKING_STRIPE_TEST_ENABLED: 'true',
  BOOKING_STRIPE_TEST_SECRET_KEY: 'sk_test_fixture',
  BOOKING_STRIPE_TEST_RETURN_ORIGIN: 'https://preview.example.test',
  BOOKING_STRIPE_TEST_CONNECT_WEBHOOK_SECRET: 'whsec_fixture',
};

const root = '/api/restaurant-test/payments';
const basePolicy = {
  kind: 'percent',
  value: 30,
  conditions: { minPeople: null, weekdays: null, timeBand: null },
  cancellation: {
    enabled: true,
    version: 1,
    tiers: [
      { beforeHours: 24, percent: 0 },
      { beforeHours: 0, percent: 50 },
    ],
    noShowPercent: 100,
  },
};

let f: ReturnType<typeof gapFixture>;
const opIdByProviderId = new Map<string, string>();

const buildApp = (bindings: Record<string, unknown> = baseEnv, staff: AuthenticatedStaff = gapOwner, impersonation = false) =>
  gapApp(f, [restaurantPayments, bookingStripeWebhook, restaurantTest], staff, impersonation, bindings);

const call = (path: string, body?: unknown, key = 'req-key', method = 'POST', account = 'a', staff: AuthenticatedStaff = gapOwner, bindings: Record<string, unknown> = baseEnv) =>
  gapCall(buildApp(bindings, staff), `${root}${path}?account_id=${account}`, method, body, key);

const readPaymentRow = (id?: string) =>
  (id
    ? f.raw.prepare('SELECT * FROM restaurant_reservation_payments WHERE id=?').get(id)
    : f.raw.prepare('SELECT * FROM restaurant_reservation_payments').get()) as Record<string, unknown> & {id:string;version:number;status:string;deposit_amount:number;checkout_id:string;customer_redacted_at:string|null;refunded_amount:number;onsite_paid:number;amount_total:number;friend_id:string};

const readResRow = (id = 'res') =>
  f.raw.prepare('SELECT * FROM rt_reservations WHERE id=?').get(id) as {
    id: string;
    status: string;
    table_id: string | null;
    confirmation_revision: number;
    customer_version: number;
  };

async function sendWebhook(
  event = 'evt_paid',
  change: Record<string, unknown> = {},
  type = 'checkout.session.completed',
  paymentId?: string,
  livemode = false,
) {
  const p = readPaymentRow(paymentId);
  const o = f.raw
    .prepare("SELECT * FROM booking_stripe_test_operations WHERE target_id=? AND kind='checkout'")
    .get(p.id) as { id: string; request_json: string };
  const s = JSON.parse(o.request_json);
  const object = {
    id: p.checkout_id,
    object: 'checkout.session',
    livemode,
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    customer: s.customer,
    amount_total: p.deposit_amount,
    currency: 'jpy',
    payment_intent: 'pi_paid',
    ...change,
  };
  const t = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify({
    id: event,
    account: 'acct_fixture',
    api_version: '2024-06-20',
    created: t,
    type,
    livemode,
    data: { object },
  });
  const sig = `t=${t},v1=${createHmac('sha256', 'whsec_fixture').update(`${t}.${raw}`).digest('hex')}`;
  return buildApp().request('/api/booking/stripe-test/webhook', {
    method: 'POST',
    body: raw,
    headers: { 'stripe-signature': sig },
  });
}

beforeEach(() => {
  opIdByProviderId.clear();
  f = gapFixture();
  f.raw.pragma('foreign_keys = ON');
  f.raw.exec(`
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id,liff_id)
      VALUES('a2','ch-a2','同テナント別店','test-token','secret','t','liff-a2');
    INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES('org','a','t','飲食統括');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone)
      VALUES('store','org','本店','s1','a','Asia/Tokyo'),
            ('store2','org','二号店','s2','a2','Asia/Tokyo');
    INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active)
      VALUES('table','store','T1','1番卓','table',1,4,1),
            ('table2','store','T2','2番卓','table',1,4,1);
    INSERT INTO rt_menu_items(id,store_id,kind,name,price,duration_minutes,status)
      VALUES('course','store','course','季節コース',4200,120,'active'),
            ('course2','store2','course','二号店コース',5000,120,'active');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,customer_phone,line_uid,guest_count,starts_at,ends_at,table_id,course_id,status,hold_expires_at)
      VALUES('res','store','line','山田太郎','09012345678','Uf',2,'2027-12-25T10:00:00.000Z','2027-12-25T12:00:00.000Z','table','course','pending',strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'));
    INSERT INTO booking_payment_connections(line_account_id,provider,provider_account_id,test_mode,connected_at)
      VALUES('a','stripe','acct_fixture',1,'2026-12-21'),
            ('a2','stripe','acct_fixture_2',1,'2026-12-21');
    UPDATE tenants SET feature_packs='["restaurant"]' WHERE id='t';
  `);
  f.raw.prepare("INSERT INTO restaurant_payment_policies VALUES('store','',?,1,'o','2026-12-21')").run(JSON.stringify(basePolicy));

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const u = String(url);
      const method = String(init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && u.includes('/v1/refunds/')) {
        const rid = u.split('/v1/refunds/')[1].split('?')[0];
        return Response.json({
          id: rid,
          object: 'refund',
          status: 'succeeded',
          payment_intent: 'pi_paid',
          amount: 2520,
          currency: 'jpy',
          metadata: { operation_id: opIdByProviderId.get(rid) },
        });
      }
      const p = new URLSearchParams(String(init?.body ?? ''));
      const id = p.get('metadata[operation_id]')!;
      const clean = id.replaceAll('-', '');
      if (u.endsWith('/customers')) {
        opIdByProviderId.set('cus_' + clean, id);
        return Response.json({ id: 'cus_' + clean, object: 'customer', livemode: false, metadata: { operation_id: id } });
      }
      if (u.endsWith('/refunds')) {
        opIdByProviderId.set('re_' + clean, id);
        return Response.json({
          id: 're_' + clean,
          object: 'refund',
          status: 'succeeded',
          payment_intent: p.get('payment_intent'),
          amount: Number(p.get('amount')),
          currency: 'jpy',
          metadata: { operation_id: id },
        });
      }
      opIdByProviderId.set('cs_test_' + clean, id);
      return Response.json({
        id: 'cs_test_' + clean,
        object: 'checkout.session',
        livemode: false,
        mode: 'payment',
        status: 'open',
        customer: p.get('customer'),
        amount_total: Number(p.get('line_items[0][price_data][unit_amount]')),
        currency: 'jpy',
        url: 'https://checkout.stripe.com/c/pay/test',
        metadata: { operation_id: id },
      });
    }),
  );
});

afterEach(() => {
  f.raw.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


export {baseEnv,basePolicy,root,buildApp,call,readPaymentRow,readResRow,sendWebhook,opIdByProviderId,deleteCustomerData,gapCall,gapOwner};
export const fixture=()=>f;
