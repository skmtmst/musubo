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
  invoicedAt: string | null;
  paidAt?: string | null;
  currency: string;
  amountDue: number;
  amountPaid: number;
  amountRefunded?: number;
  lineItemsJson?: string | null;
  sourceEventCreated?: number;
  formalInvoice?: boolean;
  now?: string;
}

function archivePersonalValue(value: string | null | undefined): string | null {
  if (!value?.trim() || /^(?:\[\s*\]|\{\s*\})$/.test(value.trim())) return null;
  return value;
}

function personalArchiveUpdate(column: 'company_name' | 'contact_name' | 'address' | 'line_items_json'): string {
  const current = `billing_invoice_archives.${column}`;
  // 欠けた通知を会社情報の代用値で上書きしない。同秒は空欄だけ補う。
  // 消去済みの会社ではSELECT側がexcludedをNULLにするため、既存値だけが残る。
  return `CASE WHEN ? AND (billing_invoice_archives.retain_until IS NULL
      OR julianday(billing_invoice_archives.retain_until)>julianday(?)) AND ? THEN
    CASE WHEN excluded.source_event_created>billing_invoice_archives.source_event_created THEN COALESCE(excluded.${column},${current})
      WHEN excluded.source_event_created=billing_invoice_archives.source_event_created THEN COALESCE(${current},excluded.${column})
      ELSE ${current} END
    ELSE ${current} END`;
}

/** 宛名と内訳の訂正は新しい正式な通知だけ。同秒は補完だけ。金額は通知順で減らさない。 */
export function prepareBillingInvoiceArchive(db: D1Database, input: BillingInvoiceArchiveInput, condition?: BillingWriteCondition): D1PreparedStatement {
  const now = input.now ?? new Date().toISOString();
  let invoicedAt = input.invoicedAt;
  let until: string | null = null;
  try { if(invoicedAt) until = billingInvoiceRetentionDeadline(invoicedAt); }
  catch { invoicedAt = null; }
  const personal = [input.companyName,input.contactName,input.address,input.lineItemsJson].map(archivePersonalValue);
  return db.prepare(`INSERT INTO billing_invoice_archives (
    invoice_id,tenant_id,company_name,contact_name,address,invoiced_at,paid_at,currency,
    amount_due,amount_paid,amount_refunded,line_items_json,retain_until,source_event_created,created_at
  ) SELECT ?,t.id,
      CASE WHEN t.data_purged_at IS NULL AND COALESCE(julianday(?)>julianday(?),1) THEN COALESCE(?,t.legal_company_name,t.invoice_addressee,t.name) END,
      CASE WHEN t.data_purged_at IS NULL AND COALESCE(julianday(?)>julianday(?),1) THEN COALESCE(?,t.contact_name) END,
      CASE WHEN t.data_purged_at IS NULL AND COALESCE(julianday(?)>julianday(?),1) THEN COALESCE(?,NULLIF(trim(COALESCE(t.company_postal_code,'')||' '||COALESCE(t.company_address,'')||' '||COALESCE(t.company_building,'')) ,'')) END,
      ?,?,?, ?,?,MAX(?,COALESCE((SELECT amount_refunded FROM billing_invoices bi WHERE bi.id=? AND bi.tenant_id=t.id),0)),CASE WHEN t.data_purged_at IS NULL AND COALESCE(julianday(?)>julianday(?),1) THEN ? END,?,?,?
    FROM tenants t WHERE t.id=? AND (${condition?.sql ?? '1'})
    ON CONFLICT(invoice_id) DO UPDATE SET
      company_name=${personalArchiveUpdate('company_name')},
      contact_name=${personalArchiveUpdate('contact_name')},
      address=${personalArchiveUpdate('address')},
      line_items_json=${personalArchiveUpdate('line_items_json')},
      invoiced_at=COALESCE(billing_invoice_archives.invoiced_at,excluded.invoiced_at),
      paid_at=COALESCE(billing_invoice_archives.paid_at,excluded.paid_at),
      amount_due=CASE WHEN excluded.source_event_created>billing_invoice_archives.source_event_created THEN excluded.amount_due ELSE billing_invoice_archives.amount_due END,
      amount_paid=MAX(billing_invoice_archives.amount_paid,excluded.amount_paid),
      amount_refunded=MAX(billing_invoice_archives.amount_refunded,excluded.amount_refunded),
      retain_until=CASE
        -- 期限後に空にした控えを、訂正日付による期限延長と次の通知で復元しない。
        WHEN julianday(billing_invoice_archives.retain_until)<=julianday(?)
          AND billing_invoice_archives.company_name IS NULL AND billing_invoice_archives.contact_name IS NULL
          AND billing_invoice_archives.address IS NULL AND billing_invoice_archives.line_items_json IS NULL
          THEN billing_invoice_archives.retain_until
        WHEN billing_invoice_archives.retain_until IS NULL OR julianday(excluded.retain_until)>julianday(billing_invoice_archives.retain_until)
          THEN excluded.retain_until ELSE billing_invoice_archives.retain_until END,
      source_event_created=MAX(excluded.source_event_created,billing_invoice_archives.source_event_created)
    WHERE billing_invoice_archives.tenant_id=excluded.tenant_id`)
    .bind(input.invoiceId, until,now,personal[0], until,now,personal[1],
      until,now,personal[2], invoicedAt,input.paidAt??null,input.currency,
      input.amountDue,input.amountPaid,input.amountRefunded??0,input.invoiceId, until,now,personal[3],
      until,input.sourceEventCreated??0,now,input.tenantId,...(condition?.values??[]),
      ...personal.flatMap(value=>[input.formalInvoice?1:0,now,value===null?0:1]),now);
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
