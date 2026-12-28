import { prepareBillingInvoiceArchive, type BillingInvoiceArchiveInput, type BillingWriteCondition } from '@line-crm/db';

function text(value: unknown): string | null { return typeof value === 'string' && value.trim() ? value : null; }
function record(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function timestamp(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function amount(value: unknown): number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0; }

/** 請求の控えへ渡すのは、宛名と明示した内訳だけ。連絡先やmetadataは保存しない。 */
export function invoiceArchiveInput(invoice: object, tenantId: string, eventCreated = 0): BillingInvoiceArchiveInput {
  const row=record(invoice);
  const transitions=record(row.status_transitions);
  // 通知受信日時を請求日に代用しない。正式な日付が無い控えは期限未確定のまま残す。
  const invoicedAt=[row.created,row.effective_at,transitions.finalized_at,row.period_end,transitions.paid_at]
    .map(timestamp).find(value=>value!==null) ?? null;
  if (!text(row.id)) throw new Error('invalid_invoice_archive');
  const address=record(row.customer_address);
  const addressText=['postal_code','country','state','city','line1','line2'].map(key=>text(address[key])).filter(Boolean).join(' ');
  const lines=record(row.lines).data;
  const items=Array.isArray(lines) ? lines.map(raw=>{
    const line=record(raw); const price=record(line.price); const period=record(line.period);
    return {
      name:text(record(price.product).name) ?? text(line.description),
      quantity:typeof line.quantity==='number' && Number.isFinite(line.quantity) ? line.quantity : null,
      unitAmount:typeof price.unit_amount==='number' && Number.isFinite(price.unit_amount) ? price.unit_amount : null,
      amount:typeof line.amount==='number' && Number.isFinite(line.amount) ? line.amount : null,
      periodStart:timestamp(period.start),periodEnd:timestamp(period.end),
    };
  }) : null;
  return {
    invoiceId:String(row.id),tenantId,companyName:text(row.customer_name),address:addressText||null,
    invoicedAt,paidAt:timestamp(record(row.status_transitions).paid_at),currency:text(row.currency)??'jpy',
    amountDue:amount(row.amount_due),amountPaid:amount(row.amount_paid),amountRefunded:amount(record(row.charge).amount_refunded),
    formalInvoice:['open','paid','void','uncollectible'].includes(String(row.status)) || timestamp(transitions.finalized_at)!==null,
    lineItemsJson:items?.length?JSON.stringify(items):null,sourceEventCreated:eventCreated,
  };
}

export function prepareInvoiceArchiveForEvent(db:D1Database, invoice:object, tenantId:string, eventCreated:number|undefined, condition:BillingWriteCondition):D1PreparedStatement {
  return prepareBillingInvoiceArchive(db,invoiceArchiveInput(invoice,tenantId,eventCreated??0),condition);
}
