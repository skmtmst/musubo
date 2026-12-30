import type { MusuboContractPurpose } from './musubo-restart-charge.js';
import { stripeExpandableId, type MusuboSubscriptionInput, type StripeInvoice, type StripeSubscription } from './stripe-api.js';

type SubscriptionItem = StripeSubscription['items']['data'][number];

/** 月払いは、LINEの料金と追加の料金を1つの契約に2項目で入れ、請求を1件にする。 */
export const isCombinedContract = (subscription: Pick<StripeSubscription, 'metadata'>): boolean =>
  subscription.metadata?.purpose === 'musubo_core' && subscription.metadata.includes_options === '1';

/** 1つにまとめた契約は、2つの欄に同じ番号が入っている。 */
export const sharesOneContract = (billing: { core_subscription_id: string | null; options_subscription_id: string | null }): boolean =>
  billing.core_subscription_id !== null && billing.core_subscription_id === billing.options_subscription_id;

export function hasContractPurpose(subscription: StripeSubscription, purpose: MusuboContractPurpose): boolean {
  return subscription.metadata?.purpose === `musubo_${purpose}` || (purpose === 'options' && isCombinedContract(subscription));
}

/** 目的に合う項目を1つだけ返す。数や商品が合わない時は null。順番には頼らない。 */
export function contractItem(subscription: StripeSubscription, purpose: MusuboContractPurpose,
  productId: string | undefined): SubscriptionItem | null {
  const items = subscription.items?.data ?? [];
  if (!productId || !hasContractPurpose(subscription, purpose) || items.length !== (isCombinedContract(subscription) ? 2 : 1)) return null;
  const found = items.filter((item) => stripeExpandableId(item.price.product) === productId);
  return found.length === 1 ? found[0]! : null;
}

/**
 * 契約の項目が、頼んだ料金とちょうど同じか。
 * まとめる前の作りで途中まで作った契約（LINEの料金だけ）は、そのまま使って2つの契約で続ける。
 */
export function matchesRecurringTerms(subscription: StripeSubscription, input: Pick<MusuboSubscriptionInput,
  'purpose' | 'productId' | 'interval' | 'unitAmountYen' | 'options'>): boolean {
  const combined = isCombinedContract(subscription);
  if (combined && !input.options) return false;
  const wanted = [{ purpose: input.purpose, productId: input.productId, unitAmountYen: input.unitAmountYen },
    ...(combined ? [{ purpose: 'options' as const, ...input.options! }] : [])];
  return wanted.every((term) => {
    const price = contractItem(subscription, term.purpose, term.productId)?.price;
    return price?.unit_amount === term.unitAmountYen && price.currency === 'jpy'
      && price.tax_behavior === 'inclusive' && price.recurring?.interval === input.interval;
  });
}

/**
 * 1件にまとめた請求のうち、追加の料金の額。まとめた請求でない時と、明細の商品が読めない時は null。
 * 明細に両方の商品があれば、いまの契約番号と違っても（解約の後・再開の途中でも）まとめた請求と分かる。
 */
export function invoiceOptionsYen(invoice: Pick<StripeInvoice, 'lines'>, products: { core?: string; options?: string }, combined: boolean): number | null {
  const lines = (invoice.lines?.data ?? []).map((line) => ({ amount: line.amount,
    // 通知の版によって、商品の入る場所が違う。
    product: stripeExpandableId(line.price?.product) ?? stripeExpandableId(line.pricing?.price_details?.product) }));
  if (!products.core || !products.options || !lines.length || lines.some((line) => !Number.isSafeInteger(line.amount)
    || (line.product !== products.core && line.product !== products.options))) return null;
  const options = lines.filter((line) => line.product === products.options);
  if (!combined && (!options.length || options.length === lines.length)) return null;
  return Math.max(0, options.reduce((sum, line) => sum + line.amount!, 0));
}
