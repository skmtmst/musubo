import { jstCalendar as japanCalendar } from '@line-crm/shared';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ANNOUNCEMENT_AUDIENCES,
  ANNOUNCEMENT_CHANNEL_LABELS,
  ANNOUNCEMENT_CHANNELS,
  ANNOUNCEMENT_PLANS,
  ANNOUNCEMENT_STATUS_LABELS,
  countNoticeLinkedStaff,
  countScreenReads,
  createPlatformAnnouncement,
  createLineAccount,
  deleteUncommittedLineAccount,
  deletePlatformAnnouncement,
  getLineAccounts,
  getPlatformAnnouncement,
  getPlatformSetting,
  jstNow,
  listPlatformAnnouncements,
  markAnnouncementSending,
  NOTICE_LINE_ACCOUNT_KEY,
  parseJsonArray,
  recordPlatformAudit,
  setPlatformSetting,
  updatePlatformAnnouncement,
  type AnnouncementAudience,
  type AnnouncementChannel,
  type AnnouncementInput,
  type PlatformAnnouncement,
} from '@line-crm/db';

import type { Env } from '../worker-env.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { requirePlatformAdmin, requirePlatformAdminWrite } from '../middleware/platform-admin.js';
import { clientIp } from '../services/admin-session.js';
import { dbFor } from '../services/db-router.js';
import { isValidIdempotencyKey } from '../services/outbound-idempotency.js';
import { deliverAnnouncement, loadNoticeLineAccount, previewAudience } from '../services/platform-announcements.js';
import { prepareNoticeLineConnection, NoticeLineConnectError } from '../services/notice-line-connect.js';
import { expectedWebhookUrl } from '../lib/webhook-endpoint.js';
import { fetchBotProfile } from '../lib/bot-profile.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { CredentialEncryptionKeyError } from '@line-crm/db';

/** 運営からのお知らせ配信 ★37-7 `q2CokV`。運営マスターだけが呼べる。 */
export const opsAnnouncements = new Hono<Env>();

opsAnnouncements.use('/api/ops/announcements', requirePlatformAdmin());
opsAnnouncements.use('/api/ops/announcements/*', requirePlatformAdmin());
opsAnnouncements.use('/api/ops/notice-line-account', requirePlatformAdmin());
opsAnnouncements.use('/api/ops/notice-line-account/*', requirePlatformAdmin());

const SUBJECT_MAX = 120;
const BODY_MAX = 4000;
const PLAN_LABEL: Record<string, string> = { light: 'ライト', standard: 'スタンダード', pro: 'プロ', trial: 'トライアル' };

function audienceLabel(a: PlatformAnnouncement, tenantNames: Map<string, string>): string {
  if (a.audience_kind === 'all') return 'すべて';
  if (a.audience_kind === 'plan') return parseJsonArray(a.audience_plans).map((p) => PLAN_LABEL[p] ?? p).join('・') || '—';
  const ids = parseJsonArray(a.audience_tenant_ids);
  const names = ids.map((id) => tenantNames.get(id) ?? id);
  return names.length <= 2 ? names.join('・') : `${names.slice(0, 2).join('・')} ほか${names.length - 2}件`;
}

async function tenantNameMap(db: D1Database, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const { results } = await db.prepare(`SELECT id, name FROM tenants WHERE id IN (${sqlIdSet(ids).sql})`).bind(...(ids.length ? sqlIdSet(ids).binds : [])).all<{ id: string; name: string }>();
  for (const r of results ?? []) out.set(r.id, r.name);
  return out;
}

async function serialize(db: D1Database, a: PlatformAnnouncement) {
  const names = await tenantNameMap(db, parseJsonArray(a.audience_tenant_ids));
  const reads = await countScreenReads(db, a.id);
  return {
    id: a.id,
    subject: a.subject,
    body: a.body,
    audienceKind: a.audience_kind,
    audiencePlans: parseJsonArray(a.audience_plans),
    audienceTenantIds: parseJsonArray(a.audience_tenant_ids),
    audienceLabel: audienceLabel(a, names),
    channels: parseJsonArray(a.channels),
    channelLabels: parseJsonArray(a.channels).map((c) => ANNOUNCEMENT_CHANNEL_LABELS[c as AnnouncementChannel] ?? c),
    status: a.status,
    statusLabel: ANNOUNCEMENT_STATUS_LABELS[a.status],
    publishAt: a.publish_at,
    sentAt: a.sent_at,
    recipientsTotal: a.recipients_total,
    lineSent: a.line_sent,
    lineFailed: a.line_failed,
    mailSent: a.mail_sent,
    mailFailed: a.mail_failed,
    screenRead: reads.read,
    screenTotal: reads.total,
    lastError: a.last_error,
    createdByName: a.created_by_name,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

function parseInput(body: Record<string, unknown>): { input: AnnouncementInput } | { error: string } {
  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  if (!subject) return { error: '件名を入力してください' };
  if (subject.length > SUBJECT_MAX) return { error: `件名は${SUBJECT_MAX}文字以内で入力してください` };
  const text = typeof body.body === 'string' ? body.body.trim() : '';
  if (!text) return { error: '本文を入力してください' };
  if (text.length > BODY_MAX) return { error: `本文は${BODY_MAX}文字以内で入力してください` };
  const audienceKind = typeof body.audienceKind === 'string' && (ANNOUNCEMENT_AUDIENCES as readonly string[]).includes(body.audienceKind) ? (body.audienceKind as AnnouncementAudience) : 'all';
  const audiencePlans = Array.isArray(body.audiencePlans) ? body.audiencePlans.filter((p): p is string => typeof p === 'string' && (ANNOUNCEMENT_PLANS as readonly string[]).includes(p)) : [];
  const audienceTenantIds = Array.isArray(body.audienceTenantIds) ? body.audienceTenantIds.filter((t): t is string => typeof t === 'string' && t.length > 0).slice(0, 500) : [];
  if (audienceKind === 'plan' && audiencePlans.length === 0) return { error: 'プランを 1 つ以上選んでください' };
  if (audienceKind === 'tenants' && audienceTenantIds.length === 0) return { error: '契約先を 1 つ以上選んでください' };
  const channels = Array.isArray(body.channels) ? body.channels.filter((c): c is AnnouncementChannel => typeof c === 'string' && (ANNOUNCEMENT_CHANNELS as readonly string[]).includes(c)) : [];
  if (channels.length === 0) return { error: '送り方を 1 つ以上選んでください' };
  let publishAt: string | null = null;
  if (typeof body.publishAt === 'string' && body.publishAt.trim()) {
    const parsed = Date.parse(body.publishAt);
    if (Number.isNaN(parsed)) return { error: '公開日時の形式が正しくありません' };
    publishAt = japanCalendar(new Date(parsed)).toISOString().replace('Z', '+09:00');
  }
  return { input: { subject, body: text, audienceKind, audiencePlans, audienceTenantIds, channels, publishAt } };
}

async function audit(c: Context<Env>, action: 'announcement.create' | 'announcement.send' | 'announcement.delete' | 'notice_line_account.change', detail: Record<string, unknown>) {
  const staff = c.get('staff');
  await recordPlatformAudit(dbFor(c.env), { staffId: staff.id, staffName: staff.name, action, detail, ip: clientIp(c), visibleToTenant: false });
}

// ---------------------------------------------------------------------------
// 契約者専用LINE の設定
// ---------------------------------------------------------------------------

opsAnnouncements.get('/api/ops/notice-line-account', async (c) => {
  const db = dbFor(c.env);
  const current = await getPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY);
  const accounts = (await getLineAccounts(db)).filter((a) => (a.tenant_id ?? DEFAULT_TENANT_ID) === DEFAULT_TENANT_ID && !a.archived_at);
  const notice = await loadNoticeLineAccount(c.env);
  const liveName = notice ? (await fetchBotProfile(notice.channelAccessToken)).displayName?.trim() : null;
  const linked = await countNoticeLinkedStaff(db, DEFAULT_TENANT_ID);
  return c.json({
    success: true,
    data: {
      currentId: current,
      current: notice ? { id: notice.id, name: liveName || notice.name, basicId: notice.basicId, addFriendUrl: notice.addFriendUrl } : null,
      candidates: accounts.map((a) => ({ id: a.id, name: a.id === notice?.id && liveName ? liveName : a.name, basicId: a.line_basic_id })),
      linked,
    },
  });
});

opsAnnouncements.put('/api/ops/notice-line-account', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const db = dbFor(c.env);
  const body = await c.req.json<{ lineAccountId?: unknown }>().catch(() => null);
  const id = typeof body?.lineAccountId === 'string' && body.lineAccountId ? body.lineAccountId : null;
  if (id) {
    const account = (await getLineAccounts(db)).find((a) => a.id === id);
    if (!account || (account.tenant_id ?? DEFAULT_TENANT_ID) !== DEFAULT_TENANT_ID || account.archived_at) {
      return inputError(c, { success: false, error: '運営会社に登録されたアカウントから選んでください' }, 400, ["lineAccountId"]);
    }
  }
  const before = await getPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY);
  await setPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY, id, c.get('staff').id);
  await audit(c, 'notice_line_account.change', { from: before, to: id });
  return c.json({ success: true, data: { currentId: id } });
});

/** 契約者向け通知専用LINE。LIFFやLINE Loginを作らず、Messaging APIの資格情報だけで接続する。 */
opsAnnouncements.post('/api/ops/notice-line-account/connect', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  if (!await sensitiveStepUpSatisfied(c, 'line_account.connect')) {
    return stepUpRequiredResponse(c, 'LINEの接続には本人確認が必要です');
  }
  const body = await c.req.json<{ channelId?: unknown; channelSecret?: unknown; basicId?: unknown }>().catch(() => null);
  const channelId = typeof body?.channelId === 'string' ? body.channelId.trim() : '';
  const channelSecret = typeof body?.channelSecret === 'string' ? body.channelSecret.trim() : '';
  const basicId = typeof body?.basicId === 'string' ? body.basicId.trim() : '';
  if (!/^\d{6,30}$/.test(channelId) || !channelSecret || channelSecret.length > 200 || !/^@[A-Za-z0-9_-]{3,40}$/.test(basicId)) {
    return inputError(c, { success: false, error: 'チャネルID、チャネルシークレット、LINEの@IDを確認してください' }, 422, ['channelId', 'channelSecret', 'basicId']);
  }
  const db = dbFor(c.env);
  if (await db.prepare('SELECT id FROM line_accounts WHERE channel_id = ?').bind(channelId).first()) {
    return c.json({ success: false, error: 'このMessaging APIチャネルは登録済みです' }, 409);
  }
  const base = (c.env.WORKER_PUBLIC_URL || c.env.WORKER_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  let prepared: Awaited<ReturnType<typeof prepareNoticeLineConnection>>;
  try {
    prepared = await prepareNoticeLineConnection({ channelId, channelSecret, expectedBasicId: basicId, webhookUrl: expectedWebhookUrl(base, channelId) });
  } catch (error) {
    const messages: Record<NoticeLineConnectError['code'], string> = {
      credentials: 'Messaging APIのチャネルIDとシークレットを確認してください',
      profile: 'LINE公式アカウントの情報を取得できませんでした',
      identity: '入力した@IDとMessaging APIの公式アカウントが一致しません',
      webhook_in_use: '別のWebhook URLが設定されています。接続先を確認してください',
      webhook_inactive: 'LINE DevelopersでWebhookの利用をONにしてから再試行してください',
      webhook_test: 'Webhookの受信確認に失敗しました。設定を確認して再試行してください',
    };
    return c.json({ success: false, error: error instanceof NoticeLineConnectError ? messages[error.code] : 'LINEへの接続を確認できませんでした' }, 400);
  }
  let account: Awaited<ReturnType<typeof createLineAccount>> | null = null;
  const before = await getPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY);
  let assigned = false;
  try {
    account = await createLineAccount(db, {
      channelId, channelSecret, channelAccessToken: prepared.accessToken,
      name: prepared.profile.displayName, role: 'platform_notice',
      tenantId: DEFAULT_TENANT_ID, createdByStaffId: c.get('staff').id,
      lineDisplayName: prepared.profile.displayName,
      linePictureUrl: prepared.profile.pictureUrl,
      lineBasicId: prepared.profile.basicId,
      lineProfileSyncedAt: jstNow(),
    }, c.env.LINE_CREDENTIAL_ENCRYPTION_KEY);
    await setPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY, account.id, c.get('staff').id);
    assigned = true;
    await audit(c, 'notice_line_account.change', { operation: 'connect', accountId: account.id, basicId, channelId });
  } catch (error) {
    if (assigned) await setPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY, before, c.get('staff').id).catch(() => undefined);
    if (account) await deleteUncommittedLineAccount(db, account.id).catch(() => undefined);
    if (error instanceof CredentialEncryptionKeyError) return c.json({ success: false, error: 'LINE資格情報の暗号鍵が未設定です' }, 503);
    throw error;
  }
  return c.json({ success: true, data: { accountId: account.id, name: account.name, basicId: prepared.profile.basicId } }, 201);
});

// ---------------------------------------------------------------------------
// お知らせ
// ---------------------------------------------------------------------------

opsAnnouncements.get('/api/ops/announcements', async (c) => {
  const db = dbFor(c.env);
  const rows = await listPlatformAnnouncements(db);
  const data = await Promise.all(rows.map((a) => serialize(db, a)));
  const linked = await countNoticeLinkedStaff(db, DEFAULT_TENANT_ID);
  return c.json({ success: true, data, linked, noticeLineConfigured: (await getPlatformSetting(db, NOTICE_LINE_ACCOUNT_KEY)) !== null });
});

opsAnnouncements.post('/api/ops/announcements/preview', inputJsonBoundary(), async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const audienceKind = typeof body.audienceKind === 'string' && (ANNOUNCEMENT_AUDIENCES as readonly string[]).includes(body.audienceKind) ? (body.audienceKind as AnnouncementAudience) : 'all';
  const plans = Array.isArray(body.audiencePlans) ? body.audiencePlans.filter((p): p is string => typeof p === 'string') : [];
  const tenantIds = Array.isArray(body.audienceTenantIds) ? body.audienceTenantIds.filter((t): t is string => typeof t === 'string') : [];
  const preview = await previewAudience(c.env, { audienceKind, plans, tenantIds });
  return c.json({ success: true, data: preview });
});

/*
 * 作成ボタンの二重押し・通信再送で同じお知らせが2件できないよう、
 * Idempotency-Key を行IDにする（broadcasts と同じ決めごと）。キーが無い
 * 従来の呼び出しはそのまま作る。同じキーで内容が違う再送は取り違えなので
 * 409 で止める。再送の返しは送り直さず保存済みを返す。
 */
function sameAnnouncementRequest(existing: PlatformAnnouncement, input: AnnouncementInput, status: 'draft' | 'scheduled'): boolean {
  return existing.subject === input.subject
    && existing.body === input.body
    && existing.audience_kind === input.audienceKind
    && existing.status === status
    && (existing.publish_at ?? null) === (input.publishAt ?? null)
    && JSON.stringify(parseJsonArray(existing.audience_plans)) === JSON.stringify(input.audiencePlans)
    && JSON.stringify(parseJsonArray(existing.audience_tenant_ids)) === JSON.stringify(input.audienceTenantIds)
    && JSON.stringify(parseJsonArray(existing.channels)) === JSON.stringify(input.channels);
}

opsAnnouncements.post('/api/ops/announcements', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const db = dbFor(c.env);
  const staff = c.get('staff');
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return inputError(c, { success: false, error: '内容を読み取れませんでした' }, 400, []);
  const parsed = parseInput(body);
  if ('error' in parsed) return inputError(c, { success: false, error: parsed.error }, 400, ["subject","body","audienceKind","audiencePlans","audienceTenantIds","channels","publishAt"]);
  const mode = body.mode === 'schedule' ? 'schedule' : body.mode === 'send' ? 'send' : 'draft';
  if (mode === 'schedule' && !parsed.input.publishAt) return inputError(c, { success: false, error: '配信を予約するには公開日時を入れてください' }, 400, ["mode","subject","body","audienceKind","audiencePlans","audienceTenantIds","channels","publishAt"]);
  if (parsed.input.channels.includes('line') && mode !== 'draft' && !(await loadNoticeLineAccount(c.env))) {
    return c.json({ success: false, error: '契約者専用LINEのアカウントが未設定です。メンバー管理の「運営の情報」で指定してください' }, 409);
  }
  const rawKey = c.req.header('Idempotency-Key')?.trim() || null;
  if (rawKey !== null && !isValidIdempotencyKey(rawKey)) {
    return inputError(c, { success: false, error: '再実行キーの形式が正しくありません' }, 400, []);
  }
  const status = mode === 'schedule' ? 'scheduled' : 'draft';
  if (rawKey) {
    const existing = await getPlatformAnnouncement(db, rawKey);
    if (existing) {
      if (!sameAnnouncementRequest(existing, parsed.input, status)) {
        return c.json({ success: false, code: 'IDEMPOTENCY_CONFLICT', error: '同じ再実行キーが別の内容に使われています' }, 409);
      }
      c.header('Idempotency-Replayed', 'true');
      return c.json({ success: true, duplicate: true, data: await serialize(db, existing) }, 200);
    }
  }
  let created: PlatformAnnouncement;
  try {
    created = await createPlatformAnnouncement(db, {
      ...parsed.input, status, createdByStaffId: staff.id, createdByName: staff.name,
      ...(rawKey ? { id: rawKey } : {}),
    });
  } catch (error) {
    // 並行した再送が先に作ったときだけ保存済みを返す。それ以外は投げ直す。
    const existing = rawKey ? await getPlatformAnnouncement(db, rawKey) : null;
    if (!existing) throw error;
    if (!sameAnnouncementRequest(existing, parsed.input, status)) {
      return c.json({ success: false, code: 'IDEMPOTENCY_CONFLICT', error: '同じ再実行キーが別の内容に使われています' }, 409);
    }
    c.header('Idempotency-Replayed', 'true');
    return c.json({ success: true, duplicate: true, data: await serialize(db, existing) }, 200);
  }
  await audit(c, 'announcement.create', { id: created.id, mode, channels: parsed.input.channels, audienceKind: parsed.input.audienceKind });
  if (mode === 'send') {
    if (!(await markAnnouncementSending(db, created.id))) return c.json({ success: false, error: '送信の準備に失敗しました' }, 409);
    const result = await deliverAnnouncement(c.env, (await getPlatformAnnouncement(db, created.id))!);
    await audit(c, 'announcement.send', { id: created.id, ...result });
  }
  return c.json({ success: true, data: await serialize(db, (await getPlatformAnnouncement(db, created.id))!) }, 201);
});

opsAnnouncements.put('/api/ops/announcements/:id', requirePlatformAdminWrite(), inputJsonBoundary(), async (c) => {
  const db = dbFor(c.env);
  const existing = await getPlatformAnnouncement(db, c.req.param('id'));
  if (!existing) return c.json({ success: false, error: 'お知らせが見つかりません' }, 404);
  if (existing.status !== 'draft' && existing.status !== 'scheduled') return c.json({ success: false, error: '配信済みのお知らせは変えられません' }, 409);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return inputError(c, { success: false, error: '内容を読み取れませんでした' }, 400, []);
  const parsed = parseInput(body);
  if ('error' in parsed) return inputError(c, { success: false, error: parsed.error }, 400, ["subject","body","audienceKind","audiencePlans","audienceTenantIds","channels","publishAt"]);
  const mode = body.mode === 'schedule' ? 'schedule' : body.mode === 'send' ? 'send' : 'draft';
  if (mode === 'schedule' && !parsed.input.publishAt) return inputError(c, { success: false, error: '配信を予約するには公開日時を入れてください' }, 400, ["mode","subject","body","audienceKind","audiencePlans","audienceTenantIds","channels","publishAt"]);
  if (parsed.input.channels.includes('line') && mode !== 'draft' && !(await loadNoticeLineAccount(c.env))) {
    return c.json({ success: false, error: '契約者専用LINEのアカウントが未設定です。メンバー管理の「運営の情報」で指定してください' }, 409);
  }
  /*
   * 古い画面からの保存は止めて最新を見せる。版（expectedUpdatedAt）が
   * 送られてきたときだけ照合し、合わなければ最新の件名つきで409にする。
   * 送られてこない従来の呼び出しはそのまま通す。
   */
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : null;
  if (expectedUpdatedAt !== null && existing.updated_at !== expectedUpdatedAt) {
    return c.json({
      success: false, code: 'VERSION_CONFLICT',
      error: 'ほかの人が先に保存しました。一覧を読み直してから、もう一度保存してください。',
      data: { latest: await serialize(db, existing) },
    }, 409);
  }
  const updated = await updatePlatformAnnouncement(db, existing.id, { ...parsed.input, status: mode === 'schedule' ? 'scheduled' : 'draft' }, expectedUpdatedAt);
  if (!updated) {
    const fresh = await getPlatformAnnouncement(db, existing.id);
    if (!fresh) return c.json({ success: false, error: 'お知らせが見つかりません' }, 404);
    if (fresh.status !== 'draft' && fresh.status !== 'scheduled') {
      return c.json({ success: false, error: '配信済みのお知らせは変えられません' }, 409);
    }
    return c.json({
      success: false, code: 'VERSION_CONFLICT',
      error: 'ほかの人が先に保存しました。一覧を読み直してから、もう一度保存してください。',
      data: { latest: await serialize(db, fresh) },
    }, 409);
  }
  if (mode === 'send') {
    if (!(await markAnnouncementSending(db, updated.id))) return c.json({ success: false, error: '送信の準備に失敗しました' }, 409);
    const result = await deliverAnnouncement(c.env, (await getPlatformAnnouncement(db, updated.id))!);
    await audit(c, 'announcement.send', { id: updated.id, ...result });
  }
  return c.json({ success: true, data: await serialize(db, (await getPlatformAnnouncement(db, updated.id))!) });
});

opsAnnouncements.delete('/api/ops/announcements/:id', requirePlatformAdminWrite(), async (c) => {
  const db = dbFor(c.env);
  const existing = await getPlatformAnnouncement(db, c.req.param('id'));
  if (!existing) return c.json({ success: false, error: 'お知らせが見つかりません' }, 404);
  const ok = await deletePlatformAnnouncement(db, existing.id);
  if (!ok) return c.json({ success: false, error: '配信済みのお知らせは削除できません' }, 409);
  await audit(c, 'announcement.delete', { id: existing.id, subject: existing.subject });
  return c.json({ success: true, data: null });
});
