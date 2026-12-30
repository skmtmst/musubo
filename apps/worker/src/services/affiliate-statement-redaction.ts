import { payoutPossiblyReceivedSql } from '@line-crm/db';
import {simplePdf} from './affiliate-statement-pdf.js';
/** 支払済みの明細だけ、安全な項目からPDFを再作成する。 */
export async function prepareRedactedStatements(db:D1Database,friendId:string){
 return (await db.prepare(`SELECT st.id,st.settlement_id,st.total_amount_minor,st.created_at,
   s.period_from,s.period_to,a.id AS affiliate_id,a.name
   FROM affiliate_statements st JOIN affiliates a ON a.id=st.affiliate_id
   JOIN affiliate_settlements s ON s.id=st.settlement_id AND s.organization_id=st.organization_id AND s.line_account_id=st.line_account_id
   WHERE a.friend_id=? AND a.tenant_id=st.organization_id AND a.line_account_id=st.line_account_id
   AND st.total_amount_minor>0 AND st.pdf_object_key<>''
   AND ((SELECT COALESCE(SUM(r.paid_amount_minor),0) FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id
     WHERE r.affiliate_id=a.id AND r.result='paid' AND b.settlement_id=st.settlement_id)>=st.total_amount_minor OR EXISTS(SELECT 1 FROM affiliate_payout_batches b WHERE b.settlement_id=st.settlement_id AND ${payoutPossiblyReceivedSql('b')}))`)
 .bind(friendId).all<{id:string;settlement_id:string;total_amount_minor:number;created_at:string;period_from:string;period_to:string;affiliate_id:string;name:string}>()).results;
}
export async function writeRedactedStatements(db:D1Database,put:NonNullable<Partial<Pick<R2Bucket,'put'>>['put']>,rows:Awaited<ReturnType<typeof prepareRedactedStatements>>){
 const statements:D1PreparedStatement[]=[];
 for(const row of rows){
  const bytes=simplePdf({affiliateCode:row.affiliate_id,affiliateName:row.name,statementId:row.id,issuedAt:row.created_at,periodFrom:row.period_from,periodTo:row.period_to,totalAmount:row.total_amount_minor,currency:'JPY'});
  const key=`affiliate-statements/redacted/${row.id}.pdf`;
  await put(key,bytes,{httpMetadata:{contentType:'application/pdf'}});
  const checksum=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  statements.push(db.prepare('UPDATE affiliate_statements SET pdf_object_key=?,file_checksum=? WHERE id=?').bind(key,checksum,row.id));
 }
 return statements;
}
