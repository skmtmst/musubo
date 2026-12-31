import { logger } from '@line-crm/shared/server';
import {
  BILLING_INVOICES_LAST_SYNCED_KEY,
  BILLING_INVOICES_PERIODS_SYNCED_KEY,
  getMusuboTenantBilling,
  getPlatformSetting,
  listBillingSyncTenants,
  setPlatformSetting,
  toJstString,
  upsertBillingInvoice,
  type BillingInvoiceInput,
  type BillingInvoiceInterval,
} from '@line-crm/db';

import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { invoiceOptionsYen, sharesOneContract } from './musubo-contract-items.js';
import { stripeApi, stripeExpandableId, stripeInvoiceServicePeriod, stripeInvoiceSubscriptionId, type StripeEnv, type StripeInvoice } from './stripe-api.js';

const DAY_SECONDS = 24 * 60 * 60;
const INITIAL_MONTHS = 12;
const SYNC_BUDGET_MS = 55_000;

export interface BillingInvoiceSyncEnv extends StripeEnv {
  DB: D1Database;
  STRIPE_PRODUCT_MUSUBO_OPTIONS?: string; STRIPE_PRODUCT_MUSUBO_CORE?: string;
}

export interface BillingInvoiceSyncResult {
  tenants: number;
  imported: number;
  failed: number;
  completed: boolean;
  since: string;
  syncedAt: string | null;
}

function timestampIso(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? toJstString(new Date(value * 1000))
    : null;
}

function invoiceInterval(invoice: StripeInvoice): BillingInvoiceInterval | null {
  const interval = invoice.lines?.data?.[0]?.price?.recurring?.interval;
  return interval === 'month' || interval === 'year' ? interval : null;
}

function refundedAmount(invoice: StripeInvoice): number | undefined {
  return invoice.charge && typeof invoice.charge === 'object'
    ? Math.max(0, Math.floor(invoice.charge.amount_refunded ?? 0))
    : undefined;
}

function historyStart(now: Date): Date {
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - INITIAL_MONTHS);
  return since;
}

/** Stripe の請求書から、保存してよい非PII項目だけを取り出す。 */
export function billingInvoiceInput(
  invoice: StripeInvoice,
  input: { tenantId: string; fallbackPaidAt?: string | null; syncedAt?: string },
): BillingInvoiceInput {
  const createdAt = timestampIso(invoice.created) ?? input.syncedAt ?? toJstString(new Date());
  const paidAt = timestampIso(invoice.status_transitions?.paid_at)
    ?? (invoice.status === 'paid' ? input.fallbackPaidAt ?? createdAt : null);
  const period = stripeInvoiceServicePeriod(invoice);
  return {
    id: invoice.id,
    tenantId: input.tenantId,
    stripeCustomerId: stripeExpandableId(invoice.customer),
    subscriptionId: stripeInvoiceSubscriptionId(invoice),
    status: invoice.status,
    amountPaid: Math.max(0, Math.floor(invoice.amount_paid ?? 0)),
    amountDue: Math.max(0, Math.floor(invoice.amount_due ?? 0)),
    amountRefunded: refundedAmount(invoice),
    currency: (invoice.currency || 'jpy').toLowerCase(),
    interval: invoiceInterval(invoice),
    periodStart: timestampIso(period?.start ?? invoice.period_start),
    periodEnd: timestampIso(period?.end ?? invoice.period_end),
    paidAt,
    hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
    rawUpdatedAt: createdAt,
    syncedAt: input.syncedAt,
    createdAt,
  };
}

function errorKind(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  return 'unknown';
}

export async function syncBillingInvoices(
  env: BillingInvoiceSyncEnv,
  input: { since: Date; tenantId?: string; now?: Date; budgetMs?: number },
): Promise<BillingInvoiceSyncResult> {
  if (!env.STRIPE_SECRET_KEY) throw new Error('STRIPE_NOT_CONFIGURED');
  const started = Date.now();
  const now = input.now ?? new Date();
  const syncedAt = toJstString(now);
  if (!input.tenantId && input.since <= historyStart(now)) {
    await env.DB.prepare(`INSERT INTO platform_settings(key,value,updated_by,updated_at)
      VALUES ('billing_invoices_periods_sync_started_at',?,'system',?)
      ON CONFLICT(key) DO NOTHING`).bind(syncedAt, syncedAt).run();
  }
  const sinceSeconds = Math.floor(input.since.getTime() / 1000);
  const allTenants = await listBillingSyncTenants(env.DB, DEFAULT_TENANT_ID);
  const tenants = input.tenantId ? allTenants.filter((tenant) => tenant.id === input.tenantId) : allTenants;
  let imported = 0;
  let failed = 0;
  let completed = true;

  for (const tenant of tenants) {
    if (Date.now() - started >= (input.budgetMs ?? SYNC_BUDGET_MS)) {
      completed = false;
      break;
    }
    // 1件にまとめた請求は、追加の料金の額も残す。先に同期が保存しても、代理店報酬がずれない。
    const billing = await getMusuboTenantBilling(env.DB, tenant.id);
    const combinedId = billing && sharesOneContract(billing) ? billing.core_subscription_id : null;
    let startingAfter: string | undefined;
    let tenantImported = 0;
    try {
      do {
        const page = await stripeApi.listInvoices(env, tenant.stripe_customer_id, {
          limit: 100,
          startingAfter,
          createdGte: sinceSeconds,
        });
        for (const invoice of page.data) {
          await upsertBillingInvoice(env.DB, {
            ...billingInvoiceInput(invoice, { tenantId: tenant.id, syncedAt }),
            optionsYen: invoiceOptionsYen(invoice, { core: env.STRIPE_PRODUCT_MUSUBO_CORE, options: env.STRIPE_PRODUCT_MUSUBO_OPTIONS },
              combinedId !== null && stripeInvoiceSubscriptionId(invoice) === combinedId),
          });
          imported += 1;
          tenantImported += 1;
        }
        startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
        if (page.has_more && !startingAfter) throw new Error('STRIPE_PAGING_CURSOR_MISSING');
      } while (startingAfter);
    } catch (error) {
      failed += 1;
      logger.warn("billing_invoice_sync_failed");
    }
  }

  if (failed > 0) completed = false;
  if (completed && !input.tenantId) {
    await setPlatformSetting(env.DB, BILLING_INVOICES_LAST_SYNCED_KEY, syncedAt, 'system');
    if (input.since <= historyStart(now) && !await getPlatformSetting(env.DB, BILLING_INVOICES_PERIODS_SYNCED_KEY)) {
      await setPlatformSetting(env.DB, BILLING_INVOICES_PERIODS_SYNCED_KEY, syncedAt, 'system');
    }
  }
  return {
    tenants: tenants.length,
    imported,
    failed,
    completed,
    since: toJstString(input.since),
    syncedAt: completed ? syncedAt : null,
  };
}

export async function syncBillingInvoicesDaily(
  env: BillingInvoiceSyncEnv,
  now = new Date(),
): Promise<BillingInvoiceSyncResult | null> {
  // Stripe を使わない環境では定期ジョブ自体を静かに止める。手動同期は明示的な 503 にする。
  if (!env.STRIPE_SECRET_KEY) return null;
  // 利用期間をまだ読み直していない時は、前回の同期の時刻に関わらず過去12か月を読む。
  const last = await getPlatformSetting(env.DB, BILLING_INVOICES_PERIODS_SYNCED_KEY)
    ? await getPlatformSetting(env.DB, BILLING_INVOICES_LAST_SYNCED_KEY) : null;
  if (last && now.getTime() - new Date(last).getTime() < DAY_SECONDS * 1000) return null;
  const since = last
    ? new Date(new Date(last).getTime() - 7 * DAY_SECONDS * 1000)
    : historyStart(now);
  return syncBillingInvoices(env, { since, now });
}

/** 初回の利用期間同期を、失敗時は1時間あけて試す。 */
export async function syncBillingInvoicePeriodsIfNeeded(env: BillingInvoiceSyncEnv, now = new Date()): Promise<void> {
  if (!env.STRIPE_SECRET_KEY) return;
  if (await getPlatformSetting(env.DB, BILLING_INVOICES_PERIODS_SYNCED_KEY)) return;
  const attempted = await getPlatformSetting(env.DB, 'billing_invoices_periods_sync_attempted_at');
  if (attempted && now.getTime() - new Date(attempted).getTime() < 3_600_000) return;
  await setPlatformSetting(env.DB, 'billing_invoices_periods_sync_attempted_at', toJstString(now), 'system');
  await syncBillingInvoicesDaily(env, now);
}
