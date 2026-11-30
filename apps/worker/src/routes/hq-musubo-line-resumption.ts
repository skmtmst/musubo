import { Hono } from 'hono';
import { getMusuboTenantBilling, getTenantBilling } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { inputJsonBoundary } from '../lib/input-errors.js';
import { denyReadOnly, requireRole } from '../middleware/role-guard.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { acceptMusuboLineResumption, getMusuboLineResumptionOffer } from
  '../services/musubo-line-resumption-review.js';
import { getMusuboLineResumptionComplete, reconcileMusuboLineResumption, requestMusuboLineResumption } from
  '../services/musubo-line-resumption.js';
import { deliverMusuboResumptionNotice } from '../services/musubo-resumption-notification.js';
import { getMusuboResumptionPaymentState } from '../services/musubo-resumption-subscription.js';
import type { WorkerBindings } from '../worker-bindings.js';

export const hqMusuboLineResumption = new Hono<Env>();

const RESUMPTION_PRECONDITION_ERRORS = new Set([
  'An ended musubo contract is required',
  'A LINE is already active or awaiting payment',
  'Resumption contract is unavailable',
  'Previous LINE is unavailable',
  'Accepted quote is unavailable',
  'Current LINE statistics require individual review',
  'The paid period must be reconciled before resumption',
  'Unpaid invoice detail is incomplete',
  'Core invoice identity is unavailable',
  'Original trial end is unavailable',
  'Billing date is invalid',
  'Option price is invalid',
  'Resumption total is invalid',
]);

async function pendingPayment(env: WorkerBindings, tenantId: string, generation: number) {
  const legacy = await getTenantBilling(env.DB, tenantId);
  if (!legacy?.stripe_customer_id) return null;
  return getMusuboResumptionPaymentState(env, legacy.stripe_customer_id, tenantId, generation);
}

hqMusuboLineResumption.get('/api/hq/billing/musubo/resumption', requireRole('owner'), async (c) => {
  const tenantId = c.get('staff').tenantId ?? DEFAULT_TENANT_ID;
  try {
    const billing = await getMusuboTenantBilling(c.env.DB, tenantId);
    if (billing?.status === 'ended' && billing.resumption_requested_at
      && billing.resumption_offer_json) {
      const payment = await pendingPayment(c.env, tenantId, billing.resumption_generation);
      return c.json({ success: true, data: {
        review: JSON.parse(billing.resumption_offer_json),
        consented: true, reconciliationPending: true, payment } });
    }
    const review = await getMusuboLineResumptionOffer(c.env, tenantId);
    return c.json({ success: true, data: { review,
      consented: review.kind !== 'unpaid' && billing?.resumption_offer_json === JSON.stringify(review)
        && Boolean(billing.resumption_consented_at),
      reconciliationPending: Boolean(billing?.resumption_requested_at) } });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'Previous LINE credentials are unavailable'
      || message === 'Previous LINE statistics are unavailable') {
      const line = await c.env.DB.prepare(`SELECT line_account_id FROM musubo_line_usage
        WHERE tenant_id=? AND status='ended' ORDER BY ended_at DESC LIMIT 1`)
        .bind(tenantId).first<{ line_account_id: string }>();
      return c.json({ success: false, code: 'MUSUBO_RESUMPTION_LINE_RECONNECT',
        error: '前回のLINE接続を確認できませんでした。接続情報を更新してから料金を再確認してください',
        data: { previousLineAccountId: line?.line_account_id ?? null } }, 409);
    }
    const code = RESUMPTION_PRECONDITION_ERRORS.has(message)
      ? 'MUSUBO_RESUMPTION_PRECONDITION_UNMET'
      : 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE';
    return c.json({ success: false, code,
      error: '再開時の料金を確認できませんでした。請求の状況を確認してからやり直してください' }, 409);
  }
});

hqMusuboLineResumption.post('/api/hq/billing/musubo/resumption/accept',
  requireRole('owner'), denyReadOnly(), inputJsonBoundary(), async (c) => {
    const tenantId = c.get('staff').tenantId ?? DEFAULT_TENANT_ID;
    try {
      const review = await acceptMusuboLineResumption(c.env, tenantId);
      return c.json({ success: true, data: { review, consented: true,
        reconciliationPending: false } });
    } catch {
      return c.json({ success: false,
        error: '再開時の料金やお支払いの状態が変わりました。最新の内容を確認してください' }, 409);
    }
  });

hqMusuboLineResumption.post('/api/hq/billing/musubo/resumption/connect',
  requireRole('owner'), denyReadOnly(), inputJsonBoundary(), async (c) => {
    if (!await sensitiveStepUpSatisfied(c, 'line_account.connect')) {
      return stepUpRequiredResponse(c, 'LINEの利用再開には本人確認が必要です');
    }
    const tenantId = c.get('staff').tenantId ?? DEFAULT_TENANT_ID;
    try {
      await requestMusuboLineResumption(c.env, tenantId);
    } catch {
      return c.json({ success: false,
        error: 'カードまたは以前のLINE接続を確認できませんでした。再開条件を読み直してください' }, 409);
    }
    try {
      const active = await reconcileMusuboLineResumption(c.env, tenantId);
      if (active) await deliverMusuboResumptionNotice(c.env, tenantId).catch(() => undefined);
      return c.json({ success: true, data: { active } });
    } catch {
      const billing = await getMusuboTenantBilling(c.env.DB, tenantId);
      const payment = billing?.resumption_requested_at
        ? await pendingPayment(c.env, tenantId, billing.resumption_generation).catch(() => null) : null;
      return c.json({ success: true, data: { active: false,
        payment, message: payment?.kind === 'payment_required'
          ? '再開分のお支払いを確認できませんでした。Stripeでお支払いを完了してください'
          : '決済とLINE接続を確認しています。結果が確定するまでLINEは有効化されません' } }, 202);
    }
  });

hqMusuboLineResumption.get('/api/hq/billing/musubo/resumption/complete',
  requireRole('owner'), async (c) => {
    const tenantId = c.get('staff').tenantId ?? DEFAULT_TENANT_ID;
    try {
      return c.json({ success: true,
        data: await getMusuboLineResumptionComplete(c.env, tenantId) });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message === 'Unpaid resumption cannot be complete'
        || message === 'Next charge date is unavailable') {
        return c.json({ success: false, code: 'MUSUBO_RESUMPTION_PRECONDITION_UNMET',
          error: '利用再開の決済結果を確認しています。時間をおいて読み直してください' }, 409);
      }
      if (message === 'Confirmed resumption is unavailable') {
        try {
          const billing = await getMusuboTenantBilling(c.env.DB, tenantId);
          const code = billing && (billing.resumption_requested_at || billing.resumed_at)
            ? 'MUSUBO_RESUMPTION_PAYMENT_PENDING'
            : 'MUSUBO_RESUMPTION_PRECONDITION_UNMET';
          return c.json({ success: false, code,
            error: '利用再開の決済結果を確認しています。時間をおいて読み直してください' }, 409);
        } catch {
          return c.json({ success: false, code: 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE',
            error: '利用再開の決済結果を確認しています。時間をおいて読み直してください' }, 409);
        }
      }
      const code = message === 'Resumption payment is unconfirmed'
        || message === 'Resumption invoice is unavailable'
        || message === 'Resumption payment is unavailable'
        ? 'MUSUBO_RESUMPTION_PAYMENT_PENDING'
        : 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE';
      return c.json({ success: false, code,
        error: '利用再開の決済結果を確認しています。時間をおいて読み直してください' }, 409);
    }
  });
