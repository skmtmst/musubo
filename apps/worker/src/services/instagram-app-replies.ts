import type { D1Database } from '@cloudflare/workers-types';

/**
 * Instagram のアプリから店が返した返信。musubo から送った返信と同じ台帳に「送信済み」で置き、会話の右側に並べる。
 * 担当者はいないので、この固定の名前を入れて見分ける（画面には出さない）。
 */
export const INSTAGRAM_APP_STAFF_ID = 'instagram_app';
/** 文字のない返信（写真など）は、受け取ったDMと同じ言葉で場所だけを示す。 */
export const INSTAGRAM_ATTACHMENT_TEXT = '添付ファイル（Instagramで確認）';

const MAX_TEXT = 20000;
/** 送ってから番号が分かるまでの間は、musubo から送った返信かもしれないので取り込まない。次の読み込みで拾う。 */
const SENDING_WINDOW_MS = 2 * 60 * 1000;
/** 番号の分からない返信と同じ文は、この間に届いたものなら同じ返信かもしれないので取り込まない。 */
const SAME_TEXT_BEFORE_MS = 5 * 1000;
const SAME_TEXT_AFTER_MS = 5 * 60 * 1000;

/** DMの保管期間（purgeInstagramTransientData と同じ90日）。 */
const RETENTION_MS = 90 * 86_400_000;
export type InstagramAppReply = { messageId: string; customerId: string; text: string; sentAt: string };
type Target = { line_account_id: string; instagram_id: string };
type LedgerRow = { line_account_id: string; sender_id: string; staff_id: string; content: string; status: string; meta_message_id: string | null; created_at: string };

const normalize = (value: string) => value.replace(/\r\n?/g, '\n').trim();
const replyKey = (target: Target, messageId: string) => `${INSTAGRAM_APP_STAFF_ID}:${target.line_account_id}:${messageId}`;

function maybeSentFromMusubo(row: LedgerRow, reply: InstagramAppReply, now: number): boolean {
  if (row.meta_message_id || row.sender_id !== reply.customerId) return false;
  const created = Date.parse(row.created_at), sent = Date.parse(reply.sentAt);
  if (row.status === 'pending' && now - created < SENDING_WINDOW_MS) return true;
  return normalize(row.content) === normalize(reply.text) && sent >= created - SAME_TEXT_BEFORE_MS && sent <= created + SAME_TEXT_AFTER_MS;
}

/**
 * アプリからの返信を保存し、保存した件数を返す。同じ番号は1回だけ。
 * お客さまのDMが1件も無い相手（店から先に送っただけの会話）は、受信箱に新しい会話を作らないよう保存しない。
 */
export async function saveInstagramAppReplies(db: D1Database, target: Target, replies: readonly InstagramAppReply[], now = Date.now()): Promise<number> {
  // 90日で消す決まりの返信を、会話の読み直しで戻さない。
  const oldest = now - RETENTION_MS;
  const valid = replies.filter((reply) => !(Date.parse(reply.sentAt) < oldest) && reply.messageId && reply.messageId.length <= 512 && reply.text.length <= MAX_TEXT);
  if (!valid.length) return 0;
  const ledger = (await db.prepare(`SELECT line_account_id,sender_id,staff_id,content,status,meta_message_id,created_at
    FROM instagram_outbound_messages WHERE instagram_id=? AND sender_id IN (SELECT value FROM json_each(?))`)
    .bind(target.instagram_id, JSON.stringify([...new Set(valid.map((reply) => reply.customerId))])).all<LedgerRow>()).results;
  // 同じ Instagram を複数の店でつないでいる時、アプリからの返信は店ごとに置く。
  const known = new Set(ledger.filter((row) => row.staff_id !== INSTAGRAM_APP_STAFF_ID || row.line_account_id === target.line_account_id).map((row) => row.meta_message_id));
  const fresh = valid.filter((reply) => !known.has(reply.messageId) && !ledger.some((row) => maybeSentFromMusubo(row, reply, now)));
  if (!fresh.length) return 0;
  const createdAt = new Date(now).toISOString();
  const results = await db.batch(fresh.map((reply) => db.prepare(`INSERT OR IGNORE INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at,sent_at)
    SELECT ?,?,?,?,?,?,'sent',?,?,?
    WHERE EXISTS (SELECT 1 FROM instagram_messages WHERE line_account_id=? AND instagram_id=? AND sender_id=?)
      AND EXISTS (SELECT 1 FROM line_accounts WHERE id=? AND archived_at IS NULL)`)
    .bind(replyKey(target, reply.messageId), target.line_account_id, target.instagram_id, reply.customerId, INSTAGRAM_APP_STAFF_ID,
      reply.text.trim() ? reply.text : INSTAGRAM_ATTACHMENT_TEXT, reply.messageId, createdAt, reply.sentAt,
      target.line_account_id, target.instagram_id, reply.customerId, target.line_account_id)));
  return results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
}

/** アプリから取り消された返信、または musubo から送ったと後で分かった返信の、アプリ側の控えだけを消す。 */
export async function removeInstagramAppReply(db: D1Database, instagramId: string, messageId: string): Promise<void> {
  await db.prepare('DELETE FROM instagram_outbound_messages WHERE instagram_id=? AND meta_message_id=? AND staff_id=?')
    .bind(instagramId, messageId, INSTAGRAM_APP_STAFF_ID).run();
}
