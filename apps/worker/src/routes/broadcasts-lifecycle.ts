import { broadcastConditionIssue } from '../features/broadcasts/index.js';
import { forbidsBroadcastReservation, impersonationDeniedMessage } from '../middleware/impersonation.js';
import { broadcastRetryScope, bulkScopeConflict, outOfScopeUnsentClaimConflict } from '../lib/bulk-operation-scope.js';
import { selectedBroadcastSender,mayUseBroadcastSender } from '../services/broadcast-sender.js';
import { GapError } from '../services/gap-common.js';
import { releaseQuotaSlot } from '../features/broadcasts/broadcast-quota-guard/index.js';
import { storedDeliveryLimit, deliveryLimitFromOptions, limitedDeliveryPlan, optionsWithDeliveryConfirmation } from '../features/broadcasts/broadcast-delivery-limit/index.js';
import { logger } from '@line-crm/shared/server';
import { simulationContext } from '../features/broadcasts/broadcast-simulation/index.js';
import { sensitiveStepUpSatisfied, stepUpRequiredResponse } from '../lib/step-up.js';
import { validateAfterActionVersion } from './broadcast-after-action-validation.js';
import { parseJsonArray, sameJsonMeaning } from './broadcast-json.js';
import { inputError, validatedInputBody, readBoundedBytes } from '../lib/input-errors.js';
import { fail } from '../lib/fail.js';
import { getBroadcastById, updateBroadcast, requestBroadcastStop, resumeBroadcastSending, beginScopedBroadcastRetryAttempt, beginUnscopedBroadcastRetryAttempt, closeClaimsForStop, getBroadcastRetryScopes } from '@line-crm/db';
import type { BroadcastMessageType, BroadcastTargetType } from '@line-crm/db';
import { MAX_BROADCAST_MESSAGES, parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set/index.js';
import type { SegmentCondition } from '@line-crm/shared';
import type { Env } from '../worker-env.js';

import { BROADCAST_DEFINITION_EDIT_KEY, BROADCAST_DEFINITION_PUBLISH_KEY, BROADCAST_JOB_RETRY_KEY, hasStaffAccess } from '@line-crm/shared';
import { hasStaffPermission } from '../middleware/role-guard.js';
import { broadcastAccountIds, canAccessBroadcast, BROADCAST_DRAFT_STEPS, validateMessageOptions, broadcastWriteBoundary, ACCOUNT_ACCESS_ERROR, unsupportedVariablesError, parseStoredSegmentConditions, rejectIfAudienceUnusable, rejectIfConditionInvalid, rejectIfEmptyMemberTier, recordLifecycle, serializeBroadcast, broadcastLedgerSummary, parseExpectedVersion, recordBroadcastControlAudit, queueMarkerFor, kickQueueProcessing } from './broadcasts-definition.js';
import { tapExtrasErrorBody, tapExtrasProblem } from '../features/broadcasts/broadcast-tap-extras-guard/index.js';
import type { Context } from 'hono';
import { isReservationPinnedSnapshot } from '../services/common-var-snapshot.js';
import { BroadcastCommonVarResolutionError, isCommonVarGuardError, reservationCommonVarPin, reservationPinConflictErrorBody, reservationPinErrorBody } from '../features/broadcasts/index.js';

export const put__api_broadcasts_id_1 = async (c: Context<Env, "/api/broadcasts/:id">) => {
  const id = c.req.param('id');
  const existing = await getBroadcastById(c.env.DB, id);

  if (!existing) {
    return fail(c, 404, 'BROADCAST_NOT_FOUND');
  }
  if (!await canAccessBroadcast(c.env.DB, c.get('staff'), existing)) {
    return fail(c, 404, 'BROADCAST_NOT_FOUND');
  }
  if (existing?.hq_run_id) return c.json({ success: false, error: '統括からの配信は、統括の配信画面で操作してください' }, 403);

  if(await simulationContext(c.env.DB,existing.id))return c.json({success:false,error:'use_simulation_draft_endpoint'},409);
  if (existing.status !== 'draft' && existing.status !== 'scheduled') {
    return inputError(c, { success: false, error: 'Only draft or scheduled broadcasts can be updated' }, 400, []);
  }

  const body = await c.req.json<{
    senderId?: string | null;
    title?: string;
    messageType?: BroadcastMessageType;
    messageContent?: string;
    messageBubbles?: unknown[];
    targetType?: BroadcastTargetType;
    targetTagId?: string | null;
    segmentConditions?: unknown;
    scheduledAt?: string | null;
    trackLinks?: boolean;
    folderId?: string | null;
    measureOpens?: boolean;
    stealthSpreadMinutes?: number;
    lineAccountId?: string | null;
    accountIds?: string[];
    saveAsDraft?: boolean;
    draftStep?: 'basic' | 'audience' | 'message' | 'schedule' | 'confirm' | null;
    internalMemo?: string | null;
    messageOptions?: unknown;
    afterActionVersionId?: string | null;
    expectedVersion?: number;
    /** 1人運用のとき、送る人が確認で入れた人数 */
    confirmedRecipientCount?: unknown;
  }>();

  const keepsSender=body.senderId===undefined||(body.senderId||null)===(existing.sender_id??null);
  if(keepsSender&&!await mayUseBroadcastSender(c,existing))return c.json({success:false,error:'sender_forbidden'},403);
  if((body.targetType??existing.target_type)==='multi-account-dedup'&&(body.senderId===undefined?existing.sender_id:body.senderId))return c.json({success:false,error:'sender_requires_single_account'},400);
  const existingRaw = existing as unknown as Record<string, unknown>;
  if (c.get('impersonation') && forbidsBroadcastReservation(body, existing.status)) return c.json({ success: false, error: impersonationDeniedMessage(c.req.method, c.req.path) }, 403);
  const resultingTargetType = body.targetType ?? existing.target_type;
  // 選び方に使わない条件は、旧画面が項目を省略していても同じ保存で空にする。
  if (resultingTargetType === 'tag' || resultingTargetType === 'all') body.segmentConditions = null;
  if (resultingTargetType === 'segment' || resultingTargetType === 'all') body.targetTagId = null;
  const requestedAccountIds = resultingTargetType === 'multi-account-dedup'
    ? (body.accountIds ?? parseJsonArray(existingRaw.account_ids) ?? [null])
    : [body.lineAccountId !== undefined
        ? body.lineAccountId
        : (existingRaw.line_account_id as string | null | undefined) ?? null];
  // 変更後の宛先accountも共通境界へ渡す。/broadcasts持ちstaffだけが変えられる。
  const updateBoundary = await broadcastWriteBoundary(c, requestedAccountIds, { operationKey: BROADCAST_DEFINITION_EDIT_KEY });
  if (!updateBoundary.allowed) {
    return updateBoundary.reason === 'forbidden'
      ? c.json({ success: false, error: 'この機能を操作する権限がありません' }, 403)
      : c.json({ success: false, error: ACCOUNT_ACCESS_ERROR }, 403);
  }

  // 予約の作成だけでなく、予約中の本文変更・下書きへの戻しも送信権限で守る。
  const changesReservation = existing.status === 'scheduled'
    || (body.saveAsDraft !== true && Boolean(body.scheduledAt));
  if (changesReservation && !hasStaffPermission(c, BROADCAST_DEFINITION_PUBLISH_KEY)) {
    return c.json({ success: false, error: '配信を予約する権限がありません' }, 403);
  }
  if (existing.status === 'scheduled' && !await sensitiveStepUpSatisfied(c, 'broadcast.send')) {
    return stepUpRequiredResponse(c, '予約した配信を変える前に本人確認してください');
  }

  // 版を必須化する。認可・境界・存在の判定は上で済ませてあるため、
  // 他アカウントIDは従来どおり404のまま、ここへは来ない。
  if (body.expectedVersion === undefined) {
    return inputError(c, {
      success: false,
      error: 'expectedVersion（画面が読み込んだ版）が必要です。',
      code: 'EXPECTED_VERSION_REQUIRED',
    }, 400, ["expectedVersion"]);
  }
  if (!Number.isInteger(body.expectedVersion) || body.expectedVersion < 1) {
    return inputError(c, { success: false, error: 'expectedVersion must be a positive integer' }, 400, ["expectedVersion"]);
  }
  if (body.expectedVersion !== (existing.lock_version ?? 1)) {
    return c.json({ success: false, error: '本文または宛先が変わりました。画面を読み直してから保存してください。', code: 'VERSION_CONFLICT' }, 409);
  }
  if (body.draftStep !== undefined && body.draftStep !== null
      && !BROADCAST_DRAFT_STEPS.has(body.draftStep)) {
    return inputError(c, { success: false, error: 'draftStep is invalid' }, 400, ["draftStep"]);
  }
  // 日時を省略しても予約状態が残る更新では、保存後の日時を検査する。
  const scheduleToValidate = body.scheduledAt === undefined && !body.saveAsDraft && existing.status === 'scheduled'
    ? existing.scheduled_at : body.scheduledAt;
  if (scheduleToValidate != null && (!Number.isFinite(Date.parse(scheduleToValidate)) || Date.parse(scheduleToValidate) <= Date.now())) {
    return inputError(c, { success: false, error: '予約には未来の日時を指定してください', code: 'SCHEDULE_MUST_BE_FUTURE' }, 400, ['scheduledAt']);
  }
  const messageOptionsError = validateMessageOptions(body.messageOptions);
  if (messageOptionsError) return inputError(c, { success: false, error: messageOptionsError }, 400, ["messageOptions"]);

  const resultingTagId = body.targetTagId !== undefined ? body.targetTagId : existing.target_tag_id;
  const reservesBroadcast = body.saveAsDraft !== true
    && (body.scheduledAt !== undefined ? Boolean(body.scheduledAt) : existing.status === 'scheduled');
  // 書きかけの保存は許可し、予約として確定するときだけ宛先を必須にする。
  if (reservesBroadcast && resultingTargetType === 'tag' && !resultingTagId) {
    return inputError(c, { success: false, error: '送る相手を選んでください' }, 400, ["targetTagId"]);
  }
  const resultingAccountId = resultingTargetType === 'multi-account-dedup'
    ? null
    : (body.lineAccountId !== undefined
        ? body.lineAccountId
        : (existingRaw.line_account_id as string | null | undefined) ?? null);
  if (!await validateAfterActionVersion(
    c.env.DB,
    resultingAccountId,
    body.afterActionVersionId,
  )) {
    return inputError(c, { success: false, error: '配信後アクションの公開版が見つかりません' }, 400, ["targetType","lineAccountId","afterActionVersionId"]);
  }

  try {
    const resultingParts = parseBroadcastMessageParts({
      messageType: body.messageType ?? existing.message_type,
      messageContent: body.messageContent ?? existing.message_content,
      messageBubbles: body.messageBubbles,
      messageBubblesJson: existing.message_bubbles_json,
      messageOptions: body.messageOptions,
          messageOptionsJson: existing.message_options_json,
    });
    // 名前やフォルダだけの変更と、予約の取りやめは通す。
    const preparesDelivery = body.saveAsDraft !== true && (Boolean(body.scheduledAt)
      || [body.messageType, body.messageContent, body.messageBubbles, body.messageOptions, body.trackLinks].some((value) => value !== undefined));
    const extrasProblem = preparesDelivery ? tapExtrasProblem(resultingParts, body.trackLinks ?? existing.track_links !== 0) : null;
    if (extrasProblem) return inputError(c, tapExtrasErrorBody(extrasProblem), 400, []);
  } catch (error) { return inputError(c, { success: false, error: error instanceof Error ? error.message : '本文を確認してください' }, 400, ["messageContent"]); }

  if (body.messageContent !== undefined) {
    const variableError = unsupportedVariablesError(body.messageContent);
    if (variableError) {
      return inputError(c, { success: false, error: variableError }, 400, ["messageContent"]);
    }
  }

  if (body.messageBubbles !== undefined
      && (!Array.isArray(body.messageBubbles)
        || body.messageBubbles.length < 1
        || body.messageBubbles.length > MAX_BROADCAST_MESSAGES)) {
    return inputError(c, {
      success: false,
      error: `messageBubbles must contain 1 to ${MAX_BROADCAST_MESSAGES} items`,
    }, 400, ["messageBubbles"]);
  }

  let segmentConditions: string | null | undefined;
  if (body.segmentConditions !== undefined && body.segmentConditions !== null) {
    const raw = body.segmentConditions as { operator?: unknown; rules?: unknown };
    if ((raw.operator !== 'AND' && raw.operator !== 'OR') || !Array.isArray(raw.rules)) {
      return inputError(c, { success: false, error: 'segmentConditions must be { operator: "AND" | "OR", rules: [] }' }, 400, ["segmentConditions"]);
    }
    const emptyTierError = rejectIfEmptyMemberTier(c, raw as SegmentCondition, ["segmentConditions"]);
    if (emptyTierError) return emptyTierError;
    try {
      const { buildPublicSegmentQuery } = await import('../services/segment-query.js');
      buildPublicSegmentQuery(raw as SegmentCondition);
    } catch (segmentError) {
      return inputError(c, { success: false, error: segmentError instanceof Error ? segmentError.message : 'invalid segmentConditions' }, 400, ["segmentConditions"]);
    }
    segmentConditions = JSON.stringify(raw);
  } else if (body.segmentConditions === null) {
    segmentConditions = null;
  }

  // 予約日時だけが変わっても、配信の状態を一致させる。
  let statusUpdate: 'draft' | 'scheduled' | undefined = body.saveAsDraft ? 'draft' : undefined;
  if (!body.saveAsDraft && body.scheduledAt !== undefined) {
    statusUpdate = body.scheduledAt ? 'scheduled' : 'draft';
  }
  const resultingStatus = statusUpdate ?? existing.status;

  // 分析の一時対象者は、下書きを保存し直すたびに所属・期限を確かめる。
  // 条件内の参照所有者は、条件を変更したとき・アカウントを切り替えたとき・
  // 予約状態の保存を行うときに確かめる（タイトルだけの修正で既存下書きを閉じ込めない）。
  const resultingSegmentConditions = segmentConditions !== undefined
    ? parseStoredSegmentConditions(segmentConditions)
    : parseStoredSegmentConditions(existingRaw.segment_conditions);
  const makesNewReservation = resultingStatus === 'scheduled' && existing.status !== 'scheduled';
  const changesScheduledTimingOrOptions =
    resultingStatus === 'scheduled'
    && ((body.scheduledAt !== undefined && body.scheduledAt !== existing.scheduled_at)
      || (body.messageOptions !== undefined && !sameJsonMeaning(existing.message_options_json, body.messageOptions)));
  const checksConditionOwners =
    segmentConditions !== undefined
    || (body.lineAccountId !== undefined && body.lineAccountId !== existing.line_account_id)
    || makesNewReservation
    || changesScheduledTimingOrOptions;
  if (resultingTargetType === 'segment' && resultingSegmentConditions) {
    if (checksConditionOwners) {
      const previousStoredCondition =
        resultingAccountId === existing.line_account_id
          ? parseStoredSegmentConditions(existingRaw.segment_conditions)
          : null;
      const conditionError = await rejectIfConditionInvalid(
        c,
        resultingSegmentConditions,
        resultingAccountId,
        ["segmentConditions"],
        { existingConditions: [previousStoredCondition] },
      );
      if (conditionError) return conditionError;
    }
    const audienceError = await rejectIfAudienceUnusable(
      c, resultingSegmentConditions, resultingAccountId,
    );
    if (audienceError) return audienceError;
  }

  if (body.targetType === 'segment' && !segmentConditions) {
    return inputError(c, { success: false, error: 'segmentConditions is required when targetType is "segment"' }, 400, ["targetType"]);
  }

  let stealthSpreadMinutes: number | undefined;
  if (body.stealthSpreadMinutes !== undefined) {
    const n = Number(body.stealthSpreadMinutes);
    if (!Number.isInteger(n) || n < 0 || n > 720) {
      return inputError(c, { success: false, error: 'stealthSpreadMinutes must be an integer between 0 and 720' }, 400, ["stealthSpreadMinutes"]);
    }
    stealthSpreadMinutes = n;
  }

  const snapshotSemanticsChanged = (
    (body.senderId!==undefined&&(body.senderId||null)!==(existing.sender_id??null)) ||
    (body.messageType !== undefined && body.messageType !== existing.message_type)
    || (body.messageContent !== undefined && body.messageContent !== existing.message_content)
    || (body.messageBubbles !== undefined
      && !sameJsonMeaning(existing.message_bubbles_json, body.messageBubbles))
    || (body.messageOptions !== undefined && !sameJsonMeaning(existing.message_options_json, body.messageOptions))
    || (body.targetType !== undefined && body.targetType !== existing.target_type)
    || (body.targetTagId !== undefined && body.targetTagId !== existing.target_tag_id)
    || (segmentConditions !== undefined
      && !sameJsonMeaning(existingRaw.segment_conditions, body.segmentConditions))
  );
  const unresolvedAttemptRestarted = !existing.common_var_snapshot
    && Boolean(existing.common_var_snapshot_at)
    && (body.scheduledAt !== undefined || snapshotSemanticsChanged);

  /*
   * 二者承認。新しく予約を入れるとき、1人運用の組織では
   * 人数の手入力との一致が要る。合わなければ予約を作らない。
   * 2人以上なら承認フロー（approval-request）へ進めるので、ここでは止めない。
   */
  let approvalConfirmedCount: number | undefined;
  if (makesNewReservation) {
    try {
      const approval = await import('../features/broadcasts/broadcast-approval/index.js');
      const mergedForGate = {
        ...existing,
        target_type: body.targetType ?? existing.target_type,
        target_tag_id: body.targetTagId !== undefined ? body.targetTagId : existing.target_tag_id,
        segment_conditions: segmentConditions !== undefined
          ? segmentConditions
          : (existingRaw.segment_conditions as string | null | undefined) ?? null,
        line_account_id: resultingAccountId,
        message_options_json: body.messageOptions === undefined ? existing.message_options_json : body.messageOptions === null ? null : JSON.stringify(body.messageOptions),
        account_ids: resultingTargetType === 'multi-account-dedup'
          ? JSON.stringify(body.accountIds ?? [])
          : (existingRaw.account_ids as string | null | undefined) ?? null,
      } as typeof existing;
      const gate = await approval.evaluateApprovalGate(c.env.DB, mergedForGate);
      const limitedGate = await limitedDeliveryPlan(c.env.DB, mergedForGate, {requireConfirmation:false});
      const expectedRecipients = limitedGate?.recipientCount ?? gate.recipientCount;
      if (gate.required && gate.singleOperator) {
        const confirmed = typeof body.confirmedRecipientCount === 'string'
          && body.confirmedRecipientCount.trim() !== ''
          ? Number(body.confirmedRecipientCount)
          : body.confirmedRecipientCount;
        if (typeof confirmed !== 'number' || !Number.isInteger(confirmed)
          || confirmed !== expectedRecipients) {
          return c.json(
            {
              success: false,
              error: `送る相手は${expectedRecipients.toLocaleString('ja-JP')}人です。人数を入れて一致させてください。`,
              code: 'COUNT_MISMATCH',
              recipientCount: gate.recipientCount,
              threshold: gate.threshold,
            },
            409,
          );
        }
        approvalConfirmedCount = confirmed;
      }
    } catch (gateError) {
      logger.error("broadcasts.broadcasts_id_put_failed");
      return c.json({ success: false, error: '承認の確認ができませんでした。しばらくしてからもう一度お試しください。' }, 503);
    }
  }

  const resultingOptions = body.messageOptions === undefined
    ? JSON.parse(existing.message_options_json ?? '{}') as Record<string, unknown>
    : body.messageOptions as Record<string, unknown> | null;
  const limited = deliveryLimitFromOptions(resultingOptions);
  let limitedMessageOptions: string | undefined;
  if (!limited && storedDeliveryLimit(existing) && existing.status === 'scheduled' && statusUpdate !== 'draft') {
    return inputError(c,{success:false,error:'上限を解除する場合は、下書きに戻して送る人数を確かめ直してください。'},409,['deliveryLimit']);
  }
  if (limited) {
    if (!resultingAccountId || resultingTargetType === 'multi-account-dedup') return inputError(c,{success:false,error:'人数に上限を付ける配信は、1つのLINEアカウントで作ってください。'},400,['messageOptions']);
    const publicOptions = { ...resultingOptions }; delete publicOptions.deliveryLimitConfirmation;
    limitedMessageOptions = JSON.stringify(publicOptions);
    if (statusUpdate === 'scheduled' || (existing.status === 'scheduled' && statusUpdate !== 'draft')) {
      try {
        const definition = { ...existing, target_type: resultingTargetType,
          target_tag_id: body.targetTagId === undefined ? existing.target_tag_id : body.targetTagId,
          line_account_id: resultingAccountId,
          segment_conditions: segmentConditions === undefined ? existing.segment_conditions : segmentConditions,
          message_options_json: limitedMessageOptions };
        const plan = await limitedDeliveryPlan(c.env.DB, definition, {requireConfirmation:false});
        if (body.confirmedRecipientCount !== plan!.recipientCount) return inputError(c,{success:false,error:'上限人数と送る相手をもう一度確かめてください。'},409,['deliveryLimit']);
        limitedMessageOptions = optionsWithDeliveryConfirmation(definition, plan!.recipientCount, body.expectedVersion + 1);
      } catch(error) { return inputError(c,{success:false,error:error instanceof Error?error.message:'送る人数を確認できませんでした。'},409,['deliveryLimit']); }
    }
  }

  /*
   * 共通情報の版は予約したときに固定する。新しく予約する・中身や宛先を変える・
   * 日時を決め直すときは、保存後の中身で固定し直す。予約を外すときは固定を捨て、
   * すぐ送るときは送り始めの値を使う。送り始めた試行の固定はそのまま残す。
   */
  const reservationPinned = isReservationPinnedSnapshot(existing.common_var_snapshot);
  const resultingScheduledAt = body.scheduledAt !== undefined ? body.scheduledAt : existing.scheduled_at;
  const scheduleMoved = body.scheduledAt !== undefined
    && Date.parse(body.scheduledAt ?? '') !== Date.parse(existing.scheduled_at ?? '');
  const resetCommonVarSnapshot = unresolvedAttemptRestarted || snapshotSemanticsChanged
    || (reservationPinned && (resultingStatus !== 'scheduled' || scheduleMoved));
  const keepsStartedSnapshot = Boolean(existing.common_var_snapshot) && !resetCommonVarSnapshot;
  let commonVarPin: Awaited<ReturnType<typeof reservationCommonVarPin>> = null;
  if (resultingStatus === 'scheduled' && resultingScheduledAt && !keepsStartedSnapshot
    && (makesNewReservation || resetCommonVarSnapshot || scheduleMoved)) {
    try {
      commonVarPin = await reservationCommonVarPin(c.env.DB, {
        message_type: body.messageType ?? existing.message_type,
        message_content: body.messageContent ?? existing.message_content,
        message_bubbles_json: body.messageBubbles !== undefined
          ? JSON.stringify(body.messageBubbles) : existing.message_bubbles_json ?? null,
        message_options_json: limitedMessageOptions ?? (body.messageOptions === undefined
          ? existing.message_options_json ?? null
          : body.messageOptions === null ? null : JSON.stringify(body.messageOptions)),
        alt_text: existing.alt_text ?? null,
        line_account_id: existing.line_account_id ?? null,
        account_ids: (existingRaw.account_ids as string | null | undefined) ?? null,
      }, resultingScheduledAt);
    } catch (pinError) {
      if (pinError instanceof BroadcastCommonVarResolutionError) return c.json(reservationPinErrorBody(pinError), 409);
      throw pinError;
    }
  }

  let selectedSender;
  if(body.senderId!==undefined && (body.senderId||null)!==(existing.sender_id??null)){
    try{selectedSender=await selectedBroadcastSender(c,body.lineAccountId??existing.line_account_id,body.senderId);}catch(e){if(e instanceof GapError)return c.json({success:false,error:e.code},e.status);throw e;}
  }
  if(existing.correction_of_broadcast_id && (body.targetType!==undefined&&body.targetType!==existing.target_type || body.targetTagId || body.segmentConditions && !sameJsonMeaning(existing.segment_conditions,body.segmentConditions) || body.lineAccountId&&body.lineAccountId!==existing.line_account_id || body.messageOptions&&deliveryLimitFromOptions(body.messageOptions))) return c.json({success:false,error:'correction_audience_is_fixed'},409);
  const updates: Parameters<typeof updateBroadcast>[2] = {
    ...(selectedSender?{sender_id:selectedSender.senderId,sender_snapshot_json:selectedSender.senderSnapshotJson}:{}),
    title: body.title,
    message_type: body.messageType,
    message_content: body.messageContent,
    ...(body.messageBubbles !== undefined
      ? { message_bubbles_json: JSON.stringify(body.messageBubbles) }
      : {}),
    target_type: body.targetType,
    target_tag_id: body.targetTagId,
    ...(segmentConditions !== undefined ? { segment_conditions: segmentConditions } : {}),
    ...(stealthSpreadMinutes !== undefined
      ? { stealth_spread_minutes: stealthSpreadMinutes }
      : {}),
    scheduled_at: body.scheduledAt,
    ...(body.trackLinks !== undefined ? { track_links: body.trackLinks ? 1 : 0 } : {}),
    ...(body.folderId !== undefined ? { folder_id: body.folderId } : {}),
    ...(body.measureOpens !== undefined ? { measure_opens: body.measureOpens ? 1 : 0 } : {}),
    ...(statusUpdate !== undefined ? { status: statusUpdate } : {}),
    ...(body.internalMemo !== undefined ? { internal_memo: body.internalMemo } : {}),
    ...(body.draftStep !== undefined ? { draft_step: body.draftStep } : {}),
    ...(body.saveAsDraft ? { draft_payload_json: JSON.stringify(body) } : {}),
    ...(body.messageOptions !== undefined
      ? { message_options_json: body.messageOptions === null ? null : JSON.stringify(body.messageOptions) }
      : {}),
    ...(body.afterActionVersionId !== undefined
      ? { after_action_version_id: body.afterActionVersionId }
      : {}),
    ...(limitedMessageOptions === undefined ? {} : {message_options_json:limitedMessageOptions}),
    // 解決失敗の再予約、またはsnapshotの意味を実際に変える編集だけを新しい試行にする。
    // 画面は未変更項目もPUTへ含めるため、presenceだけで判定するとprovider再試行で
    // 固定snapshotを誤って捨ててしまう。
    resetCommonVarSnapshot,
    commonVarPin,
    resetApproval: snapshotSemanticsChanged,
    approvalConfirmedCount,
    resetDeliveryAttempt: true,
  };
  let updated;
  try {
    updated = await updateBroadcast(c.env.DB, id, updates, body.expectedVersion);
  } catch (updateError) {
    if (commonVarPin && isCommonVarGuardError(updateError)) {
      return c.json(reservationPinConflictErrorBody(), 409);
    }
    logger.error("broadcasts.update_approval_definition_failed");
    return c.json({ success: false, error: '本文と承認状態を保存できませんでした。画面を読み直し、内容を確かめてから保存し直してください。', code: 'BROADCAST_SAVE_FAILED' }, 503);
  }

  if (!updated) {
    return c.json({ success: false, error: '別の画面で下書きが更新されました', code: 'VERSION_CONFLICT' }, 409);
  }

  /*
   * 二者承認。承認の対象（宛先・本文）が変わったら、もらった承認は
   * 白紙に戻す。古い内容への承認で新しい内容を送らせない。
   */
  if (snapshotSemanticsChanged) {
    try {
      const approval = await import('../features/broadcasts/broadcast-approval/index.js');
      if (approval.readApprovalStatus(existing) === 'pending'
        || approval.readApprovalStatus(existing) === 'approved') {
        await approval.recordBroadcastApprovalEvent(c.env.DB, id, c.get('staff')?.id ?? '', 'cancelled', '内容の変更');
      }
    } catch (approvalError) {
      logger.error("broadcasts.broadcasts_id_put_failed");
    }
  }

  await recordLifecycle(
    c.env.DB, id, c.get('staff')?.id, makesNewReservation ? 'scheduled' : 'updated',
  );
  return c.json({ success: true, data: updated ? serializeBroadcast(updated) : null });
};

function containsCancelVersion(text: string): boolean {
  // Decode individual escapes even if another part of the body is malformed.
  let normalized = text;
  for (let i = 0; i < 3; i++) {
    normalized = normalized.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  return /expected\s*version/i.test(normalized);
}

export const post__api_broadcasts_id_cancel_2 = async (c: Context<Env, "/api/broadcasts/:id/cancel">) => {
  const id = c.req.param('id');
  const existing = await getBroadcastById(c.env.DB, id);
  if (!existing || !await canAccessBroadcast(c.env.DB, c.get('staff'), existing)) {
    return fail(c, 404, 'BROADCAST_NOT_FOUND');
  }
  if (existing?.hq_run_id) return c.json({ success: false, error: '統括からの配信は、統括の配信画面で操作してください' }, 403);
  const body = validatedInputBody(c) ?? {};
  if(!validatedInputBody(c)) {
    let value: unknown;
    const bytes=await readBoundedBytes(c.req.raw,64*1024);
    if(bytes===null)return c.json({success:false,error:'送信内容が大きすぎます'},413);
    if(bytes.length){
      const type=(c.req.header('content-type')??'').split(';')[0].trim().toLowerCase();
      if(type==='application/x-www-form-urlencoded') {
        const text=new TextDecoder().decode(bytes);
        const values=new URLSearchParams(text).getAll('expectedVersion');
        if (containsCancelVersion(text)) {
          if (values.length === 0) return inputError(c,{success:false,error:'版を確認してください'},400,['expectedVersion']);
          try { new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes); decodeURIComponent(text.replace(/\+/g, ' ')); }
          catch { return inputError(c,{success:false,error:'送信内容の形式を確認してください'},400,['expectedVersion']); }
        }
        if(values.length>1)return inputError(c,{success:false,error:'版を確認してください'},400,['expectedVersion']);
        value=values[0];
      } else if(type==='multipart/form-data') {
        try {
          const form=await new Request(c.req.url,{method:'POST',headers:c.req.raw.headers,body:bytes}).formData();
          const values=form.getAll('expectedVersion');
          if(values.length>1)return inputError(c,{success:false,error:'版を確認してください'},400,['expectedVersion']);
          value=values[0];
        } catch { return inputError(c,{success:false,error:'送信内容の形式を確認してください'},400); }
      } else {
        // Content-Type が違っても JSON またはフォームとして読める版は照合する。
        const text=new TextDecoder().decode(bytes);
        if (containsCancelVersion(text)) {
          try {
            new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
            if (text.trimStart().startsWith('{')) {
              const parsed: unknown = JSON.parse(text);
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('expectedVersion' in parsed)) throw new Error('invalid version');
              body.expectedVersion = (parsed as Record<string, unknown>).expectedVersion;
            } else {
              decodeURIComponent(text.replace(/\+/g, ' '));
              const values = new URLSearchParams(text).getAll('expectedVersion');
              if (values.length !== 1) throw new Error('invalid version');
              value = values[0];
            }
          } catch { return inputError(c,{success:false,error:'送信内容の版を確認してください'},400,['expectedVersion']); }
        }
      }
    }
    if(value!==undefined) {
      if(typeof value!=='string'||!/^\d+$/.test(value))return inputError(c,{success:false,error:'版を確認してください'},400,['expectedVersion']);
      body.expectedVersion=Number(value);
    }
  }
  const version = body.expectedVersion;
  if (version !== undefined && (!Number.isSafeInteger(version) || (version as number) < 1)) {
    return inputError(c, { success: false, error: 'expectedVersion must be a positive integer' }, 400, ['expectedVersion']);
  }
  const conflict = async () => {
    const latest = await getBroadcastById(c.env.DB, id);
    if (!latest || !await canAccessBroadcast(c.env.DB, c.get('staff'), latest)) return fail(c, 404, 'BROADCAST_NOT_FOUND');
    return c.json({ success: false, code: 'VERSION_CONFLICT', error: 'ほかの人が予約を変えました。読み直してから、もう一度選んでください', data: serializeBroadcast(latest) }, 409);
  };
  if (version !== undefined && version !== (existing.lock_version ?? 1)) return conflict();
  if (existing.status !== 'scheduled' || !existing.scheduled_at) {
    return version === undefined ? c.json({ success: false, error: 'Only scheduled broadcasts can be cancelled' }, 409) : conflict();
  }

  const result = await c.env.DB.prepare(
    `UPDATE broadcasts
       SET status = 'draft', scheduled_at = NULL, batch_lock_at = NULL,
           common_var_snapshot = NULL, common_var_snapshot_at = NULL,
           approval_status = CASE WHEN approval_status IN ('pending','approved','expired') THEN 'none' ELSE approval_status END,
           approval_decided_by_staff_id = NULL, approval_decided_at = NULL, approval_confirmed_count = NULL,
           lock_version = COALESCE(lock_version, 1) + 1
       WHERE id = ? AND status = 'scheduled' AND scheduled_at IS NOT NULL
         AND (? IS NULL OR COALESCE(lock_version, 1) = ?)`,
  ).bind(id, version ?? null, version ?? null).run();

  if ((result.meta.changes ?? 0) !== 1) {
    return version === undefined ? c.json({ success: false, error: 'Broadcast is no longer scheduled' }, 409) : conflict();
  }

  const updated = await getBroadcastById(c.env.DB, id);
  if (!updated) {
      throw new Error('broadcast_missing_after_cancellation');
  }
  if (existing.line_account_id && storedDeliveryLimit(existing)) await releaseQuotaSlot(c.env.DB,existing.line_account_id,id);
  await recordLifecycle(c.env.DB, id, c.get('staff')?.id, 'cancelled');
  // 承認は上の更新で一緒に消す。残すと、承認者の操作だけで日時の無い配信が送られてしまう。
  // 記録の失敗で、済んだ取り消しを失敗にしない。
  try {
    const approval = await import('../features/broadcasts/broadcast-approval/index.js');
    if (['pending', 'approved'].includes(approval.readApprovalStatus(existing))) {
      await approval.recordBroadcastApprovalEvent(c.env.DB, id, c.get('staff')?.id ?? '', 'cancelled', '予約の取り消し');
    }
  } catch {
    logger.error('broadcasts.broadcasts_id_put_failed');
  }
  return c.json({ success: true, data: serializeBroadcast(updated) });
};

export const post__api_broadcasts_id_stop_3 = async (c: Context<Env, "/api/broadcasts/:id/stop">) => {
  const id = c.req.param('id');
  const existing = await getBroadcastById(c.env.DB, id);
  if (!existing || !await canAccessBroadcast(c.env.DB, c.get('staff'), existing)) {
    return fail(c, 404, 'BROADCAST_NOT_FOUND');
  }
  if (existing?.hq_run_id) return c.json({ success: false, error: '統括からの配信は、統括の配信画面で操作してください' }, 403);

  /*
   * 全員配信（target_type='all'）は止められない。
   *
   * LINE の broadcast の口は「全員へ配って」と1回頼むだけで、こちらに
   * 宛先の一覧が無い。頼んだあとに止める手段が LINE 側に無いので、
   * **できないことをできるように見せない**。
   */
  if (existing.target_type === 'all' && !existing.segment_conditions) {
    return c.json({
      success: false,
      error: '全員への配信は、送り始めると途中で止められません（LINE側に停止の口がありません）。',
      code: 'BROADCAST_NOT_STOPPABLE',
    }, 409);
  }
  if (existing.status !== 'sending') {
    return c.json({
      success: false,
      error: '送信中の配信だけ停止できます。',
      code: 'BROADCAST_NOT_SENDING',
    }, 409);
  }

  // 冪等: もう止まっているなら、同じ結果をそのまま返す。連打や再送信で
  // 失敗に見せない（運用者は「止まったのか、止まっていないのか」だけを
  // 知りたい）。
  const rawExisting = existing as unknown as Record<string, unknown>;
  if (rawExisting.stopped_at) {
    return c.json({
      success: true,
      data: {
        ...serializeBroadcast(existing),
        ledger: await broadcastLedgerSummary(c.env.DB, id),
      },
      alreadyStopped: true,
    });
  }

  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const expectedVersion = parseExpectedVersion((body as Record<string, unknown>).expectedVersion);
  if (expectedVersion === null) {
    return inputError(c, {
      success: false,
      error: 'expectedVersion（画面が読み込んだ版）が必要です。',
      code: 'EXPECTED_VERSION_REQUIRED',
    }, 400, ["expectedVersion"]);
  }

  const changes = await requestBroadcastStop(c.env.DB, {
    id,
    expectedVersion,
    actorId: c.get('staff')?.id ?? null,
  });
  if (changes !== 1) {
    // 負けた側。相手が止めていたなら冪等に成功で返す。そうでなければ
    // 版が食い違っている（別の操作が先に入った）。
    const current = await getBroadcastById(c.env.DB, id);
    const currentRaw = current as unknown as Record<string, unknown> | null;
    if (current && currentRaw?.stopped_at) {
      return c.json({
        success: true,
        data: {
          ...serializeBroadcast(current),
          ledger: await broadcastLedgerSummary(c.env.DB, id),
        },
        alreadyStopped: true,
      });
    }
    return c.json({
      success: false,
      error: '配信の状態が更新されました（自動復旧を含みます）。画面を読み直してからやり直してください。',
      code: 'VERSION_MISMATCH',
    }, 409);
  }

  /*
   * 台帳を締める。
   *
   *   外へ出したあと決着していない相手 → **送達不明**。成功とも失敗とも
   *     断定しない。再送の対象にしない（at-most-once）
   *   押さえただけで外へ出していない相手 → **失敗**。まだ誰にも届いて
   *     いないので送り直してよい
   */
  const closed = await closeClaimsForStop(c.env.DB, id);
  const updated = await getBroadcastById(c.env.DB, id);
  const ledger = await broadcastLedgerSummary(c.env.DB, id);
  await recordBroadcastControlAudit(c, 'broadcast.stop', existing, {
    undeliveredUnknown: closed.unknown,
    releasedForRetry: closed.failed,
    sent: ledger.sent,
  });
  await recordLifecycle(c.env.DB, id, c.get('staff')?.id, 'stopped', {
    undeliveredUnknown: closed.unknown,
    sent: ledger.sent,
  });
  return c.json({
    success: true,
    data: { ...serializeBroadcast(updated ?? existing), ledger },
    stoppedUnknownCount: closed.unknown,
  });
};

export const post__api_broadcasts_id_resume_4 = async (c: Context<Env, "/api/broadcasts/:id/resume">) => {
  const id = c.req.param('id');
  const existing = await getBroadcastById(c.env.DB, id);
  if (!existing || !await canAccessBroadcast(c.env.DB, c.get('staff'), existing)) {
    return fail(c, 404, 'BROADCAST_NOT_FOUND');
  }
  if (existing?.hq_run_id) return c.json({ success: false, error: '統括からの配信は、統括の配信画面で操作してください' }, 403);
  if(!await mayUseBroadcastSender(c,existing))return c.json({success:false,error:'sender_forbidden'},403);
  const rawExisting = existing as unknown as Record<string, unknown>;
  if (existing.status !== 'sending' || !rawExisting.stopped_at) {
    return c.json({
      success: false,
      error: '停止中の配信だけ再開できます。',
      code: 'BROADCAST_NOT_STOPPED',
    }, 409);
  }

  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const expectedVersion = parseExpectedVersion((body as Record<string, unknown>).expectedVersion);
  if (expectedVersion === null) {
    return inputError(c, {
      success: false,
      error: 'expectedVersion（画面が読み込んだ版）が必要です。',
      code: 'EXPECTED_VERSION_REQUIRED',
    }, 400, ["expectedVersion"]);
  }

  const repair=(body as Record<string,unknown>).targetTagId;
  let repairedConditions:string|undefined;
  if(repair!==undefined){
    if(existing.target_type!=='multi-account-dedup'||(typeof repair!=='string'||!repair.trim()))return c.json({success:false,error:'重複除外の停止中配信だけ条件を直せます'},400);
    const boundary=await broadcastWriteBoundary(c,broadcastAccountIds(existing),{operationKey:BROADCAST_DEFINITION_EDIT_KEY});
    if(!boundary.allowed)return c.json({success:false,error:'条件を変更する権限がありません'},403);
    const current=parseStoredSegmentConditions(existing.segment_conditions);
    if(existing.segment_conditions&&!current)return c.json({success:false,error:'絞り込み条件を読み直してください'},409);
    const oldTag=existing.target_tag_id??(current?.rules.length===1&&!current.groups?.length&&current.rules[0]?.type==='tag_exists'?current.rules[0].value:null);
    const replace=(node:SegmentCondition):SegmentCondition=>({...node,rules:node.rules.map(rule=>{
      if((rule.type==='tag_exists'||rule.type==='tag_not_exists')&&rule.value===oldTag)return {...rule,value:repair as string};
      if((rule.type==='tag_all'||rule.type==='tag_not_all')&&Array.isArray(rule.value))return {...rule,value:rule.value.map(id=>id===oldTag?repair as string:id)};
      return rule;
    }),groups:node.groups?.map(replace)});
    repairedConditions=JSON.stringify(current?replace(current):{operator:'AND',rules:[{type:'tag_exists',value:repair}]});
    const issue=await broadcastConditionIssue(c.env.DB,{...existing,target_tag_id:repair as string,segment_conditions:repairedConditions});
    if(issue)return c.json({success:false,error:`条件の${issue}を選び直してください`},422);
    const fixed=await c.env.DB.prepare(`SELECT 1 FROM broadcasts WHERE id=? AND json_valid(dedup_progress) AND json_type(dedup_progress,'$.audience.perAccount')='array'`).bind(id).first();
    if(!fixed)return c.json({success:false,error:'開始時の宛先を確認できません。選び直さず停止しています。'},409);
    const uncovered=await c.env.DB.prepare(`SELECT 1 FROM broadcasts b,json_each(b.dedup_progress,'$.audience.perAccount') a,json_each(a.value,'$.recipients') r
      JOIN friends f ON f.id=json_extract(r.value,'$.friendId') AND f.is_following=1
      WHERE b.id=? AND json_extract(r.value,'$.identKey') NOT IN (SELECT value FROM json_each(b.dedup_progress,'$.sentIdentKeys'))
      AND NOT EXISTS(SELECT 1 FROM broadcast_send_claims c WHERE c.broadcast_id=b.id AND c.friend_id=f.id AND (c.state IN ('sent','unknown') OR c.dispatched_at IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM friend_tags ft WHERE ft.friend_id=f.id AND ft.tag_id=?) LIMIT 1`).bind(id,repair).first();
    if(uncovered)return c.json({success:false,error:'開始時の未送信対象を含むタグを選んでください。宛先を変える場合は新しい配信を作ってください。'},409);

  }
  const changes = await resumeBroadcastSending(c.env.DB, {
    id,
    expectedVersion,
    segmentConditions: repairedConditions??queueMarkerFor(existing),
    targetTagId: repair as string|null|undefined,
  });
  if (changes !== 1) {
    return c.json({
      success: false,
      error: '別の操作が先に入りました。画面を読み直してからやり直してください。',
      code: 'VERSION_MISMATCH',
    }, 409);
  }

  const updated = await getBroadcastById(c.env.DB, id);
  const ledger = await broadcastLedgerSummary(c.env.DB, id);
  await recordBroadcastControlAudit(c, 'broadcast.resume', existing, { sent: ledger.sent });
  await recordLifecycle(c.env.DB, id, c.get('staff')?.id, 'resumed');
  kickQueueProcessing(c, 'resume');
  return c.json({ success: true, data: { ...serializeBroadcast(updated ?? existing), ledger } });
};

export const get__api_broadcasts_id_retry_scope_6 = async (c: Context<Env, "/api/broadcasts/:id/retry-scope">) => {
  const staff = c.get('staff');
  if (
    !hasStaffAccess(staff, BROADCAST_JOB_RETRY_KEY, false)
    || (staff?.role === 'staff' && staff.hqRole !== 'operator' && !hasStaffAccess(staff, '/broadcasts', false))
  ) {
    return c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
  }
  const id = c.req.param('id');
  if (await simulationContext(c.env.DB, id)) {
    return c.json({ success: false, error: 'simulation_transport_only' }, 409);
  }
  const existing = await getBroadcastById(c.env.DB, id);
  if (!existing || !await canAccessBroadcast(c.env.DB, staff, existing)) {
    return fail(c, 404, 'BROADCAST_NOT_FOUND');
  }
  if (existing.hq_run_id) {
    return c.json({ success: false, error: '統括からの配信は、統括の配信画面で操作してください' }, 403);
  }
  if (existing.target_type === 'all' && !existing.segment_conditions) {
    return c.json({
      success: false,
      error: '全員への配信は宛先の一覧を持たないため、失敗した相手だけの再送ができません。',
      code: 'BROADCAST_NOT_RETRYABLE',
    }, 409);
  }
  if (!await mayUseBroadcastSender(c, existing)) {
    return c.json({ success: false, error: 'sender_forbidden' }, 403);
  }
  const rawExisting = existing as unknown as Record<string, unknown>;
  const stopped = !!rawExisting.stopped_at;
  if (!(existing.status === 'sent' || (existing.status === 'sending' && stopped))) {
    return c.json({
      success: false,
      error: '送信済み、または停止中の配信だけ再送できます。',
      code: 'BROADCAST_NOT_RETRYABLE',
    }, 409);
  }
  const snapshot = await getBroadcastRetryScopes(c.env.DB, id);
  return c.json({ success: true, data: snapshot });
};

export const post__api_broadcasts_id_retry_failed_5 = async (c: Context<Env, "/api/broadcasts/:id/retry-failed">) => {
    const id = c.req.param('id');
    const existing = await getBroadcastById(c.env.DB, id);
    if (!existing || !await canAccessBroadcast(c.env.DB, c.get('staff'), existing)) {
      return fail(c, 404, 'BROADCAST_NOT_FOUND');
    }
    if (existing?.hq_run_id) return c.json({ success: false, error: '統括からの配信は、統括の配信画面で操作してください' }, 403);
    if (existing.target_type === 'all' && !existing.segment_conditions) {
      return c.json({
        success: false,
        error: '全員への配信は宛先の一覧を持たないため、失敗した相手だけの再送ができません。',
        code: 'BROADCAST_NOT_RETRYABLE',
      }, 409);
    }
    if(!await mayUseBroadcastSender(c,existing))return c.json({success:false,error:'sender_forbidden'},403);
    const rawExisting = existing as unknown as Record<string, unknown>;
    const stopped = !!rawExisting.stopped_at;
    if (!(existing.status === 'sent' || (existing.status === 'sending' && stopped))) {
      return c.json({
        success: false,
        error: '送信済み、または停止中の配信だけ再送できます。',
        code: 'BROADCAST_NOT_RETRYABLE',
      }, 409);
    }

    // 再送できるのは一時的な失敗だけ。恒常的な失敗（ブロックなど）は
    // 送り直しても通らないので対象にしない。
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const scope=body.scope;
    if (scope!==undefined&&!broadcastRetryScope(scope)) {
      return inputError(c,{success:false,error:'確認範囲が正しくありません',code:'INVALID_BULK_SCOPE'},400,['scope']);
    }
    const expectedVersion = parseExpectedVersion((body as Record<string, unknown>).expectedVersion);
    if (expectedVersion === null) {
      return inputError(c, {
        success: false,
        error: 'expectedVersion（画面が読み込んだ版）が必要です。',
        code: 'EXPECTED_VERSION_REQUIRED',
      }, 400, ["expectedVersion"]);
    }

    const retryInput={id,expectedVersion,segmentConditions:queueMarkerFor(existing)};
    let attemptNo: number | null = null;
    let reopened = 0;
    let skippedInactiveCount = 0;
    let changes = 0;

    if (scope !== undefined) {
      const scopedAttempt = await beginScopedBroadcastRetryAttempt(c.env.DB, retryInput, scope);
      if (!scopedAttempt.matched) {
        if (scopedAttempt.conflictReason === 'out_of_scope_unsent') {
          return c.json(outOfScopeUnsentClaimConflict(scopedAttempt.currentCount, scopedAttempt.outOfScopeUnsentCount), 409);
        }
        return c.json(bulkScopeConflict(scopedAttempt.currentCount), 409);
      }
      if (scopedAttempt.currentCount === 0) {
        return c.json({ success: false, error: '再送できる相手がいません。', code: 'NO_RETRY_TARGET' }, 409);
      }
      changes = scopedAttempt.changes;
      attemptNo = scopedAttempt.attemptNo;
      reopened = scopedAttempt.reopened;
      skippedInactiveCount = scopedAttempt.skippedInactiveCount;
    } else {
      const unscopedAttempt = await beginUnscopedBroadcastRetryAttempt(c.env.DB, retryInput);
      if (unscopedAttempt.noTarget) {
        return c.json({
          success: false,
          error: '再送できる相手がいません。一時的な失敗だけを送り直します（送達不明・届けられなかった相手は送りません）。',
          code: 'NO_RETRY_TARGET',
        }, 409);
      }
      if (unscopedAttempt.outOfScopeUnsentCount > 0) {
        return c.json(outOfScopeUnsentClaimConflict(unscopedAttempt.currentCount, unscopedAttempt.outOfScopeUnsentCount), 409);
      }
      changes = unscopedAttempt.changes;
      attemptNo = unscopedAttempt.attemptNo;
      reopened = unscopedAttempt.reopened;
      skippedInactiveCount = unscopedAttempt.skippedInactiveCount;
    }

    if (changes !== 1 || attemptNo === null) {
      return c.json({
        success: false,
        error: '別の操作が先に入りました。画面を読み直してからやり直してください。',
        code: 'VERSION_MISMATCH',
      }, 409);
    }

    const updated = await getBroadcastById(c.env.DB, id);
    const ledger = await broadcastLedgerSummary(c.env.DB, id);
    await recordBroadcastControlAudit(c, 'broadcast.retry_failed', existing, {
      attemptNo,
      retryTargets: reopened,
      skippedInactiveCount,
      skippedUnknown: ledger.unknown,
    });
    await recordLifecycle(c.env.DB, id, c.get('staff')?.id, 'retried', {
      attemptNo,
      retryTargets: reopened,
      skippedInactiveCount,
    });
    kickQueueProcessing(c, 'retry-failed');
    return c.json({
      success: true,
      data: { ...serializeBroadcast(updated ?? existing), ledger },
      attemptNo,
      retryTargets: reopened,
      skippedInactiveCount,
    }, 202);
  };
