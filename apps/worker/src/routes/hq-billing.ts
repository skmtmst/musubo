import { prepareBillingInvoiceArchive } from '@line-crm/db';
import { notifyDispute, readDispute, reportLostContract } from '../services/musubo-ops-notice.js';
import { prepareInvoiceArchiveForEvent } from '../services/billing-invoice-archive.js';
import { logger } from '@line-crm/shared/server';
import { mapStripeSubscriptionStatus } from './hq-subscription-status.js';
export { mapStripeSubscriptionStatus } from './hq-subscription-status.js';
import { hqBillingMetrics } from '../features/hq-billing/hq-billing-metrics/index.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono'
import {
  getStaffById,
  getTenantBilling,
  getLatestTenantMusuboIndividualQuote,
  getMusuboTenantBilling,
  getTenantBillingByStripeCustomer,
  prepareTenantBillingUpdate,
  prepareBillingInvoice,
  toJstString,
  updateTenantBilling,
  type TenantBilling,
  type TenantPlanStatus,
} from '@line-crm/db';

import type { Env } from '../worker-env.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { requireRole } from '../middleware/role-guard.js';
import {
  BILLING_PLANS,
  DATA_RETENTION_DAYS,
  TRIAL_MONTHLY_IMAGES,
  findPlan,
  formatJstMonthDay,
  planKeyForPrice,
  priceIdForPlan,
  resolveEntitlements,
  resolveTenantEntitlements,
  type BillingInterval,
  type PlanKey,
} from '../services/billing-plans.js';
import { billingInvoiceInput } from '../services/billing-invoices-sync.js';
import { getBillingPaymentFailure, getRecentBillingPaymentRecovery } from '../services/billing-payment-failure.js';
import { musuboBillingOverview, type MusuboBillingOverview } from '../services/musubo-billing-overview.js';
import { hasDatabaseTable } from '../services/schema-presence.js';
import { ensureMusuboCoreContract, ensureMusuboOptionsContract } from '../services/musubo-core-subscription.js';
import { acceptedMusuboLineResumption } from '../services/musubo-line-resumption-review.js';
import { musuboInvoiceTitle } from '../services/musubo-invoice-title.js';
import { deliverMusuboPaidNotice } from '../services/musubo-paid-notification.js';
import { payMusuboUnpaidInvoices } from '../services/musubo-pay-now.js';
import { processMusuboBillingEvent } from '../services/musubo-billing-webhook.js';
import { deliverBillingRecoveryNotice, deliverCurrentBillingFailureNotice } from '../services/billing-invoice-notifications.js';
import { StripeApiError, stripeApi, stripeExpandableId, stripeInvoiceSubscriptionId, type StripeCheckoutSession, type StripeInvoice, type StripeSubscription } from '../services/stripe-api.js';
import { MAX_STRIPE_WEBHOOK_BODY_BYTES, readBodyWithinLimit, verifyStripeSignature } from '../services/stripe-signature.js';

/**
 * 統括の課金（★36-2）。Stripe のサブスクリプション。
 *
 * - `summary`: いまの契約状態とプラン一覧（金額は Stripe の価格が取れればそちら）
 * - `checkout`: Stripe Checkout（申込画面）の URL を作る。オーナーだけ
 * - `portal`: 支払い方法・解約は Stripe のカスタマーポータルに任せる
 * - `invoices`: 支払い履歴（Stripe から読む）
 * - `webhook`: Stripe からの通知。署名で確かめ、イベントIDで二度処理しない
 *
 * 鍵と価格IDは env（`STRIPE_SECRET_KEY`、`STRIPE_BILLING_WEBHOOK_SECRET`、`STRIPE_PRICE_*`）。
 * 値はここにも Git にも書かない。
 */
export const hqBilling = new Hono<Env>();

function tenantOf(c: Context<Env>): string {
  return c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID;
}

function exemptMonthlyImages(c: Context<Env>): number | undefined {
  const raw = Number(c.env.BANNER_MONTHLY_IMAGES ?? '');
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
}

/** 管理画面の URL。Checkout から戻る先に使う。`ADMIN_ORIGIN` の先頭。 */
function adminOrigin(c: Context<Env>): string | null {
  const first = (c.env.ADMIN_ORIGIN ?? '').split(',').map((s) => s.trim()).find(Boolean);
  if (!first) return null;
  try {
    const url = new URL(first);
    return url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/'
      && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}

function stripeReady(c: Context<Env>): boolean {
  return Boolean(c.env.STRIPE_SECRET_KEY);
}

/** A completed Checkout URL is only a hint. Verify the tenant, customer and SetupIntent server-side. */
async function confirmCardSetup(c: Context<Env>, tenantId: string, customerId: string,
  session: StripeCheckoutSession): Promise<boolean> {
  if (session.mode !== 'setup' || session.status !== 'complete'
    || session.customer !== customerId || session.client_reference_id !== tenantId
    || session.metadata?.purpose !== 'musubo_card_setup'
    || session.metadata.tenant_id !== tenantId || !session.setup_intent) return false;
  const intent = await stripeApi.retrieveSetupIntent(c.env, session.setup_intent);
  if (intent.id !== session.setup_intent || intent.status !== 'succeeded'
    || intent.customer !== customerId || !intent.payment_method) return false;
  const customer = await stripeApi.retrieveCustomer(c.env, customerId);
  if (customer.id !== customerId) return false;
  if (!customer.invoice_settings?.default_payment_method) {
    await stripeApi.setCustomerDefaultPaymentMethod(c.env, customerId, intent.payment_method);
  }
  return true;
}

/**
 * After a card is on file, start the Stripe contracts of a new-pricing tenant that is already
 * in its free period (for example a tenant moved by the operator switch). Connecting the first
 * LINE does the same, but such a tenant never passes through that step. Best effort: a failure
 * stays retryable on the next card check and never hides the card result.
 */
async function startMusuboContractsAfterCard(c: Context<Env>, tenantId: string): Promise<void> {
  try {
    const musubo = await getMusuboTenantBilling(c.env.DB, tenantId);
    if (!musubo?.first_line_activated_at || musubo.termination_requested_at
      || !['trialing', 'active', 'past_due'].includes(musubo.status)
      || (musubo.core_subscription_id && musubo.options_subscription_id)) return;
    await ensureMusuboCoreContract(c.env, tenantId);
    await ensureMusuboOptionsContract(c.env, tenantId);
  } catch {
    logger.error('musubo_contract_after_card_pending_retry');
  }
}

/** Concurrent card/checkout requests must both use the customer that won the DB claim. */
async function stripeCustomerForTenant(c: Context<Env>, billing: TenantBilling): Promise<string> {
  if (billing.stripe_customer_id) return billing.stripe_customer_id;
  const staff = c.get('staff');
  const member = staff?.id ? await getStaffById(c.env.DB, staff.id).catch(() => null) : null;
  const customer = await stripeApi.createCustomer(c.env, {
    name: billing.name, email: member?.email ?? null, tenantId: billing.id,
  });
  const claim = prepareTenantBillingUpdate(c.env.DB, billing.id, { stripe_customer_id: customer.id },
    { sql: 'stripe_customer_id IS NULL', values: [] });
  if (!claim) throw new Error('Stripe customer claim could not be prepared');
  await claim.run();
  const current = await getTenantBilling(c.env.DB, billing.id);
  if (!current?.stripe_customer_id) throw new Error('Stripe customer claim could not be confirmed');
  return current.stripe_customer_id;
}

function periodEndIso(subscription: Pick<StripeSubscription, 'current_period_end' | 'items'>): string | null {
  const periodEnd = subscription.current_period_end ?? subscription.items?.data?.[0]?.current_period_end;
  return periodEnd ? new Date(periodEnd * 1000).toISOString() : null;
}

function subscriptionPatch(c: Context<Env>, tenant: TenantBilling, subscription: StripeSubscription) {
  if (subscription.status === 'incomplete') {
    return {
      stripe_subscription_id: subscription.id,
      stripe_customer_id: subscription.customer,
    };
  }
  const priceId = subscription.items?.data?.[0]?.price?.id ?? null;
  const planKey = planKeyForPrice(c.env, priceId)?.key ?? (subscription.metadata?.plan_key as PlanKey | undefined) ?? tenant.plan_key;
  const planStatus = mapStripeSubscriptionStatus(subscription.status);
  return {
    plan_key: planKey ?? null,
    plan_status: planStatus ?? tenant.plan_status,
    stripe_subscription_id: subscription.id,
    stripe_customer_id: subscription.customer,
    current_period_ends_at: periodEndIso(subscription),
    trial_ends_at: null,
  };
}

// ================================================================ summary

/** 請求を扱えない人には、LINEの数と解約の状態だけを返す。 */
function withoutAmounts(overview: MusuboBillingOverview): MusuboBillingOverview {
  return { ...overview, estimatedPrice: null, contractedCore: null, nextCharge: null, annualRenewal: null,
    restartCharge: null, unpaidYen: 0, unpaidCount: 0 };
}

hqBilling.get('/api/hq/billing/metrics',requireRole('owner','admin'),async c=>{
  const actor=c.get('staff'),member=actor?await getStaffById(c.env.DB,actor.id):null;
  if(!actor?.tenantId||!member||member.is_active!==1||member.tenant_id!==actor.tenantId||member.account_scope==='accounts'||(!['owner','admin'].includes(member.role)&&!actor.hqRole))return c.json({success:false,error:'統括の閲覧権限が必要です'},403);
  const data=await hqBillingMetrics(c.env.DB,actor.tenantId);
  return data?c.json({success:true,data}):c.json({success:false,error:'統括が見つかりません'},404);
});

hqBilling.get('/api/hq/billing/summary', async (c) => {
  try {
    const tenantId = tenantOf(c);
    const billing = await getTenantBilling(c.env.DB, tenantId);
    if (!billing) return c.json({ success: false, error: '統括が見つかりません' }, 404);
    const musuboBilling = billing.plan_key === 'musubo'
      ? await getMusuboTenantBilling(c.env.DB, tenantId) : null;
    if (billing.plan_key === 'musubo' && !musuboBilling) {
      return c.json({ success: false, error: '請求の状態を確認できません。運営にお問い合わせください' }, 503);
    }
    if (musuboBilling) {
      const overview = await musuboBillingOverview(c.env.DB, tenantId, musuboBilling);
      const administers = ['owner', 'admin'].includes(c.get('staff')?.role ?? '');
      const newPricing = administers ? overview : withoutAmounts(overview);
      const entitlements = await resolveTenantEntitlements(c.env.DB, billing,
        { exemptMonthlyImages: exemptMonthlyImages(c) });
      // 解約した後も、残っている未払いはここから支払える。
      const paymentFailure = musuboBilling.status === 'past_due' || (musuboBilling.status === 'ended' && overview.unpaidYen > 0)
        ? await getBillingPaymentFailure(c.env.DB, {
          id: tenantId, plan_status: 'past_due',
          stripe_subscription_id: musuboBilling.core_subscription_id,
          optionsSubscriptionId: musuboBilling.options_subscription_id,
        }) : null;
      // カードは「請求」の画面を開いた時だけ、決済サービスから読む。読めない時は項目ごと返さない。
      const card = c.req.query('view') !== 'billing' || !stripeReady(c) || !administers ? undefined
        : !billing.stripe_customer_id ? null
          : await stripeApi.retrieveDefaultCard(c.env, billing.stripe_customer_id).catch(() => undefined);
      const state = musuboBilling.status === 'awaiting_first_line' ? 'exempt' : entitlements.state;
      return c.json({ success: true, data: {
        state, planKey: null, planInterval: musuboBilling.billing_interval,
        planName: 'musubo', planStatus: state,
        trialEndsAt: musuboBilling.first_charge_date, trialEndsLabel: null,
        trialDaysLeft: entitlements.trialDaysLeft,
        trialMonthlyImages: TRIAL_MONTHLY_IMAGES,
        currentPeriodEndsAt: null, currentPeriodEndsLabel: null,
        canSend: entitlements.canSend, canGenerate: entitlements.canGenerate,
        blockedReason: entitlements.blockedReason,
        // 支払いの画面へのリンクと請求の番号は、ここでは返さない。
        paymentFailure: paymentFailure && { state: paymentFailure.state, failedAt: paymentFailure.failedAt,
          graceDeadlineAt: paymentFailure.graceDeadlineAt },
        dataRetentionDays: DATA_RETENTION_DAYS, stripeReady: stripeReady(c),
        portalAvailable: stripeReady(c) && Boolean(billing.stripe_customer_id),
        plans: [], newPricing: { ...newPricing, ...(card === undefined ? {} : { card }) },
      } });
    }
    const paymentFailure = await getBillingPaymentFailure(c.env.DB, billing).catch(() => null);
    const entitlements = resolveEntitlements(billing, {
      exemptMonthlyImages: exemptMonthlyImages(c),
      paymentSuspended: paymentFailure?.state === 'suspended',
    });

    // 金額は Stripe の価格が正本。取れなければ仮の表示。
    const readPrice = async (key: PlanKey, interval: BillingInterval): Promise<number | null> => {
      const priceId = priceIdForPlan(c.env, key, interval);
      if (!priceId || !stripeReady(c)) return null;
      try {
        const price = await stripeApi.retrievePrice(c.env, priceId);
        return price.currency === 'jpy' ? price.unit_amount ?? null : null;
      } catch {
        return null;
      }
    };
    // 周期は Stripe の契約の価格IDから読む。取得失敗時に月払いと決めつけない。
    const readInterval = async (): Promise<BillingInterval | null> => {
      if (!billing.stripe_subscription_id || !stripeReady(c)) return null;
      try {
        const subscription = await stripeApi.retrieveSubscription(c.env, billing.stripe_subscription_id);
        return planKeyForPrice(c.env, subscription.items?.data?.[0]?.price?.id)?.interval ?? null;
      } catch {
        return null;
      }
    };
    const [prices, planInterval] = await Promise.all([
      Promise.all(BILLING_PLANS.map(async (plan) => {
        const [month, year] = await Promise.all([readPrice(plan.key, 'month'), readPrice(plan.key, 'year')]);
        return { month, year };
      })),
      readInterval(),
    ]);

    return c.json({
      success: true,
      data: {
        state: entitlements.state,
        planKey: billing.plan_key,
        planInterval,
        planName: entitlements.plan?.name ?? null,
        planStatus: billing.plan_status,
        trialEndsAt: billing.trial_ends_at,
        trialEndsLabel: formatJstMonthDay(billing.trial_ends_at),
        trialDaysLeft: entitlements.trialDaysLeft,
        trialMonthlyImages: TRIAL_MONTHLY_IMAGES,
        currentPeriodEndsAt: billing.current_period_ends_at,
        currentPeriodEndsLabel: formatJstMonthDay(billing.current_period_ends_at),
        canSend: entitlements.canSend,
        canGenerate: entitlements.canGenerate,
        blockedReason: entitlements.blockedReason,
        paymentFailure: paymentFailure ? {
          failedAt: paymentFailure.failedAt,
          graceDeadlineAt: paymentFailure.graceDeadlineAt,
          state: paymentFailure.state,
        } : null,
        dataRetentionDays: DATA_RETENTION_DAYS,
        stripeReady: stripeReady(c),
        portalAvailable: stripeReady(c) && Boolean(billing.stripe_customer_id),
        plans: BILLING_PLANS.map((plan, index) => ({
          key: plan.key,
          name: plan.name,
          description: plan.description,
          cta: plan.cta,
          monthlyYen: prices[index].month ?? plan.fallbackMonthlyYen,
          yearlyYen: prices[index].year ?? plan.fallbackYearlyYen,
          priceFromStripe: prices[index].month !== null,
          yearlyPriceFromStripe: prices[index].year !== null,
          maxStaff: plan.maxStaff,
          features: plan.features,
          recommended: Boolean(plan.recommended),
          available: stripeReady(c) && Boolean(priceIdForPlan(c.env, plan.key)),
          yearlyAvailable: stripeReady(c) && Boolean(priceIdForPlan(c.env, plan.key, 'year')),
          current: billing.plan_key === plan.key && (billing.plan_status === 'active' || billing.plan_status === 'past_due'),
        })),
      },
    });
  } catch (err) {
    throw err;
  }
});

/** 未払い請求の支払い先は請求管理権限を持つ担当者だけに返す。 */
hqBilling.get('/api/hq/billing/payment-failure', requireRole('owner', 'admin'), async (c) => {
  c.header('Cache-Control', 'no-store');
  const tenantId = tenantOf(c);
  const billing = await getTenantBilling(c.env.DB, tenantId);
  if (!billing) return c.json({ success: false, error: '統括が見つかりません' }, 404);
  const musubo = await getMusuboTenantBilling(c.env.DB, tenantId);
  const current = musubo ? {
    id: tenantId,
    plan_status: musubo.status === 'ended' ? 'canceled' as const
      : musubo.status === 'awaiting_first_line' ? 'exempt' as const : musubo.status,
    stripe_subscription_id: musubo.core_subscription_id,
    optionsSubscriptionId: musubo.options_subscription_id,
    current_period_ends_at: musubo.billing_interval === 'year'
      ? musubo.next_annual_renewal_at : musubo.next_monthly_charge_at,
  } : billing;
  const failure = await getBillingPaymentFailure(c.env.DB, current);
  const data = failure ?? await getRecentBillingPaymentRecovery(c.env.DB, current);
  return c.json({ success: true, data });
});

// 即時変更を仮定した参考額だけを取得する。契約・顧客・DBは変更しない。
hqBilling.get('/api/hq/billing/preview', requireRole('owner', 'admin'), async (c) => {
  c.header('Cache-Control', 'no-store');
  if (await getMusuboTenantBilling(c.env.DB, tenantOf(c))) {
    return c.json({ success: false, error: '新しい料金条件は利用料金の画面で確認してください' }, 409);
  }
  const plan = findPlan(c.req.query('planKey'));
  const interval = c.req.query('interval');
  if (!plan || (interval !== 'month' && interval !== 'year')) {
    return c.json({ success: false, error: 'プランと月払いまたは年払いを選んでください' }, 400);
  }
  if (!stripeReady(c)) return c.json({ success: false, error: '決済の接続設定がまだありません。運営にお問い合わせください' }, 503);
  const priceId = priceIdForPlan(c.env, plan.key, interval);
  if (!priceId) return c.json({ success: false, error: 'このプランの価格がまだ設定されていません。運営にお問い合わせください' }, 503);
  try {
    const billing = await getTenantBilling(c.env.DB, tenantOf(c));
    if (!billing) return c.json({ success: false, error: '統括が見つかりません' }, 404);
    if (billing.plan_status === 'exempt' || !billing.stripe_subscription_id) {
      return c.json({ success: false, error: '変更できる契約がありません' }, 409);
    }
    const subscription = await stripeApi.retrieveSubscription(c.env, billing.stripe_subscription_id);
    const item = subscription.items.data[0];
    if (!['active', 'trialing', 'past_due'].includes(subscription.status)
      || subscription.customer !== billing.stripe_customer_id || subscription.items.data.length !== 1 || !item?.id) {
      return c.json({ success: false, error: 'この契約の見積りは支払い管理画面で確認してください' }, 409);
    }
    const quantity = item.quantity ?? 1;
    const price = await stripeApi.retrievePrice(c.env, priceId);
    if (price.currency !== 'jpy' || price.unit_amount === null || price.recurring?.interval !== interval) {
      return c.json({ success: false, error: '価格を確認できませんでした' }, 502);
    }
    const prorationDate = Math.floor(Date.now() / 1000);
    const preview = await stripeApi.createInvoicePreview(c.env, {
      subscriptionId: subscription.id, itemId: item.id, priceId, quantity, prorationDate,
    });
    if (preview.currency !== 'jpy' || preview.lines.has_more) {
      return c.json({ success: false, error: '見積りの明細を確認できませんでした' }, 502);
    }
    const prorationDifferenceYen = preview.lines.data
      .filter((line) => line.proration && line.period.start === prorationDate)
      .reduce((sum, line) => sum + line.amount, 0);
    const renewal = preview.lines.data.find((line) => !line.proration && line.type === 'subscription' && line.subscription_item === item.id);
    return c.json({ success: true, data: {
      planKey: plan.key, interval, afterAmountYen: price.unit_amount * quantity,
      amountDueYen: preview.amount_due, prorationDifferenceYen,
      nextBillingAt: renewal ? new Date(renewal.period.start * 1000).toISOString() : null,
      estimatedAt: new Date(prorationDate * 1000).toISOString(), isEstimate: true,
      notice: '参考。確定の金額と適用日は Stripe の支払いの画面で確かめます',
    } });
  } catch (error) {
    // Stripe の応答本文や顧客情報を返さない。
    if (error instanceof StripeApiError) logger.warn("routes_hq_billing_warn");
    return c.json({ success: false, error: '決済サービスの見積りを取得できませんでした。時間をおいてもう一度お試しください' }, 502);
  }
});

// ================================================================ card setup (no charge or subscription)

hqBilling.post('/api/hq/billing/card-setup', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    if (!stripeReady(c)) return c.json({ success: false, error: '決済の接続設定がまだありません。運営にお問い合わせください' }, 503);
    const origin = adminOrigin(c);
    if (!origin) return c.json({ success: false, error: '管理画面のURLが設定されていません' }, 503);
    const tenantId = tenantOf(c);
    const body = await c.req.json<{ quoteId?: unknown; resumption?: unknown } | null>().catch(() => null);
    const quoteId = body?.quoteId;
    if (quoteId !== undefined && (typeof quoteId !== 'string' || quoteId.length > 100)) {
      return c.json({ success: false, error: 'お見積もりを読み直してください' }, 400);
    }
    const latestQuote = await getLatestTenantMusuboIndividualQuote(c.env.DB, tenantId);
    const musuboBilling = await getMusuboTenantBilling(c.env.DB, tenantId);
    if (latestQuote && (latestQuote.status !== 'accepted' ||
      (quoteId !== undefined && latestQuote.id !== quoteId)
      || (musuboBilling && musuboBilling.quote_id !== latestQuote.id))) {
      return c.json({ success: false, error: '個別見積もりへの同意を完了してください' }, 409);
    }
    if (quoteId !== undefined && !latestQuote) {
      return c.json({ success: false, error: '同意済みのお見積もりが見つかりません' }, 409);
    }
    if (body?.resumption !== undefined && body.resumption !== true) {
      return c.json({ success: false, error: 'カード登録の手続きが正しくありません' }, 400);
    }
    if (body?.resumption === true) {
      if (quoteId !== undefined) return c.json({ success: false, error: '再開条件を読み直してください' }, 400);
      if (!(musuboBilling?.status === 'ended' && musuboBilling.resumption_requested_at
        && musuboBilling.resumption_offer_json && musuboBilling.resumption_consented_at)) {
        try { await acceptedMusuboLineResumption(c.env, tenantId); }
        catch { return c.json({ success: false, error: '再開時の料金を再確認してください' }, 409); }
      }
    }
    const billing = await getTenantBilling(c.env.DB, tenantId);
    if (!billing) return c.json({ success: false, error: '統括が見つかりません' }, 404);
    if (billing.plan_status === 'exempt' && !musuboBilling) {
      return c.json({ success: false, error: 'この統括はカード登録の対象外です' }, 409);
    }
    if (musuboBilling && !musuboBilling.quote_id && !musuboBilling.pricing_consented_at) {
      return c.json({ success: false, error: '料金条件を確認してからカードを登録してください' }, 409);
    }

    const customerId = await stripeCustomerForTenant(c, billing);
    const cardReturn = body?.resumption === true ? `${origin}/hq/billing/resume/card`
      : `${origin}/hq/onboarding/card`;
    const session = await stripeApi.createCardSetupSession(c.env, {
      customerId, tenantId,
      successUrl: `${cardReturn}?setup=success&session_id={CHECKOUT_SESSION_ID}${quoteId ? `&quote=${encodeURIComponent(quoteId)}` : ''}`,
      cancelUrl: `${cardReturn}?setup=cancel${quoteId ? `&quote=${encodeURIComponent(quoteId)}` : ''}`,
      logoUrl: `${origin}/brand/musubo-color.png`,
    });
    if (!session.url) return c.json({ success: false, error: 'カード登録画面のURLを作れませんでした' }, 502);
    return c.json({ success: true, data: { url: session.url } });
  } catch (error) {
    if (error instanceof StripeApiError) return c.json({ success: false, error: 'カード登録画面を開けませんでした。時間をおいてもう一度お試しください' }, 502);
    throw error;
  }
});

hqBilling.post('/api/hq/billing/card-confirm', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  const body = await c.req.json<{ sessionId?: unknown } | null>().catch(() => null);
  if (typeof body?.sessionId !== 'string' || !/^cs_(?:test_)?[A-Za-z0-9]{5,200}$/.test(body.sessionId)) {
    return c.json({ success: false, error: 'クレジットカード登録を確認できませんでした' }, 400);
  }
  if (!stripeReady(c)) return c.json({ success: false, error: '決済の接続設定がまだありません' }, 503);
  try {
    const tenantId = tenantOf(c);
    const billing = await getTenantBilling(c.env.DB, tenantId);
    if (!billing?.stripe_customer_id) return c.json({ success: false, error: 'クレジットカード登録を確認できませんでした' }, 409);
    const session = await stripeApi.retrieveCheckoutSession(c.env, body.sessionId);
    const registered = await confirmCardSetup(c, tenantId, billing.stripe_customer_id, session);
    if (registered) await startMusuboContractsAfterCard(c, tenantId);
    return registered
      ? c.json({ success: true, data: { registered: true } })
      : c.json({ success: false, error: 'クレジットカード登録を確認できませんでした' }, 409);
  } catch (error) {
    if (error instanceof StripeApiError) return c.json({ success: false, error: 'クレジットカード登録を確認できませんでした' }, 502);
    throw error;
  }
});

hqBilling.get('/api/hq/billing/card-status', requireRole('owner', 'admin'), async (c) => {
  try {
    const billing = await getTenantBilling(c.env.DB, tenantOf(c));
    if (!billing) return c.json({ success: false, error: '統括が見つかりません' }, 404);
    if (!billing.stripe_customer_id) return c.json({ success: true, data: { registered: false } });
    if (!stripeReady(c)) return c.json({ success: false, error: '決済の接続設定がまだありません' }, 503);
    const customer = await stripeApi.retrieveCustomer(c.env, billing.stripe_customer_id);
    if (customer.id !== billing.stripe_customer_id) return c.json({ success: false, error: 'カード登録状況を確認できませんでした' }, 502);
    if (customer.invoice_settings?.default_payment_method) {
      await startMusuboContractsAfterCard(c, tenantOf(c));
      return c.json({ success: true, data: { registered: true } });
    }
    // Recover a completed setup even if its webhook failed before recording the event.
    const sessions = await stripeApi.listCustomerCheckoutSessions(c.env, billing.stripe_customer_id);
    for (const session of sessions.data) {
      if (await confirmCardSetup(c, tenantOf(c), billing.stripe_customer_id, session)) {
        await startMusuboContractsAfterCard(c, tenantOf(c));
        return c.json({ success: true, data: { registered: true } });
      }
    }
    return c.json({ success: true, data: { registered: false } });
  } catch (error) {
    if (error instanceof StripeApiError) return c.json({ success: false, error: 'カード登録状況を確認できませんでした' }, 502);
    throw error;
  }
});

// ================================================================ checkout

hqBilling.post('/api/hq/billing/checkout', requireRole('owner', 'admin'), inputJsonBoundary({ planKey: ['string'], interval: ['string'] }), async (c) => {
  try {
    const tenantId = tenantOf(c);
    if (await getMusuboTenantBilling(c.env.DB, tenantId)) {
      return c.json({ success: false, error: 'この統括には新しい料金条件が適用されています。利用料金の画面をご確認ください' }, 409);
    }
    const body = await c.req.json<{ planKey?: string; interval?: unknown } | null>().catch(() => null);
    const plan = findPlan(body?.planKey);
    if (!plan) return inputError(c, { success: false, error: 'プランを選んでください' }, 400, ["planKey"]);
    const interval = body?.interval === undefined ? 'month' : body.interval;
    if (interval !== 'month' && interval !== 'year') return inputError(c, { success: false, error: '月払いまたは年払いを選んでください' }, 400, ["interval"]);
    if (!stripeReady(c)) return c.json({ success: false, error: '決済の接続設定がまだありません。運営にお問い合わせください' }, 503);
    const priceId = priceIdForPlan(c.env, plan.key, interval);
    if (!priceId) return c.json({ success: false, error: 'このプランの価格がまだ設定されていません。運営にお問い合わせください' }, 503);
    const origin = adminOrigin(c);
    if (!origin) return c.json({ success: false, error: '管理画面のURLが設定されていないため、申込画面へ進めません' }, 503);

    const billing = await getTenantBilling(c.env.DB, tenantId);
    if (!billing) return c.json({ success: false, error: '統括が見つかりません' }, 404);
    if (billing.plan_status === 'exempt') {
      return c.json({ success: false, error: 'この統括は課金の対象外です' }, 409);
    }
    if (billing.stripe_subscription_id && (billing.plan_status === 'active' || billing.plan_status === 'past_due')) {
      return c.json({ success: false, error: 'すでに契約中です。プランの変更や解約は「支払い方法を管理」から行ってください' }, 409);
    }

    const customerId = await stripeCustomerForTenant(c, billing);

    const session = await stripeApi.createCheckoutSession(c.env, {
      customerId,
      priceId,
      tenantId,
      planKey: plan.key,
      successUrl: `${origin}/hq/billing?checkout=success`,
      cancelUrl: `${origin}/hq/billing?checkout=cancel`,
    });
    if (!session.url) return c.json({ success: false, error: '申込画面のURLを作れませんでした' }, 502);
    return c.json({ success: true, data: { url: session.url } });
  } catch (err) {
    if (err instanceof StripeApiError) {
      logger.warn("routes_hq_billing_warn");
      return c.json({ success: false, error: '決済サービスに接続できませんでした。時間をおいてもう一度お試しください' }, 502);
    }
    throw err;
  }
});

// ================================================================ portal

hqBilling.post('/api/hq/billing/portal', requireRole('owner', 'admin'), inputJsonBoundary({ place: ['string'] }), async (c) => {
  try {
    const body = await c.req.json<{ place?: unknown } | null>().catch(() => null);
    const billing = await getTenantBilling(c.env.DB, tenantOf(c));
    if (!billing?.stripe_customer_id || !stripeReady(c)) {
      return c.json({ success: false, error: 'まだ契約がないため、支払い方法の管理画面はありません' }, 409);
    }
    const origin = adminOrigin(c);
    if (!origin) return c.json({ success: false, error: '管理画面のURLが設定されていません' }, 503);
    // 新しい料金の契約では、カードの変更だけを開く。契約の一部だけを外で解約できると、musubo の記録とずれる。
    const cardOnly = Boolean(await getMusuboTenantBilling(c.env.DB, tenantOf(c)));
    const session = await stripeApi.createPortalSession(c.env, { customerId: billing.stripe_customer_id,
      returnUrl: `${origin}${body?.place === 'store' ? '/settings/billing' : '/hq/billing'}`, ...(cardOnly ? { cardOnly } : {}) });
    return c.json({ success: true, data: { url: session.url } });
  } catch (err) {
    if (err instanceof StripeApiError) {
      return c.json({ success: false, error: '決済サービスに接続できませんでした。時間をおいてもう一度お試しください' }, 502);
    }
    throw err;
  }
});

// ================================================================ pay-now

/** 未払いを、登録中のカードで今すぐ支払う。金額は画面の合計と同じかを確かめるだけに使い、確定済みの請求だけを支払う。カードは受け取らない。 */
hqBilling.post('/api/hq/billing/pay-now', requireRole('owner', 'admin'), inputJsonBoundary({ totalYen: ['number'] }), async (c) => {
  c.header('Cache-Control', 'no-store');
  const body = await c.req.json<{ totalYen?: unknown } | null>().catch(() => null);
  const totalYen = body?.totalYen;
  if (typeof totalYen !== 'number' || !Number.isSafeInteger(totalYen) || totalYen < 1) {
    return inputError(c, { success: false, error: '画面を読み込み直してから、お支払いください' }, 400, ['totalYen']);
  }
  if (!stripeReady(c)) return c.json({ success: false, error: '決済の接続設定がまだありません。運営にお問い合わせください' }, 503);
  try {
    const result = await payMusuboUnpaidInvoices(c.env, tenantOf(c), totalYen);
    return result.state === 'nothing'
      ? c.json({ success: false, error: 'お支払いが必要な請求は見つかりませんでした。画面を読み込み直してください' }, 409)
      : c.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof StripeApiError) {
      return c.json({ success: false, error: 'お支払いを進められませんでした。時間をおいてもう一度お試しください' }, 502);
    }
    throw error;
  }
});

// ================================================================ invoices

hqBilling.get('/api/hq/billing/invoices', requireRole('owner', 'admin'), async (c) => {
  try {
    const billing = await getTenantBilling(c.env.DB, tenantOf(c));
    if (!billing?.stripe_customer_id || !stripeReady(c)) return c.json({ success: true, data: [], hasMore: false });
    const after = c.req.query('after');
    if (after !== undefined && !/^in_[A-Za-z0-9]+$/.test(after)) return c.json({ success: false, error: '続きの位置が正しくありません' }, 400);
    const invoices = await stripeApi.listInvoices(c.env, billing.stripe_customer_id, { limit: 12, ...(after ? { startingAfter: after } : {}) });
    const musubo = await getMusuboTenantBilling(c.env.DB, tenantOf(c));
    // 0円の請求と、まだ確定していない請求は並べない。続きの位置は、除いた物も含めた最後の番号で返す。
    const listed = musubo ? invoices.data.filter((inv) => inv.amount_due > 0 && inv.status !== 'draft' && inv.status !== 'void') : invoices.data;
    return c.json({
      success: true,
      data: listed.map((inv) => ({
        id: inv.id,
        number: inv.number,
        status: inv.status,
        amountYen: inv.status === 'paid' ? inv.amount_paid : inv.amount_due,
        currency: inv.currency,
        createdAt: new Date(inv.created * 1000).toISOString(),
        description: musubo ? musuboInvoiceTitle(inv, musubo) : inv.lines?.data?.[0]?.description ?? null,
        hostedUrl: musubo ? null : inv.hosted_invoice_url,
        pdfUrl: inv.invoice_pdf,
        refundedYen: inv.charge && typeof inv.charge === 'object' ? Math.max(0, inv.charge.amount_refunded) : 0,
      })),
      hasMore: invoices.has_more,
      nextAfter: invoices.has_more ? invoices.data.at(-1)?.id ?? null : null,
    });
  } catch (err) {
    if (err instanceof StripeApiError) {
      return c.json({ success: false, error: '支払い履歴を取得できませんでした。時間をおいてもう一度お試しください' }, 502);
    }
    throw err;
  }
});

// ================================================================ webhook

interface BillingWebhookEvent {
  id: string;
  type: string;
  created?: number;
  data: { object: Record<string, unknown> };
}

const billingWebhookTypes = new Set([
  'checkout.session.completed',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'invoice.paid', 'invoice.payment_failed', 'invoice.voided', 'invoice.marked_uncollectible',
  'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed',
]);

function isMusuboContractSnapshot(object: Record<string, unknown>): boolean {
  type Details = { metadata?: { purpose?: unknown } };
  const parent = object.parent as { subscription_details?: Details } | null | undefined;
  const details = object.subscription_details as Details | null | undefined;
  const metadata = object.metadata as Details['metadata'];
  return [metadata?.purpose, parent?.subscription_details?.metadata?.purpose, details?.metadata?.purpose]
    .some(purpose => purpose === 'musubo_core' || purpose === 'musubo_options' || purpose === 'musubo_addition');
}

function isMissingMusuboBillingTable(error: unknown): boolean {
  const missingTable = /no such table:\s*(?:main\.)?musubo_tenant_billing\b/i;
  return error instanceof Error && (missingTable.test(error.message)
    || (error.cause instanceof Error && missingTable.test(error.cause.message)));
}

/** Stripe の旧APIでは PaymentIntent からも請求書を確認できる。照合失敗は再送で回復する。 */
async function resolveRefundedInvoiceId(c: Context<Env>, object: Record<string, unknown>): Promise<string | null> {
  const direct = stripeExpandableId(object.invoice);
  if (direct) return direct;
  const paymentIntentId = stripeExpandableId(object.payment_intent);
  if (!paymentIntentId) return null;
  const paymentIntent = await stripeApi.retrievePaymentIntent(c.env, paymentIntentId);
  if (paymentIntent.id !== paymentIntentId) throw new StripeApiError(502, 'PaymentIntent could not be verified');
  return stripeExpandableId(paymentIntent.invoice);
}

async function findTenantForEvent(c: Context<Env>, object: Record<string, unknown>, eventType: string): Promise<TenantBilling | null> {
  const customer = stripeExpandableId(object.customer);
  if (!customer) return null;
  const metadata = (object.metadata ?? {}) as Record<string, string>;
  const byMeta = metadata.tenant_id ?? (typeof object.client_reference_id === 'string' ? object.client_reference_id : null);
  if (byMeta) {
    const tenant = await getTenantBilling(c.env.DB, byMeta);
    if (tenant) {
      // Metadata is useful for routing, but a signed event for another Stripe customer
      // must never update this tenant's invoices or billing state.
      if (tenant.stripe_customer_id !== customer
        // Older Checkout sessions can be the first event to bind a customer. The
        // subscription is retrieved and its customer verified before any write.
        && !(eventType === 'checkout.session.completed' && object.mode !== 'setup' && !tenant.stripe_customer_id)) return null;
      return tenant;
    }
  }
  return getTenantBillingByStripeCustomer(c.env.DB, customer);
}

// 通知の再試行は送信台帳と定期ジョブに任せ、決済イベントを再適用しない。
async function queueBillingInvoiceNotice(c: Context<Env>, tenantId: string, invoiceId: string,
  eventType: 'invoice.paid' | 'invoice.payment_failed'): Promise<void> {
  const notice = (eventType === 'invoice.paid'
    ? deliverMusuboPaidNotice(c.env, invoiceId).then((sent) => sent || deliverBillingRecoveryNotice(c.env, invoiceId))
    : deliverCurrentBillingFailureNotice(c.env, tenantId))
    .catch(() => logger.error('billing_invoice_notification_failed'));
  try { c.executionCtx.waitUntil(notice); }
  catch { await notice; }
}

hqBilling.post('/api/hq/billing/webhook', async (c) => {
  const secret = c.env.STRIPE_BILLING_WEBHOOK_SECRET;
  if (!secret) return c.json({ success: false, error: 'Webhook is not configured' }, 503);
  const declaredLength = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_STRIPE_WEBHOOK_BODY_BYTES) {
    return c.json({ success: false, error: 'Payload too large' }, 413);
  }
  const rawBody = await readBodyWithinLimit(c.req.raw);
  if (rawBody === null) return c.json({ success: false, error: 'Payload too large' }, 413);
  const signature = c.req.header('stripe-signature') ?? '';
  if (!(await verifyStripeSignature(secret, rawBody, signature))) {
    return c.json({ success: false, error: 'Invalid signature' }, 400);
  }

  let event: BillingWebhookEvent;
  try {
    event = JSON.parse(rawBody) as BillingWebhookEvent;
  } catch {
    return c.json({ success: false, error: 'Invalid payload' }, 400);
  }
  if (typeof event?.id !== 'string' || !event.id.trim() || typeof event.type !== 'string' || !event.type
    || !event.data?.object || typeof event.data.object !== 'object' || Array.isArray(event.data.object)) {
    return c.json({ success: false, error: 'Invalid payload' }, 400);
  }

  const { object } = event.data;
  const isCheckout = event.type === 'checkout.session.completed';
  const isCardSetup = isCheckout && object.mode === 'setup';
  if (!billingWebhookTypes.has(event.type) || (isCheckout && object.mode === 'payment')
    || (isCardSetup && (object.metadata as { purpose?: unknown } | undefined)?.purpose !== 'musubo_card_setup')) {
    return c.json({ success: true, data: { received: true, ignored: true } });
  }

  let stage = 'receipt';
  const retry = (reason: string) => {
    logger.warn('billing_webhook_retry', { status: 503, billingWebhook: { eventType: event.type, stage, reason } });
    return c.json({ success: false, error: '決済通知を処理できませんでした' }, 503);
  };

  try {
    const tenant = await findTenantForEvent(c, object, event.type);
    // 業務更新と完了印を一緒に確定するまで pending に残す。
    await c.env.DB.prepare('INSERT OR IGNORE INTO billing_events (id,type,tenant_id,summary) VALUES (?,?,?,?)')
      .bind(event.id, event.type, tenant?.id ?? null, 'pending').run();
    const receipt = await c.env.DB.prepare('SELECT summary FROM billing_events WHERE id=?').bind(event.id).first<{ summary: string }>();
    if (!receipt) throw new Error('Billing webhook receipt was not saved');
    if (receipt.summary !== 'pending') return c.json({ success: true, data: { received: true, duplicate: true } });

    if (event.type.startsWith('charge.dispute.')) {
      stage = 'dispute';
      const dispute = readDispute(object);
      const disputed = dispute ? await notifyDispute(c.env, dispute, event.type === 'charge.dispute.closed') : null;
      await c.env.DB.prepare("UPDATE billing_events SET summary=?,tenant_id=COALESCE(?,tenant_id) WHERE id=? AND summary='pending'")
        .bind(disputed ? 'completed' : 'ignored', disputed, event.id).run();
      return c.json({ success: true, data: { received: true } });
    }

    const isRefund = event.type === 'charge.refunded';
    if (tenant && event.type.startsWith('invoice.')) {
      stage = 'invoice';
      const invoiceId = stripeExpandableId(object.id);
      if (!invoiceId) return retry('invoice_id_missing');
      const conflict = await c.env.DB.prepare('SELECT 1 FROM billing_invoices WHERE id=? AND tenant_id<>?')
        .bind(invoiceId, tenant.id).first();
      if (conflict) return retry('invoice_owner_mismatch');
    }
    if (tenant && !isCardSetup && !isRefund) {
      stage = 'contract';
      if (tenant.plan_key === 'musubo') {
        if (event.type.startsWith('invoice.') && object.billing_reason === 'manual'
          && !stripeInvoiceSubscriptionId(object) && !isMusuboContractSnapshot(object)) {
          await c.env.DB.prepare("UPDATE billing_events SET summary='ignored' WHERE id=? AND summary='pending'")
            .bind(event.id).run();
          return c.json({ success: true, data: { received: true, ignored: true } });
        }
        let musuboBilling: Awaited<ReturnType<typeof getMusuboTenantBilling>>;
        try {
          musuboBilling = await getMusuboTenantBilling(c.env.DB, tenant.id);
        } catch (error) {
          if (isMissingMusuboBillingTable(error)) return retry('schema_missing');
          throw error;
        }
        if (!musuboBilling) return retry('contract_missing');
        if (!tenant.stripe_customer_id) return retry('customer_missing');
        stage = 'musubo';
        const result = await processMusuboBillingEvent({
          db: c.env.DB, event, tenantId: tenant.id,
          customerId: tenant.stripe_customer_id, billing: musuboBilling,
          products: { core: c.env.STRIPE_PRODUCT_MUSUBO_CORE, options: c.env.STRIPE_PRODUCT_MUSUBO_OPTIONS },
        });
        if (result === 'retry') return retry('event_unresolved');
        if (result === 'duplicate') return c.json({ success: true, data: { received: true, duplicate: true } });
        if (event.type === 'customer.subscription.deleted') await reportLostContract(c.env, tenant.id, stripeExpandableId(object.id));
        const invoiceId = stripeExpandableId(object.id);
        const contractId = stripeInvoiceSubscriptionId(object);
        const paidAddition = event.type === 'invoice.paid' && (object.metadata as { purpose?: unknown } | null | undefined)?.purpose === 'musubo_addition';
        if (invoiceId && (paidAddition || (contractId && [musuboBilling.core_subscription_id, musuboBilling.options_subscription_id].includes(contractId)))
          && (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed')) {
          await queueBillingInvoiceNotice(c, tenant.id, invoiceId, event.type);
        }
        return c.json({ success: true, data: { received: true } });
      }
      if (isMusuboContractSnapshot(object)) return retry('plan_mismatch');
    }
    stage = isRefund ? 'refund' : isCardSetup ? 'card_setup' : 'legacy';
    const refundedInvoiceId = isRefund && tenant ? await resolveRefundedInvoiceId(c, object) : null;
    const statements: D1PreparedStatement[] = [];
    let refundStatementIndex: number | undefined;
    let tenantWrite: D1PreparedStatement | undefined;
    const pending = {sql:"EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')",values:[event.id] as unknown[]};
    const subscriptionId = event.type.startsWith('customer.subscription.') ? stripeExpandableId(object.id)
      : event.type.startsWith('invoice.') ? stripeInvoiceSubscriptionId(object)
      : stripeExpandableId(object.subscription);
    // 請求失敗の猶予は「請求書作成日」ではなく、この請求書の最初の失敗通知から数える。
    const subjectId = event.type.startsWith('invoice.') ? stripeExpandableId(object.id) : null;
    const created = typeof event.created === 'number' && Number.isSafeInteger(event.created) && event.created > 0 ? event.created : 0;
    // 旧プランの書き込みは musubo の契約がある統括に効かせない。契約の表を入れる途中の環境では表の有無を見て確かめを省く。
    const musuboContracts = tenant ? await hasDatabaseTable(c.env.DB, 'musubo_tenant_billing') : true;
    const writeTenant = (patch: Parameters<typeof updateTenantBilling>[2], subscription = false) => {
      const sql = [pending.sql]; const values = [...pending.values];
      if (subscription) {
        // 削除・更新は現在の契約だけに適用し、新しい申込で置き換えられるのは取消済みの契約だけとする。
        const canReplace = event.type === 'checkout.session.completed' || event.type === 'customer.subscription.created';
        sql.push(`(stripe_subscription_id IS NULL OR stripe_subscription_id=?${canReplace ? " OR plan_status='canceled'" : ''})`);
        values.push(subscriptionId);
        if (event.type === 'customer.subscription.deleted') {
          sql.push('stripe_subscription_id=?'); values.push(subscriptionId);
        }
        sql.push("(stripe_customer_id IS NULL OR stripe_customer_id=?)"); values.push(stripeExpandableId(object.customer));
        if (patch.plan_status === 'active') {
          // 契約の状態通知が先に届いても、未払い請求が残る間は猶予状態を維持する。
          sql.push(`NOT EXISTS (SELECT 1 FROM billing_invoices bi
            WHERE bi.tenant_id=tenants.id AND bi.status IN ('open','uncollectible')
              AND bi.amount_due>bi.amount_paid
              AND (bi.subscription_id IS NULL OR bi.subscription_id=?))`);
          values.push(subscriptionId);
        }
        // 受領記録は到着時刻でなく、事業者の発生時刻を保持する。
        if (created) {
          sql.push(`NOT EXISTS (SELECT 1 FROM billing_events e WHERE e.tenant_id=tenants.id
            AND json_valid(e.summary) AND json_extract(e.summary,'$.applied')=1
            AND (?=1 OR json_extract(e.summary,'$.subscriptionId')=?)
            AND json_extract(e.summary,'$.created')>?)`); values.push(canReplace?1:0,subscriptionId,created);
        }
        // 削除済み契約を再び有効にしない。再契約は新しい ID とする。
        if (patch.plan_status && patch.plan_status !== 'canceled') {
          sql.push("NOT (plan_status='canceled' AND stripe_subscription_id=?)"); values.push(subscriptionId);
        }
      } else if (event.type.startsWith('invoice.')) {
        // A one-off invoice for the same Stripe customer is not a subscription
        // failure or recovery. Only the bound subscription may change access.
        sql.push('plan_status=? AND ? IS NOT NULL AND (stripe_subscription_id IS NULL OR stripe_subscription_id=?)');
        values.push(event.type==='invoice.paid'?'past_due':'active',subscriptionId,subscriptionId);
        if (event.type === 'invoice.paid') {
          // 入金した請求書だけでなく、同じ契約に残る未払いも確認する。
          sql.push(`EXISTS (SELECT 1 FROM billing_invoices bi WHERE bi.id=? AND bi.tenant_id=tenants.id AND bi.status='paid')
            AND NOT EXISTS (SELECT 1 FROM billing_invoices bi
              WHERE bi.tenant_id=tenants.id AND bi.status IN ('open','uncollectible')
                AND bi.amount_due>bi.amount_paid
                AND (bi.subscription_id IS NULL OR tenants.stripe_subscription_id IS NULL
                  OR bi.subscription_id=tenants.stripe_subscription_id))`);
          values.push(subjectId);
        } else if (event.type === 'invoice.payment_failed') {
          // 入金済み請求書への遅延した失敗イベントで、利用を再び止めない。
          sql.push(`EXISTS (SELECT 1 FROM billing_invoices bi
            WHERE bi.id=? AND bi.tenant_id=tenants.id AND bi.status='open'
              AND bi.amount_due>bi.amount_paid)`);
          values.push(subjectId);
        }
      }
      const statement=prepareTenantBillingUpdate(c.env.DB,tenant!.id,patch,{sql:sql.join(' AND '),values},{musuboContracts});
      if(statement) tenantWrite=statement;
    };
    const finish = async () => {
      // changes() は直前の文だけを見る。控えの更新件数を契約更新の成否として記録しない。
      if (tenantWrite) statements.push(tenantWrite);
      statements.push(c.env.DB.prepare(`UPDATE billing_events SET summary=json_object('state','completed','created',?,'subscriptionId',?,'subjectId',?,'applied',${tenantWrite?'changes()':'0'}) WHERE id=? AND summary='pending'`)
        .bind(created,subscriptionId,subjectId,event.id));
      const results = await c.env.DB.batch(statements);
      const completed = Boolean(results.at(-1)?.meta.changes);
      if (completed && refundStatementIndex !== undefined && !results[refundStatementIndex]?.meta.changes) {
        logger.warn('routes_hq_billing_warn');
      }
      return completed;
    };
    if (isRefund && !refundedInvoiceId && !stripeExpandableId(object.invoice)) {
      logger.info("routes_hq_billing_info");
    }
    if (!tenant) {
      logger.warn("routes_hq_billing_warn");
      await finish();
      return c.json({ success: true, data: { received: true, matched: false } });
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        if (object.mode === 'setup') {
          const metadata = (object.metadata ?? {}) as Record<string, string>;
          const customerId = stripeExpandableId(object.customer);
          const setupIntentId = stripeExpandableId(object.setup_intent);
          // A signed event can still refer to another customer. Never use tenant metadata alone.
          if (metadata.purpose === 'musubo_card_setup' && metadata.tenant_id === tenant.id
            && customerId && customerId === tenant.stripe_customer_id && setupIntentId) {
            if (!stripeReady(c)) throw new StripeApiError(503, 'Stripe is not configured');
            const setupIntent = await stripeApi.retrieveSetupIntent(c.env, setupIntentId);
            if (setupIntent.id !== setupIntentId || setupIntent.status !== 'succeeded'
              || setupIntent.customer !== customerId || !setupIntent.payment_method) {
              throw new StripeApiError(502, 'SetupIntent has not completed');
            }
            await stripeApi.setCustomerDefaultPaymentMethod(c.env, customerId, setupIntent.payment_method);
          } else {
            logger.warn('routes_hq_billing_warn');
          }
          break;
        }
        if (!subscriptionId || !stripeReady(c)) {
          return retry('subscription_unavailable');
        }
        let subscription: StripeSubscription;
        try {
          subscription = await stripeApi.retrieveSubscription(c.env, subscriptionId);
        } catch {
          // Keep the event pending so Stripe can retry. Checkout completion alone does not
          // prove that the first subscription invoice succeeded.
          return retry('stripe_unavailable');
        }
        if (subscription.id !== subscriptionId || subscription.customer !== stripeExpandableId(object.customer)
          || isMusuboContractSnapshot({ metadata: subscription.metadata })) return retry('subscription_mismatch');
        writeTenant(subscriptionPatch(c, tenant, subscription), true);
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        if (!subscriptionId) return retry('subscription_unavailable');
        const payload = object as unknown as StripeSubscription;
        let subscription = payload;
        if (stripeReady(c)) {
          try {
            subscription = await stripeApi.retrieveSubscription(c.env, subscriptionId);
          } catch {
            // The signed subscription snapshot is usable if the billing identity and status are present.
            logger.warn('billing_webhook_snapshot', {
              billingWebhook: { eventType: event.type, stage, reason: 'stripe_unavailable' },
            });
          }
        }
        if (subscription.id !== subscriptionId || subscription.customer !== stripeExpandableId(object.customer)
          || !subscription.status || isMusuboContractSnapshot({ metadata: subscription.metadata })) {
          return retry('subscription_mismatch');
        }
        writeTenant(subscriptionPatch(c, tenant, subscription), true);
        break;
      }
      case 'customer.subscription.deleted': {
        writeTenant(subscriptionPatch(c, tenant, { ...(object as unknown as StripeSubscription), status: 'canceled' }), true);
        break;
      }
      case 'invoice.paid': {
        statements.push(prepareBillingInvoice(c.env.DB, billingInvoiceInput({ ...object, status: 'paid' } as unknown as StripeInvoice, {
          tenantId: tenant.id,
          fallbackPaidAt: toJstString(new Date()),
        }), pending));
        writeTenant({ plan_status: 'active' });
        break;
      }
      case 'invoice.payment_failed': {
        statements.push(prepareBillingInvoice(c.env.DB, billingInvoiceInput({
          ...(object as unknown as StripeInvoice),
          status: 'open',
        }, { tenantId: tenant.id }), pending));
        writeTenant({ plan_status: 'past_due' });
        break;
      }
      case 'invoice.voided':
      case 'invoice.marked_uncollectible': {
        statements.push(prepareBillingInvoice(c.env.DB, billingInvoiceInput({
          ...(object as unknown as StripeInvoice),
          status: event.type === 'invoice.voided' ? 'void' : 'uncollectible',
        }, { tenantId: tenant.id }), pending));
        break;
      }
      case 'charge.refunded': {
        if (refundedInvoiceId) {
          refundStatementIndex = statements.length;
          statements.push(c.env.DB.prepare(`UPDATE billing_invoices SET amount_refunded=MAX(amount_refunded,?),synced_at=? WHERE id=? AND tenant_id=? AND ${pending.sql}`)
            .bind(Math.max(0,Math.floor(typeof object.amount_refunded==='number'?object.amount_refunded:0)),
              toJstString(new Date()),refundedInvoiceId,tenant.id,...pending.values));
        }
        break;
      }
      default:
        break;
    }
    if (subjectId && ['invoice.paid','invoice.payment_failed','invoice.voided','invoice.marked_uncollectible'].includes(event.type)) {
      statements.push(prepareInvoiceArchiveForEvent(c.env.DB, object, tenant.id, event.created, pending));
    }
    if (isRefund && refundedInvoiceId) {
      const stored=await c.env.DB.prepare('SELECT created_at,paid_at,currency,amount_due,amount_paid FROM billing_invoices WHERE id=? AND tenant_id=?')
        .bind(refundedInvoiceId,tenant.id).first<{created_at:string;paid_at:string|null;currency:string;amount_due:number;amount_paid:number}>();
      statements.push(prepareBillingInvoiceArchive(c.env.DB,{
        // 返金から作る仮の控えは、日時不明の正式な請求（0）より前に置く。
        sourceEventCreated:-1,
        invoiceId:refundedInvoiceId,tenantId:tenant.id,invoicedAt:stored?.created_at??null,paidAt:stored?.paid_at,
        currency:stored?.currency??'jpy',amountDue:stored?.amount_due??0,amountPaid:stored?.amount_paid??0,
        amountRefunded:Math.max(0,Math.floor(typeof object.amount_refunded==='number'?object.amount_refunded:0)),
      },{sql:`${pending.sql} AND NOT EXISTS (SELECT 1 FROM billing_invoice_archives WHERE invoice_id=?)`,values:[...pending.values,refundedInvoiceId]}));
      statements.push(c.env.DB.prepare(`UPDATE billing_invoice_archives SET amount_refunded=MAX(amount_refunded,?) WHERE invoice_id=? AND tenant_id=? AND ${pending.sql}`)
        .bind(Math.max(0,Math.floor(typeof object.amount_refunded==='number'?object.amount_refunded:0)),refundedInvoiceId,tenant.id,...pending.values));
    }
    stage = 'commit';
    if (!await finish()) return c.json({ success: true, data: { received: true, duplicate: true } });
    if (subjectId && (event.type === 'invoice.payment_failed' || event.type === 'invoice.paid')) {
      await queueBillingInvoiceNotice(c, tenant.id, subjectId, event.type);
    }
    return c.json({ success: true, data: { received: true } });
  } catch (error) {
    logger.error('billing_webhook_failed', {
      status: 500,
      billingWebhook: { eventType: event.type, stage, reason: error instanceof StripeApiError ? 'stripe' : 'internal' },
    });
    throw error;
  }
});
