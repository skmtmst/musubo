import PostalMime from 'postal-mime';
import { emailBodyText } from './email-body.js';
import type { Env } from '../../worker-env.js';

const unknown = `e.store_id IS NULL AND e.status IN ('quarantined','raw_deleted')`;
const reasons: Record<string,string> = {
  domain_not_configured: '受け取り先の設定がありません', domain_mismatch: '受け取り先の設定が一致しません',
  address_unknown: '受け取り先のお店が見つかりません', store_inactive: 'お店の受け取りが停止しています',
  media_unknown: '予約サイトを確かめられません', media_signature_failed: '送り元を確かめられません',
};
const reviewJoins = `LEFT JOIN rt_unattributed_email_reviews r ON r.inbound_email_id=e.id
  LEFT JOIN staff_members sm ON sm.id=r.reviewed_by_staff_id AND sm.is_active=1
    AND (sm.tenant_id IS NULL OR EXISTS(SELECT 1 FROM tenants t WHERE t.id=sm.tenant_id AND t.status='active'))`;
const unreviewed = `r.inbound_email_id IS NULL AND e.r2_key<>''`;
const expiring = `${unreviewed} AND julianday(e.received_at)+90 <= julianday(?)+14`;
export type UnattributedFilter = 'all'|'unreviewed'|'expiring'|'reviewed';
export type UnattributedSort = 'expiring'|'newest';
type ReviewRow = {r2_key:string;reviewed_at:string|null;reviewed_by_name:string|null};
const reviewData = (row:ReviewRow) => ({reviewedAt:row.reviewed_at,reviewedByName:row.reviewed_by_name});

export async function unattributedEmailSummary(db: D1Database, now = new Date()) {
  return db.prepare(`SELECT COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN ${unreviewed} THEN 1 ELSE 0 END),0) AS unreviewed,
    COALESCE(SUM(CASE WHEN ${expiring} THEN 1 ELSE 0 END),0) AS expiringSoon,
    COALESCE(SUM(CASE WHEN r.inbound_email_id IS NOT NULL THEN 1 ELSE 0 END),0) AS reviewed
    FROM rt_inbound_emails e ${reviewJoins} WHERE ${unknown}`).bind(now.toISOString()).first();
}
export async function listUnattributedEmails(db: D1Database, limit: number, offset: number, now = new Date(),
  options:{filter?:UnattributedFilter;sort?:UnattributedSort}={}) {
  const filter=options.filter??'all';
  const condition={all:'1=1',unreviewed,expiring,reviewed:'r.inbound_email_id IS NOT NULL'}[filter];
  const bindings=filter==='expiring'?[now.toISOString()]:[];
  const order=options.sort==='newest'?'julianday(e.received_at) DESC,e.id ASC'
    :"CASE WHEN e.r2_key<>'' THEN 0 ELSE 1 END ASC,julianday(e.received_at) ASC,e.id ASC";
  // 原文の残る行を先にし、同じ時刻はIDで一意に並べてからページを切る。
  const [rows,total]=await db.batch([
    db.prepare(`SELECT e.id,e.received_at,e.quarantine_reason,e.r2_key,r.reviewed_at,sm.name AS reviewed_by_name
      FROM rt_inbound_emails e ${reviewJoins} WHERE ${unknown} AND (${condition})
      ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...bindings,limit,offset),
    db.prepare(`SELECT COUNT(*) AS count FROM rt_inbound_emails e ${reviewJoins}
      WHERE ${unknown} AND (${condition})`).bind(...bindings),
  ]);
  return {items:(rows.results as (ReviewRow & {id:string;received_at:string;quarantine_reason:string|null})[]).map(row=>({
    id:row.id,subject:'●●',sender:'●●',receivedAt:row.received_at,
    reason:(row.quarantine_reason ? reasons[row.quarantine_reason] : null) ?? 'お店を確かめられません',
    remainingDays:Math.max(0,Math.ceil((Date.parse(row.received_at.replace(' ','T') + (/(?:Z|[+-]\d{2}:\d{2})$/.test(row.received_at)?'':'Z'))+90*86_400_000-now.getTime())/86_400_000)),
    rawAvailable:Boolean(row.r2_key),...reviewData(row),
  })),total:(total.results[0] as {count:number}).count};
}
export async function reviewUnattributedEmail(db:D1Database,id:string,staffId:string|null) {
  const mutation=staffId===null
    ? db.prepare(`DELETE FROM rt_unattributed_email_reviews WHERE inbound_email_id=?
        AND EXISTS(SELECT 1 FROM rt_inbound_emails e WHERE e.id=? AND ${unknown} AND e.r2_key<>'')`).bind(id,id)
    : db.prepare(`INSERT INTO rt_unattributed_email_reviews(inbound_email_id,reviewed_at,reviewed_by_staff_id)
        SELECT e.id,?,? FROM rt_inbound_emails e WHERE e.id=? AND ${unknown} AND e.r2_key<>''
        ON CONFLICT(inbound_email_id) DO NOTHING`).bind(new Date().toISOString(),staffId,id);
  // 更新と読戻しを同じトランザクションに置き、並行した確認/取り消しの途中状態を返さない。
  const [,result]=await db.batch([mutation,db.prepare(`SELECT e.r2_key,r.reviewed_at,sm.name AS reviewed_by_name
    FROM rt_inbound_emails e ${reviewJoins} WHERE e.id=? AND ${unknown}`).bind(id)]);
  const row=result.results[0] as ReviewRow|undefined;
  if(!row)return {kind:'missing'} as const;
  if(!row.r2_key)return {kind:'gone'} as const;
  return {kind:'available',...reviewData(row)} as const;
}
export async function unattributedEmail(db:D1Database,id:string) {
  return db.prepare(`SELECT e.r2_key FROM rt_inbound_emails e WHERE e.id=? AND ${unknown}`).bind(id).first<{r2_key:string}>();
}
export type UnattributedEmailContent =
  | {kind:'available';subject:string;sender:string;recipient:string|null;bodyText:string|null;bodyTruncated:boolean;bodyUnavailableReason:'unreadable'|null}
  | {kind:'gone'}
  | {kind:'unreadable'};

/** 例外の本文には原文が入り得るため、応答にもログにも複写しない。 */
export async function unattributedEmailContent(env:Env['Bindings'],key:string):Promise<UnattributedEmailContent> {
  if(!env.RAW_MAIL)return {kind:'unreadable'};
  try {
    const object=await env.RAW_MAIL.get(key);
    if(!object)return {kind:'gone'};
    if(object.size>1024*1024) {
      await object.body.cancel();
      return {kind:'unreadable'};
    }
    const mail=await PostalMime.parse(await object.arrayBuffer());
    const body=(mail.html?emailBodyText(mail.html,true):null)??(mail.text?emailBodyText(mail.text,false):null);
    const subject=(mail.subject??'').slice(0,500),sender=(mail.from?.address??'').slice(0,320);
    if(!body&&!subject&&!sender)return {kind:'unreadable'};
    return {kind:'available',subject,sender,recipient:abbreviateRecipient(object.customMetadata),bodyText:body?.text??null,bodyTruncated:body?.truncated??false,
      bodyUnavailableReason:body?null:'unreadable'};
  }catch {
    return {kind:'unreadable'};
  }
}

/** 実際の配送先は受信時のメタデータから読む。偽装できるToヘッダで補わない。 */
function abbreviateRecipient(metadata:Record<string,string>|undefined):string|null {
  const local=metadata?.localPart,domain=metadata?.domain;
  if(!local||!domain||local.length>64||domain.length>253||!/^r-[a-z0-9._+-]+$/i.test(local)||
    !/^[a-z0-9]+(?:[.-][a-z0-9]+)*\.[a-z]{2,63}$/i.test(domain))return null;
  return (local.length>14?local.slice(0,6)+'...'+local.slice(-4):local)+'@'+domain;
}
