import type { AgencyOverview, RewardTerm } from '@line-crm/db';
import type { Env } from '../worker-env.js';

export type RewardRateView = { percent: number | null; base: 'basic' | 'all'; months: number | null; tiers: Array<{ from: number; percent: number }> };

export const rewardRateView = (term: RewardTerm | null | undefined): RewardRateView => term
  ? { percent: term.ratePermille / 10, base: term.base, months: term.months, tiers: term.tiers.map((tier) => ({ from: tier.from, percent: tier.ratePermille / 10 })) }
  : { percent: null, base: 'basic', months: null, tiers: [] };

export function adminPublicUrl(env: Env['Bindings']): string {
  const base = env.ADMIN_PUBLIC_URL?.replace(/\/+$/, '');
  if (!base) throw new Error('ADMIN_PUBLIC_URL not configured');
  return base;
}

/** 代理店に渡す登録リンク。 */
export const agencyLink = (env: Env['Bindings'], code: string): string => `${adminPublicUrl(env)}/register?a=${code}`;

/** 代理店の画面と運営の画面で、同じ数字を出す。 */
export function agencyHomeView(env: Env['Bindings'], agency: { name: string; link_code: string; status: string }, overview: AgencyOverview) {
  return {
    name: agency.name,
    link: agency.status === 'active' ? agencyLink(env, agency.link_code) : '',
    linkActive: agency.status === 'active',
    rate: rewardRateView(overview.reward?.term),
    now: { percent: overview.now.ratePermille === null ? null : overview.now.ratePermille / 10, active: overview.now.active },
    // 代理店報酬の名前は運営だけの物なので、ここには入れない。
    upcoming: overview.upcoming && { month: overview.upcoming.month, ...rewardRateView(overview.upcoming.term) },
    summary: overview.summary,
    months: overview.months,
    referrals: overview.referrals,
  };
}
