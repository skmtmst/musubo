import PostalMime from 'postal-mime';
import { emailBodyText } from './email-body.js';
import type { Env } from '../../worker-env.js';

const unknown = `e.store_id IS NULL AND e.status IN ('quarantined','raw_deleted')`;
const reasons: Record<string,string> = {
  domain_not_configured: '受け取り先の設定がありません', domain_mismatch: '受け取り先の設定が一致しません',
  address_unknown: '受け取り先のお店が見つかりません', store_inactive: 'お店の受け取りが停止しています',
  media_unknown: '予約サイトを確かめられません', media_signature_failed: '送り元を確かめられません',
};
export async function unattributedEmailSummary(db: D1Database, now = new Date()) {
  const row = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN r.inbound_email_id IS NULL THEN 1 ELSE 0 END),0) AS unreviewed,
    COALESCE(SUM(CASE WHEN julianday(e.received_at)+90 <= julianday(?)+14 THEN 1 ELSE 0 END),0) AS expiringSoon
    FROM rt_inbound_emails e LEFT JOIN rt_unattributed_email_reviews r ON r.inbound_email_id=e.id
    WHERE ${unknown} AND e.r2_key<>''`).bind(now.toISOString()).first();
  return row;
}
export async function listUnattributedEmails(db: D1Database, limit: number, offset: number, now = new Date()) {
  const rows = await db.prepare(`SELECT e.id,e.received_at,e.quarantine_reason,e.r2_key,r.reviewed_at
    FROM rt_inbound_emails e LEFT JOIN rt_unattributed_email_reviews r ON r.inbound_email_id=e.id
    WHERE ${unknown} ORDER BY julianday(e.received_at) DESC,e.id LIMIT ? OFFSET ?`).bind(limit,offset)
    .all<{id:string;received_at:string;quarantine_reason:string|null;r2_key:string;reviewed_at:string|null}>();
  const total = await db.prepare(`SELECT COUNT(*) AS count FROM rt_inbound_emails e WHERE ${unknown}`).first<{count:number}>();
  return { items: rows.results.map(row => ({ id:row.id,subject:'●●',receivedAt:row.received_at,
    reason:(row.quarantine_reason ? reasons[row.quarantine_reason] : null) ?? 'お店を確かめられません',
    remainingDays:Math.max(0,Math.ceil((Date.parse(row.received_at.replace(' ','T') + (/(?:Z|[+-]\d{2}:\d{2})$/.test(row.received_at)?'':'Z'))+90*86_400_000-now.getTime())/86_400_000)),
    rawAvailable:Boolean(row.r2_key),reviewedAt:row.reviewed_at })), total:total!.count };
}
export async function reviewUnattributedEmail(db:D1Database,id:string,staffId:string) {
  const result = await db.prepare(`INSERT INTO rt_unattributed_email_reviews(inbound_email_id,reviewed_at,reviewed_by_staff_id)
    SELECT e.id,?,? FROM rt_inbound_emails e WHERE e.id=? AND ${unknown}
    ON CONFLICT(inbound_email_id) DO NOTHING`).bind(new Date().toISOString(),staffId,id).run();
  if (result.meta.changes) return true;
  return Boolean(await db.prepare(`SELECT e.id FROM rt_inbound_emails e WHERE e.id=? AND ${unknown}`).bind(id).first());
}
export async function unattributedEmail(db:D1Database,id:string) {
  return db.prepare(`SELECT e.r2_key FROM rt_inbound_emails e WHERE e.id=? AND ${unknown}`).bind(id).first<{r2_key:string}>();
}
export type UnattributedEmailContent =
  | {kind:'available';subject:string;sender:string;bodyText:string|null;bodyTruncated:boolean;bodyUnavailableReason:'unreadable'|null}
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
    return {kind:'available',subject,sender,bodyText:body?.text??null,bodyTruncated:body?.truncated??false,
      bodyUnavailableReason:body?null:'unreadable'};
  }catch {
    return {kind:'unreadable'};
  }
}
