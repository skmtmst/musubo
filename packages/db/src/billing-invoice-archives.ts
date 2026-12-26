import type { BillingWriteCondition } from './tenant-billing.js';

/** 運営会社の決算・申告猶予・保管年数はここだけで決める。 */
export const BILLING_INVOICE_RETENTION = { fiscalYearEndMonth: 6, filingAllowanceMonths: 6, retentionYears: 10 } as const;

export function billingInvoiceRetentionDeadline(invoicedAt: string, policy: {fiscalYearEndMonth:number;filingAllowanceMonths:number;retentionYears:number}=BILLING_INVOICE_RETENTION): string {
  // DBのオフセット無し日時は日本時間。日付だけの場合も日本の午前0時として扱う。
  const zoned=/[zZ]|[+-]\d{2}:?\d{2}$/.test(invoicedAt)?invoicedAt:invoicedAt+(invoicedAt.length===10?'T00:00:00+09:00':'+09:00');
  const date=new Date(zoned);
  if(!Number.isFinite(date.getTime()))throw new Error('invalid_invoice_date');
  const japan=new Date(date.getTime()+9*60*60*1000);
  const fiscalYear=japan.getUTCFullYear()+(japan.getUTCMonth()+1>policy.fiscalYearEndMonth?1:0);
  // 年度末の月末から猶予月の月末まで残し、その翌日の日本時間0時から年数を数える。
  return new Date(Date.UTC(fiscalYear+policy.retentionYears,policy.fiscalYearEndMonth+policy.filingAllowanceMonths,1)-9*60*60*1000).toISOString();
}

export interface BillingInvoiceArchiveInput {
  invoiceId: string;
  tenantId: string;
  companyName?: string | null;
  contactName?: string | null;
  address?: string | null;
  invoicedAt: string;
  paidAt?: string | null;
  currency: string;
  amountDue: number;
  amountPaid: number;
  amountRefunded?: number;
  lineItemsJson?: string | null;
  sourceEventCreated?: number;
  now?: string;
}

/** 宛名は最初の正式な控えから変えない。訂正版はStripeの新しい請求書IDで別の控えになる。 */
export function prepareBillingInvoiceArchive(db: D1Database, input: BillingInvoiceArchiveInput, condition?: BillingWriteCondition): D1PreparedStatement {
  const now = input.now ?? new Date().toISOString();
  const until = billingInvoiceRetentionDeadline(input.invoicedAt);
  return db.prepare(`INSERT INTO billing_invoice_archives (
    invoice_id,tenant_id,company_name,contact_name,address,invoiced_at,paid_at,currency,
    amount_due,amount_paid,amount_refunded,line_items_json,retain_until,source_event_created,created_at
  ) SELECT ?,t.id,
      CASE WHEN t.data_purged_at IS NULL AND julianday(?)>julianday(?) THEN COALESCE(?,t.legal_company_name,t.invoice_addressee,t.name) END,
      CASE WHEN t.data_purged_at IS NULL AND julianday(?)>julianday(?) THEN COALESCE(?,t.contact_name) END,
      CASE WHEN t.data_purged_at IS NULL AND julianday(?)>julianday(?) THEN COALESCE(?,NULLIF(trim(COALESCE(t.company_postal_code,'')||' '||COALESCE(t.company_address,'')||' '||COALESCE(t.company_building,'')) ,'')) END,
      ?,?,?, ?,?,?,CASE WHEN t.data_purged_at IS NULL AND julianday(?)>julianday(?) THEN ? END,?,?,?
    FROM tenants t WHERE t.id=? AND (${condition?.sql ?? '1'})
    ON CONFLICT(invoice_id) DO UPDATE SET
      paid_at=COALESCE(excluded.paid_at,billing_invoice_archives.paid_at),
      amount_due=excluded.amount_due, amount_paid=excluded.amount_paid,
      amount_refunded=MAX(billing_invoice_archives.amount_refunded,excluded.amount_refunded),
      retain_until=CASE WHEN julianday(excluded.retain_until)>julianday(billing_invoice_archives.retain_until) THEN excluded.retain_until ELSE billing_invoice_archives.retain_until END,
      source_event_created=excluded.source_event_created
    WHERE billing_invoice_archives.tenant_id=excluded.tenant_id
      AND excluded.source_event_created>billing_invoice_archives.source_event_created`)
    .bind(input.invoiceId, until,now,input.companyName??null, until,now,input.contactName??null,
      until,now,input.address??null, input.invoicedAt,input.paidAt??null,input.currency,
      input.amountDue,input.amountPaid,input.amountRefunded??0, until,now,input.lineItemsJson??null,
      until,input.sourceEventCreated??0,now,input.tenantId,...(condition?.values??[]));
}

/** 既存請求の控えを全件作ってから宛名を消す。内訳は元の表に無いので空のまま記録する。 */
export async function backfillBillingInvoiceArchives(db: D1Database, tenantId: string, condition: BillingWriteCondition, now: string): Promise<{ created: number; missingItems: number }> {
  const rows = await db.prepare(`SELECT id,created_at,paid_at,currency,amount_due,amount_paid,amount_refunded
    FROM billing_invoices WHERE tenant_id=? AND NOT EXISTS (
      SELECT 1 FROM billing_invoice_archives a WHERE a.invoice_id=billing_invoices.id AND a.tenant_id=billing_invoices.tenant_id
    ) ORDER BY id LIMIT 200`).bind(tenantId).all<{
      id:string;created_at:string;paid_at:string|null;currency:string;amount_due:number;amount_paid:number;amount_refunded:number;
    }>();
  if (!rows.results.length) return {created:0,missingItems:0};
  const result = await db.batch(rows.results.map(row=>prepareBillingInvoiceArchive(db,{
    invoiceId:row.id,tenantId,invoicedAt:row.created_at,paidAt:row.paid_at,
    currency:row.currency,amountDue:row.amount_due,amountPaid:row.amount_paid,amountRefunded:row.amount_refunded,now,
  },condition)));
  const created=result.reduce((sum,r)=>sum+(r.meta.changes??0),0);
  return {created,missingItems:created};
}

export async function expireBillingInvoiceArchives(db: D1Database, now = new Date().toISOString()): Promise<number> {
  const rows=await db.prepare(`SELECT invoice_id,invoiced_at,retain_until FROM billing_invoice_archives
    WHERE julianday(retain_until)<=julianday(?)
      AND (company_name IS NOT NULL OR contact_name IS NOT NULL OR address IS NOT NULL OR line_items_json IS NOT NULL)
    ORDER BY retain_until,invoice_id LIMIT 200`).bind(now).all<{invoice_id:string;invoiced_at:string;retain_until:string}>();
  let expired=0;
  for(const row of rows.results){
    const computed=billingInvoiceRetentionDeadline(row.invoiced_at);
    const until=new Date(computed)>new Date(row.retain_until)?computed:row.retain_until;
    // 設定が延びていたら先に延ばす。既存期限を短くする更新はしない。
    const result=await db.prepare(`UPDATE billing_invoice_archives SET retain_until=?,
      company_name=CASE WHEN julianday(?)<=julianday(?) THEN NULL ELSE company_name END,
      contact_name=CASE WHEN julianday(?)<=julianday(?) THEN NULL ELSE contact_name END,
      address=CASE WHEN julianday(?)<=julianday(?) THEN NULL ELSE address END,
      line_items_json=CASE WHEN julianday(?)<=julianday(?) THEN NULL ELSE line_items_json END
      WHERE invoice_id=? AND retain_until=?`).bind(until,until,now,until,now,until,now,until,now,row.invoice_id,row.retain_until).run();
    if(new Date(until)<=new Date(now))expired+=result.meta.changes??0;
  }
  return expired;
}
