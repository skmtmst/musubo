import { followTimeSql } from '@line-crm/db';
import { pickOldestInboxItem, socialInboxCounts, socialOldestUnanswered } from '../services/inbox-channel-list.js';
import { parseInboxAccountQuery } from '../lib/inbox-account-query.js';
import { verifyHqMailAccess } from '../lib/hq-mail-access.js';
import { assigneeFilter } from '../services/chat-assignees.js';
import { listChatAssignees } from '../services/chat-assignees.js';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { sqlIdSet } from '@line-crm/db/id-queries';

import type { Env } from '../worker-env.js';
import { parseOffsetPaging, buildOffsetListResponse } from '../lib/list-paging.js';

import { listOutboundSendFailures } from '../services/outbound-idempotency.js';
import { canAccessAllLineAccounts, getVisibleLineAccountScope } from '../services/account-access.js';
import type { Context } from 'hono';

export const get__api_operators_1 = async (c: Context<Env, "/api/operators">) => {
  try {
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    const parsed = parseInboxAccountQuery(key=>c.req.query(key));
    if (!parsed.ok) return c.json({success:false,error:'LINEアカウントを確認してください'},400);
    const requested = parsed.accountId;
    if (requested && !scope.allowedAccountIds.includes(requested)) return c.json({success:false,error:'アカウントが見つかりません'}, 404);
    const sharedInbox = c.req.query('channel') === 'email' && !requested;
    if (sharedInbox) {
      const access = await verifyHqMailAccess(c.env.DB,c.get('staff'),'read');
      if (!access.ok) return c.json({success:false,error:access.error},access.status);
    }
    const accounts = requested ? [requested] : scope.allowedAccountIds;
    const items = await listChatAssignees(c.env.DB, c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID, accounts, sharedInbox);
    return c.json({
      success: true,
      data: items.map((o) => ({
        id: o.id,
        name: o.name,
      })),
    });
  } catch (err) {
    throw err;
  }
};

export const get__api_chats_stats_5 = async (c: Context<Env, "/api/chats/stats">) => {
  try {
    const { getInboxStats } = await import('@line-crm/db');
    const { getVisibleLineAccountScope } = await import('../services/account-access.js');
    const staff = c.get('staff');
    const accountScope = await getVisibleLineAccountScope(c.env.DB, staff);
    const parsed = parseInboxAccountQuery(key=>c.req.query(key));
    if (!parsed.ok) return c.json({success:false,error:'LINEアカウントを確認してください'},400);
    const requested = parsed.accountId;
    if (requested && !accountScope.allowedAccountIds.includes(requested)) return c.json({ success: false, error: '受信箱が見つかりません' }, 404);
    const stats = await getInboxStats(c.env.DB, staff?.id ?? null, {
      allowedAccountIds: requested ? [requested] : accountScope.allowedAccountIds,
      includeUnassigned: requested ? false : accountScope.canSeeUnassigned,
      includeSharedEmail: false,
    });
    return c.json({ success: true as const, data: stats });
  } catch (err) {
    throw err;
  }
};

export const get__api_chats_quick_counts_6 = async (c: Context<Env, "/api/chats/quick-counts">) => {
  try {
    const staff = c.get('staff');
    const status = c.req.query('status') ?? undefined;
    const assignee = c.req.query('operatorId') || c.req.query('assignee') || undefined;
    const unreadOnly = c.req.query('unreadOnly') === '1' || c.req.query('unreadOnly') === 'true';
    const channel = c.req.query('channel') || 'all';
    if (channel !== 'all' && channel !== 'line' && channel !== 'email' && channel !== 'instagram') {
      return c.json({ success: false as const, error: 'invalid_channel' }, 400);
    }
    const parsedAccount = parseInboxAccountQuery(key=>c.req.query(key));
    if (!parsedAccount.ok) return c.json({success:false,error:'LINEアカウントを確認してください'},400);
    const lineAccountId = parsedAccount.accountId;
    const query = (c.req.query('q') ?? '').trim().slice(0, 200);
    const scope = await getVisibleLineAccountScope(c.env.DB, staff);
    if (lineAccountId && !scope.allowedAccountIds.includes(lineAccountId)) {
      return c.json({ success: false as const, error: '受信箱が見つかりません' }, 404);
    }

    // 「1時間以上待ち」の基準時刻。一覧の quickFilter=overdue と同じ定義:
    // 対応状況が未対応で、表示される最後のメッセージ（受信・送信どちらでも）
    // から1時間以上。対応期限の記録はまだ無い。
    const overdueThreshold = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    let line = { all: 0, reply: 0, overdue: 0 };
    let email = { all: 0, reply: 0, overdue: 0 };

    if (channel === 'line' || channel === 'all') {
      // ── LINE 側。一覧クエリと同じ候補集合（messages_log ∪ chats）を
      // 同じ条件で数える。preview 用の集約は不要なので CTE 2本だけ。 ──
    const accountFilterBindings: string[] = [];
      let accountFilterSql: string;
      if (lineAccountId) {
        accountFilterSql = `friend_id IN (SELECT id FROM friends WHERE line_account_id = ?)`;
        accountFilterBindings.push(lineAccountId);
      } else {
        const accountClauses: string[] = [];
        if (scope.allowedAccountIds.length > 0) {
          accountClauses.push(
            `line_account_id IN (${sqlIdSet(scope.allowedAccountIds).sql})`,
          );
          accountFilterBindings.push(...(scope.allowedAccountIds.length ? sqlIdSet(scope.allowedAccountIds).binds : []));
        }
        if (scope.canSeeUnassigned) accountClauses.push('line_account_id IS NULL');
        accountFilterSql = accountClauses.length > 0
          ? `friend_id IN (SELECT id FROM friends WHERE ${accountClauses.join(' OR ')})`
          : '0=1';
      }

      const conditions: string[] = [];
      const conditionBindings: unknown[] = [];
      if (status && status !== 'all') {
        conditions.push(`COALESCE(c.status, 'resolved') = ?`);
        conditionBindings.push(status);
      }
      if (assignee) {
        const filter = assigneeFilter('c', assignee, true);
        conditions.push(filter.sql);
        conditionBindings.push(...filter.binds);
      }
      if (unreadOnly) {
        conditions.push(`EXISTS (
          SELECT 1 FROM messages_log incoming
          LEFT JOIN inbox_staff_reads reads
            ON reads.channel = 'line' AND reads.conversation_id = f.id AND reads.staff_id = ?
          WHERE incoming.friend_id = f.id AND incoming.direction = 'incoming'
            AND (incoming.delivery_type IS NULL OR incoming.delivery_type != 'test')
            AND (reads.last_read_at IS NULL OR ${followTimeSql('reads.last_read_at')} IS NULL OR ${followTimeSql('incoming.created_at')} > ${followTimeSql('reads.last_read_at')})
        )`);
        conditionBindings.push(staff.id);
      }
      if (lineAccountId) {
        conditions.push('f.line_account_id = ?');
        conditionBindings.push(lineAccountId);
      }
      if (query) {
        // LIKE ではなく instr。D1 の LIKE 50バイト制限で長い検索語が500になっていた。
        conditions.push(`(
          instr(lower(f.display_name), lower(?)) > 0 OR EXISTS (
            SELECT 1 FROM messages_log mq
            WHERE mq.friend_id = f.id
              AND (mq.delivery_type IS NULL OR mq.delivery_type != 'test')
              AND instr(lower(mq.content), lower(?)) > 0
          )
        )`);
        conditionBindings.push(query, query);
      }

      const countsRow = await c.env.DB.prepare(`
        WITH last_any AS MATERIALIZED (
          SELECT friend_id, MAX(COALESCE(line_event_at, created_at)) AS last_message_at
          FROM messages_log
          WHERE (delivery_type IS NULL OR delivery_type != 'test')
            AND ${accountFilterSql}
          GROUP BY friend_id
        ),
        deduped AS MATERIALIZED (
          SELECT friend_id, MAX(last_message_at) AS last_message_at FROM (
            SELECT friend_id, last_message_at FROM last_any
            UNION ALL
            SELECT friend_id, last_message_at FROM chats WHERE ${accountFilterSql}
          ) GROUP BY friend_id
        )
        SELECT
          COUNT(*) AS all_count,
          SUM(CASE WHEN COALESCE(c.status, 'resolved') = 'unread' THEN 1 ELSE 0 END) AS reply_count,
          SUM(CASE WHEN COALESCE(c.status, 'resolved') = 'unread'
                AND COALESCE((
                  SELECT MAX(${followTimeSql('COALESCE(latest.line_event_at, latest.created_at)')}) FROM messages_log latest
                  WHERE latest.friend_id = f.id
                    AND (latest.delivery_type IS NULL OR latest.delivery_type != 'test')
                ), ${followTimeSql('d.last_message_at')}) <= julianday(?)
              THEN 1 ELSE 0 END) AS overdue_count
        FROM deduped d
        INNER JOIN friends f ON f.id = d.friend_id
        LEFT JOIN chats c ON c.id = (
          SELECT id FROM chats WHERE friend_id = f.id ORDER BY created_at DESC LIMIT 1
        )
        WHERE 1=1
        ${conditions.length > 0 ? 'AND ' + conditions.join(' AND ') : ''}
      `).bind(
        ...accountFilterBindings,
        ...accountFilterBindings,
        overdueThreshold,
        ...conditionBindings,
      ).first<{ all_count: number | null; reply_count: number | null; overdue_count: number | null }>();
      line = {
        all: countsRow?.all_count ?? 0,
        reply: countsRow?.reply_count ?? 0,
        overdue: countsRow?.overdue_count ?? 0,
      };
    }

    const socials = await socialInboxCounts(c.env.DB, {
      accounts:lineAccountId ? [lineAccountId] : scope.allowedAccountIds, staffId:staff.id,
      status,assignee,query,unreadOnly,
    },channel);
    email = channel === 'email' || channel === 'all' ? socials.email : {all:0,reply:0,overdue:0};
    const instagram = channel === 'instagram' || channel === 'all' ? socials.instagram : {all:0,reply:0,overdue:0};

    return c.json({
      success: true as const,
      data: {
        all: line.all + email.all + instagram.all,
        reply: line.reply + email.reply + instagram.reply,
        overdue: line.overdue + email.overdue + instagram.overdue,
        line,
        email,
        instagram,
      },
    });
  } catch (err) {
    throw err;
  }
};

export const get__api_chats_outbound_failures_7 = async (c: Context<Env, "/api/chats/outbound-failures">) => {
  try {
    const lineAccountId = c.req.query('lineAccountId')?.trim();
    if (!lineAccountId) {
      return c.json({ success: false, error: 'LINE公式アカウントを選んでください' }, 400);
    }
    if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [lineAccountId])) {
      return c.json({ success: false, error: '送信失敗履歴が見つかりません' }, 404);
    }
    const paging = parseOffsetPaging({ limit: c.req.query('limit') }, { defaultLimit: 50, maxLimit: 100 });
    const failures = await listOutboundSendFailures(c.env.DB, { lineAccountId, limit: paging.limit });
    return c.json(buildOffsetListResponse({ success: true, data: failures, items: failures, total: null, paging, sort: [] }));
  } catch (err) {
    throw err;
  }
};

export type OldestLineUnansweredInput = {
  staffId: string;
  lineAccountId?: string;
  allowedAccountIds: string[];
  canSeeUnassigned: boolean;
  assignee?: string;
  unreadOnly?: boolean;
  query?: string;
};

export function buildOldestLineUnansweredQuery(input: OldestLineUnansweredInput): { sql: string; bindings: unknown[] } | null {
  const conditions: string[] = [];
  const bindings: unknown[] = [];

  if (input.lineAccountId) {
    conditions.push('f.line_account_id = ?');
    bindings.push(input.lineAccountId);
  } else {
    const accountClauses: string[] = [];
    if (input.allowedAccountIds.length > 0) {
      const idSet = sqlIdSet(input.allowedAccountIds);
      accountClauses.push(`f.line_account_id IN (${idSet.sql})`);
      bindings.push(...idSet.binds);
    }
    if (input.canSeeUnassigned) accountClauses.push('f.line_account_id IS NULL');
    if (accountClauses.length === 0) return null;
    conditions.push(`(${accountClauses.join(' OR ')})`);
  }

  if (input.assignee) {
    const filter = assigneeFilter('c', input.assignee, true);
    conditions.push(filter.sql);
    bindings.push(...filter.binds);
  }
  if (input.unreadOnly) {
    conditions.push(`EXISTS (
      SELECT 1 FROM messages_log incoming
      LEFT JOIN inbox_staff_reads reads
        ON reads.channel = 'line' AND reads.conversation_id = f.id AND reads.staff_id = ?
      WHERE incoming.friend_id = f.id AND incoming.direction = 'incoming'
        AND (incoming.delivery_type IS NULL OR incoming.delivery_type != 'test')
        AND (reads.last_read_at IS NULL OR ${followTimeSql('reads.last_read_at')} IS NULL OR ${followTimeSql('incoming.created_at')} > ${followTimeSql('reads.last_read_at')})
    )`);
    bindings.push(input.staffId);
  }
  if (input.query) {
    conditions.push(`(
      instr(lower(f.display_name), lower(?)) > 0 OR EXISTS (
        SELECT 1 FROM messages_log mq
        WHERE mq.friend_id = f.id
          AND (mq.delivery_type IS NULL OR mq.delivery_type != 'test')
          AND instr(lower(mq.content), lower(?)) > 0
      )
    )`);
    bindings.push(input.query, input.query);
  }

  const sql = `
    WITH candidate AS MATERIALIZED (
      SELECT
        f.id AS friend_id,
        c.id AS chat_id,
        COALESCE(
          (SELECT COALESCE(m.line_event_at, m.created_at)
             FROM messages_log m
            WHERE m.friend_id = f.id
              AND (m.delivery_type IS NULL OR m.delivery_type != 'test')
              AND ${followTimeSql('COALESCE(m.line_event_at, m.created_at)')} IS NOT NULL
            ORDER BY ${followTimeSql('COALESCE(m.line_event_at, m.created_at)')} DESC, m.id DESC
            LIMIT 1),
          c.last_message_at
        ) AS activity_at
      FROM chats c
      CROSS JOIN friends f ON f.id = c.friend_id
      WHERE c.status = 'unread'
        AND c.id = (
          SELECT latest_c.id
          FROM chats latest_c
          WHERE latest_c.friend_id = f.id
          ORDER BY ${followTimeSql('latest_c.created_at')} DESC, latest_c.id DESC
          LIMIT 1
        )
        AND ${conditions.join(' AND ')}
    ),
    oldest AS MATERIALIZED (
      SELECT friend_id, chat_id, activity_at
      FROM candidate
      WHERE activity_at IS NOT NULL
        AND ${followTimeSql('activity_at')} IS NOT NULL
      ORDER BY ${followTimeSql('activity_at')} ASC, friend_id ASC
      LIMIT 1
    ),
    any_agg AS (
      SELECT
        m.friend_id,
        CASE
          WHEN m.unsent_at IS NOT NULL THEN NULL
          WHEN m.message_type = 'text' THEN SUBSTR(m.content, 1, 200)
          ELSE NULL
        END AS content,
        m.direction,
        CASE WHEN m.unsent_at IS NOT NULL THEN 'unsent' ELSE m.message_type END AS message_type,
        COALESCE(m.line_event_at, m.created_at) AS created_at
      FROM messages_log m
      WHERE (m.delivery_type IS NULL OR m.delivery_type != 'test')
        AND m.friend_id = (SELECT friend_id FROM oldest)
      ORDER BY ${followTimeSql('COALESCE(m.line_event_at, m.created_at)')} DESC, m.id DESC
      LIMIT 1
    )
    SELECT
      f.id AS id,
      f.id AS friend_id,
      o.activity_at AS activity_at,
      f.display_name,
      f.picture_url,
      CASE WHEN json_valid(f.metadata) THEN json_extract(f.metadata, '$.__attention') = '1' ELSE 0 END AS is_attention,
      f.line_account_id,
      COALESCE(CASE WHEN c.assignee_staff_id IS NOT NULL THEN 'staff:' || c.assignee_staff_id END, c.operator_id) AS operator_id,
      CASE
        WHEN c.assignee_staff_id IS NOT NULL THEN COALESCE((SELECT name FROM staff_members WHERE id = c.assignee_staff_id), '担当者不明')
        WHEN c.operator_id IS NOT NULL THEN COALESCE((SELECT name FROM operators WHERE id = c.operator_id), '担当者不明')
      END AS operator_name,
      COALESCE(c.status, 'resolved') AS status,
      COALESCE(c.revision, 0) AS revision,
      c.notes,
      COALESCE(rm.created_at, o.activity_at) AS last_message_at,
      rm.content AS last_message_content,
      rm.direction AS last_message_direction,
      rm.message_type AS last_message_type,
      (SELECT COUNT(*) FROM messages_log incoming
       WHERE incoming.friend_id = f.id AND incoming.direction = 'incoming'
         AND (incoming.delivery_type IS NULL OR incoming.delivery_type != 'test')
         AND (sr.last_read_at IS NULL OR ${followTimeSql('sr.last_read_at')} IS NULL OR ${followTimeSql('incoming.created_at')} > ${followTimeSql('sr.last_read_at')})) AS unread_count_for_staff,
      COALESCE(c.created_at, o.activity_at) AS created_at,
      COALESCE(c.updated_at, o.activity_at) AS updated_at
    FROM oldest o
    INNER JOIN friends f ON f.id = o.friend_id
    INNER JOIN chats c ON c.id = o.chat_id
    LEFT JOIN any_agg rm ON rm.friend_id = f.id
    LEFT JOIN inbox_staff_reads sr
      ON sr.channel = 'line'
     AND sr.conversation_id = f.id
     AND sr.staff_id = ?
  `;

  bindings.push(input.staffId);
  return { sql, bindings };
}

export const get__api_chats_oldest_unanswered_8 = async (c: Context<Env, "/api/chats/oldest-unanswered">) => {
  try {
    const staff = c.get('staff');
    const status = c.req.query('status') ?? undefined;
    const assignee = c.req.query('operatorId') || c.req.query('assignee') || undefined;
    const unreadOnly = c.req.query('unreadOnly') === '1' || c.req.query('unreadOnly') === 'true';
    const channel = c.req.query('channel') || 'all';
    if (channel !== 'all' && channel !== 'line' && channel !== 'email' && channel !== 'instagram') {
      return c.json({ success: false as const, error: 'invalid_channel' }, 400);
    }
    const parsedAccount = parseInboxAccountQuery(key => c.req.query(key));
    if (!parsedAccount.ok) return c.json({ success: false as const, error: 'LINEアカウントを確認してください' }, 400);
    const lineAccountId = parsedAccount.accountId;
    const query = (c.req.query('q') ?? '').trim().slice(0, 200);
    const scope = await getVisibleLineAccountScope(c.env.DB, staff);
    if (lineAccountId && !scope.allowedAccountIds.includes(lineAccountId)) {
      return c.json({ success: false as const, error: '受信箱が見つかりません' }, 404);
    }
    if (status && status !== 'all' && status !== 'unread') {
      return c.json({ success: true as const, data: null });
    }

    let lineItem: (Record<string, unknown> & { id: string; lastMessageAt: string | null; isUnread: boolean }) | null = null;
    if (channel === 'line' || channel === 'all') {
      const built = buildOldestLineUnansweredQuery({
        staffId: staff.id,
        lineAccountId,
        allowedAccountIds: scope.allowedAccountIds,
        canSeeUnassigned: scope.canSeeUnassigned,
        assignee,
        unreadOnly,
        query: query || undefined,
      });
      if (built) {
        const ch = await c.env.DB.prepare(built.sql).bind(...built.bindings).first<Record<string, unknown>>();
        if (ch) {
          lineItem = {
            id: ch.id as string,
            channel: 'line' as const,
            friendId: ch.friend_id,
            lineAccountId: ch.line_account_id,
            lastActivityAt: ch.activity_at,
            friendName: ch.display_name || '名前なし',
            friendPictureUrl: ch.picture_url || null,
            isAttention: Boolean(ch.is_attention),
            operatorId: ch.operator_id,
            operatorName: ch.operator_name,
            status: ch.status,
            revision: Number(ch.revision ?? 0),
            notes: ch.notes,
            lastMessageAt: ch.last_message_at == null ? null : String(ch.last_message_at),
            lastMessageContent: ch.last_message_content || null,
            lastMessageDirection: ch.last_message_direction || null,
            lastMessageType: ch.last_message_type || null,
            isUnread: Number(ch.unread_count_for_staff) > 0,
            unreadCount: Number(ch.unread_count_for_staff),
            createdAt: ch.created_at,
            updatedAt: ch.updated_at,
          };
        }
      }
    }

    const socialItem = channel === 'line'
      ? null
      : await socialOldestUnanswered(c.env.DB, {
          accounts: lineAccountId ? [lineAccountId] : scope.allowedAccountIds,
          staffId: staff.id,
          status,
          assignee,
          query,
          unreadOnly,
        }, channel);

    const oldest = pickOldestInboxItem([lineItem, socialItem]);
    return c.json({ success: true as const, data: oldest });
  } catch (err) {
    throw err;
  }
};
