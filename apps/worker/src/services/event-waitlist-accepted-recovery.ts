import { logger } from '@line-crm/shared/server';
import { auditEventStatement, isOperationCapabilityStopped } from '@line-crm/db';
import { accountFeatureIsEnabled } from './feature-enforcement.js';
import { acceptedStateSql, type AcceptedState } from './event-waitlist-accepted-state.js';

const CURSOR_KEY = 'events.accepted_waitlist_recovery_cursor';
const SOURCE = 'event_waitlist_accepted_recovery';

/** 期限前の席は保持し、予約との対応が確認できた行だけを回収する。外部送信は行わない。 */
export async function recoverAcceptedEventWaitlist(
  db: D1Database, input: { now: Date; limit?: number },
): Promise<{ scanned: number; repaired: number; expired: number }> {
  const now = input.now.toISOString();
  const limit = Math.max(1, Math.min(input.limit ?? 50, 200));
  const cursor = await db.prepare('SELECT value FROM platform_settings WHERE key = ?').bind(CURSOR_KEY).first<{ value: string }>();
  const rows = await db.prepare(`SELECT id, version, line_account_id FROM event_waitlist
    WHERE status = 'accepted' AND id > ? ORDER BY id LIMIT ?`)
    .bind(cursor?.value ?? '', limit).all<{ id: string; version: number; line_account_id: string }>();
  let repaired = 0, expired = 0;
  for (const row of rows.results ?? []) {
    let decision: AcceptedState['decision'] | 'unassessed' = 'unassessed';
    try {
      if (!await accountFeatureIsEnabled(db, row.line_account_id, 'events')
        || await isOperationCapabilityStopped(db, row.line_account_id, 'reminder_dispatch')) continue;
      const state = await db.prepare(acceptedStateSql()).bind(row.id, row.version, now).first<AcceptedState>();
      decision = state?.decision ?? 'unassessed';
      if (!state || state.decision === 'not_due') continue;
      const changes = await recoverRow(db, state, now);
      if (changes && state.decision === 'converted') repaired++;
      if (changes && state.decision === 'expired') expired++;
    } catch {
      // 取引の失敗をこの行に閉じ、例外本文・内部ID・回答・通知内容はログへ渡さない。
      const code = decision === 'converted'
        ? 'events.waitlist.recovery_row_failed.converted'
        : decision === 'expired'
          ? 'events.waitlist.recovery_row_failed.expired'
          : decision === 'booking_conflict'
            ? 'events.waitlist.recovery_row_failed.booking_conflict'
            : decision === 'related_records'
              ? 'events.waitlist.recovery_row_failed.related_records'
              : decision === 'invalid_context'
                ? 'events.waitlist.recovery_row_failed.invalid_context'
                : decision === 'invalid_deadline'
                  ? 'events.waitlist.recovery_row_failed.invalid_deadline'
                  : 'events.waitlist.recovery_row_failed.unassessed';
      logger.error(code, { failedCount: 1 });
    }
  }
  // 保留や不整合の先頭行で後ろの候補が永久に隠れないよう、tick間でも続きから読む。
  const last = rows.results?.at(-1)?.id ?? '';
  await db.prepare(`INSERT INTO platform_settings(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(CURSOR_KEY, last).run();
  return { scanned: rows.results?.length ?? 0, repaired, expired };
}

async function recoverRow(db: D1Database, state: AcceptedState, now: string): Promise<boolean> {
  const mutates = state.decision === 'expired' || state.decision === 'converted';
  const receipt = crypto.randomUUID();
  const sourceId = `${state.id}:${state.version}:${state.decision}`;
  const audit = auditEventStatement(db, {
    id: receipt, sourceKind: SOURCE, sourceId, tenantId: state.tenant_id, lineAccountId: state.line_account_id,
    category: 'business', actorPrincipalId: 'system', actorRole: 'system',
    action: mutates ? 'events.waitlist.recovered' : 'events.waitlist.recovery_blocked',
    targetKind: 'event_waitlist', targetId: state.id, result: mutates ? 'success' : 'denied',
    before: { status: 'accepted', version: state.version },
    after: { status: mutates ? state.decision : 'accepted', version: state.version + (mutates ? 1 : 0) },
    reason: state.decision, createdAt: now,
  }, {
    sql: `EXISTS (SELECT 1 FROM (${acceptedStateSql()}) checked
      WHERE checked.decision = ? AND checked.slot_id = ? AND checked.slot_version IS ? AND checked.line_account_id = ? AND checked.tenant_id = ?)
      AND NOT EXISTS (SELECT 1 FROM audit_events WHERE source_kind = ? AND source_id = ?)`,
    params: [state.id, state.version, now, state.decision, state.slot_id, state.slot_version, state.line_account_id, state.tenant_id, SOURCE, sourceId],
  });
  if (!mutates) { await audit.run(); return false; }
  const owns = 'EXISTS (SELECT 1 FROM audit_events WHERE id = ?)';
  const jobKey = `accepted-recovery:${sourceId}`;
  const result = await db.batch([
    // この取引だけの監査IDを後続の書込みの証拠にする。最終照合が失敗すれば監査も戻る。
    audit,
    db.prepare(`UPDATE event_waitlist SET status=?,version=version+1,updated_at=?
      WHERE id=? AND version=? AND status='accepted' AND ${owns}`)
      .bind(state.decision, now, state.id, state.version, receipt),
    db.prepare(`UPDATE event_slots SET version=version+1,updated_at=? WHERE id=? AND version=? AND ${owns}`)
      .bind(now, state.slot_id, state.slot_version, receipt),
    db.prepare(`INSERT OR IGNORE INTO event_waitlist_promotion_jobs
      (id,line_account_id,event_id,slot_id,source_key,status,attempts,available_at,created_at,updated_at)
      SELECT ?,line_account_id,event_id,slot_id,?,'pending',0,?,?,? FROM event_waitlist
      WHERE id=? AND status=? AND version=? AND ${owns}`)
      .bind(crypto.randomUUID(), jobKey, now, now, now, state.id, state.decision, state.version + 1, receipt),
    // IGNOREで0件になっても成功扱いにしない。成立しない取引はSQLエラーで全体を戻す。
    db.prepare(`SELECT json(CASE WHEN NOT ${owns} OR (
      EXISTS(SELECT 1 FROM event_waitlist WHERE id=? AND status=? AND version=?)
      AND EXISTS(SELECT 1 FROM event_slots WHERE id=? AND version=?)
      AND EXISTS(SELECT 1 FROM event_waitlist_promotion_jobs WHERE source_key=?))
      THEN '{}' ELSE 'incomplete_waitlist_recovery' END) AS checked`)
      .bind(receipt, state.id, state.decision, state.version + 1, state.slot_id, state.slot_version + 1, jobKey),
  ]);
  return (result[0].meta?.changes ?? 0) === 1;
}
