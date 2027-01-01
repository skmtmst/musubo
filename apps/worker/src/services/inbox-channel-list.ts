import { followTimeSql } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { buildCursorListResponse, listLimit } from '../lib/list-paging.js';
import { parseInboxAccountQuery } from '../lib/inbox-account-query.js';
import { getVisibleLineAccountScope } from './account-access.js';
import { pullInstagramDmsForAccount } from './instagram-dm-pull.js';
import { instagramInboxList, instagramInboxCounts, oldestInstagramUnanswered } from './instagram-inbox-list.js';
import { instagramConfig } from './instagram.js';
import { storeEmailFilter, emailStatuses, emailActivityAt, lastIncomingAt, newest, unread } from './account-email-filter.js';
import { plainNumbers, pullOpenedStoreMail, REPLY_COLUMNS, replyState, type ReplyRow } from '../features/store-mail/index.js';

/** オフセットの無い既存のDB時刻はJST。経路が違っても同じ時刻の値で比較する。 */
export function inboxTime(value: unknown): number {
  if (typeof value !== 'string' || !value) return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  return Date.parse(
    /[zZ]$|[+-]\d{2}:?\d{2}$/.test(trimmed)
      ? trimmed.replace(' ', 'T')
      : trimmed.length === 10
        ? `${trimmed}T00:00:00+09:00`
        : `${trimmed.replace(' ', 'T')}+09:00`,
  );
}

type Filters = { accounts: string[]; staffId: string; status?: string; assignee?: string; query: string; unreadOnly: boolean };
type Paging = { beforeAt?: string; beforeId?: string; beforeUnread: number | null; unreadFirst: boolean; limit: number; quickFilter?: string };
type Item = Record<string, unknown> & { id: string; lastMessageAt: string | null; isUnread: boolean };
function itemTime(item: Item) { const time = inboxTime(item.lastActivityAt ?? item.lastMessageAt); return Number.isFinite(time) ? time : 0; }

function validItemTime(item: Item): number | null {
  const raw = item.lastActivityAt ?? item.lastMessageAt;
  if (typeof raw !== 'string' || !raw) return null;
  const time = inboxTime(raw);
  return Number.isFinite(time) ? time : null;
}

export function pickOldestInboxItem<T extends Item>(items: Array<T | null | undefined>): T | null {
  let best: T | null = null;
  let bestTime = Number.POSITIVE_INFINITY;
  for (const item of items) {
    if (!item) continue;
    const time = validItemTime(item);
    if (time === null) continue;
    if (time < bestTime || (time === bestTime && best !== null && item.id < best.id)) {
      best = item;
      bestTime = time;
    }
  }
  return best;
}

function mapStoreEmailRow(raw: Record<string, unknown>): Item {
  const { mailbox, account_name, customer_email, sender_email, login, failed_at, ...row } = raw;
  return {
    ...row,
    lastMessageContent: typeof row.lastMessageContent === 'string' ? plainNumbers(row.lastMessageContent) : row.lastMessageContent,
    id: String(row.id),
    channel: 'email',
    emailSource: 'account',
    canReply: replyState({ mailbox, account_name, customer_email, sender_email, login, failed_at } as ReplyRow).canReply,
    friendId: '',
    friendPictureUrl: null,
    operatorId: null,
    operatorName: null,
    isAttention: false,
    notes: null,
    lastMessageType: 'text',
    isUnread: Boolean(row.isUnread),
    lastMessageAt: row.lastMessageAt == null ? null : String(row.lastMessageAt),
    createdAt: row.lastMessageAt,
    updatedAt: row.lastMessageAt,
  };
}

function emailFilter(filters: Filters, quickFilter?: string) {
  return storeEmailFilter({ statuses: emailStatuses(filters.status ?? 'all'), matchUnassigned: !filters.assignee || filters.assignee === 'unassigned',
    query: filters.query, unreadOnly: filters.unreadOnly, needsReply: quickFilter === 'reply', overdue: quickFilter === 'overdue' });
}

export async function storeEmailInboxList(db: Env['Bindings']['DB'], filters: Filters, paging: Paging): Promise<Item[]> {
  const filter = emailFilter(filters, paging.quickFilter);
  const parsedBeforeAt = paging.beforeAt ? inboxTime(paging.beforeAt) : Number.NaN;
  const cursorAt = Number.isFinite(parsedBeforeAt) ? new Date(parsedBeforeAt).toISOString() : null;
  const cursor = cursorAt && paging.beforeId
    ? ` AND ${paging.unreadFirst && paging.beforeUnread !== null ? `(is_unread < ? OR (is_unread = ? AND (` : '('}activity_time < julianday(?) OR (activity_time = julianday(?) AND 'email:'||thread_id < ?))${paging.unreadFirst && paging.beforeUnread !== null ? '))' : ''}` : '';
  const cursorBinds = cursorAt && paging.beforeId ? [...(paging.unreadFirst && paging.beforeUnread !== null ? [paging.beforeUnread, paging.beforeUnread] : []), cursorAt, cursorAt, paging.beforeId] : [];
  const pages = await Promise.all(filters.accounts.map(async account => {
    const result = await db.prepare(`WITH base AS MATERIALIZED (
      SELECT t.id AS thread_id,${emailActivityAt()} AS activity_at,${unread()} AS is_unread
      ${filter.sql}
    ), ranked AS MATERIALIZED (
      SELECT thread_id,activity_at,is_unread,${followTimeSql('activity_at')} AS activity_time
      FROM base
      WHERE 1=1${cursor}
      ORDER BY ${paging.unreadFirst ? 'is_unread DESC,' : ''}activity_time DESC,thread_id DESC LIMIT ?
    )
    SELECT 'email:'||t.id AS id,t.id AS threadId,c.account_id AS lineAccountId,c.id AS connectionId,
      COALESCE(NULLIF(t.customer_name,''),t.customer_email) AS friendName,t.status,t.revision,
      ranked.activity_at AS lastActivityAt,ranked.activity_at AS lastMessageAt,
      ranked.is_unread AS isUnread,(SELECT substr(body_text,1,200) FROM account_email_messages WHERE id=${newest()}) AS lastMessageContent,
      (SELECT direction FROM account_email_messages WHERE id=${newest()}) AS lastMessageDirection,${REPLY_COLUMNS}
      FROM ranked
      JOIN account_email_threads t ON t.id=ranked.thread_id
      JOIN account_email_connections c ON c.id=t.connection_id
      ORDER BY ${paging.unreadFirst ? 'ranked.is_unread DESC,' : ''}ranked.activity_time DESC,t.id DESC`)
      .bind(filters.staffId,account,...filter.binds,...cursorBinds,paging.limit).all<Record<string,unknown>>();
    return result.results.map(mapStoreEmailRow);
  }));
  return pages.flat();
}

export async function oldestStoreEmailUnanswered(db: Env['Bindings']['DB'], filters: Filters): Promise<Item | null> {
  if (!filters.accounts.length) return null;
  const filter = emailFilter({ ...filters, status: 'unread' }, 'reply');
  const candidates = await Promise.all(filters.accounts.map(async account => {
    const oldest = await db.prepare(`WITH base AS MATERIALIZED (
      SELECT t.id AS thread_id,${emailActivityAt()} AS activity_at
      ${filter.sql}
    )
    SELECT thread_id,activity_at FROM base
      WHERE activity_at IS NOT NULL AND ${followTimeSql('activity_at')} IS NOT NULL
      ORDER BY ${followTimeSql('activity_at')} ASC,thread_id ASC LIMIT 1`)
      .bind(filters.staffId, account, ...filter.binds).first<{ thread_id: string; activity_at: string }>();
    if (!oldest) return null;
    const row = await db.prepare(`SELECT 'email:'||t.id AS id,t.id AS threadId,c.account_id AS lineAccountId,c.id AS connectionId,
      COALESCE(NULLIF(t.customer_name,''),t.customer_email) AS friendName,t.status,t.revision,
      ? AS lastActivityAt,? AS lastMessageAt,
      ${unread()} AS isUnread,(SELECT substr(body_text,1,200) FROM account_email_messages WHERE id=${newest()}) AS lastMessageContent,
      (SELECT direction FROM account_email_messages WHERE id=${newest()}) AS lastMessageDirection,${REPLY_COLUMNS}
      FROM account_email_threads t
      JOIN account_email_connections c ON c.id=t.connection_id
      LEFT JOIN account_email_reads r ON r.thread_id=t.id AND r.staff_id=?
      WHERE t.id=? AND c.account_id=? AND c.status='connected'`)
      .bind(oldest.activity_at, oldest.activity_at, filters.staffId, oldest.thread_id, account).first<Record<string, unknown>>();
    return row ? mapStoreEmailRow(row) : null;
  }));
  return pickOldestInboxItem(candidates);
}

export async function storeEmailInboxCounts(db: Env['Bindings']['DB'], filters: Filters) {
  const results = await Promise.all(filters.accounts.map(async account => {
    const filter = emailFilter(filters);
    const row = await db.prepare(`SELECT COUNT(*) AS total,
      SUM(t.status='unread') AS replies,
      SUM(t.status='unread' AND ${followTimeSql(lastIncomingAt())}<=julianday(?)) AS overdue
      ${filter.sql}`).bind(new Date(Date.now()-3600000).toISOString(),filters.staffId,account,...filter.binds)
      .first<{total:number;replies:number|null;overdue:number|null}>();
    return {all:row?.total ?? 0,reply:row?.replies ?? 0,overdue:row?.overdue ?? 0};
  }));
  return results.reduce((a,b)=>({all:a.all+b.all,reply:a.reply+b.reply,overdue:a.overdue+b.overdue}),{all:0,reply:0,overdue:0});
}

/** IGには担当・対応状況の共有状態が無い。適用できない条件の対象には加えない。 */
export function includeInstagram(filters: Pick<Filters,'status'|'assignee'>) {
  return (!filters.status || filters.status === 'all') && (!filters.assignee || filters.assignee === 'unassigned');
}
export async function socialInboxCounts(db: Env['Bindings']['DB'], filters: Filters, channel = 'all') {
  const instagram = (channel === 'all' || channel === 'instagram') && includeInstagram(filters) ? await instagramInboxCounts(db, filters) : {all:0,reply:0,overdue:0};
  return {instagram,email:channel === 'all' || channel === 'email' ? await storeEmailInboxCounts(db,filters) : {all:0,reply:0,overdue:0}};
}

/** 外部への取り込み通信やDB書き込みを行わず、保存済みデータから最古の未返信1件だけを返す。 */
export async function socialOldestUnanswered(db: Env['Bindings']['DB'], filters: Filters, channel = 'all'): Promise<Item | null> {
  const [instagram, email] = await Promise.all([
    (channel === 'all' || channel === 'instagram') && includeInstagram(filters)
      ? oldestInstagramUnanswered(db, filters)
      : Promise.resolve(null),
    channel === 'all' || channel === 'email'
      ? oldestStoreEmailUnanswered(db, filters)
      : Promise.resolve(null),
  ]);
  return pickOldestInboxItem([instagram as Item | null, email]);
}

export async function inboxChannelList(c: Context<Env>, lineList: (limit?: number) => Promise<Response>) {
  const channel = c.req.query('channel') ?? 'line';
  if (!['line','instagram','email','all'].includes(channel)) return c.json({success:false,error:'invalid_channel'},400);
  const account = parseInboxAccountQuery(key=>c.req.query(key));
  if (!account.ok) return c.json({success:false,error:'LINEアカウントを確認してください'},400);
  const scope = await getVisibleLineAccountScope(c.env.DB,c.get('staff'));
  if (account.accountId && !scope.allowedAccountIds.includes(account.accountId)) return c.json({success:false,error:'受信箱が見つかりません'},404);
  const sort = c.req.query('sort') ?? (channel === 'all' ? 'latest' : 'unread_first');
  if (!['latest','unread_first'].includes(sort)) return channel === 'line' ? lineList() : c.json({success:false,error:'incompatible_filters'},400);
  const quickFilter = c.req.query('quickFilter');
  if (quickFilter && !['reply','overdue'].includes(quickFilter)) return c.json({success:false,error:'invalid_quick_filter'},400);
  if (['overdue','soon'].includes(c.req.query('slaState') ?? '') || ['1','true'].includes(c.req.query('unansweredOnly') ?? '')) return channel === 'line' ? lineList() : c.json({success:false,error:'incompatible_filters'},400);
  const rawBeforeAt = c.req.query('beforeAt');
  const beforeId = c.req.query('beforeId');
  if (rawBeforeAt && !Number.isFinite(inboxTime(rawBeforeAt))) return c.json({success:false,error:'invalid_cursor'},400);
  if (Boolean(rawBeforeAt) !== Boolean(beforeId)) return c.json({success:false,error:'invalid_cursor'},400);
  const rawUnread = c.req.query('beforeUnread');
  if ((rawUnread !== undefined && !['0','1'].includes(rawUnread)) || (sort === 'unread_first' && rawBeforeAt && rawUnread === undefined)) return c.json({success:false,error:'invalid_cursor'},400);
  const paging: Paging = {limit:listLimit(c.req.query('limit'),200),unreadFirst:sort === 'unread_first',quickFilter,
    beforeAt:rawBeforeAt,beforeId,beforeUnread:['0','1'].includes(c.req.query('beforeUnread') ?? '') ? Number(c.req.query('beforeUnread')) : null};
  const filters: Filters = {accounts:account.accountId ? [account.accountId] : scope.allowedAccountIds,staffId:c.get('staff').id,
    status:c.req.query('status') || undefined,assignee:c.req.query('operatorId') || c.req.query('assignee') || undefined,
    query:(c.req.query('q') ?? '').trim().slice(0,200),unreadOnly:['1','true'].includes(c.req.query('unreadOnly') ?? '')};
  if ((channel === 'instagram' || channel === 'all') && !rawBeforeAt && !beforeId && includeInstagram(filters) && quickFilter !== 'overdue') {
    const cfg = instagramConfig(c.env);
    if (cfg) {
      const pullTargets = account.accountId ? [account.accountId] : filters.accounts.slice(0, 3);
      const pullTask = Promise.all(
        pullTargets.map((targetId) =>
          pullInstagramDmsForAccount(c.env.DB, cfg, targetId).catch(() => logger.warn('instagram_dm_pull_failed')),
        ),
      );
      let background: { waitUntil(promise: Promise<unknown>): void } | null = null;
      try {
        background = c.executionCtx;
      } catch {
        background = null;
      }
      if (background) background.waitUntil(pullTask);
      else await pullTask;
    }
  }
  if ((channel === 'email' || channel === 'all') && !rawBeforeAt) {
    // 受信箱を開いた時は、お店のメールを裏で読みに行く。一覧は待たせない。
    const pulling = pullOpenedStoreMail(c.env, filters.accounts).catch(() => logger.warn('store_mail_open_pull_failed'));
    try { c.executionCtx.waitUntil(pulling); } catch { await pulling; }
  }
  const fetchPaging = {...paging,limit:paging.limit+1};
  let line: Item[] = [];
  if (channel === 'line' || channel === 'all') {
    const response = await lineList(fetchPaging.limit);
    if (!response.ok) return response;
    const body = await response.json() as {data:Item[]};
    line = body.data.map(row=>({...row,channel:'line'}));
  }
  const instagram = (channel === 'instagram' || channel === 'all') && includeInstagram(filters) && quickFilter !== 'overdue'
    ? await instagramInboxList(c.env.DB,{...filters,...fetchPaging,beforeAt:paging.beforeAt ? new Date(inboxTime(paging.beforeAt)).toISOString() : undefined,replyOnly:quickFilter==='reply'}) : [];
  const email = channel === 'email' || channel === 'all' ? await storeEmailInboxList(c.env.DB,filters,fetchPaging) : [];
  const candidates: Item[] = [...line,...instagram,...email];
  const rows = candidates.sort((a,b)=>(paging.unreadFirst ? Number(b.isUnread)-Number(a.isUnread) : 0)
    || itemTime(b)-itemTime(a)
    || (a.id<b.id ? 1 : a.id>b.id ? -1 : 0)).slice(0,paging.limit);
  const last = rows.at(-1);
  const nextCursor = candidates.length>paging.limit && last ? {beforeAt:new Date(itemTime(last)).toISOString(),beforeId:last.id,
    ...(paging.unreadFirst ? {beforeUnread:String(Number(last.isUnread))} : {})} : null;
  return c.json(buildCursorListResponse({success:true,data:rows,items:rows,paging,sort:[{field:'lastMessageAt',direction:'desc'},{field:'id',direction:'desc'}],nextCursor}));
}
