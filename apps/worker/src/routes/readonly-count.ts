import { Hono } from 'hono';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';

const APPROVAL = `WITH approval_rows AS (
  SELECT
    n.id,
    n.line_account_id,
    n.channel,
    CASE
      WHEN n.metadata IS NOT NULL
        AND json_valid(n.metadata) = 1
        AND json_type(n.metadata) = 'object'
        AND json_type(n.metadata, '$.broadcastId') = 'text'
        AND trim(json_extract(n.metadata, '$.broadcastId')) <> ''
      THEN trim(json_extract(n.metadata, '$.broadcastId'))
      ELSE NULL
    END AS broadcast_id
  FROM notifications n
  WHERE n.event_type LIKE 'broadcast.approval.%'
     OR (n.category = 'update' AND lower(n.event_type) LIKE '%approval%')
),
evaluated AS (
  SELECT
    a.id,
    a.line_account_id,
    a.channel,
    a.broadcast_id,
    CASE WHEN a.broadcast_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.id = a.broadcast_id)
      THEN 1 ELSE 0 END AS has_broadcast,
    (SELECT bec.created_via FROM broadcast_execution_contexts bec
      WHERE bec.broadcast_id = a.broadcast_id) AS ctx_created_via,
    CASE WHEN a.broadcast_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM mcp_call_logs l
        WHERE l.target_type = 'broadcast'
          AND l.target_id = a.broadcast_id
          AND l.result = 'ok'
      ) THEN 1 ELSE 0 END AS has_mcp_log
  FROM approval_rows a
),
classified AS (
  SELECT
    e.id,
    e.line_account_id,
    e.channel,
    CASE
      WHEN e.line_account_id IS NULL THEN 'quarantined_unknown_approval'
      WHEN e.broadcast_id IS NULL THEN 'quarantined_unknown_approval'
      WHEN e.has_broadcast = 0 THEN 'quarantined_unknown_approval'
      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 1 THEN 'quarantined_unknown_approval'
      WHEN e.ctx_created_via = 'mcp' OR e.has_mcp_log = 1 THEN 'mcp_broadcast_approvers'
      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 0 THEN 'broadcast_approvers'
      ELSE 'quarantined_unknown_approval'
    END AS target_scope,
    CASE
      WHEN e.line_account_id IS NULL THEN 'missing_line_account_id'
      WHEN e.broadcast_id IS NULL THEN 'missing_or_invalid_broadcast_id'
      WHEN e.has_broadcast = 0 THEN 'broadcast_not_found'
      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 1 THEN 'conflicting_manual_and_mcp_log'
      WHEN e.ctx_created_via = 'mcp' THEN 'context_mcp'
      WHEN e.has_mcp_log = 1 THEN 'mcp_call_log_only'
      WHEN e.ctx_created_via = 'manual' THEN 'context_manual'
      WHEN e.ctx_created_via IS NULL THEN 'missing_execution_context'
      ELSE 'unexpected_created_via'
    END AS classification_reason
  FROM evaluated e
)`;
const QUARANTINED = `WITH approval_rows AS (
  SELECT
    n.id,
    n.line_account_id,
    n.channel,
    CASE
      WHEN n.metadata IS NOT NULL
        AND json_valid(n.metadata) = 1
        AND json_type(n.metadata) = 'object'
        AND json_type(n.metadata, '$.broadcastId') = 'text'
        AND trim(json_extract(n.metadata, '$.broadcastId')) <> ''
      THEN trim(json_extract(n.metadata, '$.broadcastId'))
      ELSE NULL
    END AS broadcast_id
  FROM notifications n
  WHERE n.event_type LIKE 'broadcast.approval.%'
     OR (n.category = 'update' AND lower(n.event_type) LIKE '%approval%')
),
evaluated AS (
  SELECT
    a.id,
    a.line_account_id,
    a.channel,
    a.broadcast_id,
    CASE WHEN a.broadcast_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.id = a.broadcast_id)
      THEN 1 ELSE 0 END AS has_broadcast,
    (SELECT bec.created_via FROM broadcast_execution_contexts bec
      WHERE bec.broadcast_id = a.broadcast_id) AS ctx_created_via,
    CASE WHEN a.broadcast_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM mcp_call_logs l
        WHERE l.target_type = 'broadcast'
          AND l.target_id = a.broadcast_id
          AND l.result = 'ok'
      ) THEN 1 ELSE 0 END AS has_mcp_log
  FROM approval_rows a
),
classified AS (
  SELECT
    e.id,
    e.line_account_id,
    e.channel,
    CASE
      WHEN e.line_account_id IS NULL THEN 'quarantined_unknown_approval'
      WHEN e.broadcast_id IS NULL THEN 'quarantined_unknown_approval'
      WHEN e.has_broadcast = 0 THEN 'quarantined_unknown_approval'
      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 1 THEN 'quarantined_unknown_approval'
      WHEN e.ctx_created_via = 'mcp' OR e.has_mcp_log = 1 THEN 'mcp_broadcast_approvers'
      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 0 THEN 'broadcast_approvers'
      ELSE 'quarantined_unknown_approval'
    END AS target_scope
  FROM evaluated e
),
quarantined AS (
  SELECT id, line_account_id, channel
  FROM classified
  WHERE target_scope = 'quarantined_unknown_approval'
    AND line_account_id IS NOT NULL
),
quarantined_accounts AS (
  SELECT
    q.line_account_id,
    COUNT(*) AS quarantined_notification_count,
    SUM(CASE WHEN q.channel IN ('dashboard', 'center') THEN 1 ELSE 0 END) AS quarantined_center_visible_count
  FROM quarantined q
  GROUP BY q.line_account_id
),
quarantined_reads_by_staff AS (
  SELECT DISTINCT q.line_account_id, r.staff_id
  FROM quarantined q
  JOIN staff_notification_reads r ON r.notification_id = q.id
),
visible_staff AS (
  SELECT
    qa.line_account_id,
    qa.quarantined_notification_count,
    qa.quarantined_center_visible_count,
    sm.id AS staff_id,
    sm.role,
    sm.access_level,
    CASE
      WHEN sm.permission_keys IS NOT NULL
        AND json_valid(sm.permission_keys) = 1
        AND json_type(sm.permission_keys) = 'array'
        AND EXISTS (SELECT 1 FROM json_each(sm.permission_keys) j WHERE j.value = 'broadcast.approve')
      THEN 1 ELSE 0
    END AS has_broadcast_approve
  FROM quarantined_accounts qa
  LEFT JOIN line_accounts la ON la.id = qa.line_account_id
  LEFT JOIN staff_members sm
    ON la.id IS NOT NULL
   AND sm.is_active = 1
   AND sm.invite_status = 'active'
   AND COALESCE(sm.tenant_id, '00000000-0000-4000-8000-000000000001')
       = COALESCE(la.tenant_id, '00000000-0000-4000-8000-000000000001')
   AND (
     COALESCE(sm.tenant_id, '00000000-0000-4000-8000-000000000001') = '00000000-0000-4000-8000-000000000001'
     OR EXISTS (SELECT 1 FROM tenants t WHERE t.id = sm.tenant_id AND t.status = 'active')
   )
   AND (
     COALESCE(sm.account_scope, 'all') = 'all'
     OR EXISTS (
       SELECT 1 FROM staff_account_scopes sas
       WHERE sas.staff_id = sm.id AND sas.line_account_id = la.id
     )
   )
)`;
export const COUNT_SQL = {
  approval_notifications: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified`,
  approval_center_visible: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE channel IN ('dashboard', 'center')`,
  approval_affected_accounts: APPROVAL + `\nSELECT COUNT(DISTINCT line_account_id) AS count FROM classified`,
  approval_read_records: APPROVAL + `\nSELECT COUNT(*) AS count FROM staff_notification_reads r JOIN classified c ON c.id = r.notification_id`,
  approval_quarantined_notifications: QUARANTINED + `\nSELECT COUNT(*) AS count FROM quarantined`,
  approval_quarantined_center_visible: QUARANTINED + `\nSELECT COUNT(*) AS count FROM quarantined WHERE channel IN ('dashboard', 'center')`,
  approval_quarantined_visible_staff: QUARANTINED + `\nSELECT COUNT(DISTINCT staff_id) AS count FROM visible_staff`,
  approval_quarantined_staff_with_reads: QUARANTINED + `\nSELECT COUNT(DISTINCT vs.staff_id) AS count FROM visible_staff vs JOIN quarantined_reads_by_staff qrs ON qrs.line_account_id = vs.line_account_id AND qrs.staff_id = vs.staff_id`,
  approval_scope_quarantined_unknown_approval: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE target_scope = 'quarantined_unknown_approval'`,
  approval_scope_mcp_broadcast_approvers: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE target_scope = 'mcp_broadcast_approvers'`,
  approval_scope_broadcast_approvers: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE target_scope = 'broadcast_approvers'`,
  approval_reason_missing_line_account_id: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'missing_line_account_id'`,
  approval_reason_missing_or_invalid_broadcast_id: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'missing_or_invalid_broadcast_id'`,
  approval_reason_broadcast_not_found: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'broadcast_not_found'`,
  approval_reason_conflicting_manual_and_mcp_log: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'conflicting_manual_and_mcp_log'`,
  approval_reason_context_mcp: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'context_mcp'`,
  approval_reason_mcp_call_log_only: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'mcp_call_log_only'`,
  approval_reason_context_manual: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'context_manual'`,
  approval_reason_missing_execution_context: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'missing_execution_context'`,
  approval_reason_unexpected_created_via: APPROVAL + `\nSELECT COUNT(*) AS count FROM classified WHERE classification_reason = 'unexpected_created_via'`,
  approval_quarantined_staff_approve_0: QUARANTINED + `\nSELECT COUNT(DISTINCT staff_id) AS count FROM visible_staff WHERE has_broadcast_approve = 0`,
  approval_quarantined_staff_approve_1: QUARANTINED + `\nSELECT COUNT(DISTINCT staff_id) AS count FROM visible_staff WHERE has_broadcast_approve = 1`,
  photo_safety_recheck: `SELECT COUNT(*) AS count FROM nen_photo_submissions p WHERE NOT ((SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id) = 1 AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status='clean') = 1 AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status='pending') = 0 AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status IN ('rejected','quarantined')) = 0)`,
 } as const;
const DATABASE_ID = '00bd7aca-950b-4d67-b865-fd7427b9c43f';
export const STAGING_COUNT_TOKEN_MIN_LENGTH = 32;
export const readonlyCount = new Hono<Env>();
const BASE = '/internal/staging-counts';

export function isStagingCountEnabled(
  env: Pick<Env['Bindings'], 'STAGING_COUNT_ENABLED'>,
): boolean {
  return env.STAGING_COUNT_ENABLED === 'true';
}

export function isValidStagingCountToken(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < STAGING_COUNT_TOKEN_MIN_LENGTH) return false;
  if (value.trim() !== value) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return false;
  return true;
}

/**
 * 固定集計口の起動時設定を検査する。
 *
 * - 無効時（STAGING_COUNT_ENABLED !== 'true'）かつ鍵未設定なら通常どおり起動できる。
 * - 有効時（STAGING_COUNT_ENABLED === 'true'）は、鍵未設定・空文字・短い鍵・空白入り鍵を起動時に必ず拒否する。
 * - 本番・別 DB に有効化フラグや鍵が設定された場合、または無効時でも不正な短い鍵が残っている場合も起動時に拒否する。
 * - 起動検査で例外が投げられると当該 Worker の全 HTTP 要求が失敗する（fail-fast）。
 */
export function assertStagingCountStartupConfig(
  env: Pick<Env['Bindings'], 'DEPLOY_ENV' | 'D1_DATABASE_ID' | 'STAGING_COUNT_ENABLED' | 'STAGING_COUNT_TOKEN'>,
): void {
  const enabled = isStagingCountEnabled(env);
  const raw = env.STAGING_COUNT_TOKEN;
  const inStagingDb = env.DEPLOY_ENV === 'staging' && env.D1_DATABASE_ID === DATABASE_ID;
  if (!inStagingDb) {
    if (enabled || raw !== undefined) {
      throw new Error('staging_count_token_forbidden_in_environment');
    }
    return;
  }
  if (enabled) {
    if (raw === undefined || raw === '') {
      throw new Error('staging_count_token_missing');
    }
    if (!isValidStagingCountToken(raw)) {
      throw new Error('staging_count_token_too_short');
    }
    return;
  }
  if (raw === undefined) return;
  if (!isValidStagingCountToken(raw)) {
    throw new Error('staging_count_token_too_short');
  }
}

// Constant-time comparison for equal-length SHA-256 digests, including missing/incorrect keys.
async function sameToken(actual: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([actual, expected].map(v => crypto.subtle.digest('SHA-256', encoder.encode(v))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
function logCount(name: string, status: number, count: number | null): void {
  const metrics = { status, count: count ?? undefined };
  switch (name) {
    case 'approval_notifications': logger.info('staging_count.approval_notifications', metrics); return;
    case 'approval_center_visible': logger.info('staging_count.approval_center_visible', metrics); return;
    case 'approval_affected_accounts': logger.info('staging_count.approval_affected_accounts', metrics); return;
    case 'approval_read_records': logger.info('staging_count.approval_read_records', metrics); return;
    case 'approval_quarantined_notifications': logger.info('staging_count.approval_quarantined_notifications', metrics); return;
    case 'approval_quarantined_center_visible': logger.info('staging_count.approval_quarantined_center_visible', metrics); return;
    case 'approval_quarantined_visible_staff': logger.info('staging_count.approval_quarantined_visible_staff', metrics); return;
    case 'approval_quarantined_staff_with_reads': logger.info('staging_count.approval_quarantined_staff_with_reads', metrics); return;
    case 'approval_scope_quarantined_unknown_approval': logger.info('staging_count.approval_scope_quarantined_unknown_approval', metrics); return;
    case 'approval_scope_mcp_broadcast_approvers': logger.info('staging_count.approval_scope_mcp_broadcast_approvers', metrics); return;
    case 'approval_scope_broadcast_approvers': logger.info('staging_count.approval_scope_broadcast_approvers', metrics); return;
    case 'approval_reason_missing_line_account_id': logger.info('staging_count.approval_reason_missing_line_account_id', metrics); return;
    case 'approval_reason_missing_or_invalid_broadcast_id': logger.info('staging_count.approval_reason_missing_or_invalid_broadcast_id', metrics); return;
    case 'approval_reason_broadcast_not_found': logger.info('staging_count.approval_reason_broadcast_not_found', metrics); return;
    case 'approval_reason_conflicting_manual_and_mcp_log': logger.info('staging_count.approval_reason_conflicting_manual_and_mcp_log', metrics); return;
    case 'approval_reason_context_mcp': logger.info('staging_count.approval_reason_context_mcp', metrics); return;
    case 'approval_reason_mcp_call_log_only': logger.info('staging_count.approval_reason_mcp_call_log_only', metrics); return;
    case 'approval_reason_context_manual': logger.info('staging_count.approval_reason_context_manual', metrics); return;
    case 'approval_reason_missing_execution_context': logger.info('staging_count.approval_reason_missing_execution_context', metrics); return;
    case 'approval_reason_unexpected_created_via': logger.info('staging_count.approval_reason_unexpected_created_via', metrics); return;
    case 'approval_quarantined_staff_approve_0': logger.info('staging_count.approval_quarantined_staff_approve_0', metrics); return;
    case 'approval_quarantined_staff_approve_1': logger.info('staging_count.approval_quarantined_staff_approve_1', metrics); return;
    case 'photo_safety_recheck': logger.info('staging_count.photo_safety_recheck', metrics); return;
    default: logger.info('staging_count.unknown', metrics);
  }
}
readonlyCount.all(`${BASE}/*`, async c => {
  c.header('Cache-Control', 'no-store');
  const name = c.req.path.slice(BASE.length + 1);
  const valid = Object.prototype.hasOwnProperty.call(COUNT_SQL, name);
  const label = valid ? name : 'unknown';
  const log = (status: number, count: number | null) => logCount(label, status, count);
  if (c.env.DEPLOY_ENV !== 'staging' || c.env.D1_DATABASE_ID !== DATABASE_ID || !isStagingCountEnabled(c.env)) { log(404, null); return c.json({ error: 'not_found' }, 404); }
  const key = c.env.STAGING_COUNT_TOKEN;
  if (!isValidStagingCountToken(key)) { log(503, null); return c.json({ error: 'misconfigured' }, 503); }
  const authorization = c.req.header('authorization') || '';
  const presented = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!isValidStagingCountToken(presented) || !(await sameToken(presented, key))) { log(401, null); return c.json({ error: 'unauthorized' }, 401); }
  if (c.req.method !== 'GET' || !valid || c.req.url.includes('?')) { log(404, null); return c.json({ error: 'not_found' }, 404); }
  try {
    const result = await c.env.DB.prepare(COUNT_SQL[name as keyof typeof COUNT_SQL]).first<{ count: number }>();
    if (!result || !Number.isSafeInteger(result.count) || result.count < 0) throw new Error('invalid count');
    const countedAt = new Date().toISOString();
    log(200, result.count);
    return c.json({ name, count: result.count, countedAt, database: 'nen-line-stg' });
  } catch { log(503, null); return c.json({ error: 'count_failed' }, 503); }
});
