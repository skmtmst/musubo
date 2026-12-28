import { DATA_RETENTION_MS } from '@line-crm/shared';
import { jstNow, toJstString } from './utils.js';

/**
 * 統括(テナント)の顧客データ保存期限（★36-2）。
 *
 * 解約または無料体験の終了を起点に数え、期限が切れた統括の顧客データを消す。
 * ここは「誰をいつ消すか」を決める部分で、実際に表を消す処理は
 * apps/worker 側（tenant-data-purge）が持つ。
 *
 * 時刻はJST表記（`jstNow` の `+09:00` 付き）で書くが、UTC の `Z` 表記が混ざっても
 * 早く消さないよう、期限の判定は julianday() で時刻として比べる。読めない時刻は
 * julianday() が NULL になり、期限切れとは見なさない（消さない側に倒す）。
 */

export interface TenantRetention {
  id: string;
  name: string;
  plan_status: string;
  trial_ends_at: string | null;
  retention_anchor_at: string | null;
  purge_requested_at: string | null;
  data_purged_at: string | null;
}

const RETENTION_COLUMNS =
  'id, name, plan_status, trial_ends_at, retention_anchor_at, purge_requested_at, data_purged_at';

export async function getTenantRetention(
  db: D1Database,
  tenantId: string,
): Promise<TenantRetention | null> {
  return db
    .prepare(`SELECT ${RETENTION_COLUMNS} FROM tenants WHERE id = ?`)
    .bind(tenantId)
    .first<TenantRetention>();
}

/**
 * 無料体験が終わったまま契約されていない統括に、保存期限の起点を入れる。
 *
 * 無料体験の終了はStripeから通知が来ないことがある（そもそも支払い方法を
 * 登録せずに始めた統括にはサブスクリプションが無い）。解約と違って
 * 「終わった瞬間」に動く処理がないので、6時間毎の点検で拾う。
 *
 * 起点は点検した時刻ではなく、実際に体験が終わった時刻 `trial_ends_at` を使う。
 * 点検が止まっていた分だけ削除が遅れるのを防ぐ。
 * すでに起点があるものは触らない（`retention_anchor_at IS NULL` の条件）。
 */
export async function markExpiredTrialRetentionAnchors(
  db: D1Database,
  now: string = jstNow(),
): Promise<number> {
  const result = await db
    .prepare(
      `UPDATE tenants
          SET retention_anchor_at = trial_ends_at,
              updated_at = ?
        WHERE plan_status = 'trialing'
          AND trial_ends_at IS NOT NULL
          AND julianday(trial_ends_at) < julianday(?)
          AND retention_anchor_at IS NULL
          AND data_purged_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM musubo_tenant_billing c WHERE c.tenant_id=tenants.id)`,
    )
    .bind(now, now)
    .run();
  return result.meta?.changes ?? 0;
}

/** 終了済みの会社には、最初に点検できた時刻から保存猶予を与える。 */
export async function markEndedMusuboRetentionAnchors(db: D1Database, now: string = jstNow()): Promise<number> {
  const anchor = toJstString(new Date(now));
  const result = await db.prepare(`UPDATE tenants SET retention_anchor_at=?,updated_at=?
    WHERE plan_status IN ('exempt','canceled','trialing') AND data_purged_at IS NULL
      AND NOT ${musuboContractLiveCondition('tenants')}
      AND EXISTS (SELECT 1 FROM musubo_tenant_billing c WHERE c.tenant_id=tenants.id AND c.status='ended'
        AND (julianday(tenants.retention_anchor_at) IS NULL
          OR julianday(tenants.retention_anchor_at)<julianday(c.ended_at)))`)
    .bind(anchor,anchor).run();
  return result.meta?.changes ?? 0;
}

/** 新しい終了経路の破壊操作だけは、明示許可が来るまで保留する。状態判定と分けて全ての実行入口で使う。 */
export function tenantPurgePermissionCondition(alias: string, enabled = false): string {
  return enabled ? '1=1' : `NOT (${alias}.plan_status NOT IN ('active','past_due') AND EXISTS
    (SELECT 1 FROM musubo_tenant_billing permission_contract WHERE permission_contract.tenant_id=${alias}.id AND permission_contract.status='ended'))`;
}

/**
 * 利用者からの早期削除の要請を記録する。90日を待たずに削除対象になる。
 * 二度目の要請では最初の時刻を残す。
 */
export async function requestTenantDataPurge(
  db: D1Database,
  tenantId: string,
  now: string = jstNow(),
): Promise<void> {
  await db
    .prepare(
      `UPDATE tenants
          SET purge_requested_at = COALESCE(purge_requested_at, ?),
              updated_at = ?
        WHERE id = ?`,
    )
    .bind(now, now, tenantId)
    .run();
}

/** 保存期限が切れたと判定する時刻。これより前の起点は期限切れ。 */
export function retentionCutoff(now: string | Date = new Date()): string {
  const base = typeof now === 'string' ? new Date(now) : now;
  return toJstString(new Date(base.getTime() - DATA_RETENTION_MS));
}

/**
 * 今この統括の顧客データを消してよいか、を表す条件。
 *
 * 削除対象の取り出しと、削除の1文ごとの確かめで同じ物を使う。
 * 削除の途中で契約に戻った統括を、その後の文が消さないようにするため。
 * `?` は3つで、順に「今の時刻」「今の時刻」「保存期限の境目（retentionCutoff）」を入れる
 * （tenantDueForPurgeParams が並べる）。早期削除の要請も時刻として比べ、未来・読めない・空の時刻では消さない。
 * 契約が終わっているかは tenantContractEndedCondition で決める（musubo の契約が残っていれば、旧プランの状態が解約でも消さない）。
 */
export function tenantDueForPurgeCondition(alias = 'tenants'): string {
  return `${alias}.data_purged_at IS NULL
          AND ${tenantRetentionExpiredCondition(alias)}`;
}

function tenantRetentionExpiredCondition(alias: string): string {
  return `${tenantContractEndedCondition(alias, '<', '?')}
          AND (julianday(${alias}.purge_requested_at) <= julianday(?)
               OR julianday(${alias}.retention_anchor_at) < julianday(?))`;
}

/** 完了済みの印がある会社は、通常のcronの対象と分けて個別承認を求める。 */
export function tenantPersonalReprocessCondition(alias = 'tenants'): string {
  return `${tenantPurgeFinishedCondition(alias)} AND ${tenantRetentionExpiredCondition(alias)}`;
}

/** 呼出元で個別承認を確認した時だけ使う。会社と前回完了印の両方を照合し、同じ承認の再利用を拒む。 */
export async function reopenApprovedTenantPersonalPurge(
  db: D1Database, approval: { tenantId: string; previousPurgedAt: string }, now: string,
): Promise<boolean> {
  if (!approval.tenantId || !Number.isFinite(Date.parse(approval.previousPurgedAt))) return false;
  const result = await db.prepare(`UPDATE tenants SET data_purged_at=NULL,updated_at=?
    WHERE id=? AND data_purged_at=? AND julianday(data_purged_at)<julianday(?)
      AND ${tenantPersonalReprocessCondition()}`)
    .bind(now, approval.tenantId, approval.previousPurgedAt, now, ...tenantDueForPurgeParams(now)).run();
  return result.meta.changes === 1;
}

/**
 * musubo の契約（終了を除く）が残っている統括か。`?` は使わない。
 * 旧プランの状態（plan_status）が解約でも、musubo の契約が生きていれば契約中として扱う。
 */
export function musuboContractLiveCondition(alias: string): string {
  return `EXISTS (SELECT 1 FROM musubo_tenant_billing ${alias}_contract
      WHERE ${alias}_contract.tenant_id = ${alias}.id AND (${alias}_contract.status IS NOT 'ended' OR ${alias}_contract.resumption_requested_at IS NOT NULL))`;
}

/**
 * 契約が終わっている統括か。消す対象の判定（tenantDueForPurgeCondition）と、消し終えた統括の判定
 * （tenantPurgeFinishedCondition）で同じ考え方を使う。
 *   - 解約、musubo の契約終了、または無料体験が trialEndedBy より前に終わっている
 *   - musubo の契約（終了を除く）が残っていない
 * compare は無料体験の終わりと trialEndedBy の比べ方（'<' か '<='）。
 */
function tenantContractEndedCondition(alias: string, compare: '<' | '<=', trialEndedBy: string): string {
  return `(${alias}.plan_status = 'canceled'
      OR (${alias}.plan_status = 'exempt' AND EXISTS (SELECT 1 FROM musubo_tenant_billing ${alias}_ended_contract
        WHERE ${alias}_ended_contract.tenant_id = ${alias}.id AND ${alias}_ended_contract.status = 'ended'))
      OR (${alias}.plan_status = 'trialing' AND julianday(${alias}.trial_ends_at) ${compare} julianday(${trialEndedBy})))
    AND NOT ${musuboContractLiveCondition(alias)}`;
}

/**
 * 顧客データを消し終え、その後も契約に戻っていない統括か、を表す条件。`?` は使わない。
 *
 * 複数の統括にまたがる行を残すか（ほかの統括がまだ使うか）と、消し終えた統括の残りの片付けで同じ物を使う。
 * 消し終えた印（data_purged_at）だけでは決めず、契約の状態も見る。印が残ったまま契約に戻る口があっても、
 * 契約中・無料体験中・運営による免除・musubo の契約（終了を除く）があれば生きている統括として扱う（迷う時は残す側に倒す）。
 * 無料体験のまま削除を終えた統括は、体験が印より前に終わっている時だけ消し終えた扱いにする（印の後に始まった体験は生きている）。
 */
export function tenantPurgeFinishedCondition(alias: string): string {
  return `(${alias}.data_purged_at IS NOT NULL
    AND ${tenantContractEndedCondition(alias, '<=', `${alias}.data_purged_at`)})`;
}

/** tenantDueForPurgeCondition の `?` に入れる値。 */
export function tenantDueForPurgeParams(now: string): [string, string, string] {
  return [now, now, retentionCutoff(now)];
}

/**
 * 顧客データを消すべき統括を取り出す。
 *
 * 対象は2通り。
 *   - 早期削除の要請がある（90日を待たない）
 *   - 保存起点から90日が過ぎた
 * どちらも、まだ削除が終わっていない（`data_purged_at IS NULL`）ものだけ。
 *
 * 1回のcronで扱う統括の数に上限を置く。削除の途中で時間切れになっても、
 * 次の回が同じ統括をもう一度拾って続きから消す。
 */
export async function listTenantsDueForPurge(
  db: D1Database,
  options: { now?: string; limit?: number; musuboPurgeEnabled?: boolean } = {},
): Promise<TenantRetention[]> {
  const now = options.now ?? jstNow();
  const retryCutoff = toJstString(new Date(new Date(now).getTime() - 24 * 60 * 60 * 1000));
  const result = await db
    .prepare(
      `SELECT ${RETENTION_COLUMNS}
         FROM tenants
        WHERE ${tenantDueForPurgeCondition()} AND ${tenantPurgePermissionCondition('tenants', options.musuboPurgeEnabled)}
        ORDER BY CASE WHEN EXISTS (
          SELECT 1 FROM audit_events ae WHERE ae.tenant_id = tenants.id
            AND ae.action = 'tenant_data.purge_failed' AND ae.created_at >= ?
        ) THEN 1 ELSE 0 END, COALESCE(julianday(purge_requested_at), julianday(retention_anchor_at)) ASC, id ASC
        LIMIT ?`,
    )
    .bind(...tenantDueForPurgeParams(now), retryCutoff, options.limit ?? 5)
    .all<TenantRetention>();
  return result.results ?? [];
}

/**
 * 全ての表を消し終えた統括に印を付ける。次の回からは対象にならない。
 * 削除の途中で契約に戻った統括には付けない。付けたかどうかを返す。
 */
export async function markTenantDataPurged(
  db: D1Database,
  tenantId: string,
  now: string = jstNow(),
  musuboPurgeEnabled = false,
): Promise<boolean> {
  const result = await db
    .prepare(`UPDATE tenants SET data_purged_at = ?, updated_at = ? WHERE id = ? AND ${tenantDueForPurgeCondition()} AND ${tenantPurgePermissionCondition('tenants', musuboPurgeEnabled)}`)
    .bind(now, now, tenantId, ...tenantDueForPurgeParams(now))
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export interface TenantDataPurgeAuditInput {
  id: string;
  tenantId: string;
  /** immediate: 早期削除の要請 / expired: 保存期限の満了 */
  reason: 'immediate' | 'expired';
  retentionAnchorAt: string | null;
  startedAt: string;
  /** 全部消し終えた回だけ入れる。上限で止まった回は null。 */
  finishedAt: string | null;
  deletedRows: number;
  deletedRowsByTable: Record<string, number>;
  deletedObjects: number;
}

/**
 * 削除の実績を監査表に残す。この表は削除対象に入れないので、
 * 顧客データが消えた後も「いつ・何を・何件消したか」を示せる。
 */
export async function recordTenantDataPurgeAudit(
  db: D1Database,
  input: TenantDataPurgeAuditInput,
  now: string = jstNow(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO tenant_data_purge_audit
         (id, tenant_id, reason, retention_anchor_at, started_at, finished_at,
          deleted_rows, deleted_rows_by_table, deleted_objects, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.tenantId,
      input.reason,
      input.retentionAnchorAt,
      input.startedAt,
      input.finishedAt,
      input.deletedRows,
      JSON.stringify(input.deletedRowsByTable),
      input.deletedObjects,
      now,
    )
    .run();
}
