import type { MusuboTenantBillingRecord } from '@line-crm/db';
import { sharesOneContract } from './musubo-contract-items.js';
import { stripeInvoiceServicePeriod, stripeInvoiceSubscriptionId, type StripeInvoice } from './stripe-api.js';

const DAY_MS = 86_400_000;

function days(period: { start: number; end: number }, withYear: boolean): string {
  const format = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo',
    ...(withYear ? { year: 'numeric' as const } : {}), month: 'long', day: 'numeric' });
  // 終わりの日は含めて書く。
  return `${format.format(period.start * 1000)}〜${format.format(period.end * 1000 - DAY_MS)}`;
}

/** 請求書の「内容」。決済サービスの英語の説明は出さない。 */
export function musuboInvoiceTitle(invoice: StripeInvoice,
  billing: Pick<MusuboTenantBillingRecord, 'core_subscription_id' | 'options_subscription_id' | 'pricing_snapshot_json'>): string {
  if (invoice.metadata?.purpose === 'musubo_addition') return 'LINEの追加（日割り）';
  const period = stripeInvoiceServicePeriod(invoice);
  const options = !sharesOneContract(billing) && stripeInvoiceSubscriptionId(invoice) === billing.options_subscription_id;
  if (options) {
    const terms = JSON.parse(billing.pricing_snapshot_json) as { schedule?: { headquartersYen?: number } };
    const name = invoice.amount_due === terms.schedule?.headquartersYen ? '統括コンソール' : '追加の料金';
    return period ? `${name}（${days(period, false)}）` : name;
  }
  const yearly = invoice.lines?.data?.[0]?.price?.recurring?.interval === 'year'
    || (period !== null && period.end - period.start > 300 * 86_400);
  if (yearly) return period ? `LINE基本料金（年払い・${days(period, true)}）` : 'LINE基本料金（年払い）';
  return period ? `利用料（${days(period, false)}）` : '利用料';
}
