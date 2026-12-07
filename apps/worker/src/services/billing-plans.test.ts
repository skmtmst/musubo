import { describe, expect, it } from 'vitest';
import {
  BILLING_PLANS,
  featureContractIsAvailable,
  formatJstMonthDay,
  planKeyForPrice,
  priceIdForPlan,
  resolveEntitlements,
} from './billing-plans.js';

const now = new Date('2026-09-13T00:00:00Z');

describe('プランと権利の判定', () => {
  it('課金対象外は何も止めず、上限は運営の既定（上書き可）', () => {
    const e = resolveEntitlements({ plan_key: null, plan_status: 'exempt', trial_ends_at: null }, { now });
    expect(e).toMatchObject({ state: 'exempt', canSend: true, canGenerate: true, monthlyImages: 150, imageLimitBasis: 'exempt' });
    expect(resolveEntitlements(null, { now, exemptMonthlyImages: 300 }).monthlyImages).toBe(300);
  });

  it('トライアル中は全部使え、残り日数と統括全体の月 10枚が出る', () => {
    const e = resolveEntitlements({ plan_key: null, plan_status: 'trialing', trial_ends_at: '2026-09-23T09:00:00.000' }, { now });
    expect(e.state).toBe('trialing');
    expect(e.canSend).toBe(true);
    expect(e).toMatchObject({ monthlyImages: 10, imageLimitBasis: 'trial' });
    expect(e.trialDaysLeft).toBe(10);
  });

  it('トライアルが過ぎたら配信と生成を止め、理由に「課金プラン」の案内が入る', () => {
    const e = resolveEntitlements({ plan_key: null, plan_status: 'trialing', trial_ends_at: '2026-09-01T09:00:00.000' }, { now });
    expect(e.state).toBe('trial_expired');
    expect(e.canSend).toBe(false);
    expect(e.canGenerate).toBe(false);
    expect(e.blockedReason).toContain('課金プラン');
  });

  it('契約中はどのプランもLINEアカウント1個ぶん 30枚。支払い遅れは止めない。解約は止める', () => {
    expect(resolveEntitlements({ plan_key: 'standard', plan_status: 'active', trial_ends_at: null }, { now })).toMatchObject({ state: 'active', monthlyImages: 30, imageLimitBasis: 'accounts', canSend: true });
    expect(resolveEntitlements({ plan_key: 'light', plan_status: 'past_due', trial_ends_at: null }, { now })).toMatchObject({ state: 'past_due', monthlyImages: 30, imageLimitBasis: 'accounts', canSend: true });
    expect(resolveEntitlements({ plan_key: 'pro', plan_status: 'canceled', trial_ends_at: null }, { now })).toMatchObject({ state: 'canceled', canSend: false, canGenerate: false });
  });

  it('契約停止は送信権利だけを対象外にし、契約と無関係な機能を混ぜない', () => {
    const canceled = resolveEntitlements(
      { plan_key: 'standard', plan_status: 'canceled', trial_ends_at: null },
      { now },
    );
    expect(featureContractIsAvailable(canceled, 'send')).toBe(false);
    expect(featureContractIsAvailable(canceled, 'included')).toBe(true);
  });

  it('価格 ID とプランの対応は env から引く（値は書かない）', () => {
    const env = { STRIPE_PRICE_LIGHT: 'price_l', STRIPE_PRICE_STANDARD: 'price_s', STRIPE_PRICE_PRO: 'price_p' };
    expect(planKeyForPrice(env, 'price_s')).toEqual({ key: 'standard', interval: 'month' });
    expect(planKeyForPrice(env, 'price_x')).toBeNull();
    expect(planKeyForPrice({}, 'price_l')).toBeNull();
    expect(priceIdForPlan(env, 'pro')).toBe('price_p');
    expect(priceIdForPlan({}, 'pro')).toBeNull();
  });

  it.each(['light', 'standard', 'pro'] as const)('%s の月・年は別の価格で往復でき、未設定なら混ぜない', (key) => {
    const names = { light: 'LIGHT', standard: 'STANDARD', pro: 'PRO' };
    const env = { [`STRIPE_PRICE_${names[key]}`]: 'price_test_month', [`STRIPE_PRICE_${names[key]}_YEAR`]: 'price_test_year' };
    for (const interval of ['month', 'year'] as const) {
      const price = priceIdForPlan(env, key, interval);
      expect(price).toBe(`price_test_${interval}`);
      expect(planKeyForPrice(env, price)).toEqual({ key, interval });
      expect(priceIdForPlan({}, key, interval)).toBeNull();
    }
    expect(priceIdForPlan({ [`STRIPE_PRICE_${names[key]}`]: 'price_test_month' }, key, 'year')).toBeNull();
    expect(planKeyForPrice(env, '')).toBeNull();
    expect(planKeyForPrice(env, null)).toBeNull();
  });

  it('税込の決定額を持ち、プロも申込みできる', () => {
    expect(BILLING_PLANS.map((p) => [p.fallbackMonthlyYen, p.fallbackYearlyYen, p.cta])).toEqual([
      [9800, 99000, 'checkout'], [29800, 303000, 'checkout'], [59800, 609000, 'checkout'],
    ]);
  });

  it('期限の表示は日本時間の月/日', () => {
    expect(formatJstMonthDay('2026-10-12T00:00:00.000')).toBe('10/12');
    expect(formatJstMonthDay('2026-10-11T23:30:00Z')).toBe('10/12');
    expect(formatJstMonthDay(null)).toBeNull();
  });
});
