import { requireMusuboServicePeriod } from './musubo-invoice-period.js';
import type { MusuboTenantBillingRecord } from '@line-crm/db';

export type MusuboContractPurpose = 'core' | 'options';

/**
 * 止まっている間に請求日が過ぎた契約。支払って戻った日から、新しい期間の分を請求する。
 * 請求した期間の終わりで見る。停止中に無効になった請求は数えない。運営が無効にした未払いは、その期間を請求済みとして数える。
 */
export async function missedMusuboContracts(db: D1Database, billing: MusuboTenantBillingRecord, now: Date): Promise<MusuboContractPurpose[]> {
  const missed: MusuboContractPurpose[] = [];
  for (const [purpose, id] of [['core', billing.core_subscription_id], ['options', billing.options_subscription_id]] as const) {
    if (!id) continue;
    const last = await db.prepare(`SELECT created_at,period_start,period_end FROM billing_invoices i WHERE tenant_id=? AND subscription_id=? AND period_end IS NOT NULL
      AND (status IN ('paid','open','uncollectible') OR EXISTS (SELECT 1 FROM billing_events e
        WHERE e.tenant_id=i.tenant_id AND e.type='invoice.payment_failed'
          AND CASE WHEN json_valid(e.summary) THEN json_extract(e.summary,'$.subjectId') END=i.id))
      ORDER BY julianday(period_end) DESC LIMIT 1`).bind(billing.tenant_id, id).first<{ created_at: string; period_start: string | null; period_end: string }>();
    if (last) requireMusuboServicePeriod(last);
    if (last && Date.parse(last.period_end) <= now.getTime()) missed.push(purpose);
  }
  return missed;
}

/** 止めている印が残っている間。支払いの直後は、まだ始め直していない。 */
export async function isMusuboHeld(db: D1Database, tenantId: string): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 AS found FROM billing_events WHERE id=? AND summary IN ('holding','held','releasing')")
    .bind(`musubo-hold:${tenantId}`).first());
}
