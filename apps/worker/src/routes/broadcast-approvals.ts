import { accountOperators } from '../services/account-operators.js';
import { tapExtrasErrorBody, tapExtrasProblem } from '../features/broadcasts/broadcast-tap-extras-guard/index.js';
import { parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set/index.js';
import { storedDeliveryLimit, limitedDeliveryPlan, optionsWithDeliveryConfirmation } from '../features/broadcasts/broadcast-delivery-limit/index.js';
import {staffName} from './broadcast-approval-actor.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono } from 'hono';
import { getBroadcastById, createNotification, type Broadcast } from '@line-crm/db';
import { fail } from '../lib/fail.js';
import { BROADCAST_APPROVE_KEY, BROADCAST_DEFINITION_PUBLISH_KEY, type SegmentCondition } from '@line-crm/shared';
import { rejectIfConditionInvalid } from './broadcasts-definition.js';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { resolveRequestBoundaries } from '../services/request-boundary.js';
import {
  canApproveBroadcast,
  countActiveOperators,
  evaluateApprovalGate,
  getBroadcastApprovalThreshold,
  notifyBroadcastApproval,
  readApprovalStatus,
  recordBroadcastApprovalEvent,
  setBroadcastApprovalThreshold,
} from '../features/broadcasts/broadcast-approval/index.js';

/**
 * 一斉配信の二者承認の口（m12a / -06 §6）。
 *
 * 送る人（依頼）と承認する人は別人。自分の依頼は承認できない。
 * 承認済みになってから既存の送信の流れ（POST /:id/send・cron）に渡す。
 * 二重実行は承認の条件付き更新（pending のときだけ動く）で防ぐ。
 */
const broadcastApprovals = new Hono<Env>();

function accountIdsOf(broadcast: Broadcast): Array<string | null> {
  const raw = broadcast as unknown as Record<string, unknown>;
  const lineAccountId = (raw.line_account_id as string | null | undefined) ?? null;
  if (broadcast.target_type === 'multi-account-dedup') {
    try {
      const parsed = raw.account_ids == null ? null : JSON.parse(String(raw.account_ids));
      if (Array.isArray(parsed) && parsed.length > 0) {
        return (parsed as unknown[]).filter((id): id is string => typeof id === 'string');
      }
    } catch { /* 壊れた値は単一アカウント扱いに落とす */ }
  }
  return [lineAccountId];
}


async function loadBroadcast(
  db: D1Database,
  staff: AuthenticatedStaff | undefined,
  id: string,
): Promise<Broadcast | null> {
  const broadcast = await getBroadcastById(db, id);
  if (!broadcast) return null;
  if (broadcast.hq_run_id) return null; // 統括配信の承認は統括の口だけで決める。
  if (!await canAccessAllLineAccounts(db, staff, accountIdsOf(broadcast))) return null;
  return broadcast;
}

/** 送る側の境界。owner/admin は通し、staff は /broadcasts＋送信の鍵が要る。 */
async function senderBoundary(
  db: D1Database,
  staff: AuthenticatedStaff | undefined,
  accountIds: Array<string | null | undefined>,
): Promise<boolean> {
  if (staff && (staff.role === 'owner' || staff.role === 'admin')) {
    return canAccessAllLineAccounts(db, staff, accountIds);
  }
  const decision = await resolveRequestBoundaries(db, staff, accountIds, {
    requiredPermissionKey: '/broadcasts',
  });
  if (!decision.allowed) return false;
  // 範囲の中でも、送信の個別キーが要る（broadcasts.ts の broadcastWriteBoundary と同じ）。
  if (staff?.readOnly) return false;
  return staff?.permissionKeys?.includes(BROADCAST_DEFINITION_PUBLISH_KEY) === true;
}

function serializeApproval(broadcast: Broadcast) {
  const raw = broadcast as unknown as Record<string, unknown>;
  return {
    status: readApprovalStatus(broadcast),
    requestedByStaffId: (raw.approval_requested_by_staff_id as string | null | undefined) ?? null,
    requestedAt: (raw.approval_requested_at as string | null | undefined) ?? null,
    approverStaffId: (raw.approval_approver_staff_id as string | null | undefined) ?? null,
    note: (raw.approval_note as string | null | undefined) ?? null,
    decidedByStaffId: (raw.approval_decided_by_staff_id as string | null | undefined) ?? null,
    decidedAt: (raw.approval_decided_at as string | null | undefined) ?? null,
    rejectReason: (raw.approval_reject_reason as string | null | undefined) ?? null,
    confirmedCount: raw.approval_confirmed_count == null ? null : Number(raw.approval_confirmed_count),
  };
}



// GET /api/broadcasts/approvals/candidates — 承認を頼める相手の一覧（自分は除く）
broadcastApprovals.get('/api/broadcasts/approvals/candidates', async (c) => {
  const staff = c.get('staff');
  const lineAccountId = (c.req.query('lineAccountId') ?? '').trim();
  if (!lineAccountId) return c.json({success:false,error:'LINEアカウントを指定してください'},400);
  if (lineAccountId && !await canAccessAllLineAccounts(c.env.DB, staff, [lineAccountId])) {
    return c.json({ success: false, error: 'このLINEアカウントの担当者は確認できません' }, 403);
  }
  const rows = await accountOperators(c.env.DB,[lineAccountId]);
  const items = rows
    .filter((row) => row.id !== staff?.id)
    .map((row) => {
      let keys: string[] = [];
      try { keys = row.permission_keys ? JSON.parse(row.permission_keys) as string[] : []; } catch { keys = []; }
      const canApprove = row.role === 'owner' || row.role === 'admin'
        || keys.includes(BROADCAST_APPROVE_KEY);
      return { id: row.id, name: row.name, role: row.role, canApprove };
    })
    .filter((item) => item.canApprove);
  return c.json({ success: true, data: items });
});

// GET /api/broadcasts/approval-threshold — 承認が要る通数の境目
broadcastApprovals.get('/api/broadcasts/approval-threshold', async (c) => {
  const lineAccountId = (c.req.query('lineAccountId') ?? '').trim();
  if (!lineAccountId) {
    return c.json({ success: false, error: 'LINEアカウントを指定してください' }, 400);
  }
  if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [lineAccountId])) {
    return c.json({ success: false, error: 'このLINEアカウントの設定は確認できません' }, 403);
  }
  const fake = { target_type: 'all', line_account_id: lineAccountId } as unknown as Broadcast;
  const threshold = await getBroadcastApprovalThreshold(c.env.DB, fake);
  return c.json({ success: true, data: { lineAccountId, threshold } });
});

// PUT /api/broadcasts/approval-threshold — 境目の変更（機能設定）
broadcastApprovals.put('/api/broadcasts/approval-threshold', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  const body = await c.req.json<{ lineAccountId?: unknown; threshold?: unknown }>().catch(() => null);
  const lineAccountId = typeof body?.lineAccountId === 'string' ? body.lineAccountId.trim() : '';
  if (!lineAccountId) {
    return inputError(c, { success: false, error: 'LINEアカウントを指定してください' }, 400, ["lineAccountId"]);
  }
  if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [lineAccountId])) {
    return c.json({ success: false, error: 'このLINEアカウントの設定は変更できません' }, 403);
  }
  const saved = await setBroadcastApprovalThreshold(c.env.DB, lineAccountId, body?.threshold);
  if (!saved.ok) return inputError(c, { success: false, error: saved.error }, 400, ["lineAccountId","threshold"]);
  return c.json({ success: true, data: { lineAccountId, threshold: saved.threshold } });
});

// GET /api/broadcasts/approval-config — 送信の確認画面が出し分けに使う境目と人数
broadcastApprovals.get('/api/broadcasts/approval-config', async (c) => {
  const lineAccountId = (c.req.query('lineAccountId') ?? '').trim();
  if (!lineAccountId) {
    return c.json({ success: false, error: 'LINEアカウントを指定してください' }, 400);
  }
  if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [lineAccountId])) {
    return c.json({ success: false, error: 'このLINEアカウントの設定は確認できません' }, 403);
  }
  const fake = { target_type: 'all', line_account_id: lineAccountId } as unknown as Broadcast;
  const [threshold, operatorCount] = await Promise.all([
    getBroadcastApprovalThreshold(c.env.DB, fake),
    countActiveOperators(c.env.DB,[lineAccountId]),
  ]);
  return c.json({
    success: true,
    data: { lineAccountId, threshold, operatorCount, singleOperator: operatorCount === 1 },
  });
});

// GET /api/broadcasts/:id/approval — 承認の今の状態と、承認が要るかの判定
broadcastApprovals.get('/api/broadcasts/:id/approval', async (c) => {
  const staff = c.get('staff');
  const broadcast = await loadBroadcast(c.env.DB, staff, c.req.param('id'));
  if (!broadcast) return fail(c, 404, 'BROADCAST_NOT_FOUND');
  const gate = await evaluateApprovalGate(c.env.DB, broadcast);
  const approval = serializeApproval(broadcast);
  return c.json({
    success: true,
    data: {
      approval,
      gate: {
        required: gate.required,
        recipientCount: gate.recipientCount,
        threshold: gate.threshold,
        singleOperator: gate.singleOperator,
        operatorCount: gate.operatorCount,
      },
      viewer: {
        // 承認する人にだけ承認の操作を出す。自分の依頼かは送る側の判定に使う。
        isApprover: !!approval.approverStaffId && approval.approverStaffId === staff?.id,
        canApprove: canApproveBroadcast(staff),
        isRequester: !!approval.requestedByStaffId && approval.requestedByStaffId === staff?.id,
      },
    },
  });
});

// POST /api/broadcasts/:id/approval-request — 承認の依頼（送る人が押す）
broadcastApprovals.post('/api/broadcasts/:id/approval-request', inputJsonBoundary(), async (c) => {
  const staff = c.get('staff');
  const broadcast = await loadBroadcast(c.env.DB, staff, c.req.param('id'));
  if (!broadcast) return fail(c, 404, 'BROADCAST_NOT_FOUND');
  if (!await senderBoundary(c.env.DB, staff, accountIdsOf(broadcast))) {
    return c.json({ success: false, error: 'この機能を操作する権限がありません' }, 403);
  }
  if (broadcast.status !== 'draft' && broadcast.status !== 'scheduled') {
    return inputError(c, { success: false, error: '下書き・予約の配信だけ承認を依頼できます' }, 400, []);
  }
  if (broadcast.target_type === 'segment') {
    let parsedConditions: SegmentCondition | null = null;
    try {
      parsedConditions = broadcast.segment_conditions
        ? (JSON.parse(broadcast.segment_conditions) as SegmentCondition)
        : null;
    } catch {
      parsedConditions = null;
    }
    if (!parsedConditions || !Array.isArray(parsedConditions.rules)) {
      return inputError(c, { success: false, error: 'この配信には絞り込み条件が入っていません' }, 400, []);
    }
    const conditionError = await rejectIfConditionInvalid(
      c,
      parsedConditions,
      broadcast.line_account_id ?? null,
      ['segmentConditions'],
      { existingConditions: [parsedConditions] },
    );
    if (conditionError) return conditionError;
  }
  let parts;
  try {
    parts = parseBroadcastMessageParts({ messageType: broadcast.message_type, messageContent: broadcast.message_content,
      messageBubblesJson: broadcast.message_bubbles_json, messageOptionsJson: broadcast.message_options_json, altText: broadcast.alt_text });
  } catch (messageError) {
    return inputError(c, { success: false, error: messageError instanceof Error ? messageError.message : '配信内容を読み取れません' }, 400, []);
  }
  const extrasProblem = tapExtrasProblem(parts, broadcast.track_links !== 0);
  if (extrasProblem) return inputError(c, tapExtrasErrorBody(extrasProblem), 400, []);
  const gate = await evaluateApprovalGate(c.env.DB, broadcast);
  if (!gate.required) {
    return c.json({ success: false, error: 'この人数では承認は要りません。そのまま送れます。', code: 'APPROVAL_NOT_REQUIRED' }, 409);
  }
  if (gate.singleOperator) {
    return c.json({
      success: false,
      error: '運用者が1人だけなので、人数の確認で送れます。承認の依頼は要りません。',
      code: 'SINGLE_OPERATOR',
      recipientCount: gate.recipientCount,
    }, 409);
  }
  const body = await c.req.json<{ approverStaffId?: unknown; note?: unknown; expectedVersion?: unknown; confirmedRecipientCount?: unknown }>().catch(() => null);
  const approverStaffId = typeof body?.approverStaffId === 'string' ? body.approverStaffId.trim() : '';
  if (!approverStaffId) {
    return inputError(c, { success: false, error: '承認をお願いする人を選んでください' }, 400, ["approverStaffId"]);
  }
  if (approverStaffId === staff?.id) {
    return c.json({ success: false, error: '自分の依頼は自分で承認できません。別の人を選んでください', code: 'SELF_APPROVAL' }, 403);
  }
  const approver = (await accountOperators(c.env.DB,accountIdsOf(broadcast))).find(row=>row.id===approverStaffId);
  if (!approver) return c.json({success:false,error:'承認者が見つかりません'},404);
  let approverKeys: string[] = [];
  try { approverKeys = approver?.permission_keys ? JSON.parse(approver.permission_keys) as string[] : []; } catch { approverKeys = []; }
  const approverStaff: AuthenticatedStaff | undefined = approver
    ? {
      id: approver.id, name: approver.name, role: approver.role as AuthenticatedStaff['role'],
      readOnly: false, permissionKeys: approverKeys,
    }
    : undefined;
  if (!approver || approver.is_active !== 1 || approver.invite_status !== 'active'
    || !canApproveBroadcast(approverStaff)) {
    return inputError(c, { success: false, error: '承認できる人を選んでください' }, 400, ["approverStaffId"]);
  }
  let confirmationOptions = broadcast.message_options_json ?? null;
  if (storedDeliveryLimit(broadcast)) {
    try {
      const plan = await limitedDeliveryPlan(c.env.DB,broadcast,{requireConfirmation:false});
      if (body?.expectedVersion !== (broadcast.lock_version ?? 1) || body.confirmedRecipientCount !== plan!.recipientCount) return c.json({success:false,code:'SEND_PREVIEW_CHANGED',error:'上限人数と送る相手をもう一度確かめてください。'},409);
      confirmationOptions = optionsWithDeliveryConfirmation(broadcast,plan!.recipientCount,broadcast.lock_version ?? 1);
    } catch(error) { return c.json({success:false,error:error instanceof Error?error.message:'上限人数を確認できませんでした。'},409); }
  }
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';
  const now = new Date().toISOString();
  // pending のまま二重に頼めない。差し戻し・取消・期限切れのあとは頼み直せる。
  const claimed = await c.env.DB.prepare(
    `UPDATE broadcasts
          SET approval_status = 'pending',
              approval_requested_by_staff_id = ?,
              approval_requested_at = ?,
              approval_approver_staff_id = ?,
              approval_note = ?,
              approval_decided_by_staff_id = NULL,
              approval_decided_at = NULL,
              approval_reject_reason = NULL,
              approval_confirmed_count = NULL, message_options_json = ?
        WHERE id = ? AND approval_status IN ('none', 'rejected', 'cancelled', 'expired')
          AND status IN ('draft', 'scheduled') AND lock_version = ?`,
  ).bind(staff?.id ?? '', now, approverStaffId, note || null, confirmationOptions, broadcast.id, broadcast.lock_version ?? 1).run();
  if (!claimed.meta.changes) {
    return c.json({ success: false, error: 'すでに承認の依頼中です。状態を読み直してください。', code: 'ALREADY_REQUESTED' }, 409);
  }
  await recordBroadcastApprovalEvent(c.env.DB, broadcast.id, staff?.id ?? '', 'requested', note || null);
  const requesterName = await staffName(c.env.DB, staff?.id ?? null);
  await notifyBroadcastApproval(
    c.env.DB, broadcast, 'broadcast.approval.requested',
    `承認の依頼：「${broadcast.title}」`,
    `${requesterName}さんから承認の依頼が届いています。${gate.recipientCount.toLocaleString('ja-JP')}人への配信です。内容を確かめて承認・差し戻しをしてください。`
    + (note ? `ひとこと：${note}` : ''),
  );
  const updated = await getBroadcastById(c.env.DB, broadcast.id);
  return c.json({ success: true, data: { approval: serializeApproval(updated ?? broadcast) } }, 201);
});

// POST /api/broadcasts/:id/approval-approve — 承認（承認する人が押す）
broadcastApprovals.post('/api/broadcasts/:id/approval-approve', inputJsonBoundary(), async (c) => {
  const staff = c.get('staff');
  const broadcast = await loadBroadcast(c.env.DB, staff, c.req.param('id'));
  if (!broadcast) return fail(c, 404, 'BROADCAST_NOT_FOUND');
  if (!canApproveBroadcast(staff)) {
    return c.json({ success: false, error: '承認する権限がありません' }, 403);
  }
  const raw = broadcast as unknown as Record<string, unknown>;
  const requestedBy = (raw.approval_requested_by_staff_id as string | null | undefined) ?? null;
  // G9: a human may approve a draft requested by their AI connection (step-up below).
  if (requestedBy && requestedBy === staff?.id && !(raw.created_via==='mcp'&&raw.execution_mode==='simulation')) {
    return c.json({ success: false, error: '自分の依頼は承認できません', code: 'SELF_APPROVAL' }, 403);
  }
  // 一斉配信の承認は大事な操作（V）。二者承認の承認も同じ再確認の枠に乗せる。
  if (!await sensitiveStepUpSatisfied(c, 'broadcast.approval')) {
    return stepUpRequiredResponse(c, '配信の承認には本人確認が必要です');
  }
  const body = await c.req.json<{ expectedVersion?: unknown }>().catch(() => null);
  if (!Number.isSafeInteger(body?.expectedVersion) || Number(body?.expectedVersion) < 1) {
    return c.json({ success: false, error: '承認する本文の版が必要です。画面を読み直してから再承認してください。', code: 'EXPECTED_VERSION_REQUIRED' }, 400);
  }
  if (body!.expectedVersion !== (broadcast.lock_version ?? 1)) {
    return c.json({ success: false, error: '本文または宛先が変わりました。画面を読み直してから再承認してください。', code: 'VERSION_CONFLICT' }, 409);
  }
  const now = new Date().toISOString();
  // pending のときだけ承認済みにする。二重押し・取り消し後の承認を防ぐ。
  const claimed = await c.env.DB.prepare(
    `UPDATE broadcasts
          SET approval_status = 'approved',
              approval_decided_by_staff_id = ?,
              approval_decided_at = ?
        WHERE id = ? AND approval_status = 'pending' AND status IN ('draft', 'scheduled') AND lock_version = ?
          AND approval_requested_by_staff_id IS ? AND approval_requested_at IS ? AND approval_approver_staff_id IS ?`,
  ).bind(staff?.id ?? '', now, broadcast.id, body!.expectedVersion, requestedBy,
    (raw.approval_requested_at as string | null | undefined) ?? null,
    (raw.approval_approver_staff_id as string | null | undefined) ?? null).run();
  if (!claimed.meta.changes) {
    return c.json({ success: false, error: '承認できる依頼がありません。状態を読み直してください。', code: 'NOT_PENDING' }, 409);
  }
  await recordBroadcastApprovalEvent(c.env.DB, broadcast.id, staff?.id ?? '', 'approved');
  const approverName = await staffName(c.env.DB, staff?.id ?? null);
  await notifyBroadcastApproval(
    c.env.DB, broadcast, 'broadcast.approval.approved',
    `承認されました：「${broadcast.title}」`,
    `${approverName}さんが承認しました。${broadcast.scheduled_at ? '予約の時刻になったら送ります。' : '送る操作へ進めます。'}`,
  );
  const updated = await getBroadcastById(c.env.DB, broadcast.id);
  return c.json({
    success: true,
    data: {
      approval: serializeApproval(updated ?? broadcast),
      // 予約なし（今すぐ送る分）は、承認のあと既存の送信の流れへ渡す。
      needsSend: !broadcast.scheduled_at,
    },
  });
});

// POST /api/broadcasts/:id/approval-reject — 差し戻し（理由必須）
broadcastApprovals.post('/api/broadcasts/:id/approval-reject', inputJsonBoundary(), async (c) => {
  const staff = c.get('staff');
  const broadcast = await loadBroadcast(c.env.DB, staff, c.req.param('id'));
  if (!broadcast) return fail(c, 404, 'BROADCAST_NOT_FOUND');
  if (!canApproveBroadcast(staff)) {
    return c.json({ success: false, error: '差し戻す権限がありません' }, 403);
  }
  const raw = broadcast as unknown as Record<string, unknown>;
  const requestedBy = (raw.approval_requested_by_staff_id as string | null | undefined) ?? null;
  if (requestedBy && requestedBy === staff?.id) {
    return c.json({ success: false, error: '自分の依頼は差し戻せません', code: 'SELF_APPROVAL' }, 403);
  }
  const body = await c.req.json<{ reason?: unknown }>().catch(() => null);
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!reason) {
    return inputError(c, { success: false, error: '差し戻す理由を入れてください', code: 'REASON_REQUIRED' }, 400, ["reason"]);
  }
  const now = new Date().toISOString();
  const claimed = await c.env.DB.prepare(
    `UPDATE broadcasts
          SET approval_status = 'rejected',
              approval_decided_by_staff_id = ?,
              approval_decided_at = ?,
              approval_reject_reason = ?
        WHERE id = ? AND approval_status = 'pending' AND status IN ('draft', 'scheduled')`,
  ).bind(staff?.id ?? '', now, reason.slice(0, 1000), broadcast.id).run();
  if (!claimed.meta.changes) {
    return c.json({ success: false, error: '差し戻せる依頼がありません。状態を読み直してください。', code: 'NOT_PENDING' }, 409);
  }
  await recordBroadcastApprovalEvent(c.env.DB, broadcast.id, staff?.id ?? '', 'rejected', reason.slice(0, 1000));
  const approverName = await staffName(c.env.DB, staff?.id ?? null);
  await notifyBroadcastApproval(
    c.env.DB, broadcast, 'broadcast.approval.rejected',
    `差し戻されました：「${broadcast.title}」`,
    `${approverName}さんが差し戻しました。理由：${reason}`,
  );
  const updated = await getBroadcastById(c.env.DB, broadcast.id);
  return c.json({ success: true, data: { approval: serializeApproval(updated ?? broadcast) } });
});

// POST /api/broadcasts/:id/approval-cancel — 依頼の取り消し（頼んだ人・owner/admin）
broadcastApprovals.post('/api/broadcasts/:id/approval-cancel', inputJsonBoundary(), async (c) => {
  const staff = c.get('staff');
  const broadcast = await loadBroadcast(c.env.DB, staff, c.req.param('id'));
  if (!broadcast) return fail(c, 404, 'BROADCAST_NOT_FOUND');
  if (!await senderBoundary(c.env.DB, staff, accountIdsOf(broadcast))) {
    return c.json({ success: false, error: 'この機能を操作する権限がありません' }, 403);
  }
  const raw = broadcast as unknown as Record<string, unknown>;
  const requestedBy = (raw.approval_requested_by_staff_id as string | null | undefined) ?? null;
  const isOwnerAdmin = staff?.role === 'owner' || staff?.role === 'admin';
  if (requestedBy && requestedBy !== staff?.id && !isOwnerAdmin) {
    return c.json({ success: false, error: '頼んだ人だけ取り消せます' }, 403);
  }
  const claimed = await c.env.DB.prepare(
    `UPDATE broadcasts SET approval_status = 'cancelled'
        WHERE id = ? AND approval_status = 'pending' AND status IN ('draft', 'scheduled')`,
  ).bind(broadcast.id).run();
  if (!claimed.meta.changes) {
    return c.json({ success: false, error: '取り消せる依頼がありません。状態を読み直してください。', code: 'NOT_PENDING' }, 409);
  }
  await recordBroadcastApprovalEvent(c.env.DB, broadcast.id, staff?.id ?? '', 'cancelled');
  const updated = await getBroadcastById(c.env.DB, broadcast.id);
  return c.json({ success: true, data: { approval: serializeApproval(updated ?? broadcast) } });
});

// POST /api/broadcasts/:id/approval-remind — もう一度知らせる（頼んだ人・owner/admin）
broadcastApprovals.post('/api/broadcasts/:id/approval-remind', inputJsonBoundary(), async (c) => {
  const staff = c.get('staff');
  const broadcast = await loadBroadcast(c.env.DB, staff, c.req.param('id'));
  if (!broadcast) return fail(c, 404, 'BROADCAST_NOT_FOUND');
  if (!await senderBoundary(c.env.DB, staff, accountIdsOf(broadcast))) {
    return c.json({ success: false, error: 'この機能を操作する権限がありません' }, 403);
  }
  if (readApprovalStatus(broadcast) !== 'pending') {
    return c.json({ success: false, error: '依頼中のものだけ知らせ直せます', code: 'NOT_PENDING' }, 409);
  }
  const gate = await evaluateApprovalGate(c.env.DB, broadcast);
  const raw = broadcast as unknown as Record<string, unknown>;
  const approverName = await staffName(
    c.env.DB, (raw.approval_approver_staff_id as string | null | undefined) ?? null,
  );
  await recordBroadcastApprovalEvent(c.env.DB, broadcast.id, staff?.id ?? '', 'reminded');
  await notifyBroadcastApproval(
    c.env.DB, broadcast, 'broadcast.approval.reminded',
    `承認のお願い：「${broadcast.title}」`,
    `${approverName}さんへ、承認をもう一度お願いします。${gate.recipientCount.toLocaleString('ja-JP')}人への配信です。${
      broadcast.scheduled_at ? '承認されないまま予約の時刻を過ぎると、送らずに期限切れになります。' : ''
    }`,
  );
  return c.json({ success: true, data: { reminded: true } });
});

export { broadcastApprovals };
