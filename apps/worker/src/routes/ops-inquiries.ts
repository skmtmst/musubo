import { Hono, type Context, type MiddlewareHandler } from 'hono';
import {
  countSupportTicketsByStage, formatTicketNo, getInquiry, getInquiryDraft, INQUIRY_SEND_TIMEOUT_MS, listInquiries, listInquiryMessages,
  inquiryCounts, opsWaitingCounts, recordPlatformAudit, saveInquiryDraft, setInquirySpam, SUPPORT_PRIORITIES, SUPPORT_PRIORITY_LABELS,
  SUPPORT_STAGE_LABELS, SUPPORT_STAGES, supportTicketKpis, updateInquiry,
  type InquiryMessage, type InquiryRow, type SupportPriority, type SupportStage,
} from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { inquiryAddress, MANUAL_SPAM_REASON, readAttachments, replyToInquiry, resendInquiryReply, sendReceived } from '../features/ops-inquiries/index.js';
import { inputError } from '../lib/input-errors.js';
import { buildOffsetListResponse, parseOffsetPaging } from '../lib/list-paging.js';
import { requirePlatformAdmin, requirePlatformAdminWrite } from '../middleware/platform-admin.js';
import { clientIp } from '../services/admin-session.js';
import { supportMonthStarts } from '../services/support-months.js';
import type { Env } from '../worker-env.js';

/**
 * 運営コンソールのお問い合わせのうち、契約前の方の分。
 * 画面は契約者のお問い合わせと同じ口を呼ぶ。相手が違う時（audience）と、番号が inq_ で始まる時だけここで答え、ほかは次へ渡す。
 */
export const opsInquiries = new Hono<Env>();

const REPLY_MAX = 4000;
const CHANNEL_LABELS = { form: 'フォーム', email: 'メール' } as const;

opsInquiries.use('/api/ops/support/*', requirePlatformAdmin());
opsInquiries.use('/api/ops/menu-counts', requirePlatformAdmin());

const isStage = (value: unknown): value is SupportStage => typeof value === 'string' && (SUPPORT_STAGES as readonly string[]).includes(value);
const isPriority = (value: unknown): value is SupportPriority => typeof value === 'string' && (SUPPORT_PRIORITIES as readonly string[]).includes(value);
const audienceOf = (c: Context<Env>) => { const value = c.req.query('audience'); return value === 'lead' || value === 'spam' ? value : null; };

const withDropped = (body: string, dropped: number): string => dropped ? `${body}\n\n（受け取れない添付が${dropped}つありました。受け取れるのは画像とPDF、5つまでです）`.trim() : body;
const attachmentsOf = (base: string, inquiryId: string, owner: string, raw: string) =>
  readAttachments(raw).map((file, index) => ({ key: file.key, name: file.name, url: `${base}/api/ops/support/files/${inquiryId}/${owner}/${index}` }));
const baseOf = (c: Context<Env>): string => c.env.WORKER_URL || new URL(c.req.url).origin;

function serializeInquiry(c: Context<Env>, row: InquiryRow) {
  return {
    id: row.id, ticketNo: row.ticket_no, ticketLabel: formatTicketNo(row.ticket_no),
    tenantId: '', tenantName: '', tenantPlanKey: null, tenantPlanStatus: '', tenantStatus: '',
    lead: { company: row.company, email: row.email, source: row.source, replyFrom: inquiryAddress(c.env) ?? '', spamReason: row.spam_reason,
      unverified: row.sender_unverified === 1, follows: row.follows_id && row.follows_ticket_no ? { id: row.follows_id, ticketLabel: formatTicketNo(row.follows_ticket_no) } : null },
    staffId: null, staffName: row.name, staffRole: null, staffEmailRegistered: true,
    kind: 'other', kindLabel: row.topic, subject: row.subject, subjectAuto: row.channel === 'form',
    body: withDropped(row.body, row.dropped_attachments),
    attachments: attachmentsOf(baseOf(c), row.id, 'first', row.attachments),
    stage: row.stage, stageLabel: SUPPORT_STAGE_LABELS[row.stage],
    priority: row.priority, priorityLabel: SUPPORT_PRIORITY_LABELS[row.priority],
    channel: row.channel, channelLabel: CHANNEL_LABELS[row.channel],
    assigneeStaffId: null, replyCount: row.reply_count, firstRepliedAt: row.first_replied_at, lastMessageAt: row.last_message_at,
    resolvedAt: row.resolved_at, closedAt: row.closed_at, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function serializeMessage(c: Context<Env>, message: InquiryMessage) {
  const stuck = message.delivery === 'sending' && Date.now() - Date.parse(message.attempted_at ?? message.created_at) > INQUIRY_SEND_TIMEOUT_MS;
  return {
    id: message.id, authorKind: message.author_kind === 'ops' ? 'ops' : 'tenant', authorName: message.author_name,
    body: withDropped(message.body, message.dropped_attachments),
    attachments: attachmentsOf(baseOf(c), message.inquiry_id, message.id, message.attachments),
    deliveredVia: message.delivery === 'sent' ? ['email'] : [], failed: message.delivery === 'failed' || stuck, unconfirmed: stuck, createdAt: message.created_at,
  };
}

/** 記録には受付番号と操作だけを残す。文と相手のアドレスは残さない。 */
async function audit(c: Context<Env>, action: 'ticket.view' | 'ticket.reply' | 'ticket.stage.change' | 'ticket.spam', row: InquiryRow, detail: Record<string, unknown> = {}) {
  const staff = c.get('staff');
  await recordPlatformAudit(c.env.DB, {
    staffId: staff.id, staffName: staff.name, tenantId: null, tenantName: null, action,
    detail: { ticketNo: row.ticket_no, audience: 'lead', ...detail }, ip: clientIp(c), visibleToTenant: false,
  });
}

type Handler = (c: Context<Env>) => Promise<Response>;
/** 契約前の方の番号の時だけ答える。契約者の番号は、次の routes/ops-support.ts へ渡す。 */
const forInquiry = (handler: Handler): MiddlewareHandler<Env> => (c, next) => c.req.param('id')?.startsWith('inq_') ? handler(c) : next();
const forInquiryWrite = (handler: Handler): MiddlewareHandler<Env> => forInquiry(async (c) => {
  let answer: Response | undefined;
  const denied = await requirePlatformAdminWrite()(c, async () => { answer = await handler(c); });
  return denied instanceof Response ? denied : answer!;
});

const missing = (c: Context<Env>) => c.json({ success: false, error: 'お問い合わせが見つかりません' }, 404);

/** 契約前の方の件数が数えられない時も、契約者のお問い合わせと左のメニューは止めない。 */
const leadCounts = (db: D1Database) => inquiryCounts(db).catch(() => { logger.error('ops_inquiries.count_failed'); return null; });

opsInquiries.get('/api/ops/menu-counts', async (c) => {
  const [waiting, lead] = await Promise.all([opsWaitingCounts(c.env.DB), leadCounts(c.env.DB)]);
  return c.json({ success: true, data: { applications: waiting.applications, support: waiting.untouched + (lead?.untouched ?? 0) } });
});

opsInquiries.get('/api/ops/support/summary', async (c) => {
  const source = audienceOf(c) ?? 'tenant';
  const [byStage, kpis, waiting, lead] = await Promise.all([
    countSupportTicketsByStage(c.env.DB, source), supportTicketKpis(c.env.DB, supportMonthStarts(), source), opsWaitingCounts(c.env.DB), leadCounts(c.env.DB),
  ]);
  return c.json({ success: true, data: { byStage, kpis, ...(lead ? { openByAudience: { tenant: waiting.open, lead: lead.open, spam: lead.spam } } : {}) } });
});

opsInquiries.get('/api/ops/support/tickets', async (c, next) => {
  const audience = audienceOf(c);
  if (!audience) return next();
  const stage = c.req.query('stage');
  const priority = c.req.query('priority');
  const sort = c.req.query('sort');
  const paging = parseOffsetPaging({ limit: c.req.query('limit'), offset: c.req.query('offset') }, { defaultLimit: 50, limitPolicy: { fallback: 'finite', minimum: 1, maximum: 200 }, offsetPolicy: { fallback: 'finite', minimum: 0 } });
  const { rows, total } = await listInquiries(c.env.DB, {
    spam: audience === 'spam', stage: isStage(stage) ? stage : 'all', priority: isPriority(priority) ? priority : undefined,
    q: c.req.query('q') ?? '', sort: sort === 'oldest' || sort === 'priority' ? sort : 'newest', ...paging,
  });
  const items = rows.map((row) => serializeInquiry(c, row));
  return c.json(buildOffsetListResponse({ success: true, data: items, total, items, paging, sort: [] }));
});

opsInquiries.get('/api/ops/support/files/:id/:owner/:index', async (c) => {
  const row = await getInquiry(c.env.DB, c.req.param('id')!);
  const owner = c.req.param('owner');
  const raw = !row ? null : owner === 'first' ? row.attachments : (await listInquiryMessages(c.env.DB, row.id)).find((message) => message.id === owner)?.attachments;
  const file = raw ? readAttachments(raw)[Number(c.req.param('index'))] : undefined;
  const object = file ? await c.env.IMAGES.get(file.key) : null;
  if (!file || !object) return c.json({ success: false, error: '添付が見つかりません' }, 404);
  return new Response(object.body, {
    headers: {
      'Content-Type': file.mimeType, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    },
  });
});

opsInquiries.get('/api/ops/support/tickets/:id', forInquiry(async (c) => {
  const row = await getInquiry(c.env.DB, c.req.param('id')!);
  if (!row) return missing(c);
  const [messages, draft] = await Promise.all([listInquiryMessages(c.env.DB, row.id), getInquiryDraft(c.env.DB, row.id)]);
  await audit(c, 'ticket.view', row).catch(() => { logger.error('ops_inquiries.view_audit_failed'); });
  return c.json({
    success: true,
    data: {
      ticket: serializeInquiry(c, row),
      tenant: { accountCount: 0, staffCount: 0, staffWithLine: 0, pastTickets: 0, pastOpen: 0 },
      messages: messages.map((message) => serializeMessage(c, message)),
      draft: draft ? { body: draft.body, updatedAt: draft.updated_at } : null,
    },
  });
}));

opsInquiries.patch('/api/ops/support/tickets/:id', forInquiryWrite(async (c) => {
  const body = await c.req.json<{ stage?: unknown; priority?: unknown }>().catch(() => null);
  if (!body) return inputError(c, { success: false, error: '内容を読み取れませんでした' }, 400, []);
  if (body.stage !== undefined && !isStage(body.stage)) return inputError(c, { success: false, error: '状態の値が正しくありません' }, 400, ['stage']);
  if (body.priority !== undefined && !isPriority(body.priority)) return inputError(c, { success: false, error: '優先度の値が正しくありません' }, 400, ['priority']);
  if (!body.stage && !body.priority) return inputError(c, { success: false, error: '変更する項目がありません' }, 400, ['stage', 'priority']);
  const before = await getInquiry(c.env.DB, c.req.param('id')!);
  if (!before) return missing(c);
  const after = (await updateInquiry(c.env.DB, before.id, { stage: body.stage, priority: body.priority }))!;
  if (after.stage !== before.stage) await audit(c, 'ticket.stage.change', after, { from: before.stage, to: after.stage });
  return c.json({ success: true, data: serializeInquiry(c, after) });
}));

opsInquiries.post('/api/ops/support/tickets/:id/spam', forInquiryWrite(async (c) => {
  const body = await c.req.json<{ spam?: unknown }>().catch(() => null);
  if (typeof body?.spam !== 'boolean') return inputError(c, { success: false, error: '内容を読み取れませんでした' }, 400, ['spam']);
  const before = await getInquiry(c.env.DB, c.req.param('id')!);
  if (!before) return missing(c);
  if (Boolean(before.spam_reason) !== body.spam) {
    const after = (await setInquirySpam(c.env.DB, before, body.spam ? MANUAL_SPAM_REASON : null))!;
    await audit(c, 'ticket.spam', after, { spam: body.spam });
    // お問い合わせに戻す時は、まだ送っていない受け付けのメールを送る。
    if (!body.spam) await sendReceived(c.env, after);
  }
  return c.json({ success: true, data: { ticketLabel: formatTicketNo(before.ticket_no) } });
}));

opsInquiries.post('/api/ops/support/tickets/:id/reply', forInquiryWrite(async (c) => {
  const body = await c.req.json<{ body?: unknown; nextStage?: unknown; requestId?: unknown }>().catch(() => null);
  const text = typeof body?.body === 'string' ? body.body.trim() : '';
  if (!text) return inputError(c, { success: false, error: '返信を入力してください' }, 400, ['body']);
  if (text.length > REPLY_MAX) return inputError(c, { success: false, error: `返信は${REPLY_MAX}文字以内で入力してください` }, 400, ['body']);
  if (body?.nextStage !== undefined && !isStage(body.nextStage)) return inputError(c, { success: false, error: '状態の値が正しくありません' }, 400, ['nextStage']);
  const row = await getInquiry(c.env.DB, c.req.param('id')!);
  if (!row) return missing(c);
  if (row.spam_reason) return c.json({ success: false, error: '迷惑の疑いで分けています。返信するには、先に「迷惑メールではない」を押してください' }, 409);
  if (row.stage === 'closed') return c.json({ success: false, error: 'クローズしたお問い合わせには返信できません。先に状態を戻してください' }, 409);
  const requestId = typeof body?.requestId === 'string' && /^[0-9a-f-]{36}$/i.test(body.requestId) ? body.requestId.toLowerCase() : crypto.randomUUID();
  const staff = c.get('staff');
  const result = await replyToInquiry(c.env, row, staff, { id: requestId, body: text, nextStage: isStage(body?.nextStage) ? body.nextStage : 'waiting' });
  if (!result) return c.json({ success: false, error: '前の返信を送っている途中です。少し待ってから、もう一度押してください' }, 409);
  const after = (await getInquiry(c.env.DB, row.id))!;
  await audit(c, 'ticket.reply', after, { sent: result.sent });
  const message = (await listInquiryMessages(c.env.DB, row.id)).find((item) => item.id === result.message.id)!;
  return c.json({ success: true, data: { ticket: serializeInquiry(c, after), message: serializeMessage(c, message), mailSent: result.sent, mailSkippedReason: result.sent ? null : 'send_failed' } }, 201);
}));

opsInquiries.post('/api/ops/support/tickets/:id/messages/:messageId/resend', forInquiryWrite(async (c) => {
  const row = await getInquiry(c.env.DB, c.req.param('id')!);
  if (!row) return missing(c);
  if (row.spam_reason) return c.json({ success: false, error: '迷惑の疑いで分けています。先に「迷惑メールではない」を押してください' }, 409);
  if (row.stage === 'closed') return c.json({ success: false, error: 'クローズしたお問い合わせには返信できません。先に状態を戻してください' }, 409);
  const result = await resendInquiryReply(c.env, row, c.req.param('messageId')!);
  if (!result) return c.json({ success: false, error: 'この返信は、もう送ってあるか、いま送っている途中です。読み直してください' }, 409);
  await audit(c, 'ticket.reply', row, { sent: result.sent, resend: true });
  return c.json({ success: true, data: { mailSent: result.sent } });
}));

const saveDraft = forInquiryWrite(async (c) => {
  const body = c.req.method === 'PUT' ? await c.req.json<{ body?: unknown }>().catch(() => null) : null;
  const text = typeof body?.body === 'string' ? body.body : '';
  if (text.length > REPLY_MAX) return inputError(c, { success: false, error: `下書きは${REPLY_MAX}文字以内です` }, 400, ['body']);
  const row = await getInquiry(c.env.DB, c.req.param('id')!);
  if (!row) return missing(c);
  const draft = await saveInquiryDraft(c.env.DB, { inquiryId: row.id, body: text, staffId: c.get('staff').id });
  return c.json({ success: true, data: draft ? { body: draft.body, updatedAt: draft.updated_at } : null });
});
opsInquiries.put('/api/ops/support/tickets/:id/draft', saveDraft);
opsInquiries.delete('/api/ops/support/tickets/:id/draft', saveDraft);
