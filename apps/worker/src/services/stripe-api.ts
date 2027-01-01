import { tracedFetch as fetch } from '@line-crm/shared/server';
import { musuboChargeDateEpoch } from '@line-crm/shared';
import { boundedHttpRequest } from '../lib/external-call/bounded-http.js';
/**
 * Stripe の API を呼ぶ小さな道具。SDK は使わず fetch で叩く（Workers で軽く保つ）。
 *
 * 鍵は `STRIPE_SECRET_KEY`（secret）。ここには値を書かない。
 * 送る形は Stripe の決まり（application/x-www-form-urlencoded、入れ子は `a[b]`）。
 */

export interface StripeEnv {
  STRIPE_SECRET_KEY?: string;
}

export class StripeApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly resultUnknown: boolean;
  constructor(status: number, message: string, code: string | null = null, resultUnknown = false) {
    super(message);
    this.name = 'StripeApiError';
    this.status = status;
    this.code = code;
    this.resultUnknown = resultUnknown;
  }
}

type FormValue = string | number | boolean | null | undefined | FormValue[] | { [key: string]: FormValue };

/** 入れ子のオブジェクトを `a[b][0]=x` の形にする。 */
export function encodeForm(input: Record<string, FormValue>): string {
  const params = new URLSearchParams();
  const walk = (prefix: string, value: FormValue) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(`${prefix}[${index}]`, item));
      return;
    }
    if (typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) walk(`${prefix}[${key}]`, inner);
      return;
    }
    params.set(prefix, String(value));
  };
  for (const [key, value] of Object.entries(input)) walk(key, value);
  return params.toString();
}

export async function stripeRequest<T>(
  env: StripeEnv,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, FormValue>,
  options: { idempotencyKey?: string; fetchImpl?: typeof fetch; signal?: AbortSignal; apiVersion?: string } = {},
): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) throw new StripeApiError(503, 'Stripe の接続設定がまだありません', 'not_configured');
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Authorization: `Basic ${btoa(`${env.STRIPE_SECRET_KEY}:`)}`,
    'Stripe-Version': options.apiVersion ?? '2024-06-20',
  };
  let url = `https://api.stripe.com${path}`;
  let payload: string | undefined;
  if (method === 'GET') {
    if (body) url += `?${encodeForm(body)}`;
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    payload = body ? encodeForm(body) : '';
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  }
  /*
   * Stripe への輸送失敗（到達不能）は fetch 自体の throw になる。
   * 包まずに投げると口側の汎用 500（内部文）へ落ちる。502 の
   * StripeApiError に包み、口側の日本語案内（502）へ載せる。
   * 実際の決済・送信はしない（試験は偽の応答で）。
   */
  let res: Response;
  try {
    res = await boundedHttpRequest(url, { method, headers, body: payload, signal: options.signal }, { timeoutMs: 10_000, maxResponseBytes: 1024 * 1024, fetch: fetchImpl });
  } catch {
    throw new StripeApiError(502, '決済サービスにつながりませんでした', 'network_unreachable', method !== 'GET');
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const error = (json as { error?: { message?: string; code?: string } } | null)?.error;
    throw new StripeApiError(res.status, error?.message ?? `Stripe error ${res.status}`, error?.code ?? null, method !== 'GET' && (res.status === 408 || res.status >= 500));
  }
  return json as T;
}

export interface StripeCustomer {
  id: string;
  email: string | null;
  name: string | null;
  invoice_settings?: { default_payment_method?: string | null } | null;
}

export interface StripeCheckoutSession {
  id: string;
  url: string | null;
  customer: string | null;
  subscription: string | null;
  setup_intent?: string | null;
  mode?: 'payment' | 'setup' | 'subscription';
  status?: 'open' | 'complete' | 'expired';
  client_reference_id: string | null;
  metadata?: Record<string, string>;
}

export interface StripeCard { brand: string; last4: string; expMonth: number; expYear: number }

/** 決済サービスの通知の控え（過去30日分）。通知を取りこぼした時に読み直す。 */
export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

export interface StripeSetupIntent {
  id: string;
  status: string;
  customer: string | null;
  payment_method: string | null;
}

export interface StripePortalSession {
  id: string;
  url: string;
}

export interface StripePrice {
  id: string;
  unit_amount: number | null;
  currency: string;
  recurring?: { interval: string } | null;
}

export interface StripeSubscription {
  id: string;
  status: string;
  customer: string;
  trial_end?: number | null;
  latest_invoice?: string | null;
  current_period_end?: number;
  current_period_start?: number;
  cancel_at?: number | null;
  cancel_at_period_end?: boolean;
  pause_collection?: { behavior?: string } | null;
  metadata?: Record<string, string>;
  items: { data: Array<{ id?: string; quantity?: number; current_period_start?: number; price: {
    id: string; product?: string; unit_amount?: number | null; currency?: string;
    tax_behavior?: string; recurring?: { interval: string } | null;
  }; current_period_end?: number }> };
}

export interface StripeInvoicePreview {
  amount_due: number;
  currency: string;
  lines: { has_more: boolean; data: Array<{
    amount: number;
    proration: boolean;
    type: string;
    subscription_item: string | null;
    period: { start: number; end: number };
  }> };
}

export interface StripeInvoice {
  id: string;
  number: string | null;
  status: string | null;
  amount_paid: number;
  amount_due: number;
  amount_remaining: number;
  currency: string;
  created: number;
  customer: string | null;
  subscription: string | null;
  parent?: unknown;
  billing_reason?: string | null;
  metadata?: Record<string, string> | null;
  charge: string | { id: string; amount_refunded: number } | null;
  period_start: number | null;
  period_end: number | null;
  status_transitions?: { paid_at?: number | null } | null;
  hosted_invoice_url: string | null;
  invoice_pdf: string | null;
  lines?: { data: Array<{
    id?: string;
    amount?: number;
    metadata?: Record<string, string> | null;
    description: string | null;
    price?: { product?: string | { id: string } | null; recurring?: { interval?: string | null } | null } | null;
    pricing?: { price_details?: { product?: string | null } | null } | null;
    period?: { start: number; end: number } | null;
  }> };
}

/**
 * The service period an invoice pays for. The invoice's own period_start/period_end look back one
 * period for a subscription, so the next charge date is only on its lines.
 */
export function stripeInvoiceServicePeriod(invoice: Pick<StripeInvoice, 'lines'>): { start: number; end: number } | null {
  const periods = (invoice.lines?.data ?? []).flatMap(({ period }) => (period
    && Number.isSafeInteger(period.start) && Number.isSafeInteger(period.end) && period.end > period.start ? [period] : []));
  return periods.reduce<{ start: number; end: number } | null>((latest, period) => (!latest || period.end > latest.end ? period : latest), null);
}

/** Snapshot events can contain an ID or an expanded reference. */
export function stripeExpandableId(value: unknown): string | null {
  if (typeof value === 'string') return value || null;
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') return value.id || null;
  return null;
}

/** The endpoint's snapshot version may differ from the version pinned for API requests. */
export function stripeInvoiceSubscriptionId(invoice: object): string | null {
  const parent = 'parent' in invoice
    ? invoice.parent as { subscription_details?: { subscription?: unknown } } | null | undefined
    : undefined;
  const direct = 'subscription' in invoice ? stripeExpandableId(invoice.subscription) : null;
  return direct ?? stripeExpandableId(parent?.subscription_details?.subscription);
}

export interface StripeInvoiceListOptions {
  limit?: number;
  startingAfter?: string;
  createdGte?: number;
}

/** 異議申し立て。だれの請求かは、支払いからたどる。 */
export interface StripeDispute {
  id: string;
  amount: number;
  status: string;
  paymentIntentId: string | null;
  dueBy: number | null;
}

export interface StripePaymentIntent {
  id: string;
  invoice: string | null;
}

export interface MusuboSubscriptionInput {
  customerId: string;
  tenantId: string;
  productId: string;
  purpose: 'core' | 'options';
  interval: 'month' | 'year';
  unitAmountYen: number;
  firstChargeDateJst: string;
  idempotencyKey: string;
  /** 月払いだけ。追加の料金を同じ契約の2つめの項目に入れ、請求を1件にする。 */
  options?: { productId: string; unitAmountYen: number };
}

/** LINEの料金と、いっしょに請求する追加の料金。 */
const recurringItems = (input: Pick<MusuboSubscriptionInput, 'productId' | 'unitAmountYen' | 'interval' | 'options'>) =>
  [input, ...(input.options ? [input.options] : [])].map((item) => ({ price_data: {
    currency: 'jpy', product: item.productId, unit_amount: item.unitAmountYen,
    tax_behavior: 'inclusive', recurring: { interval: input.interval },
  }, quantity: 1 }));

function validOptions(input: Pick<MusuboSubscriptionInput, 'productId' | 'purpose' | 'interval' | 'options'>): boolean {
  return !input.options || (input.purpose === 'core' && input.interval === 'month'
    && /^prod_[A-Za-z0-9]+$/.test(input.options.productId) && input.options.productId !== input.productId
    && Number.isSafeInteger(input.options.unitAmountYen) && input.options.unitAmountYen >= 0);
}

function validMusuboSubscription(input: MusuboSubscriptionInput): void {
  if (!/^cus_[A-Za-z0-9]+$/.test(input.customerId)
    || !/^prod_[A-Za-z0-9]+$/.test(input.productId)
    || !input.tenantId.trim()
    || !['core', 'options'].includes(input.purpose)
    || !['month', 'year'].includes(input.interval)
    || !Number.isSafeInteger(input.unitAmountYen) || input.unitAmountYen < 0
    || !/^\d{4}-\d{2}-\d{2}$/.test(input.firstChargeDateJst)
    || !validOptions(input)
    || !input.idempotencyKey || input.idempotencyKey.length > 255) {
    throw new RangeError('Invalid musubo subscription request');
  }
}

export const stripeApi = {
  scheduleMusuboTermination: (env: StripeEnv, subscriptionId: string, endEpoch: number,
    idempotencyKey: string, fetchImpl?: typeof fetch) => {
    if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId) || !Number.isSafeInteger(endEpoch)
      || endEpoch <= 0) throw new RangeError('Invalid musubo termination');
    return stripeRequest<StripeSubscription>(env, 'POST',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { cancel_at: endEpoch, proration_behavior: 'none' }, { fetchImpl, idempotencyKey });
  },
  undoMusuboTermination: (env: StripeEnv, subscriptionId: string,
    idempotencyKey: string, fetchImpl?: typeof fetch) => {
    if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) throw new RangeError('Invalid musubo termination');
    return stripeRequest<StripeSubscription>(env, 'POST',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { cancel_at: '', cancel_at_period_end: false, proration_behavior: 'none' },
      { fetchImpl, idempotencyKey });
  },
  cancelMusuboSubscription: (env: StripeEnv, subscriptionId: string,
    idempotencyKey: string, fetchImpl?: typeof fetch) => {
    if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) throw new RangeError('Invalid musubo termination');
    return stripeRequest<StripeSubscription>(env, 'DELETE',
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { invoice_now: false, prorate: false }, { fetchImpl, idempotencyKey });
  },
  /** 止めている間に来た請求日の分は、請求せずに取り消す。前からの未払いは、そのまま支払える。 */
  setMusuboCollectionPaused: (env: StripeEnv, subscriptionId: string, paused: boolean, fetchImpl?: typeof fetch) => {
    if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) throw new RangeError('Invalid musubo contract');
    return stripeRequest<StripeSubscription>(env, 'POST', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { pause_collection: paused ? { behavior: 'void' } : '' }, { fetchImpl });
  },
  /** 止めていた契約を、いまから新しい期間で始め直す。止める印を外すのと同時なので、二度は始まらない。 */
  restartMusuboCollection: (env: StripeEnv, subscriptionId: string, idempotencyKey: string, fetchImpl?: typeof fetch) => {
    if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) throw new RangeError('Invalid musubo contract');
    return stripeRequest<StripeSubscription>(env, 'POST', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { pause_collection: '', billing_cycle_anchor: 'now', proration_behavior: 'none', payment_behavior: 'allow_incomplete' },
      { fetchImpl, idempotencyKey });
  },
  updateMusuboRecurringAmount: (env: StripeEnv, input: {
    subscriptionId: string; itemId: string; productId: string;
    interval: 'month' | 'year'; amountYen: number; idempotencyKey: string;
  }, fetchImpl?: typeof fetch) => {
    if (!/^sub_[A-Za-z0-9]+$/.test(input.subscriptionId)
      || !/^si_[A-Za-z0-9]+$/.test(input.itemId)
      || !/^prod_[A-Za-z0-9]+$/.test(input.productId)
      || !Number.isSafeInteger(input.amountYen) || input.amountYen < 0) {
      throw new RangeError('Invalid musubo recurring amount');
    }
    return stripeRequest<StripeSubscription>(env, 'POST',
      `/v1/subscriptions/${encodeURIComponent(input.subscriptionId)}`, {
        items: [{ id: input.itemId, price_data: {
          currency: 'jpy', product: input.productId, unit_amount: input.amountYen,
          tax_behavior: 'inclusive', recurring: { interval: input.interval },
        }, quantity: 1 }],
        proration_behavior: 'none', payment_behavior: 'error_if_incomplete',
        // 0円から有料へ変えると、決済サービスはその場で請求し、請求日も今日へ動かす。次の請求日のまま変える。
        billing_cycle_anchor: 'unchanged',
      }, { fetchImpl, idempotencyKey: input.idempotencyKey });
  },
  /** An addition invoice owns its only line item; unrelated pending items are excluded. */
  createMusuboAdditionInvoice: (
    env: StripeEnv,
    input: { customerId: string; tenantId: string; additionId: string },
    fetchImpl?: typeof fetch,
  ) => stripeRequest<StripeInvoice>(env, 'POST', '/v1/invoices', {
    customer: input.customerId,
    collection_method: 'charge_automatically',
    auto_advance: false,
    pending_invoice_items_behavior: 'exclude',
    currency: 'jpy',
    metadata: { tenant_id: input.tenantId, purpose: 'musubo_addition', addition_id: input.additionId },
  }, { fetchImpl, idempotencyKey: `musubo-addition-invoice-${input.additionId}` }),

  createMusuboAdditionInvoiceItem: (
    env: StripeEnv,
    input: { customerId: string; invoiceId: string; additionId: string; amountYen: number; description: string },
    fetchImpl?: typeof fetch,
  ) => stripeRequest<{ id: string; invoice: string; amount: number }>(env, 'POST', '/v1/invoiceitems', {
    customer: input.customerId,
    invoice: input.invoiceId,
    amount: input.amountYen,
    currency: 'jpy',
    description: input.description,
    metadata: { addition_id: input.additionId },
  }, { fetchImpl, idempotencyKey: `musubo-addition-item-${input.additionId}` }),

  finalizeMusuboAdditionInvoice: (env: StripeEnv, invoiceId: string, additionId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeInvoice>(env, 'POST', `/v1/invoices/${encodeURIComponent(invoiceId)}/finalize`, {
      auto_advance: false,
    }, { fetchImpl, idempotencyKey: `musubo-addition-finalize-${additionId}` }),

  payMusuboAdditionInvoice: (env: StripeEnv, invoiceId: string, additionId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeInvoice>(env, 'POST', `/v1/invoices/${encodeURIComponent(invoiceId)}/pay`, undefined,
      { fetchImpl, idempotencyKey: `musubo-addition-pay-${additionId}` }),

  retrieveInvoice: (env: StripeEnv, invoiceId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeInvoice>(env, 'GET', `/v1/invoices/${encodeURIComponent(invoiceId)}`, undefined, { fetchImpl }),

  voidInvoice: (env: StripeEnv, invoiceId: string, additionId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeInvoice>(env, 'POST', `/v1/invoices/${encodeURIComponent(invoiceId)}/void`, undefined,
      { fetchImpl, idempotencyKey: `musubo-addition-void-${additionId}` }),

  listInvoiceLines: (env: StripeEnv, invoiceId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<{ data: Array<{ id: string; amount: number; metadata?: Record<string, string> | null }>; has_more: boolean }>(
      env, 'GET', `/v1/invoices/${encodeURIComponent(invoiceId)}/lines`, { limit: 100 }, { fetchImpl }),

  listCustomerSubscriptions: (
    env: StripeEnv, customerId: string, startingAfter?: string, fetchImpl?: typeof fetch,
  ) => stripeRequest<{ data: StripeSubscription[]; has_more: boolean }>(env, 'GET', '/v1/subscriptions', {
    customer: customerId, status: 'all', limit: 100, starting_after: startingAfter,
  }, { fetchImpl }),

  /** 年払いの基本料金と月払いのオプションは別契約、月払い同士は1つの契約にし、無料期間終了日で開始する。 */
  createMusuboSubscription: (
    env: StripeEnv,
    input: MusuboSubscriptionInput,
    fetchImpl?: typeof fetch,
  ) => {
    validMusuboSubscription(input);
    const trialEndEpoch = musuboChargeDateEpoch(input.firstChargeDateJst);
    return stripeRequest<StripeSubscription>(env, 'POST', '/v1/subscriptions', {
      customer: input.customerId,
      collection_method: 'charge_automatically',
      payment_behavior: 'default_incomplete',
      trial_end: trialEndEpoch,
      trial_settings: { end_behavior: { missing_payment_method: 'create_invoice' } },
      items: recurringItems(input),
      metadata: { tenant_id: input.tenantId, purpose: `musubo_${input.purpose}`, ...(input.options ? { includes_options: '1' } : {}) },
    }, { fetchImpl, idempotencyKey: input.idempotencyKey });
  },

  /** A restarted contract is a new generation; prepaid time is deferred, expired time bills now. */
  createMusuboResumptionSubscription: (env: StripeEnv, input: {
    customerId: string; tenantId: string; productId: string; purpose: 'core' | 'options';
    interval: 'month' | 'year'; unitAmountYen: number; generation: number;
    chargeAtEpoch?: number; idempotencyKey: string; options?: MusuboSubscriptionInput['options'];
  }, fetchImpl?: typeof fetch) => {
    if (!/^cus_[A-Za-z0-9]+$/.test(input.customerId)
      || !/^prod_[A-Za-z0-9]+$/.test(input.productId) || !input.tenantId.trim()
      || !Number.isSafeInteger(input.generation) || input.generation < 1
      || !Number.isSafeInteger(input.unitAmountYen) || input.unitAmountYen < 0
      || (input.chargeAtEpoch !== undefined && (!Number.isSafeInteger(input.chargeAtEpoch)
        || input.chargeAtEpoch <= Math.floor(Date.now() / 1000)))
      || !validOptions(input)
      || !input.idempotencyKey || input.idempotencyKey.length > 255) {
      throw new RangeError('Invalid musubo resumption subscription request');
    }
    return stripeRequest<StripeSubscription>(env, 'POST', '/v1/subscriptions', {
      customer: input.customerId,
      collection_method: 'charge_automatically',
      payment_behavior: input.chargeAtEpoch ? 'default_incomplete' : 'error_if_incomplete',
      ...(input.chargeAtEpoch ? { trial_end: input.chargeAtEpoch,
        trial_settings: { end_behavior: { missing_payment_method: 'create_invoice' } } } : {}),
      items: recurringItems(input),
      metadata: { tenant_id: input.tenantId, purpose: `musubo_${input.purpose}`, ...(input.options ? { includes_options: '1' } : {}),
        resumption_generation: String(input.generation) },
    }, { fetchImpl, idempotencyKey: input.idempotencyKey });
  },

  createInvoicePreview: (
    env: StripeEnv,
    input: { subscriptionId: string; itemId: string; priceId: string; quantity: number; prorationDate: number },
    fetchImpl?: typeof fetch,
  ) => stripeRequest<StripeInvoicePreview>(env, 'POST', '/v1/invoices/create_preview', {
    subscription: input.subscriptionId,
    subscription_details: {
      items: [{ id: input.itemId, price: input.priceId, quantity: input.quantity }],
      proration_behavior: 'create_prorations',
      proration_date: input.prorationDate,
    },
  }, { fetchImpl }),

  createCustomer: (env: StripeEnv, input: { name: string; email: string | null; tenantId: string }, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeCustomer>(env, 'POST', '/v1/customers', {
      name: input.name,
      email: input.email,
      metadata: { tenant_id: input.tenantId },
    }, { fetchImpl, idempotencyKey: `customer-${input.tenantId}` }),

  createCheckoutSession: (
    env: StripeEnv,
    input: { customerId: string; priceId: string; tenantId: string; planKey: string; successUrl: string; cancelUrl: string },
    fetchImpl?: typeof fetch,
  ) =>
    stripeRequest<StripeCheckoutSession>(env, 'POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      customer: input.customerId,
      client_reference_id: input.tenantId,
      line_items: [{ price: input.priceId, quantity: 1 }],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      allow_promotion_codes: true,
      locale: 'ja',
      metadata: { tenant_id: input.tenantId, plan_key: input.planKey },
      subscription_data: { metadata: { tenant_id: input.tenantId, plan_key: input.planKey } },
    }, { fetchImpl }),

  /** Card collection without a charge or a subscription. The webhook must verify the SetupIntent. */
  createCardSetupSession: (
    env: StripeEnv,
    input: { customerId: string; tenantId: string; successUrl: string; cancelUrl: string; logoUrl: string },
    fetchImpl?: typeof fetch,
  ) => stripeRequest<StripeCheckoutSession>(env, 'POST', '/v1/checkout/sessions', {
    mode: 'setup',
    customer: input.customerId,
    client_reference_id: input.tenantId,
    currency: 'jpy',
    payment_method_types: ['card'],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    locale: 'ja',
    branding_settings: {
      display_name: 'musubo',
      logo: { type: 'url', url: input.logoUrl },
    },
    metadata: { tenant_id: input.tenantId, purpose: 'musubo_card_setup' },
  }, { fetchImpl, apiVersion: '2025-10-29.clover' }),

  retrieveCheckoutSession: (env: StripeEnv, sessionId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeCheckoutSession>(env, 'GET', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, undefined, { fetchImpl }),

  listCustomerCheckoutSessions: (env: StripeEnv, customerId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<{ data: StripeCheckoutSession[]; has_more: boolean }>(env, 'GET', '/v1/checkout/sessions',
      { customer: customerId, limit: 10, status: 'complete' }, { fetchImpl }),

  retrieveSetupIntent: (env: StripeEnv, setupIntentId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeSetupIntent>(env, 'GET', `/v1/setup_intents/${encodeURIComponent(setupIntentId)}`, undefined, { fetchImpl }),

  retrieveCustomer: (env: StripeEnv, customerId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeCustomer>(env, 'GET', `/v1/customers/${encodeURIComponent(customerId)}`, undefined, { fetchImpl }),

  /** 登録中のカードの種類・下4けた・期限だけを読む。どこにも保存しない。 */
  retrieveDefaultCard: async (env: StripeEnv, customerId: string, fetchImpl?: typeof fetch): Promise<StripeCard | null> => {
    const customer = await stripeRequest<{ id: string; invoice_settings?: { default_payment_method?: {
      card?: { brand?: string; last4?: string; exp_month?: number; exp_year?: number } | null } | string | null } | null }>(
      env, 'GET', `/v1/customers/${encodeURIComponent(customerId)}`,
      { expand: ['invoice_settings.default_payment_method'] }, { fetchImpl });
    if (customer.id !== customerId) throw new StripeApiError(502, 'Customer could not be verified');
    const method = customer.invoice_settings?.default_payment_method;
    const card = method && typeof method === 'object' ? method.card : null;
    return card?.last4 && card.exp_month && card.exp_year
      ? { brand: card.brand ?? '', last4: card.last4, expMonth: card.exp_month, expYear: card.exp_year } : null;
  },

  /** 確定済みの請求を、登録中のカードで支払う。同じ請求が二度支払われることはない。 */
  payInvoice: (env: StripeEnv, invoiceId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeInvoice>(env, 'POST', `/v1/invoices/${encodeURIComponent(invoiceId)}/pay`, undefined, { fetchImpl }),

  listEvents: (env: StripeEnv, input: { types: readonly string[]; createdGte: number; createdLte?: number; startingAfter?: string },
    fetchImpl?: typeof fetch) => stripeRequest<{ data: StripeEvent[]; has_more: boolean }>(env, 'GET', '/v1/events', {
    types: [...input.types], created: { gte: input.createdGte, lte: input.createdLte },
    limit: 100, starting_after: input.startingAfter,
  }, { fetchImpl }),

  setCustomerDefaultPaymentMethod: (env: StripeEnv, customerId: string, paymentMethodId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeCustomer>(env, 'POST', `/v1/customers/${encodeURIComponent(customerId)}`, {
      invoice_settings: { default_payment_method: paymentMethodId },
    }, { fetchImpl, idempotencyKey: `default-card-${customerId}-${paymentMethodId}` }),

  /** cardOnly＝カードの変更だけの画面。解約や契約の変更へは進めない。 */
  createPortalSession: (env: StripeEnv, input: { customerId: string; returnUrl: string; cardOnly?: boolean }, fetchImpl?: typeof fetch) =>
    stripeRequest<StripePortalSession>(env, 'POST', '/v1/billing_portal/sessions', {
      customer: input.customerId,
      return_url: input.returnUrl,
      locale: 'ja',
      ...(input.cardOnly ? { flow_data: { type: 'payment_method_update',
        after_completion: { type: 'redirect', redirect: { return_url: input.returnUrl } } } } : {}),
    }, { fetchImpl }),

  retrievePrice: (env: StripeEnv, priceId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripePrice>(env, 'GET', `/v1/prices/${encodeURIComponent(priceId)}`, undefined, { fetchImpl }),

  retrieveSubscription: (env: StripeEnv, subscriptionId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripeSubscription>(env, 'GET', `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, undefined, { fetchImpl }),

  // charge.refunded の Charge に invoice が付かず payment_intent だけの場合の解決用。
  // PaymentIntent.invoice は請求書払いなら常にIDが入る（2024-06-20 API版で有効）。
  retrievePaymentIntent: (env: StripeEnv, paymentIntentId: string, fetchImpl?: typeof fetch) =>
    stripeRequest<StripePaymentIntent>(env, 'GET', `/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`, undefined, { fetchImpl }),

  listInvoices: (
    env: StripeEnv,
    customerId: string,
    options: StripeInvoiceListOptions = {},
    fetchImpl?: typeof fetch,
  ) => stripeRequest<{ data: StripeInvoice[]; has_more: boolean }>(env, 'GET', '/v1/invoices', {
    customer: customerId,
    limit: options.limit ?? 100,
    starting_after: options.startingAfter,
    created: options.createdGte === undefined ? undefined : { gte: options.createdGte },
    expand: ['data.charge'],
  }, { fetchImpl }),
};
