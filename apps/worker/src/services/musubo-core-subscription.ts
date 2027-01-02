import {
  getMusuboIndividualQuote, getMusuboTenantBilling, getTenantBilling, musuboQuoteFromRecord,
  type MusuboTenantBillingRecord,
} from '@line-crm/db';
import type { AppliedMusuboCondition } from '@line-crm/shared';
import { friendAllowanceForLineCount, jstDate, jstDateOffset, musuboChargeDateEpoch } from '@line-crm/shared';
import type { WorkerBindings } from '../worker-bindings.js';
import { isCombinedContract } from './musubo-contract-items.js';
import { firstMusuboCoreTerms } from './musubo-contract-terms.js';
import { ensureMusuboSubscription } from './musubo-subscription-reconciliation.js';
import { stripeApi } from './stripe-api.js';
import { moveMusuboBillingToQueueEnd } from './musubo-final-line-end.js';

/** 毎月の追加の料金。友だちの数を確かめられるまでは決めない。 */
async function optionsAmount(env: WorkerBindings, tenantId: string, billing: MusuboTenantBillingRecord): Promise<number> {
  const active = await env.DB.prepare(`SELECT friend_count_excluding_blocked FROM musubo_line_usage
    WHERE tenant_id=? AND status IN ('active','ending') ORDER BY activated_at`)
    .bind(tenantId).all<{ friend_count_excluding_blocked: number | null }>();
  if (!active.results?.length || active.results.some((row) => row.friend_count_excluding_blocked === null)) {
    throw new Error('Verified LINE friend count is unavailable');
  }
  const condition = JSON.parse(billing.pricing_snapshot_json) as AppliedMusuboCondition;
  const quote = billing.quote_id ? await getMusuboIndividualQuote(env.DB, billing.quote_id) : null;
  if (billing.quote_id && (!quote || quote.status !== 'accepted' || quote.tenant_id !== tenantId)) {
    throw new Error('Accepted quote is unavailable');
  }
  const acceptedQuote = quote ? musuboQuoteFromRecord(quote) : null;
  const schedule = acceptedQuote?.finalSchedule ?? condition.schedule;
  const contractedCapacity = acceptedQuote?.plannedLineCount ?? active.results.length;
  const allowance = friendAllowanceForLineCount(
    contractedCapacity > 10 ? contractedCapacity : active.results.length, schedule);
  const friends = active.results.reduce((sum, row) => sum + row.friend_count_excluding_blocked!, 0);
  const friendBlocks = Math.ceil(Math.max(friends - allowance, 0) / schedule.extraFriendBlockSize);
  const optionsAmountYen = friendBlocks * schedule.extraFriendBlockYen
    + (active.results.length > 1 ? schedule.headquartersYen : 0);
  if (!Number.isSafeInteger(optionsAmountYen)) throw new RangeError('Musubo options amount exceeds the safe range');
  return optionsAmountYen;
}

/** 無料の期間が終わった後に、カードの登録か、作ってよい時刻を待っている。失敗ではない。 */
export class MusuboContractWaitError extends Error {}

/** 日付が変わる前後の10分は、遅れて始める契約を作らない。違う日付の作成が同時に走り、契約が2つできるのを防ぐ。 */
const MIDNIGHT_GUARD_MS = 10 * 60_000;
/** 最初の請求日を過ぎていれば、次の日を返す。過ぎていなければ null。 */
function lateChargeDate(firstChargeDate: string): string | null {
  const now = Date.now();
  if (musuboChargeDateEpoch(firstChargeDate) * 1000 > now) return null;
  if (jstDate(new Date(now - MIDNIGHT_GUARD_MS)) !== jstDate(new Date(now + MIDNIGHT_GUARD_MS))) {
    throw new MusuboContractWaitError('Waiting for the date to settle');
  }
  return jstDateOffset(1);
}

/** Reconcile Stripe first, then claim its ID in D1. A failed D1 write can safely retry. */
export async function ensureMusuboCoreContract(env: WorkerBindings, tenantId: string): Promise<string> {
  const productId = env.STRIPE_PRODUCT_MUSUBO_CORE;
  if (!productId || !/^prod_[A-Za-z0-9]+$/.test(productId)) {
    throw new Error('Musubo core product is not configured');
  }
  const billing = await getMusuboTenantBilling(env.DB, tenantId);
  if (!billing?.first_line_activated_at || !billing.first_charge_date
    || billing.status === 'ended' || billing.termination_requested_at) {
    throw new Error('First LINE is not active');
  }
  if (billing.core_subscription_id) return billing.core_subscription_id;
  const legacy = await getTenantBilling(env.DB, tenantId);
  if (!legacy?.stripe_customer_id) throw new Error('Stripe customer is unavailable');
  let quote = null;
  if (billing.quote_id) {
    const row = await getMusuboIndividualQuote(env.DB, billing.quote_id);
    if (!row || row.tenant_id !== tenantId || row.status !== 'accepted') {
      throw new Error('Accepted quote is unavailable');
    }
    quote = musuboQuoteFromRecord(row);
  } else if (!billing.pricing_consented_at) {
    throw new Error('Pricing consent is unavailable');
  }
  // 無料の期間が終わった後にカードを登録した会社は、次の日から請求する。契約が無い間は使えないので、その分は請求しない。
  const lateDate = lateChargeDate(billing.first_charge_date);
  if (lateDate) {
    const customer = await stripeApi.retrieveCustomer(env, legacy.stripe_customer_id);
    if (!customer.invoice_settings?.default_payment_method) throw new MusuboContractWaitError('A registered card is required');
  }
  const firstChargeDate = lateDate ?? billing.first_charge_date;
  const condition = JSON.parse(billing.pricing_snapshot_json) as AppliedMusuboCondition;
  const terms = firstMusuboCoreTerms({ condition, quote, interval: billing.billing_interval, firstChargeDate });
  // 月払いは、追加の料金も同じ契約に入れて、請求を1件にする。年払いは毎月の分を別の契約にする。
  const optionsProductId = env.STRIPE_PRODUCT_MUSUBO_OPTIONS;
  const combined = terms.interval === 'month';
  if (combined && (!optionsProductId || !/^prod_[A-Za-z0-9]+$/.test(optionsProductId))) {
    throw new Error('Musubo options product is not configured');
  }
  // 年払いでも先に計算する。友だちの数を確かめられない間に、年の料金だけを請求しない。
  const optionsAmountYen = await optionsAmount(env, tenantId, billing);
  const options = combined ? { productId: optionsProductId!, unitAmountYen: optionsAmountYen } : undefined;
  const subscription = await ensureMusuboSubscription(env, {
    customerId: legacy.stripe_customer_id, tenantId, productId,
    purpose: 'core', interval: terms.interval, unitAmountYen: terms.amountYen,
    firstChargeDateJst: firstChargeDate,
    idempotencyKey: lateDate ? `musubo-core-${tenantId}-${firstChargeDate}` : `musubo-core-${tenantId}`, options,
  }, undefined, lateDate ? billing.first_charge_date : undefined);
  const chargeAt = lateDate && subscription.trial_end ? new Date(subscription.trial_end * 1000) : null;
  const claimed = await env.DB.prepare(`UPDATE musubo_tenant_billing
    SET core_subscription_id=?,options_subscription_id=COALESCE(?,options_subscription_id),
      first_charge_date=COALESCE(?,first_charge_date),trial_last_free_date=COALESCE(?,trial_last_free_date),updated_at=?
    WHERE tenant_id=? AND core_subscription_id IS NULL AND termination_requested_at IS NULL
      AND status IN ('trialing','active','past_due')`)
    .bind(subscription.id, isCombinedContract(subscription) ? subscription.id : null,
      chargeAt && jstDate(chargeAt), chargeAt && jstDateOffset(-1, chargeAt), new Date().toISOString(), tenantId).run();
  if ((claimed.meta?.changes ?? 0) === 1) return subscription.id;
  const current = await getMusuboTenantBilling(env.DB, tenantId);
  if (current?.core_subscription_id === subscription.id) return subscription.id;
  throw new Error('Core subscription claim conflicts with the current contract');
}

/** 年払いの毎月の追加の料金。月払いは、LINEの料金の契約に入っている。 */
export async function ensureMusuboOptionsContract(env: WorkerBindings, tenantId: string): Promise<string> {
  const productId = env.STRIPE_PRODUCT_MUSUBO_OPTIONS;
  if (!productId || !/^prod_[A-Za-z0-9]+$/.test(productId)) {
    throw new Error('Musubo options product is not configured');
  }
  const billing = await getMusuboTenantBilling(env.DB, tenantId);
  if (!billing?.first_line_activated_at || !billing.first_charge_date
    || billing.status === 'ended' || billing.termination_requested_at) {
    throw new Error('First LINE is not active');
  }
  if (billing.options_subscription_id) return billing.options_subscription_id;
  if (!billing.core_subscription_id) throw new Error('Core contract must be ready first');
  const legacy = await getTenantBilling(env.DB, tenantId);
  if (!legacy?.stripe_customer_id) throw new Error('Stripe customer is unavailable');
  const optionsAmountYen = await optionsAmount(env, tenantId, billing);
  // 年の料金の契約だけができ、日付が変わった後でも、毎月の分の契約を作れるようにする。
  const lateDate = lateChargeDate(billing.first_charge_date);
  const subscription = await ensureMusuboSubscription(env, {
    customerId: legacy.stripe_customer_id, tenantId, productId,
    purpose: 'options', interval: 'month', unitAmountYen: optionsAmountYen,
    firstChargeDateJst: lateDate ?? billing.first_charge_date,
    idempotencyKey: lateDate ? `musubo-options-${tenantId}-${lateDate}` : `musubo-options-${tenantId}`,
  }, undefined, lateDate ? billing.first_charge_date : undefined);
  const claimed = await env.DB.prepare(`UPDATE musubo_tenant_billing
    SET options_subscription_id=?,updated_at=?
    WHERE tenant_id=? AND options_subscription_id IS NULL AND core_subscription_id IS NOT NULL
      AND termination_requested_at IS NULL
      AND status IN ('trialing','active','past_due')`)
    .bind(subscription.id, new Date().toISOString(), tenantId).run();
  if ((claimed.meta?.changes ?? 0) === 1) return subscription.id;
  const current = await getMusuboTenantBilling(env.DB, tenantId);
  if (current?.options_subscription_id === subscription.id) return subscription.id;
  throw new Error('Options subscription claim conflicts with the current contract');
}

/**
 * 作れなかった契約を、少しずつ作り直す。決済の顧客番号がまだ無い会社は契約を作れないので並べない（番号はカード登録の画面を開いた時にできる）。
 * 続けて失敗する会社は列の後ろへ回し、後から来た会社の番が来るようにする。
 */
export async function sweepMusuboContracts(env: WorkerBindings): Promise<{ attempted: number; failed: number }> {
  if (!env.STRIPE_PRODUCT_MUSUBO_CORE || !env.STRIPE_PRODUCT_MUSUBO_OPTIONS) {
    return { attempted: 0, failed: 0 };
  }
  const rows = await env.DB.prepare(`SELECT mb.tenant_id FROM musubo_tenant_billing mb JOIN tenants t ON t.id=mb.tenant_id
    WHERE mb.status IN ('trialing','active','past_due') AND mb.termination_requested_at IS NULL
      AND (mb.core_subscription_id IS NULL OR mb.options_subscription_id IS NULL)
      AND mb.first_line_activated_at IS NOT NULL AND t.stripe_customer_id IS NOT NULL
    ORDER BY julianday(mb.updated_at),mb.tenant_id LIMIT 20`)
    .all<{ tenant_id: string }>();
  let failed = 0;
  for (const row of rows.results ?? []) {
    try {
      await ensureMusuboCoreContract(env, row.tenant_id);
      await ensureMusuboOptionsContract(env, row.tenant_id);
    }
    catch (error) {
      if (!(error instanceof MusuboContractWaitError)) failed += 1;
      await moveMusuboBillingToQueueEnd(env, row.tenant_id, new Date().toISOString());
    }
  }
  return { attempted: rows.results?.length ?? 0, failed };
}
