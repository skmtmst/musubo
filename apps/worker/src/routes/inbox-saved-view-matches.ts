import { storeEmailFilter } from '../services/account-email-filter.js';
import { instagramInboxCounts } from '../services/instagram-inbox-list.js';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { type InboxSavedViewConditions } from '@line-crm/db';

export async function countInboxSavedViewMatches(
  db: D1Database,
  input: {
    lineAccountId: string;
    staffId: string;
    canSeeUnassigned: boolean;
    conditions: InboxSavedViewConditions;
  },
): Promise<{ matchCount: number; matchCountCapped: boolean }> {
  const where: string[] = [
    'f.line_account_id = ?',
    `(c.id IS NOT NULL OR EXISTS (
      SELECT 1 FROM messages_log existing
       WHERE existing.friend_id = f.id
         AND (existing.delivery_type IS NULL OR existing.delivery_type != 'test')
    ))`,
  ];
  const bindings: unknown[] = [input.lineAccountId];
  const conditions = input.conditions;

  if (conditions.statuses.length < 4) {
    where.push(`COALESCE(c.status, 'resolved') IN (${conditions.statuses.map(() => '?').join(', ')})`);
    bindings.push(...conditions.statuses);
  }
  if (conditions.assignees.length > 0) {
    const clauses: string[] = [];
    const staffIds = conditions.assignees.filter(id => id.startsWith('staff:')).map(id => id.slice(6));
    const legacyIds = conditions.assignees.filter(id => id !== 'unassigned' && !id.startsWith('staff:'));
    if (conditions.assignees.includes('unassigned')) clauses.push('(c.assignee_staff_id IS NULL AND c.operator_id IS NULL)');
    if (staffIds.length) {
      const set = sqlIdSet(staffIds);
      clauses.push(`c.assignee_staff_id IN (${set.sql})`);
      bindings.push(...set.binds);
    }
    if (legacyIds.length) {
      const set = sqlIdSet(legacyIds);
      clauses.push(`(c.assignee_staff_id IS NULL AND c.operator_id IN (${set.sql}))`);
      bindings.push(...set.binds);
    }
    where.push(`(${clauses.join(' OR ')})`);
  }
  if (conditions.query) {
    /*
     * LIKE ではなく instr で部分一致する。
     * D1 の LIKE/GLOB パターンは最大50バイトのため、長い検索語で500になっていた。
     */
    where.push(`(instr(lower(f.display_name), lower(?)) > 0 OR EXISTS (
      SELECT 1 FROM messages_log searched
       WHERE searched.friend_id = f.id
         AND (searched.delivery_type IS NULL OR searched.delivery_type != 'test')
         AND instr(lower(searched.content), lower(?)) > 0
    ))`);
    bindings.push(conditions.query, conditions.query);
  }
  if (conditions.unread === 'mine') {
    where.push(`EXISTS (
      SELECT 1 FROM messages_log incoming
       WHERE incoming.friend_id = f.id AND incoming.direction = 'incoming'
         AND (incoming.delivery_type IS NULL OR incoming.delivery_type != 'test')
         AND (sr.last_read_at IS NULL OR incoming.created_at > sr.last_read_at)
    )`);
  }
  if (conditions.messageTypes.length > 0) {
    where.push(`(
      SELECT latest.message_type FROM messages_log latest
       WHERE latest.friend_id = f.id
         AND (latest.delivery_type IS NULL OR latest.delivery_type != 'test')
       ORDER BY latest.created_at DESC LIMIT 1
    ) IN (${conditions.messageTypes.map(() => '?').join(', ')})`);
    bindings.push(...conditions.messageTypes);
  }
  if (conditions.receivedFrom) {
    where.push(`EXISTS (
      SELECT 1 FROM messages_log received
       WHERE received.friend_id = f.id AND received.direction = 'incoming'
         AND received.created_at >= ?
         AND (received.delivery_type IS NULL OR received.delivery_type != 'test')
    )`);
    bindings.push(conditions.receivedFrom);
  }
  if (conditions.receivedTo) {
    where.push(`EXISTS (
      SELECT 1 FROM messages_log received
       WHERE received.friend_id = f.id AND received.direction = 'incoming'
         AND received.created_at <= ?
         AND (received.delivery_type IS NULL OR received.delivery_type != 'test')
    )`);
    bindings.push(conditions.receivedTo);
  }
  // 「要返信」は一覧APIの quickFilter=reply と同じく対応状況=未対応で数える。
  if (conditions.quickFilter === 'reply') {
    where.push(`COALESCE(c.status, 'resolved') = 'unread'`);
  }
  // quickFilter=overdue と due=overdue は同じ条件。古い行は due だけを持つ。
  if (conditions.due === 'overdue' || conditions.quickFilter === 'overdue') {
    where.push(`COALESCE(c.status, 'resolved') = 'unread'`);
    where.push(`COALESCE(c.last_customer_message_at, c.last_message_at) < datetime('now', '-1 hour')`);
  }

  const lineRow = input.conditions.channels.includes('line') ? await db.prepare(
    `SELECT COUNT(*) AS count FROM (
       SELECT f.id
         FROM friends f
         LEFT JOIN chats c ON c.id = (
           SELECT id FROM chats WHERE friend_id = f.id ORDER BY created_at DESC LIMIT 1
         )
         LEFT JOIN inbox_staff_reads sr
           ON sr.channel = 'line' AND sr.conversation_id = f.id AND sr.staff_id = ?
        WHERE ${where.join(' AND ')}
        LIMIT 1001
     )`,
  ).bind(input.staffId, ...bindings).first<{ count: number }>() : null;

  const emailFilter = storeEmailFilter({ statuses:conditions.statuses,
    matchUnassigned:conditions.assignees.length===0 || conditions.assignees.includes('unassigned'),query:conditions.query,
    unreadOnly:conditions.unread==='mine',needsReply:conditions.quickFilter==='reply',
    overdue:conditions.due==='overdue' || conditions.quickFilter==='overdue',from:conditions.receivedFrom,to:conditions.receivedTo });
  const textMatches = conditions.messageTypes.length===0 || conditions.messageTypes.includes('text');
  const emailRow = conditions.channels.includes('email') && textMatches ? await db.prepare(
    `SELECT COUNT(*) count FROM (SELECT t.id ${emailFilter.sql} LIMIT 1001)`)
    .bind(input.staffId,input.lineAccountId,...emailFilter.binds).first<{count:number}>() : null;
  const instagram = conditions.channels.includes('instagram') && conditions.statuses.length===4
    && (conditions.assignees.length===0 || conditions.assignees.includes('unassigned'))
    && conditions.due!=='overdue' && conditions.quickFilter!=='overdue'
    ? await instagramInboxCounts(db,{accounts:[input.lineAccountId],staffId:input.staffId,query:conditions.query,
        unreadOnly:conditions.unread==='mine',from:conditions.receivedFrom ?? undefined,to:conditions.receivedTo ?? undefined,
        messageTypes:conditions.messageTypes}) : {all:0,reply:0,overdue:0};
  const rawCount = Number(lineRow?.count ?? 0) + Number(emailRow?.count ?? 0) + (conditions.quickFilter==='reply' ? instagram.reply : instagram.all);
  return { matchCount: Math.min(rawCount, 1000), matchCountCapped: rawCount > 1000 };
}
