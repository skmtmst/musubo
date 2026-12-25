import { logger } from '@line-crm/shared/server';
import { inputError } from '../lib/input-errors.js';
import { fail } from '../lib/fail.js';
import { getAttributionDecisionView } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { readApprovalDecision, offerActionFailureMessage, BULK_APPROVAL_MAX_ITEMS, BulkApprovalItemResult, isEventVisibleToStaff, bulkItemAccountId, bulkApprovalReviewCheck, verifyBulkApprovalAccountScope } from './conversions-definition.js';
import { followupLeftMessage, NOTICE_TEXT, REST_LEFT_TEXT, returnLimitMessage, runApprovalNoticeOnly, runConversionApproval, VERSION_CHANGED_TEXT } from './conversion-approval-run.js';
import type { Context } from 'hono';

export const get__api_conversions_events_id_attribution_1 = async (c: Context<Env, "/api/conversions/events/:id/attribution">) => {
  try {
    const view = await getAttributionDecisionView(c.env.DB, c.req.param('id'));
    if (!view) {
      return c.json({ success: false, error: 'この成果の付け方の記録がありません' }, 404);
    }
    return c.json({
      success: true,
      data: {
        conversionEventId: view.conversionEventId,
        affiliateId: view.affiliateId,
        refCode: view.refCode,
        offerId: view.offerId,
        offerVersionId: view.offerVersionId,
        reason: view.reason,
        windowDays: view.windowDays,
        candidates: view.candidates.map((candidate) => ({
          affiliateId: candidate.affiliateId,
          affiliateName: candidate.affiliateName,
          refCode: candidate.refCode,
          touchedAt: candidate.touchedAt,
          offerId: candidate.offerId,
          offerName: candidate.offerName,
          chosen: candidate.chosen,
          skipReason: candidate.skipReason,
          windowDays: candidate.windowDays,
        })),
        createdAt: view.createdAt,
      },
    });
  } catch (err) {
    throw err;
  }
};

export const patch__api_conversions_events_id_approval_2 = async (c: Context<Env, "/api/conversions/events/:id/approval">) => {
  // 保存されていない変更を監査へ載せないよう、更新の成功確定後に記録する。
  // 書いていたため、400/404の失敗も「更新」の記録に混ざっていた。
  try {
    const body = await c.req
      .json<{ status?: unknown; expectedStatus?: unknown; only?: unknown; approvedAt?: unknown }>()
      .catch(() => ({}) as { status?: unknown; expectedStatus?: unknown; only?: unknown; approvedAt?: unknown });

    const parsed = readApprovalDecision(body);
    if (!parsed.ok) {
      return inputError(c, { success: false, error: parsed.error }, 400, ["status","expectedStatus"]);
    }
    // only: notice は「承認の後の処理は済み、知らせだけが残った」と返した成果の送り直し。承認のままの送り直しにだけ使える。
    // approvedAt は、その返事に入っていた承認の版。今の版と違えば送らずに断る。
    const noticeOnly = body.only === 'notice';
    if (body.only !== undefined && (!noticeOnly || parsed.status !== 'approved' || parsed.expectedStatus !== 'approved')) {
      return inputError(c, { success: false, error: 'only は、承認のままの送り直しで notice だけを指定できます' }, 400, ["only"]);
    }
    if (noticeOnly && (typeof body.approvedAt !== 'string' || !body.approvedAt)) {
      return inputError(c, { success: false, error: '知らせだけの送り直しには、承認の版を指定してください' }, 400, ["approvedAt"]);
    }

    const eventId = c.req.param('id');
    const run = noticeOnly
      ? await runApprovalNoticeOnly(c, eventId, body.approvedAt as string)
      : await runConversionApproval(c, eventId, parsed.status, parsed.expectedStatus);
    if (run.kind === 'refused' && run.outcome === 'not_found') {
      // 存在しない成果とアフィリエイト帰属のない成果は、どちらも404にする。
      return fail(c, 404, 'ATTRIBUTED_CONVERSION_EVENT_NOT_FOUND');
    }
    if (run.kind === 'refused' && run.outcome === 'conflict') {
      // ほかの人が先に別の判断をしている。上書きせず409で返し、画面は読み直しを促す。
      return c.json(
        {
          success: false,
          code: 'approval_conflict',
          error: noticeOnly ? VERSION_CHANGED_TEXT : 'ほかの人が先に判断しました。一覧を読み直して確認してください。',
          data: { id: eventId, currentStatus: run.currentStatus },
        },
        409,
      );
    }
    if (run.kind === 'refused') {
      // 記録した当時の報酬額を確認できない成果は、承認すると今の額で
      // 固まってしまうため承認しない。状態は変えず、監査にも残さない。
      // 422 を返す: fetchApi は本文だけを文言として画面へ渡す。
      return inputError(c, {
          success: false,
          code: 'approval_unbillable',
          error: '記録した当時の報酬額を確認できないため、承認できませんでした。対応方法が決まるまでこのままにしてください。',
          data: { id: eventId, currentStatus: run.currentStatus },
        }, 422, ["status","expectedStatus"]);
    }
    if (run.kind === 'return_limit') {
      return inputError(c, {
          success: false,
          code: 'approval_return_limit',
          error: returnLimitMessage(run.amount),
          data: { id: eventId, currentStatus: run.currentStatus, amount: run.amount },
        }, 422, []);
    }
    // 保存できたか分からない。500 を返し、画面には「結果を確認できない」と扱わせる。
    if (run.kind === 'unverified') throw run.cause;
    // 判断は保存済みで、後の処理だけが残った。失敗とも成功とも返さず、同じ判断を送り直して残りを終えられることを伝える。
    // 422 を返す: 500 だと画面は「結果を確認できない」としか言えない。
    if (run.kind === 'offer_actions_left') {
      return inputError(c, {
          success: false,
          code: 'offer_actions_incomplete',
          error: offerActionFailureMessage(run.failures, run.noticeHeld),
          data: { id: eventId, approvalStatus: 'approved', actionFailures: run.failures },
        }, 422, []);
    }
    if (run.kind === 'followup_left' || run.kind === 'notice_left') {
      return inputError(c, {
          success: false,
          // approval_notice_incomplete は、残りが知らせだけ。画面は only: notice で送り直し、後の処理を動かさない。
          code: run.kind === 'notice_left' ? 'approval_notice_incomplete' : 'approval_followup_incomplete',
          error: run.kind === 'notice_left' ? NOTICE_TEXT[run.notice] : followupLeftMessage(parsed.status),
          data: { id: eventId, approvalStatus: parsed.status, ...(run.kind === 'notice_left' ? { approvedAt: run.approvedAt } : {}) },
        }, 422, []);
    }
    // 知らせだけの送り直しで、ほかにも残りがあった。何も送っていない。画面は次に、いつもの送り直しで残りをやり直す。
    if (run.kind === 'rest_left') {
      return inputError(c, {
          success: false, code: 'approval_followup_incomplete', error: REST_LEFT_TEXT[run.rest],
          data: { id: eventId, approvalStatus: parsed.status },
        }, 422, []);
    }
    // 送る相手か設定が無く、1通も送っていない。支払いの画面の直す入口と同じ扱いにする。
    if (run.kind === 'notice_none') {
      return inputError(c, {
          success: false, code: 'approval_notice_none', error: NOTICE_TEXT.none,
          data: { id: eventId, approvalStatus: parsed.status },
        }, 422, []);
    }
    // 同じ状態へのクリックはエラーを見せず、冪等な200として返す。
    return c.json({
      success: true,
      data: { id: eventId, approvalStatus: parsed.status, ...(run.alreadySet ? { alreadySet: true } : {}), ...(run.noticeUnknown ? { notice: NOTICE_TEXT.unknown } : {}) },
    });
  } catch (err) {
    throw err;
  }
};

export const post__api_conversions_approvals_bulk_3 = async (c: Context<Env, "/api/conversions/approvals/bulk">) => {
  try {
    const body = await c.req
      .json<{ items?: unknown; lineAccountId?: unknown }>()
      .catch(() => ({}) as { items?: unknown; lineAccountId?: unknown });
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > BULK_APPROVAL_MAX_ITEMS) {
      return inputError(c, { success: false, error: `items must be 1-${BULK_APPROVAL_MAX_ITEMS} approval decisions` }, 400, ["items"]);
    }
    const accountScopeError = await verifyBulkApprovalAccountScope(c, body.lineAccountId, body.items);
    if (accountScopeError) return accountScopeError;
    const result: BulkApprovalItemResult = { succeeded: [], conflicted: [], denied: [], reviewRequired: [], failed: [] };
    // m22u : 入口で有効と判定されたアカウントの集合。対象ごとに機能オフを
    // 確認し、オフなら1件ずつ失敗として返す（A指定でB対象を通さない）。
    const enabledAccounts = c.get('staff')?.featureEnabledLineAccountIds;
    for (const raw of body.items) {
      const item = (raw ?? {}) as { id?: unknown; status?: unknown; expectedStatus?: unknown };
      const itemId = typeof item.id === 'string' ? item.id : '';
      try {
        if (!itemId) {
          result.failed.push({ id: '', error: 'id is required' });
          continue;
        }
        const parsed = readApprovalDecision(item);
        if (!parsed.ok) {
          result.failed.push({ id: itemId, error: parsed.error });
          continue;
        }
        const visible = await isEventVisibleToStaff(c.env.DB, c.get('staff'), itemId);
        if (!visible) {
          result.denied.push(itemId);
          continue;
        }
        if (enabledAccounts !== undefined) {
          const accountId = await bulkItemAccountId(c.env.DB, itemId);
          if (accountId === null || !enabledAccounts.includes(accountId)) {
            result.failed.push({ id: itemId, error: 'このLINEアカウントでは成果の承認機能がオフになっています' });
            continue;
          }
        }
        if (parsed.status === 'approved') {
          const reviewCheck = await bulkApprovalReviewCheck(c.env.DB, itemId);
          if (reviewCheck && reviewCheck.approvalStatus === parsed.expectedStatus && reviewCheck.reasons.length > 0) {
            result.reviewRequired.push({ id: itemId, reasons: reviewCheck.reasons });
            continue;
          }
        }
        const run = await runConversionApproval(c, itemId, parsed.status, parsed.expectedStatus);
        if (run.kind === 'refused') {
          if (run.outcome === 'conflict') result.conflicted.push({ id: itemId, currentStatus: run.currentStatus });
          else result.failed.push({
            id: itemId,
            error: run.outcome === 'not_found'
              ? 'Attributed conversion event not found'
              : '記録した当時の報酬額を確認できないため承認できません',
          });
          continue;
        }
        if (run.kind === 'return_limit') {
          result.failed.push({ id: itemId, error: returnLimitMessage(run.amount) });
          continue;
        }
        // 保存できたか分からない。失敗にも成功にも数えず、確かめてもらう。
        if (run.kind === 'unverified') {
          logger.error('conversions.conversions_approvals_bulk_post_unverified');
          result.failed.push({ id: itemId, error: '結果を確認できませんでした。一覧を読み直して今の状態を確かめてください', decision: 'unknown' });
          continue;
        }
        // 判断は保存済みで、後の処理だけが残った。succeeded へは入れず、保存済みの印を付けて分ける。
        if (run.kind !== 'done') {
          result.failed.push({
            id: itemId,
            error: run.kind === 'offer_actions_left' ? offerActionFailureMessage(run.failures, run.noticeHeld)
              : run.kind === 'notice_left' ? NOTICE_TEXT[run.notice]
              : run.kind === 'notice_none' ? NOTICE_TEXT.none
              : run.kind === 'rest_left' ? REST_LEFT_TEXT[run.rest] : followupLeftMessage(parsed.status),
            decision: 'saved',
            ...(run.kind === 'notice_left' ? { left: 'notice' as const, approvedAt: run.approvedAt } : {}),
          });
          continue;
        }
        result.succeeded.push(itemId);
        if (run.noticeUnknown) (result.noticeUnknown ??= []).push(itemId);
      } catch (err) {
        // m22u : 途中の失敗で全体を500にしない。処理済み・失敗の一覧を
        // 必ず返し、一部だけ承認済みのまま黙って止まらないようにする。
        logger.error("conversions.conversions_approvals_bulk_post_failed");
        // ここに来るのは、判断を送る前か、まだ保存されていないと確かめた後だけ。
        result.failed.push({ id: itemId, error: '処理できませんでした。もう一度お試しください' });
      }
    }
    return c.json({ success: true, data: result });
  } catch (err) {
    throw err;
  }
};
