import { accountFeatureOffExclusionSql, AUTOMATION_FEATURE_OFF_CODE } from '@line-crm/db';

/** 保存と同じ前提でだけ閉じるための条件。 */
interface WriteGuard { sql: string; params: unknown[] }

/**
 * 機能オフの店の、まだ動いていない実行（待ち列・待ち途中）を、送らず見送りで閉じる SQL。
 *
 * オフかどうかは書き込む時の設定で見る。オンにする保存と同じ batch の、設定を書く前に置くと、
 * オフの間の分だけが閉じ、オンになった後の実行には触れない。処理を取って動いている実行にも触れない。
 * 処理ごとの理由は実行の状態を手がかりに書くので、実行より先に置く。
 */
export function closeFeatureOffRunStatements(db: D1Database, input: {
  accountId: string; now: string; runId?: string; guard?: WriteGuard;
}): D1PreparedStatement[] {
  const target = `SELECT r.id FROM automation_runs r
    WHERE r.line_account_id = ? AND r.status IN ('queued', 'waiting')${input.runId ? ' AND r.id = ?' : ''}
      AND ${accountFeatureOffExclusionSql('r.line_account_id', 'automations')}${input.guard ? ` AND ${input.guard.sql}` : ''}`;
  const binds = [input.accountId, ...(input.runId ? [input.runId] : []), ...(input.guard?.params ?? [])];
  return [
    db.prepare(`UPDATE automation_run_steps
        SET status = 'skipped', error_code = ?, error_message = 'オートメーションがオフの間だったため、送りませんでした',
            completed_at = ?, retry_at = NULL, lease_expires_at = NULL
      WHERE status IN ('queued', 'waiting') AND automation_run_id IN (${target})`)
      .bind(AUTOMATION_FEATURE_OFF_CODE, input.now, ...binds),
    db.prepare(`UPDATE automation_runs
        SET status = 'skipped_condition', completed_at = ?, resume_at = NULL, lease_expires_at = NULL
      WHERE id IN (${target})`)
      .bind(input.now, ...binds),
  ];
}
