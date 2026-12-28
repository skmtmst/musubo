import type { AgencyOverview, RewardTerm } from '@line-crm/db';
import type { Env } from '../worker-env.js';

export type RewardRateView = { percent: number | null; base: 'basic' | 'all'; months: number | null };

export const rewardRateView = (term: RewardTerm | null): RewardRateView =>
  term ? { percent: term.ratePermille / 10, base: term.base, months: term.months } : { percent: null, base: 'basic', months: null };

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
    rate: rewardRateView(overview.term),
    summary: overview.summary,
    months: overview.months,
    referrals: overview.referrals,
  };
}
