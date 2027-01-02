import { jstDate, jstDateOffset, musuboIndividualQuotePrice, musuboPrice,
  type AppliedMusuboCondition, type MusuboPriceBreakdown } from '@line-crm/shared';
import { getMusuboIndividualQuote, musuboQuoteFromRecord,
  type MusuboTenantBillingRecord } from '@line-crm/db';
import { isMusuboHeld, missedMusuboContracts, type MusuboContractPurpose } from './musubo-restart-charge.js';
import { musuboChargeLines, musuboCoreCharge, musuboOptionsCharge, upcomingChargeDate,
  type MusuboChargeLine, type MusuboChargeTerms } from './musubo-charge-breakdown.js';

interface ActiveLineRow {
  id: string;
  name: string;
  google_business_count: number;
  instagram_count: number;
  friend_count_excluding_blocked: number | null;
}

export interface MusuboNextCharge { date: string; amountYen: number; lines: MusuboChargeLine[] }

/** 次に請求する日・合計・内訳。友だちの数が取れていない時は、最後に取れた数（無ければ申込の数）で計算する。 */
function upcomingCharges(billing: MusuboTenantBillingRecord, terms: MusuboChargeTerms, active: ActiveLineRow[],
  removal: { line_account_id: string; effective_at: string } | null, today: string, missed: readonly MusuboContractPurpose[],
  paidUntil: { core: string | null; options: string | null }): {
    nextCharge: MusuboNextCharge; annualRenewal: MusuboNextCharge | null; restartCharge: MusuboNextCharge | null } | null {
  const yearly = billing.billing_interval === 'year';
  const first = billing.first_charge_date;
  // 請求日を過ぎてもカードの登録が無い会社は、登録した次の日が最初の請求日になる。
  const late = billing.status === 'trialing' && !billing.core_subscription_id && first !== null && first <= jstDate();
  const dateOf = (saved: string | null, interval: 'month' | 'year') => late ? jstDateOffset(1)
    : billing.status === 'trialing' ? first && upcomingChargeDate(first, first, interval, today)
    : saved ? upcomingChargeDate(saved, first, interval, today) : null;
  // 支払い済みの期間の終わりが保存した日より先なら、そちらが次の請求日。新しい期間が始まってすぐは、保存が少し遅れる。
  const later = (saved: string | null, paid: string | null) => {
    const day = saved?.includes('T') ? jstDate(new Date(saved)) : saved;
    return paid && (!day || paid > day) ? paid : day;
  };
  const coreDate = dateOf(later(yearly ? billing.next_annual_renewal_at : billing.next_monthly_charge_at, paidUntil.core), billing.billing_interval);
  const optionsDate = yearly ? dateOf(later(billing.next_monthly_charge_at, paidUntil.options), 'month') : coreDate;
  if (!coreDate || !optionsDate || !active.length) return null;
  const planned = billing.pricing_selection_json
    ? (JSON.parse(billing.pricing_selection_json) as { selection?: { friendCountExcludingBlocked?: number } }).selection?.friendCountExcludingBlocked ?? 0 : 0;
  const measured = active.some((row) => row.friend_count_excluding_blocked !== null);
  const usageAt = (date: string) => {
    const rows = removal && Date.parse(removal.effective_at) <= Date.parse(`${date}T00:00:00+09:00`)
      ? active.filter((row) => row.id !== removal.line_account_id) : active;
    return (rows.length ? rows : active).map((row, index) => ({
      friends: row.friend_count_excluding_blocked ?? (!measured && index === 0 ? planned : 0),
      googleBusiness: row.google_business_count, instagram: row.instagram_count }));
  };
  const charge = (date: string, withCore: boolean, withOptions: boolean): MusuboNextCharge => {
    const lines = musuboChargeLines({ terms,
      ...(withCore ? { core: musuboCoreCharge(terms, usageAt(date), date) } : {}),
      ...(withOptions ? { options: musuboOptionsCharge(terms, usageAt(date)) } : {}) });
    return { date, lines, amountYen: lines.reduce((sum, line) => sum + line.amountYen, 0) };
  };
  const restart = missed.length ? charge(jstDate(), missed.includes('core'), missed.includes('options')) : null;
  const restartCharge = restart && restart.amountYen > 0 ? restart : null;
  // 支払いが済み、始め直しを待っている数分の間は、今日の分を次の請求として出す。
  if (restartCharge && billing.status === 'active') return { nextCharge: restartCharge, annualRenewal: null, restartCharge };
  if (!yearly || coreDate <= optionsDate) return { nextCharge: charge(coreDate, true, optionsDate === coreDate), annualRenewal: null, restartCharge };
  const renewal = charge(coreDate, true, false);
  const monthly = charge(optionsDate, false, true);
  // 追加の料金が無い年払いは、次の請求が年の更新になる。
  return monthly.amountYen > 0 ? { nextCharge: monthly, annualRenewal: renewal, restartCharge } : { nextCharge: renewal, annualRenewal: null, restartCharge };
}

export interface MusuboBillingOverview {
  status: MusuboTenantBillingRecord['status'];
  billingInterval: MusuboTenantBillingRecord['billing_interval'];
  activeLines: Array<{ id: string; name: string }>;
  trialLastFreeDate: string | null;
  firstChargeDate: string | null;
  /** The saved signup friend count is only an estimate until LINE insight is ready. */
  estimatedPrice: MusuboPriceBreakdown | null;
  contractedCore: { lineCapacity: number; amountYen: number; interval: 'month' | 'year' } | null;
  quoteId: string | null;
  terminationPhase: 'none' | 'scheduled' | 'ending' | 'ended';
  terminationEffectiveAt: string | null;
  nextCharge: MusuboNextCharge | null;
  annualRenewal: MusuboNextCharge | null;
  /** 支払って戻る日に、未払いとは別に請求する分。止まっている間に請求日が過ぎた時だけ。 */
  restartCharge: MusuboNextCharge | null;
  /** 確定していて、まだ支払われていない額。LINEを足す時の支払い待ちは含めない。 */
  unpaidYen: number;
  unpaidCount: number;
  lineRemoval: { lineAccountId: string; phase: 'requested' | 'scheduled' | 'cancelling'; effectiveAt: string } | null;
}

/** Read-only view. No saved signup number becomes a final Stripe charge here. */
export async function musuboBillingOverview(
  db: D1Database,
  tenantId: string,
  billing: MusuboTenantBillingRecord,
  /** 「次の請求」を、この日より前には出さない。 */
  chargesFrom = jstDate(),
): Promise<MusuboBillingOverview> {
  const response = await db.prepare(`SELECT a.id,a.name,u.google_business_count,u.instagram_count,
      u.friend_count_excluding_blocked
    FROM musubo_line_usage u JOIN line_accounts a ON a.id=u.line_account_id
    WHERE u.tenant_id=? AND u.status IN ('active','ending')
    ORDER BY u.activated_at,a.id`).bind(tenantId).all<ActiveLineRow>();
  const active = response.results ?? [];
  const removal = await db.prepare(`SELECT line_account_id,status,effective_at FROM musubo_line_removals
    WHERE tenant_id=? AND status IN ('requested','scheduled','cancelling') LIMIT 1`)
    .bind(tenantId).first<{ line_account_id: string; status: 'requested' | 'scheduled' | 'cancelling';
      effective_at: string }>();
  const now = new Date().toISOString();
  const terminationPhase = billing.status === 'ended' ? 'ended'
    : !billing.termination_requested_at ? 'none'
      : billing.termination_effective_at && billing.termination_effective_at > now
        && billing.termination_synced_at ? 'scheduled' : 'ending';
  let estimatedPrice: MusuboPriceBreakdown | null = null;
  let contractedCore: MusuboBillingOverview['contractedCore'] = null;
  let quoteTerms: MusuboChargeTerms['quote'] = null;
  if (billing.quote_id) {
    const row = await getMusuboIndividualQuote(db, billing.quote_id);
    if (!row || row.tenant_id !== tenantId || row.status !== 'accepted') {
      throw new Error('Accepted individual quote is unavailable');
    }
    const quote = musuboQuoteFromRecord(row);
    quoteTerms = quote;
    if (quote.plannedLineCount > 10) {
      const amount = musuboIndividualQuotePrice(quote);
      contractedCore = {
        lineCapacity: quote.plannedLineCount,
        amountYen: quote.interval === 'year' ? amount.finalAnnualLineChargeYen! : amount.finalLineBasicMonthlyYen,
        interval: quote.interval,
      };
    }
  }
  if (!billing.quote_id && billing.pricing_selection_json && active.length > 0) {
    const condition = JSON.parse(billing.pricing_snapshot_json) as AppliedMusuboCondition;
    const planned = JSON.parse(billing.pricing_selection_json) as {
      selection?: { lineCount: number; friendCountExcludingBlocked: number };
    };
    if (planned.selection?.lineCount === active.length) estimatedPrice = musuboPrice({
      lineCount: active.length,
      friendCountExcludingBlocked: planned.selection.friendCountExcludingBlocked,
      linkedAccountsByLine: active.map((row) => ({
        googleBusiness: row.google_business_count,
        instagram: row.instagram_count,
      })),
      interval: billing.billing_interval,
      lineBasicDiscountPercent: condition.lineBasicDiscountPercent,
      schedule: condition.schedule,
    });
  }
  // 止まっている間に請求日が過ぎていたら、支払って戻った日から新しい期間を始める。
  const missed = billing.status === 'past_due' || await isMusuboHeld(db, tenantId) ? await missedMusuboContracts(db, billing, new Date()) : [];
  const paidUntil = async (id: string | null) => {
    const row = id ? await db.prepare(`SELECT period_end FROM billing_invoices WHERE tenant_id=? AND subscription_id=? AND status='paid'
      AND period_end IS NOT NULL ORDER BY julianday(period_end) DESC LIMIT 1`).bind(tenantId, id).first<{ period_end: string }>() : null;
    return row ? jstDate(new Date(row.period_end)) : null;
  };
  const condition = JSON.parse(billing.pricing_snapshot_json) as Partial<AppliedMusuboCondition>;
  // 料金の控えが空の会社は、額を決める元が無いので次の請求を出さない。
  const priced = Boolean(quoteTerms?.finalSchedule ?? condition.schedule);
  const upcoming = !priced || billing.status === 'awaiting_first_line' || billing.status === 'ended' || terminationPhase !== 'none' ? null
    : upcomingCharges(billing, { condition: condition as AppliedMusuboCondition,
      quote: quoteTerms, interval: billing.billing_interval }, active, removal && removal.status !== 'cancelling' ? removal : null, chargesFrom, missed,
      { core: await paidUntil(billing.core_subscription_id), options: await paidUntil(billing.options_subscription_id) });
  const unpaid = await db.prepare(`SELECT COALESCE(SUM(amount_due-amount_paid),0) AS yen,COUNT(*) AS n
    FROM billing_invoices WHERE tenant_id=? AND subscription_id IN (?,?)
      AND status IN ('open','uncollectible') AND amount_due>amount_paid`)
    .bind(tenantId, billing.core_subscription_id, billing.options_subscription_id).first<{ yen: number; n: number }>();
  return {
    status: billing.status,
    billingInterval: billing.billing_interval,
    activeLines: terminationPhase === 'ending' && billing.termination_effective_at
      && billing.termination_effective_at <= now ? []
      : active.map(({ id, name }) => ({ id, name })),
    trialLastFreeDate: billing.trial_last_free_date,
    firstChargeDate: billing.first_charge_date,
    estimatedPrice,
    contractedCore,
    quoteId: billing.quote_id,
    terminationPhase,
    terminationEffectiveAt: billing.termination_effective_at,
    nextCharge: upcoming?.nextCharge ?? null,
    annualRenewal: upcoming?.annualRenewal ?? null,
    restartCharge: upcoming?.restartCharge ?? null,
    unpaidYen: unpaid?.yen ?? 0,
    unpaidCount: unpaid?.n ?? 0,
    lineRemoval: removal ? { lineAccountId: removal.line_account_id,
      phase: removal.status, effectiveAt: removal.effective_at } : null,
  };
}
