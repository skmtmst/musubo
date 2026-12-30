import type { Env } from '../../worker-env.js';
import { deleteInquiryFiles } from '../ops-inquiries/index.js';

const DAY = 86_400_000;
const KEEP_DAYS = 730;
const SPAM_KEEP_DAYS = 30;

type Cutoffs = { last: string; spam: string };
const cutoffs = (now: Date): Cutoffs => ({
  last: new Date(now.getTime() - KEEP_DAYS * DAY).toISOString(),
  spam: new Date(now.getTime() - SPAM_KEEP_DAYS * DAY).toISOString(),
});

/** 契約前の方のお問い合わせ。最後のやり取りから2年、迷惑の疑いは分けてから30日。日時が読めない行は消さない。 */
const expired = `(julianday(i.last_message_at) < julianday(?) OR (i.spam_reason IS NOT NULL AND julianday(i.spam_at) < julianday(?)))`;
const bound = (cut: Cutoffs) => [cut.last, cut.spam] as const;

export async function inquiryRetentionCounts(db: D1Database, now = new Date()) {
  const cut = cutoffs(now);
  return db.prepare(`SELECT COUNT(*) AS count,
      strftime('%Y-%m-%dT%H:%M:%fZ', MIN(julianday(i.last_message_at))) AS oldestAt
    FROM ops_inquiries i WHERE ${expired}`).bind(...bound(cut)).first();
}

/** 返信・下書き・添付ごと消す。記録に残すのは件数だけ。添付が消せなかった件は行を残し、次の回にもう一度消す。 */
export async function purgeInquiries(env: Env['Bindings'], limit: number, now = new Date()): Promise<number> {
  const db = env.DB;
  const cut = cutoffs(now);
  const candidates = await db.prepare(`SELECT i.id FROM ops_inquiries i WHERE ${expired} ORDER BY julianday(i.last_message_at), i.id LIMIT ?`)
    .bind(...bound(cut), limit).all<{ id: string }>();
  let changed = 0;
  for (const { id } of candidates.results) {
    const eligible = `SELECT i.id FROM ops_inquiries i WHERE i.id = ? AND ${expired}`;
    // 選んだ後に続きが届いた件や、迷惑の疑いから外れた件には触れない。
    if (!await db.prepare(eligible).bind(id, ...bound(cut)).first()) continue;
    await deleteInquiryFiles(env.IMAGES, id);
    const results = await db.batch([
      db.prepare(`DELETE FROM ops_inquiry_drafts WHERE inquiry_id IN (${eligible})`).bind(id, ...bound(cut)),
      db.prepare(`DELETE FROM ops_inquiry_messages WHERE inquiry_id IN (${eligible})`).bind(id, ...bound(cut)),
      db.prepare(`DELETE FROM ops_inquiries WHERE id IN (${eligible})`).bind(id, ...bound(cut)),
      db.prepare(`INSERT INTO operation_audit(id, target_kind, action, detail_json)
        SELECT ?, 'inquiry_retention', 'deleted', json_object('count', changes()) WHERE changes() > 0`).bind(crypto.randomUUID()),
    ]);
    changed += results[2].meta.changes;
  }
  await db.prepare('DELETE FROM ops_inquiry_blocked_senders WHERE julianday(created_at) < julianday(?)').bind(cut.last).run();
  return changed;
}
