import {FolderWriteFailure} from './folder-write-failure.js';
import { CouponDeliveryBlockedError } from '../services/coupon-delivery-error.js';
import { RecipientInterpolationError } from './recipient-interpolation-error.js';
import type { Context, ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createInvocationContext, currentInvocation, logger, runWithInvocation } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { reportHarnessErrorToSlack } from '../services/codex-slack-relay.js';

/** 既存の案内と復旧用データを保ったまま、予期しない失敗を共通処理へ渡す。 */
export class UnexpectedRouteError extends HTTPException {
  constructor(c: Context, body: Record<string, unknown>) {
    super(500, { res: c.json(body, 500) });
  }
}

/**
 * 障害の識別番号を共通の依頼番号へ接続する。入力や例外の自由文は記録しない。
 */
export const unhandledWorkerError: ErrorHandler<Env> = (error, c) => {
  if (error instanceof CouponDeliveryBlockedError) return c.json({success:false,error:error.message,code:error.code},422);
  if (error instanceof RecipientInterpolationError) return c.json({success:false,error:'差し込みの必要な値を確認できませんでした',code:'RECIPIENT_INTERPOLATION_UNRESOLVED',data:{failures:error.failures}},422);
  const context = currentInvocation() ?? createInvocationContext('http');
  return runWithInvocation(context, async () => {
    const incidentId = context.requestId;
    const method = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(c.req.method) ? c.req.method : 'OTHER';
    const route = `${method} ${c.req.routePath || '(unmatched)'}`;
    logger.error('unhandled_worker_error');
    if (error instanceof FolderWriteFailure) {
      // Select literal event names so the logging safety check can verify every branch.
      const folderFailureCode =
        error.reason === 'unique_folder_name' ? 'folder_write.unique_folder_name' :
        error.reason === 'unique' ? 'folder_write.unique' :
        error.reason === 'foreign_key' ? 'folder_write.foreign_key' :
        error.reason === 'not_null' ? 'folder_write.not_null' :
        error.reason === 'check' ? 'folder_write.check' :
        error.reason === 'schema_column' ? 'folder_write.schema_column' :
        error.reason === 'schema_table' ? 'folder_write.schema_table' :
        error.reason === 'raise_folder_conflict' ? 'folder_write.raise_folder_conflict' :
        error.reason === 'raise_folder_assignment_invalid' ? 'folder_write.raise_folder_assignment_invalid' :
        error.reason === 'raise_hq_folder_scope_invalid' ? 'folder_write.raise_hq_folder_scope_invalid' :
        error.reason === 'type_error' ? 'folder_write.type_error' :
        'folder_write.unknown';
      logger.error(folderFailureCode);
    }
    const report = reportHarnessErrorToSlack(c.env, {
      source: 'worker', message: 'unhandled_worker_error', path: route, incidentId,
      ...(error instanceof FolderWriteFailure ? {folderWrite:{operation:error.operation,reason:error.reason}} : {}),
    }).catch(() => { logger.error("worker.report_error_to_slack_failed"); });
    try { c.executionCtx.waitUntil(report); } catch { void report; }
    if (error instanceof UnexpectedRouteError) {
      const response = error.getResponse();
      const body = await response.json<Record<string, unknown>>();
      return new Response(JSON.stringify({ ...body, incidentId }), { status: 500, headers: response.headers });
    }
    return c.json({ success: false, error: 'Internal Server Error', incidentId }, 500);
  });
};
