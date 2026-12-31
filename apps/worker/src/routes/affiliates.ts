import { buildCursorListResponse, listQueryNumber } from '../lib/list-paging.js';
import { serializeAffiliate } from './affiliate-serialization.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { FolderAssignmentError } from '@line-crm/db';
import {
  getAffiliates,
  getAffiliateById,
  getAffiliateByCode,
  createAffiliate,
  createAffiliateWithRandomCode,
  createAffiliateLink,
  updateAffiliate,
  recordAffiliateClick,
  getAffiliateReport,
  getAffiliateReportV2,
  getFriendById,
  getFriendJourney,
  getAffiliateByFriendId,
  getAffiliateJourneys,
  getAffiliatePaymentSummaries,
  getAffiliateArchiveImpact,
  updateAffiliateLifecycle,
  previewAffiliateSettlement,
  confirmAffiliateSettlement,
  listAffiliateSettlementRecords,
  getStatementNoticeState,
  listStatementExtensions,
  statementLinkState,
  blockedStatementLink,
  statementFileState,
  listAffiliateLinks,
  listAffiliateOffers,
  type AffiliateScope,
  type UpdateAffiliateInput,
} from '@line-crm/db';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { fail } from '../lib/fail.js';

import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { IDENTITY_KEY_SQL } from '../lib/identity-key.js';
import { resolveLinkBaseUrl } from '../lib/link-base-url.js';
import type { Env } from '../worker-env.js';
import { auditLog } from '../lib/audit-log.js';
import { requireRole } from '../middleware/role-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { currentStatementNotice, statementExtensionProblem } from '../services/affiliate-notifier.js';

const affiliates = new Hono<Env>();

async function getAffiliateScope(c: Context<Env>) {
  const visible = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  const scope: AffiliateScope = {
    tenantId: c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID,
    allowedLineAccountIds: visible.allowedAccountIds,
    includeUnassigned: visible.canSeeUnassigned,
  };
  return { visible, scope };
}

function accountVisible(
  lineAccountId: string | null | undefined,
  visible: { allowedAccountIds: string[]; canSeeUnassigned: boolean },
): boolean {
  return lineAccountId == null
    ? visible.canSeeUnassigned
    : visible.allowedAccountIds.includes(lineAccountId);
}

/**
 * 紹介者の成績・動線の参照に付ける権限検査（ 点検中9）。
 *
 * 成果地点側の `conversionPermission('view')` と同じ考えで、見るだけの人にも
 * 鍵（`affiliate.report.view`、精算口と共通）で開ける。owner・admin は素通し。
 */
function affiliateReportPermission(): MiddlewareHandler<Env> {
  return async (c, next) => {
    const staff = c.get('staff');
    if (!staff || (staff.role === 'staff' && !staff.permissionKeys?.includes('affiliate.report.view'))) {
      return c.json({ success: false, error: 'この操作を行う権限がありません' }, 403);
    }
    await next();
  };
}

/**
 * 報酬率の範囲検査（ 点検中2）。
 *
 * 100超をそのまま保存すると報酬計算（revenue*rate/100）が膨らむ。
 * 省略時はDB既定（0）を使うので undefined は通す。
 */
function commissionRateError(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    return '報酬率は0から100の間で入力してください';
  }
  return null;
}

/**
 * 支払いの取り決めを検証して取り出す。送られた項目だけを含める。
 *
 * メールアドレスの形は「@ が1つある」程度しか見ない。厳密に弾こうとすると
 * 正しいアドレスまで弾く方が起きやすく、ここでの目的は打ち間違いに
 * 気づかせることだから。
 */
function readAffiliateSettlement(
  body: Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const out: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);

  if (has('email')) {
    const raw = body.email;
    if (raw === null || raw === '' || raw === undefined) {
      out.email = null;
    } else if (typeof raw !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim())) {
      return { ok: false, error: 'email must be a valid address' };
    } else {
      out.email = raw.trim();
    }
  }
  if (has('holdDays')) {
    const raw = body.holdDays;
    if (raw === null || raw === '' || raw === undefined) {
      out.hold_days = null;
    } else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 365) {
        return { ok: false, error: 'holdDays must be an integer between 0 and 365' };
      }
      out.hold_days = n;
    }
  }
  if (has('payoutCycle')) {
    const raw = body.payoutCycle;
    if (raw === null || raw === '' || raw === undefined) {
      out.payout_cycle = null;
    } else if (typeof raw !== 'string' || raw.length > 100) {
      return { ok: false, error: 'payoutCycle must be 100 characters or fewer' };
    } else {
      out.payout_cycle = raw.trim();
    }
  }
  if (has('notifyOnConversion')) {
    out.notify_on_conversion = body.notifyOnConversion === true ? 1 : 0;
  }
  return { ok: true, value: out };
}

// GET /api/affiliates - list all
affiliates.get('/api/affiliates', async (c) => {
  try {
    const accountId = c.req.query('accountId') ?? c.req.query('lineAccountId');
    if (!accountId || (c.req.query('lineAccountId') && c.req.query('lineAccountId') !== accountId)) {
      return inputError(c, { success: false, error: 'LINE公式アカウントを1つ選んでください', code: 'ACCOUNT_REQUIRED' }, 400, ['accountId']);
    }
    const { visible, scope } = await getAffiliateScope(c);
    if (!visible.allowedAccountIds.includes(accountId)) {
      return c.json({ success: false, error: 'このアカウントを閲覧する権限がありません' }, 403);
    }
    const items = await getAffiliates(c.env.DB, {
      ...scope, allowedLineAccountIds: [accountId], includeUnassigned: false,
    });
    return c.json({ success: true, data: items.map(serializeAffiliate) });
  } catch (err) {
    throw err;
  }
});

// 支払済み台帳はまだ無いため、承認済み報酬と保留期間内の金額だけを返す。
affiliates.get('/api/affiliate-payments', requireRole('owner', 'admin'), async (c) => {
  try {
    const lineAccountId = c.req.query('lineAccountId');
    if (!lineAccountId) {
      return c.json({ success: false, error: 'LINE公式アカウントを選んでください' }, 400);
    }
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    if (!scope.allowedAccountIds.includes(lineAccountId)) {
      return c.json({ success: false, error: '支払い履歴が見つかりません' }, 404);
    }
    const tenantId = c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID;
    const items = await getAffiliatePaymentSummaries(c.env.DB, lineAccountId, tenantId);
    return c.json({
      success: true,
      data: items,
      limitations: {
        payoutHistory: false,
        settlementHistory: true,
        bankDestination: false,
        settlementSchedule: false,
      },
    });
  } catch (err) {
    throw err;
  }
});

// GET /api/affiliates/:id/archive-impact - 停止・アーカイブ前の影響確認
affiliates.get('/api/affiliates/:id/archive-impact', requireRole('owner', 'admin'), async (c) => {
  try {
    const { scope } = await getAffiliateScope(c);
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
    if (!affiliate?.line_account_id) {
      return c.json({ success: false, error: '紹介者が見つかりません' }, 404);
    }
    const impact = await getAffiliateArchiveImpact(c.env.DB, {
      tenantId: scope.tenantId,
      affiliateId: affiliate.id,
      lineAccountId: affiliate.line_account_id,
    });
    if (!impact) return c.json({ success: false, error: '紹介者が見つかりません' }, 404);
    return c.json({ success: true, data: impact });
  } catch (err) {
    throw err;
  }
});

// POST /api/affiliates/:id/archive - 記録を残したまま紹介を止める
affiliates.post('/api/affiliates/:id/archive', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  auditLog(c, 'affiliate.archive', { kind: 'affiliate', id: c.req.param('id') });
  try {
    const { scope } = await getAffiliateScope(c);
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
    if (!affiliate?.line_account_id) {
      return c.json({ success: false, error: '紹介者が見つかりません' }, 404);
    }
    const body = await c.req.json<{
      mode?: unknown;
      confirmationName?: unknown;
      requireNoPendingConversions?: unknown;
    }>();
    if (body.mode !== 'pause' && body.mode !== 'archive') {
      return inputError(c, { success: false, error: '停止方法を選んでください' }, 400, ["mode"]);
    }
    if (body.requireNoPendingConversions !== undefined && typeof body.requireNoPendingConversions !== 'boolean') {
      return inputError(c, { success: false, error: '承認待ち確認の指定が不正です' }, 400, ["requireNoPendingConversions"]);
    }
    if (body.mode === 'archive' && body.confirmationName !== affiliate.name) {
      return inputError(c, { success: false, error: '確認用の名前が一致しません' }, 400, ["mode","confirmationName"]);
    }
    const updated = await updateAffiliateLifecycle(c.env.DB, {
      tenantId: scope.tenantId,
      affiliateId: affiliate.id,
      lineAccountId: affiliate.line_account_id,
      lifecycle: body.mode === 'pause' ? 'paused' : 'archived',
      requireNoPendingConversions: body.mode === 'pause' && body.requireNoPendingConversions === true,
    });
    if (updated === false) return c.json({ success: false, error: '紹介者が見つかりません' }, 404);
    if (typeof updated === 'object' && !updated.ok) {
      if (updated.reason === 'archived') {
        return c.json({
          success: false,
          code: 'AFFILIATE_ALREADY_ARCHIVED',
          error: 'この紹介者はすでにアーカイブされています',
        }, 409);
      }
      return c.json({
        success: false,
        code: 'PENDING_CONVERSIONS_EXIST',
        error: `承認待ちの成果が ${updated.pendingConversions} 件あるため止めていません`,
        data: { pendingConversions: updated.pendingConversions },
      }, 409);
    }
    return c.json({
      success: true,
      data: {
        affiliateId: affiliate.id,
        lifecycle: body.mode === 'pause' ? 'paused' : 'archived',
        recordsPreserved: true,
      },
    });
  } catch (err) {
    throw err;
  }
});

// GET /api/affiliate-payments/:id/preview - 支払い確定前の固定内容
affiliates.get('/api/affiliate-payments/:id/preview', requireRole('owner', 'admin'), async (c) => {
  try {
    const lineAccountId = c.req.query('lineAccountId');
    if (!lineAccountId) {
      return c.json({ success: false, error: 'LINE公式アカウントを選んでください' }, 400);
    }
    const { visible, scope } = await getAffiliateScope(c);
    if (!visible.allowedAccountIds.includes(lineAccountId)) {
      return c.json({ success: false, error: '支払い情報が見つかりません' }, 404);
    }
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope, { includeDeleted: true });
    if (!affiliate) {
      // 紹介者の行ごと消していた時期の控えは、同じ会社・店の締めに残る本人の番号だけで照合する。
      const retained = await c.env.DB.prepare(`SELECT 1 AS found FROM affiliate_settlement_lines sl JOIN affiliate_settlements s ON s.id=sl.settlement_id
        WHERE s.organization_id=? AND s.line_account_id=? AND COALESCE(sl.affiliate_id,sl.affiliate_id_history)=? AND sl.status='included'
        AND NOT EXISTS(SELECT 1 FROM affiliates a WHERE a.id=COALESCE(sl.affiliate_id,sl.affiliate_id_history)) LIMIT 1`).bind(scope.tenantId,lineAccountId,c.req.param('id')).first();
      if (retained) return c.json({success:true,data:{affiliateId:c.req.param('id'),affiliateName:'削除済みの紹介者',code:`deleted-affiliate:${c.req.param('id')}`,amount:0,conversionCount:0,breakdown:[],retainedNameAccess:!c.get('staff')?.readOnly && !c.get('impersonation'),retainedName:null}});
    }
    if (!affiliate || affiliate.line_account_id !== lineAccountId) {
      return c.json({ success: false, error: '支払い情報が見つかりません' }, 404);
    }
    const preview = await previewAffiliateSettlement(c.env.DB, {
      tenantId: scope.tenantId,
      affiliateId: affiliate.id,
      lineAccountId,
    });
    if (!preview) return c.json({ success: false, error: '支払い情報が見つかりません' }, 404);
    const { entries: _entries, ...data } = preview;
    const staff=c.get('staff');
    const allowed=!!staff && ['owner','admin'].includes(staff.role) && !staff.readOnly && !c.get('impersonation');
    let retainedName:string|null=null;
    if(allowed && affiliate.code?.startsWith('deleted-affiliate:')) {
      const row=await c.env.DB.prepare(`SELECT json_extract(snapshot_json,'$.affiliateName') AS name FROM affiliate_statements WHERE organization_id=? AND line_account_id=? AND COALESCE(affiliate_id,affiliate_id_history)=? AND json_valid(snapshot_json) AND trim(COALESCE(json_extract(snapshot_json,'$.affiliateName'),'')) NOT IN ('','削除済みの紹介者') ORDER BY created_at DESC LIMIT 1`).bind(scope.tenantId,lineAccountId,affiliate.id).first<{name:string|null}>();
      retainedName=row?.name||null;
      auditLog(c,'affiliate.retained_name.view',{kind:'affiliate',id:affiliate.id});
    }
    return c.json({ success: true, data: {...data,retainedNameAccess:allowed,...(allowed?{retainedName}:{})} });
  } catch (err) {
    throw err;
  }
});

// GET /api/affiliate-payments/:id/settlements - 確定済みの支払いと、明細・知らせの状態（読むだけ）
affiliates.get('/api/affiliate-payments/:id/settlements', requireRole('owner', 'admin'), async (c) => {
  const lineAccountId = c.req.query('lineAccountId');
  if (!lineAccountId) return fail(c, 400, 'LINE公式アカウントを選んでください');
  const settlementKey = c.req.query('settlementKey');
  if (settlementKey !== undefined && (settlementKey.length < 8 || settlementKey.length > 200)) {
    return fail(c, 400, '確定の操作を確認できません。読み直してください');
  }
  const { visible, scope } = await getAffiliateScope(c);
  if (!visible.allowedAccountIds.includes(lineAccountId)) return fail(c, 404, '支払い情報が見つかりません');
  const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope, { includeDeleted: true });
  if (!affiliate || affiliate.line_account_id !== lineAccountId) return fail(c, 404, '支払い情報が見つかりません');
  const { items, truncated } = await listAffiliateSettlementRecords(c.env.DB, {
    tenantId: scope.tenantId, lineAccountId, affiliateId: affiliate.id, settlementKey,
  });
  const nowMs = Date.now();
  const extensions = await listStatementExtensions(c.env.DB, { tenantId: scope.tenantId, lineAccountId, affiliateId: affiliate.id });
  const isExpired = (item: (typeof items)[number]) => Boolean(item.statement?.stored && statementLinkState(item.statement.expiresAt, nowMs) === 'expired');
  // 店の設定と友だちのつながりはこの人の全部の明細で同じなので、1回だけ見る。明細ごとの理由は、押した時に確かめる。
  const sample = items.find(isExpired)?.statement;
  const problem = sample
    ? await statementExtensionProblem({ env: c.env, lineAccountId, affiliateId: affiliate.id, statementId: sample.id, expiresAt: sample.expiresAt! })
    : null;
  const extendBlocked = problem === 'unopenable' ? null : problem;
  const data = await Promise.all(items.map(async (item) => {
    if (!item.statement) return item;
    const { stored, ...statement } = item.statement;
    const notice = await getStatementNoticeState(c.env.DB, {
      idempotencyKey: (await currentStatementNotice(c.env.DB, item.statement.id)).key,
      retained: !!await c.env.DB.prepare(`SELECT 1 FROM affiliate_statements WHERE id=? AND request_fingerprint='retained' AND idempotency_key='retained-statement:' || COALESCE(affiliate_id,affiliate_id_history) || ':' || settlement_id`).bind(item.statement.id).first(),
    });
    const statementState = statementFileState({
      fileChecksum: stored ? 'stored' : null, createdAt: statement.createdAt, noticePending: notice.pending, nowMs,
    });
    if (statementState !== 'ready') return { ...item, statement, statementState };
    const blocked = blockedStatementLink(notice.status, statement.expiresAt, nowMs);
    const extension = extensions.get(statement.id);
    return {
      ...item, statement, statementState,
      notificationStatus: notice.status, notificationRetryable: notice.retryable && !blocked, notificationRecorded: notice.recorded,
      ...(blocked ? { statementLinkState: blocked } : {}),
      ...(isExpired(item) ? { statementExpired: true, ...(extendBlocked ? { statementExtendBlocked: extendBlocked } : {}) } : {}),
      ...(extension?.until === statement.expiresAt ? { statementExtendedAt: extension.at } : {}),
    };
  }));
  return c.json({ success: true, data: { items: data, truncated } });
});

// POST /api/affiliate-payments/:id/confirm - 承認済み報酬を追記台帳へ固定する
affiliates.post('/api/affiliate-payments/:id/confirm', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  auditLog(c, 'affiliate.settlement.close', { kind: 'affiliate', id: c.req.param('id') });
  try {
    const body = await c.req.json<{
      lineAccountId?: unknown;
      expectedAmount?: unknown;
      idempotencyKey?: unknown;
      targetVersion?: unknown;
    }>();
    if (typeof body.lineAccountId !== 'string' || !body.lineAccountId) {
      return inputError(c, { success: false, error: 'LINE公式アカウントを選んでください' }, 400, ["lineAccountId"]);
    }
    if (!Number.isInteger(body.expectedAmount) || Number(body.expectedAmount) < 0) {
      return inputError(c, { success: false, error: '確定額が正しくありません' }, 400, ["expectedAmount"]);
    }
    if (typeof body.idempotencyKey !== 'string' || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 200) {
      return inputError(c, { success: false, error: 'もう一度、確定内容を開き直してください' }, 400, []);
    }
    // 版が無い送信は、何を見て押したかを確かめられない。何も確定せずに断る。
    if (typeof body.targetVersion !== 'string' || !/^[0-9a-f]{64}$/.test(body.targetVersion)) {
      return inputError(c, { success: false, code: 'TARGET_VERSION_REQUIRED', error: '画面が古くなっているため確定していません。画面を読み直してください' }, 400, []);
    }
    const { visible, scope } = await getAffiliateScope(c);
    if (!visible.allowedAccountIds.includes(body.lineAccountId)) {
      return c.json({ success: false, error: '支払い情報が見つかりません' }, 404);
    }
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope, { includeDeleted: true });
    if (!affiliate || affiliate.line_account_id !== body.lineAccountId) {
      return c.json({ success: false, error: '支払い情報が見つかりません' }, 404);
    }

    const result = await confirmAffiliateSettlement(c.env.DB, {
      tenantId: scope.tenantId,
      lineAccountId: body.lineAccountId,
      affiliateId: affiliate.id,
      actorId: c.get('staff').id,
      idempotencyKey: body.idempotencyKey,
      expectedAmount: Number(body.expectedAmount),
      expectedTargetVersion: body.targetVersion,
    });
    if (result.kind === 'not_found') {
      return c.json({ success: false, error: '支払い情報が見つかりません' }, 404);
    }
    if (result.kind === 'carry_pending') {
      return c.json({ success: false, code: 'SETTLEMENT_CARRY_PENDING', error: '前に締めた報酬の差し引きが残っています。「月次で締める」から確定してください。' }, 409);
    }
    if (result.kind === 'rewards_unsynced') {
      return c.json({ success: false, code: 'SETTLEMENT_REWARDS_UNSYNCED', error: '報酬の記録を確かめています。少し待ってから、もう一度お試しください。' }, 409);
    }
    if (result.kind === 'empty') {
      return c.json({ success: false, code: 'NOTHING_TO_SETTLE', error: '確定できる報酬はありません' }, 409);
    }
    if (result.kind === 'changed') {
      return c.json({ success: false, code: 'SETTLEMENT_CHANGED', error: '確定する対象が変わりました。内容を読み直してください' }, 409);
    }
    if (result.kind === 'idempotency_conflict') {
      return c.json({ success: false, code: 'IDEMPOTENCY_CONFLICT', error: '同じ再実行キーが別の入力に使われています' }, 409);
    }
    return c.json({ success: true, data: result }, result.kind === 'created' ? 201 : 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint failed/i.test(message)) {
      return c.json({ success: false, code: 'SETTLEMENT_CHANGED', error: '別の操作で確定済みです。内容を読み直してください' }, 409);
    }
    throw err;
  }
});

// GET /api/affiliates/:id - get single
affiliates.get('/api/affiliates/:id', async (c) => {
  try {
    const { scope } = await getAffiliateScope(c);
    const item = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
    if (!item) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    return c.json({ success: true, data: serializeAffiliate(item) });
  } catch (err) {
    throw err;
  }
});

// 友だち指定の作成は推測しにくいコードを生成し、DB の部分 UNIQUE で1対1を守る。表示には友だちの表示名を使い、初期リンク発行は既定 true とする。OSS の互換用の明示コードは4文字以上の英数字を受け付ける。
const CODE_RE = /^[A-Za-z0-9]{4,}$/;

affiliates.post('/api/affiliates', requireRole('owner', 'admin'), inputJsonBoundary({"folderId":["string","null"],"name":["string"],"code":["string"],"rewardMode":["string"],"friendId":["string"],"issueInitialLink":["boolean"],"lineAccountId":["string"],"operationId":["string"],"isActive":["boolean"]}), async (c) => {
  auditLog(c, 'affiliate.create', { kind: 'affiliate' });
  try {
    const body = await c.req.json<{
      name?: string;
      folderId?: string | null;
      code?: string;
      commissionRate?: number;
      rewardMode?: 'none' | 'fixed' | 'rate';
      friendId?: string;
      issueInitialLink?: boolean;
      lineAccountId?: string;
      operationId?: string;
      // 「すぐに計測を始める」オフで登録したら最初の行から停止で作る。
      isActive?: boolean;
    }>();

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const friendId = typeof body.friendId === 'string' ? body.friendId.trim() : '';
    const requestedLineAccountId = typeof body.lineAccountId === 'string'
      ? body.lineAccountId.trim()
      : '';
    // 安定した操作UUID。commit後に応答だけ失われて再送されても、
    // packages/db 側が同じIDで既存行を回収するため二重登録にならない。
    const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
    if (operationId && (operationId.length < 8 || operationId.length > 200)) {
      return inputError(c, { success: false, error: 'もう一度、最初からやり直してください' }, 400, ["operationId"]);
    }
    const { visible, scope } = await getAffiliateScope(c);

    // 参加者を識別できるよう、name/code/friendId のいずれかを必須にする。
    if (!name && !code && !friendId) {
      return inputError(c, { success: false, error: 'name, code, or friendId is required' }, 400, ["name","code","friendId"]);
    }

    // 先に友だちを解決し、不存在なら404、名前の指定がなければ表示名を使う。
    let resolvedName = name;
    let lineAccountId = requestedLineAccountId;
    if (friendId) {
      const friend = await getFriendById(c.env.DB, friendId);
      if (!friend || !accountVisible(friend.line_account_id, visible) || !friend.line_account_id) {
        return fail(c, 404, 'FRIEND_NOT_FOUND');
      }
      if (lineAccountId && lineAccountId !== friend.line_account_id) {
        return fail(c, 404, 'FRIEND_NOT_FOUND');
      }
      lineAccountId = friend.line_account_id;
      if (!resolvedName) {
        resolvedName = (friend.display_name || 'Affiliate').trim();
      }
    }
    if (!lineAccountId && visible.allowedAccountIds.length === 1) {
      [lineAccountId] = visible.allowedAccountIds;
    }
    if (!lineAccountId) {
      return fail(c, 400, 'ACCOUNT_ID_REQUIRED', {}, ["lineAccountId"]);
    }
    if (!visible.allowedAccountIds.includes(lineAccountId)) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    if (body.rewardMode !== undefined && !['none', 'fixed', 'rate'].includes(body.rewardMode)) {
      return inputError(c, { success: false, error: 'rewardMode must be none, fixed or rate' }, 400, ["rewardMode"]);
    }
    const rateError = commissionRateError(body.commissionRate);
    if (rateError) {
      return inputError(c, { success: false, error: rateError }, 400, ["commissionRate"]);
    }

    // OSS 互換の明示コードは、友だちとの結び付けを要求しない場合だけに適用する。
    if (code && !friendId) {
      if (!CODE_RE.test(code)) {
        return inputError(c, {
            success: false,
            error: 'code must be at least 4 alphanumeric characters',
          }, 400, ["code"]);
      }
      if (!resolvedName) {
        return inputError(c, { success: false, error: 'name is required' }, 400, ["name"]);
      }
      try {
        const item = await createAffiliate(c.env.DB, {
          tenantId: scope.tenantId,
          folderId: body.folderId,
          lineAccountId,
          name: resolvedName,
          code,
          commissionRate: body.commissionRate,
        rewardMode: body.rewardMode,
          operationId: operationId || undefined,
          // 追加情報の保存が失敗しても稼働で残さない。
          isActive: body.isActive,
        });
        return c.json({ success: true, data: serializeAffiliate(item) }, 201);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(msg) && /affiliates\.code/i.test(msg)) {
          return c.json(
            { success: false, error: 'このコードは既に使われています' },
            409,
          );
        }
        throw err;
      }
    }

    // ── Random-code path (admin default) ────────────────────────────────────
    if (!resolvedName) {
      resolvedName = 'Affiliate';
    }

    let item;
    try {
      item = await createAffiliateWithRandomCode(c.env.DB, {
        tenantId: scope.tenantId,
        folderId: body.folderId,
        lineAccountId,
        name: resolvedName,
        commissionRate: body.commissionRate,
        rewardMode: body.rewardMode,
        friendId: friendId || null,
        operationId: operationId || undefined,
        // 追加情報の保存が失敗しても稼働で残さない。
        isActive: body.isActive,
      });
    } catch (err) {
      // 友だちの部分 UNIQUE による既存登録との競合を確認し、運用者向けの理由で409を返す。
      const msg = err instanceof Error ? err.message : String(err);
      if (friendId && /UNIQUE constraint failed/i.test(msg)) {
        const existing = await getAffiliateByFriendId(c.env.DB, friendId, lineAccountId);
        if (existing) {
          return c.json(
            { success: false, error: 'この友だちは既にアフィリエイターです' },
            409,
          );
        }
      }
      throw err;
    }

    // 友だちに結び付ける場合は、初期リンクの発行を既定とする。
    const shouldIssueLink =
      body.issueInitialLink !== undefined
        ? body.issueInitialLink
        : Boolean(friendId);

    // 応答だけ失われた再送は、上の operationId で同じ `item` を回収する。
    // リンク発行も同じ操作UUIDを渡し、DB側の部分UNIQUEで1本に収める。
    // ここを「一覧を読んで無ければ作る」で書くと、同時2実行で両方が
    // 「まだ無い」と読んでそれぞれ発行し、リンクが2本できる。
    let link: { refCode: string; url: string } | undefined;
    if (shouldIssueLink) {
      const created = await createAffiliateLink(c.env.DB, {
        affiliateId: item.id,
        lineAccountId,
        operationId: operationId || undefined,
      });
      const baseUrl = await resolveLinkBaseUrl(c.env.DB, c.env);
      link = { refCode: created.ref_code, url: `${baseUrl}/${created.ref_code}` };
    }

    return c.json(
      { success: true, data: serializeAffiliate(item), link: link ?? null },
      201,
    );
  } catch (err) {
    if(err instanceof FolderAssignmentError)return inputError(c, {success:false,error:err.message},422,['folderId']);
    throw err;
  }
});

// PUT /api/affiliates/:id - update
affiliates.put('/api/affiliates/:id', requireRole('owner', 'admin'), inputJsonBoundary({"folderId":["string","null"],"name":["string"],"rewardMode":["string"],"isActive":["boolean"]}), async (c) => {
  auditLog(c, 'affiliate.update', { kind: 'affiliate', id: c.req.param('id') });
  try {
    const id = c.req.param('id');
    const { scope } = await getAffiliateScope(c);
    const body = await c.req.json<{
      name?: string;
      folderId?: string | null;
      commissionRate?: number;
      rewardMode?: 'none' | 'fixed' | 'rate';
      isActive?: boolean;
    } & Record<string, unknown>>();

    const settlement = readAffiliateSettlement(body);
    if (!settlement.ok) return inputError(c, { success: false, error: settlement.error }, 400, ["email","holdDays","payoutCycle","notifyOnConversion"]);
    if (body.rewardMode !== undefined && !['none', 'fixed', 'rate'].includes(body.rewardMode)) {
      return inputError(c, { success: false, error: 'rewardMode must be none, fixed or rate' }, 400, ["rewardMode"]);
    }
    const rateError = commissionRateError(body.commissionRate);
    if (rateError) return inputError(c, { success: false, error: rateError }, 400, ["commissionRate"]);

    let expected: UpdateAffiliateInput | undefined;
    if (body.expected !== undefined) {
      const source = body.expected as Record<string, unknown> | null;
      if (!source || typeof source !== 'object' || Array.isArray(source)
        || typeof source.name !== 'string'
        || typeof source.commissionRate !== 'number' || commissionRateError(source.commissionRate)
        || typeof source.rewardMode !== 'string' || !['none', 'fixed', 'rate'].includes(source.rewardMode)
        || typeof source.isActive !== 'boolean' || typeof source.notifyOnConversion !== 'boolean'
        || !(source.email === null || typeof source.email === 'string')
        || !(source.holdDays === null || (typeof source.holdDays === 'number' && Number.isInteger(source.holdDays)))
        || !(source.payoutCycle === null || typeof source.payoutCycle === 'string')) {
        return inputError(c, { success: false, error: '比較する保存内容が不正です。最新を読み直してください。' }, 400, ['expected']);
      }
      expected = {
        name: source.name,
        commission_rate: source.commissionRate,
        reward_mode: source.rewardMode as 'none' | 'fixed' | 'rate',
        is_active: source.isActive ? 1 : 0,
        email: source.email as string | null,
        hold_days: source.holdDays as number | null,
        payout_cycle: source.payoutCycle as string | null,
        notify_on_conversion: source.notifyOnConversion ? 1 : 0,
      };
    }

    const updated = await updateAffiliate(c.env.DB, id, {
      name: body.name,
      folder_id: body.folderId,
      commission_rate: body.commissionRate,
      reward_mode: body.rewardMode,
      is_active: body.isActive !== undefined ? (body.isActive ? 1 : 0) : undefined,
      ...settlement.value,
    }, scope, expected);

    if (!updated) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    return c.json({ success: true, data: serializeAffiliate(updated) });
  } catch (err) {
    if (err instanceof Error && err.message === 'AFFILIATE_VERSION_CONFLICT') {
      return c.json({ success: false, code: 'VERSION_CONFLICT', error: 'ほかの人が先に変えました。最新を読み直してください。' }, 409);
    }
    if (err instanceof Error && err.message === 'APPROVED_REWARD_SNAPSHOT_MISSING') {
      return c.json({ success: false, code: err.message, error: '過去の承認額を確かめられないため、報酬方式を変更できません。過去の記録を照合してください。' }, 409);
    }
    if(err instanceof FolderAssignmentError)return inputError(c, {success:false,error:err.message},422,['folderId']);
    throw err;
  }
});

// 紹介者は成果・承認・支払いの監査元になるため物理削除しない。
// 停止は PUT { isActive: false } で行い、過去記録を残す。
affiliates.delete('/api/affiliates/:id', requireRole('owner', 'admin'), async (c) => {
  const { scope } = await getAffiliateScope(c);
  const item = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
  if (!item) return fail(c, 404, 'AFFILIATE_NOT_FOUND');
  return c.json(
    {
      success: false,
      code: 'PHYSICAL_DELETE_DISABLED',
      error: '紹介者は削除できません。紹介を止める操作を使ってください。過去の成果と支払い記録は残ります。',
    },
    405,
  );
});


affiliates.get('/api/affiliates/:id/report', affiliateReportPermission(), async (c) => {
  try {
    const { scope } = await getAffiliateScope(c);
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
    if (!affiliate) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    const report = await getAffiliateReportV2(c.env.DB, c.req.param('id'), {
      startDate: c.req.query('startDate'),
      endDate: c.req.query('endDate'),
      identityKeySql: IDENTITY_KEY_SQL,
      lineAccountId: affiliate.line_account_id,
    });

    if (!report) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    return c.json({ success: true, data: report });
  } catch (err) {
    throw err;
  }
});

// 追加日時と友だち ID の組をカーソルにし、同日時の行も取り落とさない。
affiliates.get('/api/affiliates/:id/journeys', affiliateReportPermission(), async (c) => {
  try {
    const { scope } = await getAffiliateScope(c);
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
    if (!affiliate) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    const limitParam = listQueryNumber(c.req.query('limit'), '', { format: 'integer-prefix' });
    const page = await getAffiliateJourneys(c.env.DB, c.req.param('id'), {
      limit: Number.isFinite(limitParam) ? limitParam : undefined,
      beforeAt: c.req.query('beforeAt') || undefined,
      beforeId: c.req.query('beforeId') || undefined,
    });
    const responseItems = page.items;
    return c.json(buildCursorListResponse({ success: true, data: responseItems, nextCursor: page.nextCursor, items: responseItems, paging: { limit: Math.min(200, Math.max(1, Number.isFinite(limitParam) ? limitParam : 50)) }, sort: [{ field: 'addedAt', direction: 'desc' }, { field: 'friendId', direction: 'desc' }] }));
  } catch (err) {
    throw err;
  }
});


affiliates.get('/api/affiliates/:id/links', affiliateReportPermission(), async (c) => {
  try {
    const { scope } = await getAffiliateScope(c);
    const affiliate = await getAffiliateById(c.env.DB, c.req.param('id'), scope);
    if (!affiliate) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }
    const links = await listAffiliateLinks(c.env.DB, c.req.param('id'), {
      lineAccountId: affiliate.line_account_id,
    });
    const offerNames = await (async () => {
      const offers = await listAffiliateOffers(c.env.DB, {
        activeOnly: false,
        lineAccountIds: affiliate.line_account_id ? [affiliate.line_account_id] : [],
        includeUnassigned: affiliate.line_account_id == null,
      });
      return new Map(offers.map((o) => [o.id, o.name]));
    })();
    const data = links.map((row) => ({
      ...row,
      offer_name: row.offer_id != null ? (offerNames.get(row.offer_id) ?? null) : null,
    }));
    return c.json({ success: true, data });
  } catch (err) {
    throw err;
  }
});


affiliates.get('/api/friends/:id/journey', async (c) => {
  try {
    const { visible } = await getAffiliateScope(c);
    const friend = await getFriendById(c.env.DB, c.req.param('id'));
    if (!friend || !accountVisible(friend.line_account_id, visible)) {
      return fail(c, 404, 'FRIEND_NOT_FOUND');
    }
    const events = await getFriendJourney(c.env.DB, c.req.param('id'));
    return c.json({ success: true, data: { events } });
  } catch (err) {
    throw err;
  }
});

// POST /api/affiliates/click - record click (public endpoint tracked by ref param)
affiliates.post('/api/affiliates/click', inputJsonBoundary({"code":["string"],"url":["null","string"]}), async (c) => {
  try {
    const body = await c.req.json<{
      code: string;
      url?: string | null;
    }>();

    if (!body.code) {
      return inputError(c, { success: false, error: 'code is required' }, 400, ["code"]);
    }

    const affiliate = await getAffiliateByCode(c.env.DB, body.code);
    if (!affiliate || affiliate.is_active !== 1) {
      return fail(c, 404, 'AFFILIATE_NOT_FOUND');
    }

    const ipAddress = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? null;
    await recordAffiliateClick(c.env.DB, affiliate.id, body.url, ipAddress);
    return c.json({ success: true, data: null }, 201);
  } catch (err) {
    throw err;
  }
});

// GET /api/affiliates/report - all affiliates report
affiliates.get('/api/affiliates-report', requireRole('owner', 'admin'), async (c) => {
  try {
    const { scope } = await getAffiliateScope(c);
    const report = await getAffiliateReport(c.env.DB, undefined, {
      startDate: c.req.query('startDate'),
      endDate: c.req.query('endDate'),
      scope,
    });
    return c.json({ success: true, data: report });
  } catch (err) {
    throw err;
  }
});

export { affiliates };
