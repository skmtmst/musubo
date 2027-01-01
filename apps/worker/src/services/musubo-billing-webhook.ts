import { prepareInvoiceArchiveForEvent } from './billing-invoice-archive.js';
import { prepareBillingInvoice, type MusuboTenantBillingRecord } from '@line-crm/db';
import { jstDate, musuboChargeDateEpoch } from '@line-crm/shared';
import { billingInvoiceInput } from './billing-invoices-sync.js';
import { invoiceOptionsYen, sharesOneContract } from './musubo-contract-items.js';
import { stripeExpandableId, stripeInvoiceServicePeriod, stripeInvoiceSubscriptionId, type StripeInvoice } from './stripe-api.js';

interface MusuboBillingEvent {
  id: string;
  type: string;
  created?: number;
  data: { object: Record<string, unknown> };
}

/** The signed event must belong to a stored core/options contract, never only to tenant metadata. */
export async function processMusuboBillingEvent(input: {
  db: D1Database;
  event: MusuboBillingEvent;
  tenantId: string;
  customerId: string;
  billing: MusuboTenantBillingRecord;
  /** 1件にまとめた請求から、追加の料金の額を読むための商品。 */
  products?: { core?: string; options?: string };
}): Promise<'completed' | 'duplicate' | 'retry'> {
  const { db, event, tenantId, customerId, billing } = input;
  const object = event.data.object;
  const metadata = (object.metadata ?? {}) as Record<string, unknown>;
  if (event.type.startsWith('invoice.') && metadata.purpose === 'musubo_addition') {
    const invoice = object as unknown as StripeInvoice;
    const invoiceId = stripeExpandableId(object.id);
    const additionId = metadata.addition_id;
    if (!invoiceId || typeof additionId !== 'string' || metadata.tenant_id !== tenantId
      || stripeExpandableId(object.customer) !== customerId || invoice.currency !== 'jpy'
      || !Number.isSafeInteger(invoice.amount_due) || !Number.isSafeInteger(invoice.amount_paid)) return 'retry';
    const addition = await db.prepare(`SELECT amount_due_yen,status FROM musubo_pending_additions
      WHERE id=? AND tenant_id=? AND stripe_invoice_id=? AND kind IN ('line','linked_slot')`)
      .bind(additionId, tenantId, invoiceId).first<{ amount_due_yen: number; status: string }>();
    if (!addition || addition.amount_due_yen !== invoice.amount_due) return 'retry';
    const pending = { sql: "EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')", values: [event.id] };
    const statements: D1PreparedStatement[] = [];
    if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed'
      || event.type === 'invoice.voided' || event.type === 'invoice.marked_uncollectible') {
      const status = event.type === 'invoice.paid' ? 'paid'
        : event.type === 'invoice.payment_failed' ? 'open'
        : event.type === 'invoice.voided' ? 'void' : 'uncollectible';
      statements.push(prepareBillingInvoice(db, billingInvoiceInput({ ...invoice, status,
        customer: customerId, subscription: null, parent: null }, { tenantId }), pending));
      statements.push(prepareInvoiceArchiveForEvent(db, invoice, tenantId, event.created, pending));
      if (event.type === 'invoice.paid' && invoice.amount_paid >= addition.amount_due_yen) {
        const paidAt = new Date((invoice.status_transitions?.paid_at ?? event.created ?? Date.now() / 1000) * 1000).toISOString();
        statements.push(db.prepare(`UPDATE musubo_pending_additions
          SET status='paid',paid_at=?,updated_at=?
          WHERE id=? AND tenant_id=? AND stripe_invoice_id=? AND status='awaiting_payment'
            AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
          .bind(paidAt, paidAt, additionId, tenantId, invoiceId, event.id));
      }
      if (event.type === 'invoice.voided') {
        statements.push(db.prepare(`UPDATE musubo_pending_additions SET status='cancelled',updated_at=?
          WHERE id=? AND tenant_id=? AND stripe_invoice_id=? AND status='awaiting_payment'
            AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
          .bind(new Date().toISOString(), additionId, tenantId, invoiceId, event.id));
      }
    }
    statements.push(db.prepare(`UPDATE billing_events SET summary=json_object(
      'state','completed','subjectId',?,'additionId',?,'applied',1)
      WHERE id=? AND summary='pending'`).bind(invoiceId, additionId, event.id));
    const results = await db.batch(statements);
    return results.at(-1)?.meta.changes ? 'completed' : 'duplicate';
  }
  const subscriptionId = event.type.startsWith('customer.subscription.')
    ? stripeExpandableId(object.id) : stripeInvoiceSubscriptionId(object);
  if (!subscriptionId) return 'retry';
  const kind = subscriptionId === billing.core_subscription_id ? 'core'
    : subscriptionId === billing.options_subscription_id ? 'options' : null;
  if (!kind) return 'retry';
  if (stripeExpandableId(object.customer) !== customerId) return 'retry';
  if (event.type.startsWith('customer.subscription.')) {
    const metadata = (object.metadata ?? {}) as Record<string, unknown>;
    if (metadata.tenant_id !== tenantId || metadata.purpose !== `musubo_${kind}`) return 'retry';
  }
  const subjectId = event.type.startsWith('invoice.') ? stripeExpandableId(object.id) : null;
  const created = Number.isSafeInteger(event.created) && (event.created ?? 0) > 0 ? event.created! : 0;
  if (event.type === 'invoice.payment_failed' && created === 0) return 'retry';
  const pending = { sql: "EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')", values: [event.id] };
  const statements: D1PreparedStatement[] = [];
  if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed'
    || event.type === 'invoice.voided' || event.type === 'invoice.marked_uncollectible') {
    if (!subjectId) return 'retry';
    const invoice = object as unknown as StripeInvoice;
    if (invoice.currency !== 'jpy' || !Number.isSafeInteger(invoice.amount_due) || !Number.isSafeInteger(invoice.amount_paid)
      || (invoice.amount_due ?? 0) < 0 || (invoice.amount_paid ?? 0) < 0) return 'retry';
    const invoiceStatus = event.type === 'invoice.paid' ? 'paid'
      : event.type === 'invoice.payment_failed' ? 'open'
      : event.type === 'invoice.voided' ? 'void' : 'uncollectible';
    statements.push(prepareBillingInvoice(db, {
      ...billingInvoiceInput({
        ...invoice, customer: customerId, subscription: subscriptionId, status: invoiceStatus,
      }, { tenantId }),
      // The event's API version may omit the price on its lines; the contract already knows it.
      interval: kind === 'core' ? billing.billing_interval : 'month',
      optionsYen: invoiceOptionsYen(invoice, input.products ?? {}, sharesOneContract(billing)),
    }, pending));
    statements.push(prepareInvoiceArchiveForEvent(db, invoice, tenantId, event.created, pending));
    // A paid renewal is the source of truth for the next billing date. Ignore
    // prorations and stale deliveries so they cannot move the date backwards.
    const servicePeriod = stripeInvoiceServicePeriod(invoice);
    // 月払いの次の請求日は、LINEの料金の請求だけで進める（追加の料金の請求では動かさない）。
    if (event.type === 'invoice.paid' && invoice.billing_reason === 'subscription_cycle' && servicePeriod
      && (kind === 'core' || billing.billing_interval === 'year')) {
      const nextDate = jstDate(new Date(servicePeriod.end * 1000));
      const column = kind === 'options' || billing.billing_interval === 'month'
        ? 'next_monthly_charge_at' : 'next_annual_renewal_at';
      statements.push(db.prepare(`UPDATE musubo_tenant_billing
        SET ${column}=?,updated_at=?
        WHERE tenant_id=? AND ${kind === 'core' ? 'core_subscription_id' : 'options_subscription_id'}=?
          AND (${column} IS NULL OR ${column}<?)
          AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
        .bind(nextDate, new Date().toISOString(), tenantId, subscriptionId, nextDate, event.id));
    }
    // 追加の料金だけ支払えなかった時も、LINEの料金と同じ扱い（知らせ3回・7日で停止）。
    const contracts = [billing.core_subscription_id, billing.options_subscription_id];
    if ((event.type === 'invoice.payment_failed' || event.type === 'invoice.marked_uncollectible')
      && (invoice.amount_due ?? 0) > (invoice.amount_paid ?? 0)) {
      statements.push(db.prepare(`UPDATE musubo_tenant_billing SET status='past_due',updated_at=?
        WHERE tenant_id=? AND ${kind === 'core' ? 'core_subscription_id' : 'options_subscription_id'}=?
          AND status IN ('trialing','active','past_due')
          AND EXISTS (SELECT 1 FROM billing_invoices
            WHERE id=? AND tenant_id=? AND subscription_id=?
              AND status IN ('open','uncollectible') AND amount_due>amount_paid)
          AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
        .bind(new Date().toISOString(), tenantId, subscriptionId,
          subjectId, tenantId, subscriptionId, event.id));
    } else if (event.type === 'invoice.paid'
      // A 100% discount makes the first cycle a paid zero-yen invoice. It still ends the free period.
      && ((invoice.amount_due ?? 0) > 0 || invoice.billing_reason === 'subscription_cycle')
      && (invoice.amount_paid ?? 0) >= (invoice.amount_due ?? 0)
      && billing.first_charge_date && created >= musuboChargeDateEpoch(billing.first_charge_date)) {
      statements.push(db.prepare(`UPDATE musubo_tenant_billing SET status='active',updated_at=?
        WHERE tenant_id=? AND core_subscription_id=?
          AND status IN (${kind === 'core' ? "'trialing','active','past_due'" : "'past_due'"})
          AND EXISTS (SELECT 1 FROM billing_invoices
            WHERE id=? AND tenant_id=? AND subscription_id=? AND status='paid')
          AND NOT EXISTS (SELECT 1 FROM billing_invoices
            WHERE tenant_id=? AND subscription_id IN (?,?) AND status IN ('open','uncollectible')
              AND amount_due>amount_paid)
          AND NOT EXISTS (SELECT 1 FROM billing_events
            WHERE tenant_id=? AND type='customer.subscription.deleted'
              AND CASE WHEN json_valid(summary) THEN json_extract(summary,'$.subscriptionId') END=?)
          AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
        .bind(new Date().toISOString(), tenantId, billing.core_subscription_id, subjectId, tenantId, subscriptionId,
          tenantId, ...contracts, tenantId, billing.core_subscription_id, event.id));
    } else if (event.type === 'invoice.voided') {
      // 未払いの請求が無効になったら、ほかに未払いが無く契約が残っている時だけ、使える状態にする。
      statements.push(db.prepare(`UPDATE musubo_tenant_billing SET status='active',updated_at=?
        WHERE tenant_id=? AND core_subscription_id=? AND status='past_due'
          AND NOT EXISTS (SELECT 1 FROM billing_invoices
            WHERE tenant_id=? AND subscription_id IN (?,?) AND status IN ('open','uncollectible')
              AND amount_due>amount_paid)
          AND NOT EXISTS (SELECT 1 FROM billing_events
            WHERE tenant_id=? AND type='customer.subscription.deleted'
              AND CASE WHEN json_valid(summary) THEN json_extract(summary,'$.subscriptionId') END=?)
          AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
        .bind(new Date().toISOString(), tenantId, billing.core_subscription_id, tenantId, ...contracts,
          tenantId, billing.core_subscription_id, event.id));
    }
  } else if (kind === 'core' && event.type === 'customer.subscription.deleted') {
    // Stripe can cancel an unpaid contract independently of a requested account closure.
    // Remove access until operations reconcile it; never report it as a voluntary termination.
    statements.push(db.prepare(`UPDATE musubo_tenant_billing SET status='past_due',updated_at=?
      WHERE tenant_id=? AND core_subscription_id=? AND status IN ('trialing','active')
        AND (termination_effective_at IS NULL OR termination_effective_at>?)
        AND EXISTS (SELECT 1 FROM billing_events WHERE id=? AND summary='pending')`)
      .bind(new Date().toISOString(), tenantId, subscriptionId, new Date().toISOString(), event.id));
  }
  statements.push(db.prepare(`UPDATE billing_events SET summary=json_object(
    'state','completed','created',?,'subscriptionId',?,'subjectId',?,'applied',1)
    WHERE id=? AND summary='pending'`).bind(created, subscriptionId, subjectId, event.id));
  const results = await db.batch(statements);
  return results.at(-1)?.meta.changes ? 'completed' : 'duplicate';
}
