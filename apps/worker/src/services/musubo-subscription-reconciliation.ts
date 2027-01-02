import { musuboChargeDateEpoch } from '@line-crm/shared';
import { matchesRecurringTerms } from './musubo-contract-items.js';
import { stripeApi, type MusuboSubscriptionInput, type StripeEnv, type StripeSubscription } from './stripe-api.js';

function matchesTerms(subscription: StripeSubscription, input: MusuboSubscriptionInput, chargedFrom = input.firstChargeDateJst): boolean {
  return subscription.customer === input.customerId
    && subscription.metadata?.tenant_id === input.tenantId
    && matchesRecurringTerms(subscription, input)
    && typeof subscription.trial_end === 'number'
    && subscription.trial_end >= musuboChargeDateEpoch(chargedFrom)
    && subscription.trial_end <= musuboChargeDateEpoch(input.firstChargeDateJst);
}

/** Stripeの冪等キーは永久保存ではないため、再試行前に顧客の全契約を照合する。 */
export async function findMusuboSubscription(
  env: StripeEnv,
  input: MusuboSubscriptionInput,
  fetchImpl?: typeof fetch,
  chargedFrom?: string,
): Promise<StripeSubscription | null> {
  let after: string | undefined;
  let found: StripeSubscription | null = null;
  const seenPages = new Set<string>();
  for (let pageIndex = 0; pageIndex < 6; pageIndex += 1) {
    const page = await stripeApi.listCustomerSubscriptions(env, input.customerId, after, fetchImpl);
    if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean') {
      throw new Error('Stripe subscription list is incomplete');
    }
    for (const subscription of page.data) {
      if (subscription.customer !== input.customerId
        || subscription.metadata?.tenant_id !== input.tenantId
        || subscription.metadata?.purpose !== `musubo_${input.purpose}`
        || subscription.status === 'canceled' || subscription.status === 'incomplete_expired') continue;
      if (found || !matchesTerms(subscription, input, chargedFrom)) {
        throw new Error('Stripe subscription does not match the accepted musubo terms');
      }
      found = subscription;
    }
    if (!page.has_more) return found;
    const last = page.data.at(-1)?.id;
    if (!last || last === after || seenPages.has(last)) throw new Error('Stripe subscription pagination did not advance');
    seenPages.add(last);
    after = last;
  }
  throw new Error('Stripe subscription list exceeds reconciliation limit');
}

/**
 * Never create a second contract after an unknown first response without reading Stripe.
 * `chargedFrom` は、無料の期間の後に始める契約だけで使う。前の回に作った契約の請求日が、元の請求日から今回の日までにあれば、それを使う。
 */
export async function ensureMusuboSubscription(
  env: StripeEnv,
  input: MusuboSubscriptionInput,
  fetchImpl?: typeof fetch,
  chargedFrom?: string,
): Promise<StripeSubscription> {
  const existing = await findMusuboSubscription(env, input, fetchImpl, chargedFrom);
  if (existing) return existing;
  const created = await stripeApi.createMusuboSubscription(env, input, fetchImpl);
  if (!matchesTerms(created, input)) {
    throw new Error('Created Stripe subscription could not be verified');
  }
  return created;
}
