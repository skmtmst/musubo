import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { jstNow } from './utils.js';
import { tenantDueForPurgeParams } from './tenant-data-retention.js';
import type { RecordAuditEventInput } from './access-audit.js';

export const SALON_VISIT_CHART_CREATE_ACTION = 'salon_visit_chart.create';

const afterKeys: Record<string, string[]> = {
  'salon_chart.create': ['friendId','chartId','bookingId','visibilityScope','staffId','photoCount'],
  'salon_chart.update': ['friendId','chartId','bookingId','visibilityScope','staffId','photoCount','visibilityChanged','staffChanged'],
  'salon_chart.archive': ['friendId','chartId','bookingId','lifecycleStatus','executedBy'],
  'salon_chart_note.update': ['friendId','isAttention'],
  'salon_chart_note.view': ['friendId','isAttention'],
  'salon_chart.view': ['friendId','chartId','visibilityScope','staffId'],
  'salon_chart_photo.view': ['friendId','chartId','photoId'],
};
function safe(value: Record<string, unknown> | null | undefined, keys: readonly string[]): string | null {
  return value ? JSON.stringify(Object.fromEntries(Object.entries(value).filter(([key, value]) => keys.includes(key) && (value === null || ['string','boolean','number'].includes(typeof value))))) : null;
}
export type SalonChartAuditInput = RecordAuditEventInput & { friendId: string };

/** 生存判定と匿名化を同じ文で行い、削除後の遅延監査で識別子を戻さない。 */
export function salonChartAuditStatement(db: D1Database, input: SalonChartAuditInput): D1PreparedStatement {
  if (!input.action.startsWith('salon_chart')) throw new Error('invalid_salon_audit_action');
  const permitted = input.result === 'denied' ? ['friendId','chartId','photoId'] : afterKeys[input.action] ?? [];
  const beforeKeys = input.action === 'salon_chart_note.update' ? ['isAttention'] : ['visibilityScope','staffId','photoCount'];
  const now = input.createdAt ?? jstNow();
  return db.prepare(`WITH scope AS (
  SELECT
    CASE
      WHEN EXISTS (
        SELECT 1 FROM line_accounts la
         WHERE la.id = ?5
           AND (
             la.tenant_id IS NULL
             OR EXISTS (
               SELECT 1 FROM tenants t
                WHERE t.id = la.tenant_id
                  AND t.status <> 'archived'
                  AND NOT EXISTS (SELECT 1 FROM tenant_purge_guard g WHERE g.tenant_id = t.id)
                  AND NOT (
                    (
                      (t.data_purged_at IS NOT NULL AND (
                        t.plan_status = 'canceled'
                        OR (t.plan_status = 'exempt' AND EXISTS (
                          SELECT 1 FROM musubo_tenant_billing t_ended
                           WHERE t_ended.tenant_id = t.id AND t_ended.status = 'ended'
                        ))
                        OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) <= julianday(t.data_purged_at))
                      ))
                      OR (t.data_purged_at IS NULL AND (
                        t.plan_status = 'canceled'
                        OR (t.plan_status = 'exempt' AND EXISTS (
                          SELECT 1 FROM musubo_tenant_billing t_ended
                           WHERE t_ended.tenant_id = t.id AND t_ended.status = 'ended'
                        ))
                        OR (t.plan_status = 'trialing' AND julianday(t.trial_ends_at) < julianday(?25))
                      ) AND (
                        julianday(t.purge_requested_at) <= julianday(?26)
                        OR julianday(t.retention_anchor_at) < julianday(?27)
                      ))
                    )
                    AND NOT EXISTS (
                      SELECT 1 FROM musubo_tenant_billing t_live
                       WHERE t_live.tenant_id = t.id
                         AND (t_live.status IS NOT 'ended' OR t_live.resumption_requested_at IS NOT NULL)
                    )
                  )
             )
           )
      )
      AND NOT EXISTS (
        SELECT 1 FROM tenants t_exp
         WHERE t_exp.id = ?4
           AND (
             t_exp.status = 'archived'
             OR EXISTS (SELECT 1 FROM tenant_purge_guard g WHERE g.tenant_id = t_exp.id)
             OR (
               (
                 (t_exp.data_purged_at IS NOT NULL AND (
                   t_exp.plan_status = 'canceled'
                   OR (t_exp.plan_status = 'exempt' AND EXISTS (
                     SELECT 1 FROM musubo_tenant_billing t_ended
                      WHERE t_ended.tenant_id = t_exp.id AND t_ended.status = 'ended'
                   ))
                   OR (t_exp.plan_status = 'trialing' AND julianday(t_exp.trial_ends_at) <= julianday(t_exp.data_purged_at))
                 ))
                 OR (t_exp.data_purged_at IS NULL AND (
                   t_exp.plan_status = 'canceled'
                   OR (t_exp.plan_status = 'exempt' AND EXISTS (
                     SELECT 1 FROM musubo_tenant_billing t_ended
                      WHERE t_ended.tenant_id = t_exp.id AND t_ended.status = 'ended'
                   ))
                   OR (t_exp.plan_status = 'trialing' AND julianday(t_exp.trial_ends_at) < julianday(?25))
                 ) AND (
                   julianday(t_exp.purge_requested_at) <= julianday(?26)
                   OR julianday(t_exp.retention_anchor_at) < julianday(?27)
                 ))
               )
               AND NOT EXISTS (
                 SELECT 1 FROM musubo_tenant_billing t_live
                  WHERE t_live.tenant_id = t_exp.id
                    AND (t_live.status IS NOT 'ended' OR t_live.resumption_requested_at IS NOT NULL)
               )
             )
           )
      )
      THEN 1 ELSE 0
    END AS account_live,
    CASE WHEN EXISTS (SELECT 1 FROM line_accounts la_fk WHERE la_fk.id = ?5) THEN 1 ELSE 0 END AS account_row_exists
),
verdict AS (
  SELECT
    account_live,
    account_row_exists,
    CASE
      WHEN account_live = 1
        AND ?22 IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM friends f
           WHERE f.id = ?22 AND f.line_account_id = ?5
        )
        AND NOT EXISTS (
          SELECT 1 FROM operation_audit oa
           WHERE oa.target_kind = 'customer_deletion'
             AND oa.action <> 'deleted'
             AND (oa.id = 'customer-delete:friend_data:' || ?22 OR oa.friend_id = ?22)
        )
      THEN 1 ELSE 0
    END AS friend_live
  FROM scope
)
INSERT INTO audit_events (
  id, source_kind, source_id, tenant_id, line_account_id, category,
  actor_principal_id, actor_role, action, target_kind, target_id, result,
  before_json, after_json, reason, request_trace_id, ip_prefix, device_family,
  risk_level, retention_class, created_at
)
SELECT
  ?1,
  ?2,
  CASE WHEN v.friend_live = 1 THEN ?3 ELSE NULL END,
  ?4,
  CASE WHEN v.account_row_exists = 1 THEN ?5 ELSE NULL END,
  ?6,
  CASE WHEN v.account_live = 1 THEN ?7 ELSE NULL END,
  ?8,
  ?9,
  ?10,
  CASE WHEN v.friend_live = 1 THEN ?11 ELSE NULL END,
  ?12,
  CASE
    WHEN v.friend_live = 1 THEN ?13
    WHEN v.account_live = 1 THEN ?23
    ELSE NULL
  END,
  CASE
    WHEN v.friend_live = 1 THEN ?14
    WHEN v.account_live = 1 THEN ?24
    ELSE NULL
  END,
  CASE WHEN v.account_live = 1 THEN ?15 ELSE NULL END,
  CASE WHEN v.account_live = 1 THEN ?16 ELSE NULL END,
  CASE WHEN v.account_live = 1 THEN ?17 ELSE NULL END,
  ?18,
  ?19,
  ?20,
  ?21
FROM verdict v
WHERE (
  ?2 IS NULL
  OR ?3 IS NULL
  OR v.friend_live = 0
  OR NOT EXISTS (
    SELECT 1 FROM audit_events ae
     WHERE ae.source_kind = ?2 AND ae.source_id = ?3
  )
)
  AND NOT (
    (?9 IN ('salon_chart.view', 'salon_chart_note.view', 'salon_chart_photo.view') OR ?12 = 'denied')
    AND v.account_live = 1
    AND ?22 IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM friends f_moved
       WHERE f_moved.id = ?22
         AND (f_moved.line_account_id IS NULL OR f_moved.line_account_id <> ?5)
    )
    AND NOT EXISTS (
      SELECT 1 FROM operation_audit oa_del
       WHERE oa_del.id = 'customer-delete:friend_data:' || ?22
         AND oa_del.action <> 'deleted'
    )
    AND NOT EXISTS (
      SELECT 1 FROM operation_audit oa_del2
       WHERE oa_del2.target_kind = 'customer_deletion'
         AND oa_del2.friend_id = ?22
         AND oa_del2.action <> 'deleted'
    )
  );
`).bind(
    input.id ?? crypto.randomUUID(), input.result === 'denied' ? null : input.sourceKind ?? null, input.result === 'denied' ? null : input.sourceId ?? null,
    input.tenantId ?? DEFAULT_TENANT_ID, input.lineAccountId ?? null, input.category,
    input.actorPrincipalId ?? null, input.actorRole ?? null, input.action, input.targetKind ?? null,
    input.targetId ?? null, input.result ?? 'success', safe(input.before, beforeKeys), safe(input.after, permitted),
    null, input.requestTraceId ?? null, input.ipPrefix ?? null, input.deviceFamily ?? null,
    input.result === 'denied' ? 'suspicious' : input.before?.visibilityScope === 'assigned_and_managers' && input.after?.visibilityScope === 'all_staff' ? 'high' : input.riskLevel ?? 'normal', input.retentionClass ?? 'general', now, input.friendId,
    null, '{"customerRedacted":true}', ...tenantDueForPurgeParams(now),
  );
}
export async function recordSalonChartAudit(db: D1Database, input: SalonChartAuditInput): Promise<void> {
  await salonChartAuditStatement(db, input).run();
}
