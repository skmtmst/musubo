import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { inputJsonBoundary } from '../lib/input-errors.js';
import { buildCursorListResponse, parseOffsetPaging } from '../lib/list-paging.js';
import { requireHqMailAccess } from '../lib/hq-mail-access.js';
import { denyReadOnly, requireRole } from '../middleware/role-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { listChatAssignees } from '../services/chat-assignees.js';
import {
  handleGetSupportEmailEvents,
  handleGetSupportEmailThread,
  handleMarkAllSupportEmailRead,
  handleMarkSupportEmailRead,
  handlePatchSupportEmailAssignee,
  handlePatchSupportEmailNotes,
  handlePatchSupportEmailStatus,
  handlePostSupportEmailReply,
  querySupportEmailCounts,
  querySupportEmailThreads,
} from './support-inbox.js';

/**
 * 統括専用の共有メール受信箱 API。
 * 店舗受信箱（/chats）の権限は広げず、サーバー側で統括の権限と範囲を検証したうえで
 * 共有メールの一覧・件数・本文・更新を扱う。
 */
export const hqMail = new Hono<Env>();

hqMail.use('/api/hq/mail', requireRole('owner', 'admin'));
hqMail.use('/api/hq/mail/*', requireRole('owner', 'admin'));

hqMail.get('/api/hq/mail', requireRole('owner', 'admin'), requireHqMailAccess('read'), async (c) => {
  const status = c.req.query('status') || 'all';
  const query = (c.req.query('q') || '').trim();
  const assignee = c.req.query('assignee');
  const unreadOnly = c.req.query('unreadOnly') === '1' || c.req.query('unreadOnly') === 'true';
  const quickFilter = c.req.query('quickFilter');
  if (quickFilter && quickFilter !== 'reply' && quickFilter !== 'overdue') {
    return c.json({ success: false, error: 'invalid_quick_filter' }, 400);
  }
  const { limit, offset } = parseOffsetPaging(
    { limit: c.req.query('limit') || undefined, offset: c.req.query('offset') || undefined },
    {
      defaultLimit: 100,
      limitPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 1, maximum: 200 },
      offsetPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 0 },
    },
  );
  const { items, total, unread } = await querySupportEmailThreads(c.env.DB, {
    staffId: c.get('staff').id,
    status,
    query,
    assignee,
    unreadOnly,
    quickFilter,
    limit,
    offset,
  });
  const oldest = items.reduce<string | null>((value, item) => {
    const at = String(item.lastIncomingAt || '');
    return !at ? value : value === null || at < value ? at : value;
  }, null);
  return c.json({
    success: true,
    data: buildCursorListResponse({
      items,
      summary: {
        total,
        line: 0,
        email: total,
        emailUnread: unread,
        oldestWaitMinutes: oldest
          ? Math.max(0, Math.floor((Date.now() - new Date(oldest).getTime()) / 60_000))
          : null,
      },
      paging: { limit },
      sort: [],
    }),
  });
});

hqMail.get('/api/hq/mail/counts', requireRole('owner', 'admin'), requireHqMailAccess('read'), async (c) => {
  const status = c.req.query('status') || 'all';
  const query = (c.req.query('q') || '').trim().slice(0, 200);
  const assignee = c.req.query('assignee') || c.req.query('operatorId') || undefined;
  const unreadOnly = c.req.query('unreadOnly') === '1' || c.req.query('unreadOnly') === 'true';
  const counts = await querySupportEmailCounts(c.env.DB, {
    staffId: c.get('staff').id,
    status,
    query,
    assignee,
    unreadOnly,
  });
  return c.json({ success: true, data: counts });
});

hqMail.get('/api/hq/mail/operators', requireRole('owner', 'admin'), requireHqMailAccess('read'), async (c) => {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  const items = await listChatAssignees(
    c.env.DB,
    c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID,
    scope.allowedAccountIds,
    true,
  );
  return c.json({
    success: true,
    data: items.map((operator) => ({ id: operator.id, name: operator.name })),
  });
});

hqMail.get('/api/hq/mail/threads/:id', requireRole('owner', 'admin'), requireHqMailAccess('read'), handleGetSupportEmailThread);
hqMail.get('/api/hq/mail/threads/:id/events', requireRole('owner', 'admin'), requireHqMailAccess('read'), handleGetSupportEmailEvents);

hqMail.post('/api/hq/mail/threads/:id/read', requireRole('owner', 'admin'), denyReadOnly(), requireHqMailAccess('write'), inputJsonBoundary(), handleMarkSupportEmailRead);
hqMail.post('/api/hq/mail/read-all', requireRole('owner', 'admin'), denyReadOnly(), requireHqMailAccess('write'), inputJsonBoundary(), handleMarkAllSupportEmailRead);
hqMail.patch('/api/hq/mail/threads/:id/status', requireRole('owner', 'admin'), denyReadOnly(), requireHqMailAccess('write'), inputJsonBoundary(), handlePatchSupportEmailStatus);
hqMail.patch('/api/hq/mail/threads/:id/assignee', requireRole('owner', 'admin'), denyReadOnly(), requireHqMailAccess('write'), inputJsonBoundary(), handlePatchSupportEmailAssignee);
hqMail.patch('/api/hq/mail/threads/:id/notes', requireRole('owner', 'admin'), denyReadOnly(), requireHqMailAccess('write'), inputJsonBoundary(), handlePatchSupportEmailNotes);
hqMail.post('/api/hq/mail/threads/:id/reply', requireRole('owner', 'admin'), denyReadOnly(), requireHqMailAccess('write'), inputJsonBoundary(), handlePostSupportEmailReply);
