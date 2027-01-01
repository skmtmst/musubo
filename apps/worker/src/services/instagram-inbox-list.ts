import { followTimeSql } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { accountFeatureIsEnabled } from './feature-enforcement.js';
import {
  INSTAGRAM_DEFAULT_SENDER_NAME,
  formatInstagramSenderName,
  normalizeInstagramSenderPictureUrl,
} from './instagram-sender-profile.js';

type Database = Env['Bindings']['DB'];
type Filters = { accounts: string[]; staffId: string; query: string; unreadOnly: boolean; from?: string; to?: string; messageTypes?: readonly string[] };

function mapInstagramConversationRow(row: Record<string, unknown>) {
  return {
    id: String(row.id), channel: 'instagram' as const,
    instagramId: String(row.instagram_id), instagramUsername: row.instagram_username as string | null,
    friendId: row.sender_id,
    friendName: formatInstagramSenderName(row.sender_username as string | null, row.sender_name as string | null),
    friendPictureUrl: normalizeInstagramSenderPictureUrl(row.sender_picture_url as string | null),
    lineAccountId: row.line_account_id, isAttention: false, operatorId: null, operatorName: null,
    status: row.unread ? 'unread' : 'resolved', revision: 0, notes: null, lastMessageAt: String(row.received_at),
    lastMessageContent: row.content, lastMessageDirection: row.direction, lastMessageType: 'text',
    isUnread: Boolean(row.unread), createdAt: row.received_at, updatedAt: row.received_at,
  };
}

// The core LINE inbox remains available when a store disables external integrations.
// Check only stores with DM history, including sent history left after an inbound expires.
async function readableAccounts(db: Database, accounts: string[]) {
  const stores = await db.prepare(`WITH allowed AS (SELECT value FROM json_each(?))
    SELECT DISTINCT line_account_id FROM instagram_messages WHERE line_account_id IN allowed
    UNION SELECT DISTINCT line_account_id FROM instagram_outbound_messages WHERE line_account_id IN allowed `)
    .bind(JSON.stringify(accounts)).all<{ line_account_id: string }>();
  const enabled = await Promise.all(stores.results.map(async ({ line_account_id }) =>
    await accountFeatureIsEnabled(db, line_account_id, 'external_integrations') ? line_account_id : null));
  return enabled.filter(id => id !== null);
}

export const instagramIncomingPreviewSql = "CASE WHEN content='' AND json_array_length(attachments_json)>0 THEN '添付ファイル（Instagramで確認）' ELSE content END";

const conversations = () => `WITH allowed AS (SELECT value FROM json_each(?)),
  messages AS (
    SELECT id,line_account_id,instagram_id,sender_id,${instagramIncomingPreviewSql} AS content,received_at,'incoming' AS direction,NULL AS delivery_status
      FROM instagram_messages WHERE line_account_id IN allowed
    UNION ALL
    SELECT idempotency_key,line_account_id,instagram_id,sender_id,CASE WHEN status='sent' THEN content ELSE '送信結果の確認が必要です' END,COALESCE(NULLIF(sent_at,''),created_at),'outgoing',status
      FROM instagram_outbound_messages WHERE line_account_id IN allowed
  ), ranked AS (
    SELECT m.*,
      ROW_NUMBER() OVER (PARTITION BY line_account_id,instagram_id,sender_id
        ORDER BY ${followTimeSql('received_at')} DESC,(direction='outgoing') DESC,id DESC) AS rank,
      MAX(CASE WHEN direction='incoming' THEN ${followTimeSql('received_at')} END) OVER conversation AS last_incoming,
      MAX(CASE WHEN delivery_status='sent' THEN ${followTimeSql('received_at')} END) OVER conversation AS last_sent,
      MAX(CASE WHEN delivery_status IN ('pending','unknown','not_sent_confirmed') THEN 1 ELSE 0 END) OVER conversation AS has_unresolved,
      MAX(instr(lower(content),lower(?))) OVER conversation AS content_match
    FROM messages m
    WINDOW conversation AS (PARTITION BY line_account_id,instagram_id,sender_id)
  ), conversations AS (
    SELECT 'ig:' || hex(m.line_account_id) || ':' || hex(m.instagram_id) || ':' || hex(m.sender_id) AS id,
      m.line_account_id,m.instagram_id,m.sender_id,m.last_incoming,(SELECT username FROM instagram_connections ic WHERE ic.line_account_id=m.line_account_id AND ic.instagram_id=m.instagram_id) AS instagram_username,
      sp.username AS sender_username,sp.name AS sender_name,sp.picture_url AS sender_picture_url,
      substr(m.content,1,200) AS content,m.received_at,m.direction,
      CASE WHEN m.has_unresolved=1 OR COALESCE(m.last_incoming,0)>COALESCE(m.last_sent,0) THEN 1 ELSE 0 END AS needs_reply,
      CASE WHEN m.last_incoming > COALESCE(${followTimeSql('r.last_read_at')},0) THEN 1 ELSE 0 END AS unread
    FROM ranked m
      LEFT JOIN instagram_inbox_reads r ON r.line_account_id=m.line_account_id
        AND r.sender_id=json_array(m.instagram_id,m.sender_id) AND r.staff_id=?
      LEFT JOIN instagram_sender_profiles sp ON sp.line_account_id=m.line_account_id
        AND sp.instagram_id=m.instagram_id AND sp.sender_id=m.sender_id
    WHERE rank=1 AND (
      content_match>0
      OR instr(lower(m.sender_id),lower(?))>0
      OR instr(lower(CASE WHEN sp.username IS NOT NULL AND sp.username<>'' THEN '@'||sp.username ELSE COALESCE(NULLIF(sp.name,''),'${INSTAGRAM_DEFAULT_SENDER_NAME}') END),replace(lower(?),'＠','@'))>0
      OR (sp.name IS NOT NULL AND sp.name<>'' AND instr(lower(sp.name),lower(?))>0)
    )
  )`;

function conversationBinds(accounts: string[], options: Pick<Filters, 'query' | 'staffId'>): string[] {
  return [
    JSON.stringify(accounts),
    options.query,
    options.staffId,
    options.query,
    options.query,
    options.query,
  ];
}

function extraFilters(options: Filters) {
  const terms: string[] = [];
  const binds: string[] = [];
  if (options.from) { terms.push(`last_incoming>=(SELECT ${followTimeSql('boundary.value')} FROM (SELECT ? AS value) boundary)`); binds.push(options.from); }
  if (options.to) { terms.push(`last_incoming<=(SELECT ${followTimeSql('boundary.value')} FROM (SELECT ? AS value) boundary)`); binds.push(options.to); }
  if (options.messageTypes?.length) {
    terms.push(`EXISTS (SELECT 1 FROM instagram_messages history WHERE history.line_account_id=conversations.line_account_id
      AND history.instagram_id=conversations.instagram_id AND history.sender_id=conversations.sender_id
      AND ((history.content<>'' AND EXISTS(SELECT 1 FROM json_each(?) WHERE value='text'))
        OR EXISTS(SELECT 1 FROM json_each(history.attachments_json) a WHERE json_extract(a.value,'$.type') IN (SELECT value FROM json_each(?)))))`);
    binds.push(JSON.stringify(options.messageTypes),JSON.stringify(options.messageTypes));
  }
  return {terms,binds};
}

export async function instagramInboxList(db: Database, options: Filters & {
  beforeAt?: string; beforeId?: string; beforeUnread: number | null;
  unreadFirst: boolean; limit: number; replyOnly?: boolean;
}) {
  const accounts = await readableAccounts(db, options.accounts);
  if (!accounts.length) return [];
  const bindings: (string | number)[] = [...conversationBinds(accounts, options)];
  const extra=extraFilters(options);
  const predicates = ['1=1',...extra.terms];
  bindings.push(...extra.binds);
  if (options.unreadOnly) predicates.push('unread=1');
  if (options.replyOnly) predicates.push('needs_reply=1');
  if (options.beforeAt && options.beforeId) {
    const cursorTimeSql = `(SELECT ${followTimeSql('boundary.value')} FROM (SELECT ? AS value) boundary)`;
    if (options.unreadFirst && options.beforeUnread !== null) {
      predicates.push(`(unread,${followTimeSql('received_at')},id) < (?,${cursorTimeSql},?)`);
      bindings.push(options.beforeUnread);
    } else {
      predicates.push(`(${followTimeSql('received_at')},id) < (${cursorTimeSql},?)`);
    }
    bindings.push(options.beforeAt, options.beforeId);
  }
  const rows = await db.prepare(`${conversations()} SELECT * FROM conversations WHERE ${predicates.join(' AND ')}
    ORDER BY ${options.unreadFirst ? 'unread DESC,' : ''} ${followTimeSql('received_at')} DESC,id DESC LIMIT ?`)
    .bind(...bindings, options.limit).all<Record<string, unknown>>();
  return rows.results.map(mapInstagramConversationRow);
}

export async function oldestInstagramUnanswered(db: Database, options: Filters) {
  const accounts = await readableAccounts(db, options.accounts);
  if (!accounts.length) return null;
  const bindings: (string | number)[] = [...conversationBinds(accounts, options)];
  const extra = extraFilters(options);
  const predicates = ['needs_reply=1', 'received_at IS NOT NULL', `${followTimeSql('received_at')} IS NOT NULL`, ...extra.terms];
  bindings.push(...extra.binds);
  if (options.unreadOnly) predicates.push('unread=1');
  const row = await db.prepare(`${conversations()} SELECT * FROM conversations WHERE ${predicates.join(' AND ')}
    ORDER BY ${followTimeSql('received_at')} ASC,id ASC LIMIT 1`)
    .bind(...bindings).first<Record<string, unknown>>();
  return row ? mapInstagramConversationRow(row) : null;
}

export async function instagramInboxCounts(db: Database, options: Filters) {
  const accounts = await readableAccounts(db, options.accounts);
  if (!accounts.length) return { all: 0, reply: 0, overdue: 0 };
  const extra=extraFilters(options);
  const row = await db.prepare(`${conversations()} SELECT COUNT(*) AS total,SUM(needs_reply) AS replies
    FROM conversations WHERE (?=0 OR unread=1) ${extra.terms.length ? 'AND '+extra.terms.join(' AND ') : ''}`).bind(...conversationBinds(accounts, options), Number(options.unreadOnly),...extra.binds).first<{ total: number; replies: number | null }>();
  return { all: row?.total ?? 0, reply: row?.replies ?? 0, overdue: 0 };
}
