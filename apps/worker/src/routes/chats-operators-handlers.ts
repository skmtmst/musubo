import { followTimeSql } from '@line-crm/db';
import { socialInboxCounts } from '../services/inbox-channel-list.js';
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
            AND (reads.last_read_at IS NULL OR incoming.created_at > reads.last_read_at)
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
