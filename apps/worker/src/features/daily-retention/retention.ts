import { followTimeSql } from '@line-crm/db';
import { jstCalendar } from '@line-crm/shared';
import type { Env } from '../../worker-env.js';
import { inquiryRetentionCounts, purgeInquiries } from './inquiries.js';

const DAY = 86_400_000;
// 行ごとの処理は20件。単文のログイン/監査処理は1000件でも呼出数を増やさず、D1/R2合計90回。
const MAX_RETENTION_PER_CATEGORY = 20;
const MAX_RETENTION_PER_STATEMENT = 1000;
const JST_OFFSET = 9 * 3_600_000;

function subtractCalendarYears(calendar:Date,years:number):Date {
  const result=new Date(calendar),month=result.getUTCMonth();
  result.setUTCFullYear(result.getUTCFullYear()-years);
  // 閏日は月末に合わせ、翌月の記録を期限より早く消さない。
  if(result.getUTCMonth()!==month)result.setUTCDate(0);
  return result;
}

export function retentionCutoffs(now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid_retention_time');
  const calendar=jstCalendar(now);
  return { support: new Date(subtractCalendarYears(calendar,1).getTime()-JST_OFFSET).toISOString(),
    email: new Date(now.getTime() - 90 * DAY).toISOString(),
    // 時差のない記録は既存の日時変換で日本時間として扱う。
    login: new Date(subtractCalendarYears(calendar,3).getTime()-JST_OFFSET).toISOString() };
}

// 本文の日時が読めない場合も消さない。返信の保存と同じDBの文で条件を確かめる。
const supportEligible = () => `t.status = 'resolved' AND ${followTimeSql('t.last_message_at')} < julianday(?)
  AND NOT EXISTS (SELECT 1 FROM support_email_messages m WHERE m.thread_id = t.id
    AND (${followTimeSql('m.created_at')} IS NULL OR ${followTimeSql('m.created_at')} >= julianday(?)))`;
const fingerprintedId = `length(e.message_id)=71 AND substr(e.message_id,1,7)='sha256:' AND substr(e.message_id,8) NOT GLOB '*[^0-9a-f]*'`;
// 選択後に所属・状態・日時・鍵が変わった行はR2にも触れない。更新側も同じ条件で照合する。
const selectedEmailEligible = `id=? AND message_id=? AND r2_key=? AND store_id IS NULL
  AND status IN ('quarantined','raw_deleted') AND julianday(received_at) < julianday(?)
  AND (r2_key<>'' OR NOT (length(message_id)=71 AND substr(message_id,1,7)='sha256:' AND substr(message_id,8) NOT GLOB '*[^0-9a-f]*') OR size_bytes<>0)`;
const unknownEmail = `e.store_id IS NULL
  AND e.status IN ('quarantined', 'raw_deleted')`;
const successfulLogin = (alias: string) => `${alias}.action = 'login' AND lower(${alias}.result) IN ('ok', 'success')`;
// 同時刻はIDで一意に選ぶ。担当者のない記録は最終ログインとして残さない。
const latestLogin = () => `l.id IN (SELECT id FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY admin_user_id ORDER BY ${followTimeSql('created_at')} DESC,id DESC) AS ordinal
  FROM login_audit WHERE admin_user_id IS NOT NULL AND id IS NOT NULL AND ${successfulLogin('login_audit')}
    AND ${followTimeSql('created_at')} IS NOT NULL
) WHERE ordinal=1)`;
const auditPrivate = `(ip_prefix IS NOT NULL OR device_family IS NOT NULL OR target_id IS NOT NULL
  OR target_kind IS NOT NULL OR before_json IS NOT NULL OR after_json IS NOT NULL
  OR reason IS NOT NULL OR request_trace_id IS NOT NULL)`;

export async function dailyRetentionCounts(db: D1Database, now = new Date()) {
  const cut = retentionCutoffs(now);
  const support = await db.prepare(`SELECT COUNT(*) AS count, strftime('%Y-%m-%dT%H:%M:%fZ',MIN(MAX(${followTimeSql('t.last_message_at')},
      COALESCE((SELECT MAX(${followTimeSql('m.created_at')}) FROM support_email_messages m WHERE m.thread_id=t.id),${followTimeSql('t.last_message_at')})))) AS oldestAt
    FROM support_email_threads t WHERE ${supportEligible()}`).bind(cut.support, cut.support).first();
  const emails = await db.prepare(`SELECT COUNT(*) AS count, strftime('%Y-%m-%dT%H:%M:%fZ',MIN(julianday(e.received_at))) AS oldestAt
    FROM rt_inbound_emails e WHERE ${unknownEmail} AND julianday(e.received_at) < julianday(?)
      AND (e.r2_key <> '' OR NOT (${fingerprintedId}) OR e.size_bytes <> 0)`)
    .bind(cut.email).first();
  const login = await db.prepare(`SELECT COUNT(*) AS count, strftime('%Y-%m-%dT%H:%M:%fZ',MIN(${followTimeSql('l.created_at')})) AS oldestAt
    FROM login_audit l WHERE ${followTimeSql('l.created_at')} < julianday(?)
    AND (NOT (${latestLogin()}) OR l.ip IS NOT NULL OR l.user_agent IS NOT NULL OR l.screen IS NOT NULL)`)
    .bind(cut.login).first();
  const auditCopies = await db.prepare(`SELECT COUNT(*) AS count, strftime('%Y-%m-%dT%H:%M:%fZ',MIN(${followTimeSql('created_at')})) AS oldestAt
    FROM audit_events WHERE source_kind = 'login_audit' AND ${followTimeSql('created_at')} < julianday(?) AND ${auditPrivate}`)
    .bind(cut.login).first();
  const legacyAdmins = await db.prepare('SELECT COUNT(*) AS count FROM admin_users').first();
  // 表がまだ無い環境でも、ほかの片付けは止めない。
  const inquiries = await inquiryRetentionCounts(db, now).catch(() => null);
  return { support, emails, login, auditCopies, legacyAdmins, inquiries };
}

/** 削除・匿名化と実績を同じbatchに入れる。ID・本文・IPは実績へ複写しない。 */
async function changeAndRecord(db: D1Database, statement: D1PreparedStatement, kind: string) {
  const results = await db.batch([statement, db.prepare(`INSERT INTO operation_audit
    (id,target_kind,action,detail_json) SELECT ?,?,'retained',json_object('count',changes()) WHERE changes()>0`)
    .bind(crypto.randomUUID(), kind)]);
  return results[0].meta.changes;
}

export async function runDailyRetention(env: Env['Bindings'], options: { now?: Date; maxPerRun?: number } = {}) {
  const db = env.DB;
  const cut = retentionCutoffs(options.now);
  const maximum = options.maxPerRun ?? MAX_RETENTION_PER_STATEMENT;
  if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error('invalid_retention_limit');
  const limit = Math.min(MAX_RETENTION_PER_CATEGORY, maximum);
  const statementLimit = Math.min(MAX_RETENTION_PER_STATEMENT, maximum);
  const counts = await dailyRetentionCounts(db, options.now);
  const changed = { support: 0, emails: 0, loginDeleted: 0, loginScrubbed: 0, auditScrubbed: 0, inquiries: 0 };
  if (env.DAILY_SUPPORT_RETENTION_APPROVED === 'true') {
    const candidates = await db.prepare(`SELECT t.id FROM support_email_threads t WHERE ${supportEligible()}
      ORDER BY ${followTimeSql('t.last_message_at')},t.id LIMIT ?`).bind(cut.support,cut.support,limit).all<{id:string}>();
    for (const row of candidates.results) {
      const eligibleId = `SELECT t.id FROM support_email_threads t WHERE t.id=? AND ${supportEligible()}`;
      const results = await db.batch([
        ...['inbox_notes','inbox_conversation_events','inbox_reply_leases'].map(table => db.prepare(
          `DELETE FROM ${table} WHERE channel='email' AND conversation_id IN (${eligibleId})`)
          .bind(row.id,cut.support,cut.support)),
        db.prepare(`DELETE FROM support_email_threads WHERE id IN (${eligibleId})`).bind(row.id,cut.support,cut.support),
        db.prepare(`INSERT INTO operation_audit(id,target_kind,action,detail_json)
          SELECT ?,'support_email_retention','deleted',json_object('count',changes()) WHERE changes()>0`).bind(crypto.randomUUID()),
      ]);
      changed.support += results[3].meta.changes;
    }
  }
  if (env.DAILY_LOGIN_RETENTION_APPROVED === 'true') {
    changed.loginDeleted = await changeAndRecord(db, db.prepare(`DELETE FROM login_audit WHERE id IN
      (SELECT l.id FROM login_audit l WHERE ${followTimeSql('l.created_at')} < julianday(?) AND NOT (${latestLogin()})
        ORDER BY ${followTimeSql('l.created_at')},l.id LIMIT ?)`)
      .bind(cut.login, statementLimit), 'login_retention_deleted');
    changed.loginScrubbed = await changeAndRecord(db, db.prepare(`UPDATE login_audit SET ip=NULL,user_agent=NULL,screen=NULL
      WHERE id IN (SELECT l.id FROM login_audit l WHERE ${followTimeSql('l.created_at')} < julianday(?)
        AND (l.ip IS NOT NULL OR l.user_agent IS NOT NULL OR l.screen IS NOT NULL)
        ORDER BY ${followTimeSql('l.created_at')},l.id LIMIT ?)`)
      .bind(cut.login, statementLimit), 'login_retention_anonymized');
    changed.auditScrubbed = await changeAndRecord(db, db.prepare(`UPDATE audit_events
      SET ip_prefix=NULL,device_family=NULL,target_id=NULL,target_kind=NULL,before_json=NULL,after_json=NULL,reason=NULL,request_trace_id=NULL
      WHERE id IN (SELECT id FROM audit_events WHERE source_kind='login_audit'
        AND ${followTimeSql('created_at')} < julianday(?) AND ${auditPrivate} ORDER BY ${followTimeSql('created_at')},id LIMIT ?)`)
      .bind(cut.login, statementLimit), 'login_audit_copy_anonymized');
  }
  if (env.DAILY_UNATTRIBUTED_RETENTION_APPROVED === 'true') {
    const { results } = await db.prepare(`SELECT e.id,e.message_id,e.r2_key FROM rt_inbound_emails e
      WHERE ${unknownEmail} AND julianday(e.received_at) < julianday(?)
        AND (e.r2_key <> '' OR NOT (${fingerprintedId}) OR e.size_bytes <> 0)
      ORDER BY julianday(e.received_at),e.id LIMIT ?`).bind(cut.email, limit)
      .all<{ id: string; message_id: string; r2_key: string }>();
    for (const row of results) {
      const messageId = /^sha256:[0-9a-f]{64}$/.test(row.message_id) ? row.message_id : await inboundMessageFingerprint(row.message_id);
      const expected=[row.id,row.message_id,row.r2_key,cut.email];
      // ハッシュ計算も済ませてから、R2呼出の直前に選択時の値と対象条件を読み直す。
      const current=await db.prepare(`SELECT id FROM rt_inbound_emails WHERE ${selectedEmailEligible}`)
        .bind(...expected).first();
      if(!current)continue;
      // 原文を先に消す。R2失敗時は行を変えず、停止・並列実行後も同じキーを再試行できる。
      if (row.r2_key) {
        if (!env.RAW_MAIL) throw new Error('RAW_MAIL_binding_required');
        await env.RAW_MAIL.delete(row.r2_key);
      }
      changed.emails += await changeAndRecord(db, db.prepare(`UPDATE rt_inbound_emails
        SET r2_key='',status='raw_deleted',message_id=?,size_bytes=0,quarantine_reason='retention_expired'
        WHERE ${selectedEmailEligible}`).bind(messageId,...expected), 'unattributed_email_anonymized');
    }
  }
  if (env.DAILY_INQUIRY_RETENTION_APPROVED === 'true') changed.inquiries = await purgeInquiries(env, limit, options.now);
  return { counts, changed, limit };
}

/** 既存の台帳行を残したまま、メール識別子に含まれ得る送り元を伏せる。 */
export async function inboundMessageFingerprint(messageId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(messageId));
  return `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}
