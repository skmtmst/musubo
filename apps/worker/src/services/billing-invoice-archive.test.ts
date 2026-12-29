import { afterEach, beforeEach, expect, it } from 'vitest';
import { backfillBillingInvoiceArchives, expireBillingInvoiceArchives, prepareBillingInvoiceArchive } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { invoiceArchiveInput } from './billing-invoice-archive.js';

const now = '2026-12-26T00:00:00Z';
let s: ReturnType<typeof createTestD1>;
const base = {
  invoiceId:'invoice',tenantId:'tenant',invoicedAt:'2026-01-01',currency:'jpy',amountDue:100,amountPaid:100,
  companyName:'Company',contactName:'Contact',address:'Address',lineItemsJson:'[{"name":"Item"}]',
  formalInvoice:true,sourceEventCreated:100,now,
};
const read = () => s.raw.prepare('SELECT company_name,contact_name,address,line_items_json FROM billing_invoice_archives WHERE invoice_id=?').get('invoice');
const empty = {company_name:null,contact_name:null,address:null,line_items_json:null};
beforeEach(() => {
  s = createTestD1({foreignKeys:true});
  s.raw.exec("INSERT INTO tenants(id,name,contact_name,company_address) VALUES('tenant','Fallback company','Fallback contact','Fallback address')");
});
afterEach(() => s.raw.close());

it.each([null, '', '   ', '[]', '{}', '[  ]', '{  }'])('空の個人項目で控えを上書きしない: %j', async missing => {
  await prepareBillingInvoiceArchive(s.db,base).run();
  const before = read();
  await prepareBillingInvoiceArchive(s.db,{...base,sourceEventCreated:200,
    companyName:missing,contactName:missing,address:missing,lineItemsJson:missing}).run();
  expect(read()).toEqual(before);
});

it('空の住所・内訳の通知を変換しても保管済みの正式な項目を消さない', async () => {
  await prepareBillingInvoiceArchive(s.db,base).run();
  const before = read();
  for (const [index, value] of [null, '', [], {}].entries()) {
    const input = invoiceArchiveInput({id:'invoice',created:1767225600,status:'paid',amount_paid:100,
      customer_name:value,customer_address:value,lines:{data:value}},'tenant',200+index);
    await prepareBillingInvoiceArchive(s.db,{...input,now}).run();
    expect(read()).toEqual(before);
  }
});

it('消去済みの会社には既存の控えだけ残し、空欄や新規の控えに個人情報を補充しない', async () => {
  await prepareBillingInvoiceArchive(s.db,{...base,lineItemsJson:null}).run();
  const before = read();
  s.raw.exec("UPDATE tenants SET data_purged_at='2026-12-01' WHERE id='tenant'");
  for (const sourceEventCreated of [100,200]) {
    await prepareBillingInvoiceArchive(s.db,{...base,sourceEventCreated,companyName:'Forbidden new company'}).run();
    expect(read()).toEqual(before);
  }
  await prepareBillingInvoiceArchive(s.db,{...base,invoiceId:'new'}).run();
  expect(s.raw.prepare("SELECT company_name,contact_name,address,line_items_json FROM billing_invoice_archives WHERE invoice_id='new'").get()).toEqual(empty);
});

it('期限後に空にした控えは新しい請求日の通知が繰り返し届いても復元しない', async () => {
  await prepareBillingInvoiceArchive(s.db,{...base,invoicedAt:'2010-01-01',now:'2011-01-01'}).run();
  expect(await expireBillingInvoiceArchives(s.db,now)).toBe(1);
  for (const [index, invoicedAt] of ['2010-01-01', '2026-01-01', '2026-01-01', null].entries()) {
    await prepareBillingInvoiceArchive(s.db,{...base,invoicedAt,sourceEventCreated:200+index}).run();
    expect(read()).toEqual(empty);
  }
  expect(s.raw.prepare('SELECT amount_paid,invoiced_at FROM billing_invoice_archives').get()).toEqual({amount_paid:100,invoiced_at:'2010-01-01'});
});

it('同秒は空欄だけを補い、既存の正式値・金額・支払日を戻さない', async () => {
  s.raw.exec("UPDATE tenants SET company_address=NULL,contact_name=NULL WHERE id='tenant'");
  await prepareBillingInvoiceArchive(s.db,{...base,address:null,contactName:null,lineItemsJson:null,paidAt:'2026-01-02'}).run();
  await prepareBillingInvoiceArchive(s.db,{...base,companyName:'Different same second',amountPaid:50,paidAt:'2026-01-03'}).run();
  expect(read()).toEqual({company_name:'Company',contact_name:'Contact',address:'Address',line_items_json:'[{"name":"Item"}]'});
  expect(s.raw.prepare('SELECT amount_paid,paid_at FROM billing_invoice_archives').get()).toEqual({amount_paid:100,paid_at:'2026-01-02'});
});

it('取り込み直しは既存控えを変更せず、未作成分だけを補い、再処理と競合しても個人項目を消さない', async () => {
  await prepareBillingInvoiceArchive(s.db,base).run();
  const before = read();
  s.raw.exec("INSERT INTO billing_invoices(id,tenant_id,created_at,synced_at) VALUES('invoice','tenant','2026-01-01','2026-01-01'),('missing','tenant','2026-01-01','2026-01-01')");
  expect(await backfillBillingInvoiceArchives(s.db,'tenant',{sql:'1',values:[]},now)).toEqual({created:1,missingItems:1});
  expect(read()).toEqual(before);
  // 他の取り込みが先にINSERTしていた場合も、非正式な取り込みでは上書きしない。
  await prepareBillingInvoiceArchive(s.db,{...base,formalInvoice:false,sourceEventCreated:999,
    companyName:null,contactName:null,address:null,lineItemsJson:null}).run();
  expect(read()).toEqual(before);
  expect(await backfillBillingInvoiceArchives(s.db,'tenant',{sql:'1',values:[]},now)).toEqual({created:0,missingItems:0});
});
