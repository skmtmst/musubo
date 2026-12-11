import type { BookingDayUnavailableReason } from '@line-crm/shared';

const FULL_REASONS = new Set(['other_booking', 'capacity_full', 'google_busy', 'store_full', 'resource_shortage']);

/** 受付内の候補が全て埋まっているときだけ満席。原因不明は断定しない。 */
export function unavailableDayReason(reasons: readonly (readonly string[])[]): BookingDayUnavailableReason {
  if (reasons.length === 0) return 'unavailable';
  if (reasons.every(r => r.includes('past_cutoff'))) return 'past_cutoff';
  const inReception = reasons.filter(r => !r.includes('past_cutoff'));
  return inReception.every(r => r.length > 0 && r.every(reason => FULL_REASONS.has(reason)))
    ? 'full' : 'unavailable';
}
