import { logger } from '@line-crm/shared/server';
import {
  listTenantsDueForPurge,
  markExpiredTrialRetentionAnchors,
  markTenantDataPurged,
  PURGE_CYCLE_BREAKS,
  R2_KEY_REFERENCE_COLUMNS,
  purgeKeepReferencedCondition,
  purgeTableReferencesItself,
  purgeTablesChildFirst,
  recordTenantDataPurgeAudit,
  recordAuditEvent,
  retentionCutoff,
  tenantDueForPurgeCondition,
  tenantScopeCondition,
  toJstString,
  type TenantRetention,
} from '@line-crm/db';


/**
 * 退会・無料体験切れから保存期限が過ぎた統括(テナント)の顧客データを消す（★36-2）。
 *
 * 6時間毎のcronから呼ばれる。1回で全部を消し切る前提は置かない。
 * 消した行数が上限に届いたらそこで止め、次の回が同じ統括をもう一度拾って
 * 続きから消す。途中で止まっても消し残りが「消していない状態」のまま
 * 正しく残るよう、子の表から先に消す。
 *
 * 誰をいつ消すかの判定と、分類表(purge/retain/global)は packages/db にある。
 * ここは「実際に消す」だけを持つ。
 */

/** 1回のcronで扱う統括の数。多くしても1回の行数上限で頭打ちになる。 */
const TENANTS_PER_RUN = 3;
/** 1回のcronで消す行数の上限。ここに届いたら途中でも止めて次の回に回す。 */
const ROWS_PER_RUN = 5000;
/** 1文で消す行数。D1の1文が長くなりすぎないようにする。 */
const ROWS_PER_STATEMENT = 200;
const EXPIRED_CHALLENGES_PER_RUN = 200;

// migration 760 の保護トリガーと一致させる。
const GUARDED_PURGE_TABLES = new Set([
  'action_score_rule_versions',
  'analytics_funnel_versions',
  'analytics_saved_analysis_versions',
  'auto_reply_versions',
  'automation_versions',
  'common_action_binding_migration_events',
  'common_action_versions',
  'conversion_points',
  'friend_add_routing_versions',
  'friend_add_rule_versions',
  'hq_template_distribution_results',
  'hq_template_distribution_runs',
  'hq_template_owned_r2_keys',
  'hq_templates',
  'mileage_redemption_attempts',
  'mileage_redemption_step_deliveries',
  'mileage_redemptions',
  'mileage_reward_versions',
  'reminder_version_steps',
  'reminder_versions',
  'scenario_versions',
]);

/** 表ごとのR2鍵の列。1つの表に複数列ある場合もまとめて扱う。 */
const R2_KEY_COLUMNS_BY_TABLE = R2_KEY_REFERENCE_COLUMNS.reduce<Record<string, string[]>>(
  (acc, entry) => {
    (acc[entry.table] ??= []).push(entry.column);
    return acc;
  },
  {},
);

export interface TenantDataPurgeEnv {
  DB: D1Database;
  IMAGES?: R2Bucket;
}

export interface TenantDataPurgeResult {
  /** 無料体験が切れていて保存起点を入れた統括の数。 */
  anchoredTrials: number;
  /** 今回消す対象として取り出した統括の数。 */
  tenants: number;
  /** 今回で全ての表を消し終えた統括の数。 */
  completed: number;
  deletedRows: number;
  deletedObjects: number;
  /** R2の削除に失敗した画像の数。メディアの鍵は次回の再試行まで保持する。 */
  failedObjects: number;
  failedTenants: number;
}

// DBの生エラーには顧客情報が混ざり得るため、既知のトリガーだけ固定コードに変換する。
const DELETE_GUARD_CODES: ReadonlyArray<[string, string]> = [
  ['conversion point with events or usages cannot be deleted', 'referenced_conversion_point'],
  ['HQ_TEMPLATE_USE_LOGICAL_ARCHIVE', 'logical_archive_only'],
  ['HQ_TEMPLATE_R2_RECOVERY_LEDGER_IMMUTABLE', 'r2_recovery_ledger'],
  ['HQ_TEMPLATE_RESULT_RECOVERY_LEDGER_IMMUTABLE', 'result_recovery_ledger'],
  ['HQ_TEMPLATE_RUN_RECOVERY_LEDGER_IMMUTABLE', 'run_recovery_ledger'],
  ['published action score version cannot be deleted', 'published_action_score'],
  ['analytics_funnel_version_immutable', 'immutable_funnel_version'],
  ['analytics_saved_version_immutable', 'immutable_analysis_version'],
  ['published auto reply versions cannot be deleted', 'immutable_auto_reply'],
  ['published automation version cannot be deleted', 'published_automation'],
  ['common action binding migration history cannot be deleted', 'binding_migration_history'],
  ['published common action version cannot be deleted', 'published_common_action'],
  ['published friend-add routing versions cannot be deleted', 'immutable_friend_routing'],
  ['published friend-add rule versions cannot be deleted', 'immutable_friend_rule'],
  ['mileage redemption attempt history cannot be deleted', 'redemption_attempt_history'],
  ['mileage redemption step delivery history cannot be deleted', 'redemption_delivery_history'],
  ['mileage redemption history cannot be deleted', 'redemption_history'],
  ['published mileage reward version cannot be deleted', 'published_mileage_reward'],
  ['published reminder version steps are immutable', 'immutable_reminder_steps'],
  ['published reminder versions cannot be deleted', 'immutable_reminder_version'],
  ['published scenario versions cannot be deleted', 'immutable_scenario_version'],
];

/** 文を流すその時点で、統括がまだ削除の対象か。`?` は統括ID・今の時刻・保存期限の境目。 */
const STILL_DUE = ` AND EXISTS (SELECT 1 FROM tenants purge_tenant WHERE purge_tenant.id = ? AND ${tenantDueForPurgeCondition('purge_tenant')})`;

/** 条件を OR で二分木に組む。D1 の式の深さの上限に当てない。 */
function anyOf(terms: string[]): string {
  if (terms.length === 1) return terms[0];
  const half = Math.ceil(terms.length / 2);
  return `(${anyOf(terms.slice(0, half))} OR ${anyOf(terms.slice(half))})`;
}

/**
 * 渡した鍵のうち、今回消す行（同じ表の rowid）のほかに、まだどこかの行が使っている物を返す文。
 * `?` は2つで、鍵の JSON 配列と、今回消す行の JSON（[{r: rowid, ...}]）。
 * 残す記録（retain）・ほかの統括の行も含めて、鍵の列を持つ全ての表を見る。
 */
function keysStillUsedSql(table: string): string {
  const terms = R2_KEY_REFERENCE_COLUMNS.map(({ table: other, column }) => {
    const self = other === table ? ` AND purge_other.rowid NOT IN (SELECT r FROM purge_picked)` : '';
    return `k IN (SELECT purge_other.${column} FROM ${other} purge_other
      WHERE purge_other.${column} IN (SELECT k FROM purge_key_use)${self})`;
  });
  return `WITH purge_key_use(k) AS (SELECT DISTINCT value FROM json_each(?)),
    purge_picked(r) AS (SELECT json_extract(value, '$.r') FROM json_each(?))
    SELECT k FROM purge_key_use WHERE ${anyOf(terms)}`;
}

function deleteFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return DELETE_GUARD_CODES.find(([guard]) => message.includes(guard))?.[1] ?? 'delete_failed';
}

export async function processTenantDataPurge(
  env: TenantDataPurgeEnv,
  options: { now?: string } = {},
): Promise<TenantDataPurgeResult> {
  const now = options.now ? toJstString(new Date(options.now)) : toJstString(new Date());

  // 所属不明のチャレンジも、期限後は次回の定時処理で回収する。
  // 作成時と同じUTC表記で比較し、未期限のログイン・登録は残す。
  try {
    const challengeCutoff = new Date(options.now ?? Date.now()).toISOString();
    await env.DB.prepare(`DELETE FROM staff_passkey_challenges WHERE rowid IN (
      SELECT rowid FROM staff_passkey_challenges WHERE expires_at <= ? ORDER BY expires_at, rowid LIMIT ?
    )`).bind(challengeCutoff, EXPIRED_CHALLENGES_PER_RUN).run();
  } catch {
    logger.error('tenant_data_purge.passkey_challenge_cleanup_failed');
  }

  // 無料体験の終了はStripeから通知が来ないので、ここで拾って起点を入れる。
  const anchoredTrials = await markExpiredTrialRetentionAnchors(env.DB, now);

  const tenants = await listTenantsDueForPurge(env.DB, { now, limit: TENANTS_PER_RUN });
  const result: TenantDataPurgeResult = {
    anchoredTrials,
    tenants: tenants.length,
    completed: 0,
    deletedRows: 0,
    deletedObjects: 0,
    failedObjects: 0,
    failedTenants: 0,
  };

  // 行数の上限は統括をまたいで共有する。1回のcronの仕事量を一定に保つ。
  let budget = ROWS_PER_RUN;
  for (const tenant of tenants) {
    if (budget <= 0) break;
    const progress: OneTenantResult = { deletedRows: 0, deletedObjects: 0, failedObjects: 0, finished: true };
    let purged: OneTenantResult;
    try { purged = await purgeOneTenant(env, tenant, now, budget, progress); }
    catch {
      progress.finished = false;
      progress.failure = { table: 'unknown', failureCode: 'unexpected_failure', r2DeletedBeforeFailure: 0 };
      try {
        await recordAuditEvent(env.DB, {
          category: 'business', action: 'tenant_data.purge_failed', tenantId: tenant.id,
          actorPrincipalId: 'system:retention', targetKind: 'tenant', targetId: tenant.id,
          result: 'failed', after: { ...progress.failure, deletedRows: progress.deletedRows, deletedObjects: progress.deletedObjects },
          retentionClass: 'security', createdAt: now,
        });
      } catch { logger.error('tenant_data_purge.audit_failed'); }
      logger.error('tenant_data_purge.tenant_failed');
      purged = progress;
    }
    budget -= purged.deletedRows;
    result.deletedRows += purged.deletedRows;
    result.deletedObjects += purged.deletedObjects;
    result.failedObjects += purged.failedObjects;
    if (purged.finished) result.completed += 1;
    if (purged.failure) result.failedTenants += 1;
  }

  return result;
}

interface OneTenantResult {
  deletedRows: number;
  deletedObjects: number;
  failedObjects: number;
  finished: boolean;
  failure?: { table: string; failureCode: string; r2DeletedBeforeFailure: number; failedObjects?: number };
}

/**
 * 回答フォームだけの消す条件。表の分類どおり利用アカウント（form_accounts）
 * をたどるが、それだけでは統括をまたいで使い回している物まで消してしまう。
 * 別の統括の店に紐づいている物は、どちらの統括の削除でも消さない。
 * 所属の決まっていない店（tenant_id が空）の紐づけも「別」扱いにして消さない。
 */
function formsPurgeCondition(): string {
  return `${tenantScopeCondition('forms')} AND NOT EXISTS (
    SELECT 1 FROM form_accounts fa_other
    WHERE fa_other.form_id = forms.id
      AND fa_other.line_account_id IN (
        SELECT id FROM line_accounts WHERE tenant_id IS NULL OR tenant_id <> ?
      )
  )`;
}

async function purgeOneTenant(
  env: TenantDataPurgeEnv,
  tenant: TenantRetention,
  now: string,
  budget: number,
  out: OneTenantResult,
): Promise<OneTenantResult> {
  const startedAt = now;
  const cutoff = retentionCutoff(now);
  const byTable: Record<string, number> = {};
  let remaining = budget;
  // 816の実行者がR2を操作中なら、台帳も参照も残して次回へ回す。
  // 期限切れ担当の復活（heartbeat）と競合しないよう、失効と確認は同じbatch。
  const leases = await env.DB.batch([
    env.DB.prepare(`UPDATE hq_media_cleanup_jobs SET lease_token=NULL,lease_expires_at=NULL
      WHERE tenant_id=? AND lease_token IS NOT NULL AND julianday(lease_expires_at)<=julianday(?)`)
      .bind(tenant.id, new Date().toISOString()),
    env.DB.prepare(`SELECT 1 FROM hq_media_cleanup_jobs
    WHERE tenant_id=? AND lease_token IS NOT NULL
      AND (julianday(lease_expires_at) IS NULL OR julianday(lease_expires_at)>julianday(?)) LIMIT 1`)
    .bind(tenant.id, new Date().toISOString()),
  ]);
  if (leases[1].results.length) { out.finished = false; return out; }


  // 子が先、親が後。親を先に消すと子が親をたどれなくなって消し残る。
  tables: for (const table of purgeTablesChildFirst()) {
    if (remaining <= 0) {
      out.finished = false;
      break;
    }
    // 回答フォームだけ統括またぎの使い回しを守る条件にする（? が1つ増える）。
    const sharedForm = table === 'forms';
    // まだ指されている行は残す。指されたまま消すと外部キーに拒まれて止まるか、残す記録が消える。
    // 最後に、文を流すその時点でも統括が削除の対象のままかを確かめる。途中で契約に戻ったら何も消さない。
    const condition = (sharedForm ? formsPurgeCondition() : tenantScopeCondition(table))
      + purgeKeepReferencedCondition(table) + STILL_DUE;
    const tenantParams = [...(sharedForm ? [tenant.id, tenant.id] : [tenant.id]), tenant.id, now, cutoff];
    const keyColumns = R2_KEY_COLUMNS_BY_TABLE[table] ?? [];
    // 訂正・取り消しのように同じ表の行を指す表は、指す側から順に消すので、1文で上限に届かなくても続ける。
    const peelsInLayers = purgeTableReferencesItself(table);

    for (;;) {
      const chunk = Math.min(ROWS_PER_STATEMENT, remaining);
      if (chunk <= 0) {
        out.finished = false;
        break;
      }

      // 消す行の選び方。画像の鍵を持つ表は、先に読んで画像を片付けた行だけを rowid と鍵で指して消す。
      // 同時に走った別の削除が先に行を消していても、画像を消していない別の行には届かない。
      let pick: RowPick = {
        sql: `SELECT ${table}.rowid FROM ${table} WHERE ${condition} ORDER BY ${table}.rowid LIMIT ?`,
        params: [...tenantParams, chunk],
      };
      let picked = 0;
      let r2DeletedBeforeFailure = 0;
      if (keyColumns.length > 0) {
        const step = await removeImagesFirst(env, table, condition, keyColumns, tenantParams, [tenant.id, now, cutoff], chunk);
        out.deletedObjects += step.deleted;
        r2DeletedBeforeFailure = step.deleted;
        if (step.kind === 'empty') break;
        if (step.kind === 'stop') {
          // 画像を消せないまま行を消すと、鍵の記録が無くなって二度と消せない。
          // 行と親への参照を残して止め、次の回に同じ所からやり直す。止めたことは件数と理由だけ監査に残す。
          // 途中で契約に戻った時は失敗ではないので、理由を付けずに止めるだけにする。
          out.finished = false;
          out.failedObjects += step.failedObjects;
          if (step.failureCode) {
            out.failure = {
              table,
              failureCode: step.failureCode,
              r2DeletedBeforeFailure: 0,
              ...(step.failedObjects > 0 ? { failedObjects: step.failedObjects } : {}),
            };
          }
          break tables;
        }
        pick = step.pick;
        picked = step.rows;
      }

      let deleted: D1Result;
      try {
        const statement = env.DB.prepare(`DELETE FROM ${table} WHERE rowid IN (${pick.sql})`).bind(...pick.params);
        const cycleClears = PURGE_CYCLE_BREAKS.filter((cut) => cut.table === table && cut.clear);
        const batch: D1PreparedStatement[] = [];
        if (GUARDED_PURGE_TABLES.has(table)) {
          batch.push(env.DB.prepare(`INSERT INTO tenant_purge_guard (tenant_id, table_name)
            VALUES ((SELECT id FROM tenants WHERE id = ? AND ${tenantDueForPurgeCondition()}), ?)`)
            .bind(tenant.id, now, cutoff, table));
        }
        if (table === 'media') {
          // media の CASCADE は画像を先に消すため、参照も同時に外す。
          batch.push(env.DB.prepare(`UPDATE banner_generations SET reference_image_id = NULL
            WHERE tenant_id = ? AND reference_image_id IN (
              SELECT id FROM banner_images WHERE tenant_id = ? AND media_id IN (
                SELECT media.id FROM media WHERE media.rowid IN (${pick.sql})
              )
            )`).bind(tenant.id, tenant.id, ...pick.params));
        }
        for (const cut of cycleClears) {
          // 対象の版だけ参照を外し、削除と同じ batch で確定する。
          for (const column of cut.columns) {
            batch.push(env.DB.prepare(`UPDATE ${cut.referrer} SET ${column} = NULL
              WHERE ${cut.clear} AND ${column} IN (
                SELECT ${table}.id FROM ${table} WHERE ${table}.rowid IN (${pick.sql})
              )`).bind(tenant.id, ...pick.params));
          }
        }
        batch.push(statement);
        const deleteIndex = batch.length - 1;
        if (GUARDED_PURGE_TABLES.has(table)) {
          batch.push(env.DB.prepare('DELETE FROM tenant_purge_guard WHERE tenant_id = ? AND table_name = ?')
            .bind(tenant.id, table));
        }
        if (batch.length > 1) {
          const results = await env.DB.batch(batch);
          deleted = results[deleteIndex];
        } else {
          deleted = await statement.run();
        }
      } catch (error) {
        out.finished = false;
        out.failure = { table, failureCode: deleteFailureCode(error), r2DeletedBeforeFailure };
        break tables;
      }
      const changes = deleted.meta?.changes ?? 0;
      if (changes > 0) {
        byTable[table] = (byTable[table] ?? 0) + changes;
        out.deletedRows += changes;
        remaining -= changes;
      }
      if (keyColumns.length > 0) {
        // 読んだ行が残っている＝読んだ後に別の削除が先に片付けた・鍵が変わった・指されるようになった。
        // 1行も消せなければ、この回はここで止めて次の回に読み直す（同じ所を回り続けない）。
        if (changes === 0) {
          out.finished = false;
          break tables;
        }
        if (changes < picked || picked === chunk || peelsInLayers) continue;
        break;
      }
      // 上限ちょうどで切れた場合も、次の回が同じ表をもう一度見る。
      if (changes === 0 || (changes < chunk && !peelsInLayers)) break;
    }
  }

  if (out.finished) {
    // 最後の表まで来ても、途中で契約に戻っていたら消し終えた扱いにしない。
    const due = await env.DB.prepare(`SELECT 1 AS due FROM tenants purge_tenant WHERE purge_tenant.id = ? AND ${tenantDueForPurgeCondition('purge_tenant')}`)
      .bind(tenant.id, now, cutoff).first();
    if (!due) out.finished = false;
  }
  const finishedAt = out.finished ? now : null;
  try {
    await recordTenantDataPurgeAudit(
      env.DB,
      {
        id: crypto.randomUUID(),
        tenantId: tenant.id,
        reason: tenant.purge_requested_at ? 'immediate' : 'expired',
        retentionAnchorAt: tenant.retention_anchor_at,
        startedAt,
        finishedAt,
        deletedRows: out.deletedRows,
        deletedRowsByTable: byTable,
        deletedObjects: out.deletedObjects,
      },
      now,
    );
    if (out.failure) {
      await recordAuditEvent(env.DB, {
        category: 'business', action: 'tenant_data.purge_failed', tenantId: tenant.id,
        actorPrincipalId: 'system:retention', targetKind: 'tenant', targetId: tenant.id,
        result: 'failed', after: { ...out.failure, deletedRows: out.deletedRows, deletedObjects: out.deletedObjects },
        retentionClass: 'security', createdAt: now,
      });
    }
  } catch {
    // 監査に失敗した統括は未完了とし、削除件数を共通上限に反映する。
    out.finished = false;
    out.failure ??= { table: 'tenant_data_purge_audit', failureCode: 'audit_failed', r2DeletedBeforeFailure: 0 };
    logger.error('tenant_data_purge.audit_failed');
  }
  if (out.finished && !(await markTenantDataPurged(env.DB, tenant.id, now))) out.finished = false;

  return out;
}

interface RowPick {
  /** 消す行の rowid を返す SELECT。 */
  sql: string;
  params: unknown[];
}

type ImageStep =
  | { kind: 'empty'; deleted: 0 }
  | { kind: 'ready'; rows: number; pick: RowPick; deleted: number }
  | { kind: 'stop'; failureCode?: string; failedObjects: number; deleted: 0 };

/**
 * 消す行を読み、その行だけが使っている画像を R2 から消す。行はまだ消さない。
 *
 * - 同じ鍵をほかの行（残す記録・ほかの統括の行・同じ表の残る行）が使っていれば、その鍵は消さない。
 *   行は消してよい。最後に使う行を消す時に、その行の削除が画像を消す。
 * - 使われているかを確かめる問い合わせが失敗したら、何も消さずに止める。
 * - 消す直前に、統括がまだ削除の対象かをもう一度確かめる。
 * 返す pick は、読んだ行を rowid と鍵の値で指す。鍵が変わった行・別の削除が先に片付けた行は選ばれない。
 */
async function removeImagesFirst(
  env: TenantDataPurgeEnv,
  table: string,
  condition: string,
  columns: string[],
  params: unknown[],
  dueParams: unknown[],
  chunk: number,
): Promise<ImageStep> {
  const selected = await env.DB
    .prepare(
      `SELECT ${table}.rowid AS purge_rowid, ${columns.map((column) => `${table}.${column}`).join(', ')}
         FROM ${table} WHERE ${condition} ORDER BY ${table}.rowid LIMIT ?`,
    )
    .bind(...params, chunk)
    .all<Record<string, string | number | null>>();
  const rows = selected.results ?? [];
  if (rows.length === 0) return { kind: 'empty', deleted: 0 };

  // 変数の数を増やさないよう、読んだ行は1つの JSON にまとめて渡す（1文の ? は鍵の数によらず一定）。
  const pickedJson = JSON.stringify(rows.map((row) => {
    const entry: Record<string, unknown> = { r: row.purge_rowid };
    columns.forEach((column, index) => { entry[`k${index}`] = row[column] ?? null; });
    return entry;
  }));
  const keyMatch = columns.map((column, index) => `${table}.${column} IS json_extract(purge_pick.value, '$.k${index}')`);
  const pick: RowPick = {
    sql: `SELECT ${table}.rowid FROM ${table} JOIN json_each(?) AS purge_pick ON ${table}.rowid = json_extract(purge_pick.value, '$.r')
      WHERE ${keyMatch.join(' AND ')} AND ${condition}`,
    params: [pickedJson, ...params],
  };

  const keys = [...new Set(rows
    .flatMap((row) => columns.map((column) => row[column]))
    .filter((key): key is string => typeof key === 'string' && key.length > 0))];
  if (keys.length === 0) return { kind: 'ready', rows: rows.length, pick, deleted: 0 };
  if (!env.IMAGES) return { kind: 'stop', failureCode: 'r2_unavailable', failedObjects: keys.length, deleted: 0 };

  let inUse: Set<string>;
  try {
    const used = await env.DB.prepare(keysStillUsedSql(table)).bind(JSON.stringify(keys), pickedJson).all<{ k: string }>();
    inUse = new Set((used.results ?? []).map((row) => row.k));
  } catch {
    logger.error('tenant_data_purge.r2_key_check_failed');
    return { kind: 'stop', failureCode: 'r2_check_failed', failedObjects: 0, deleted: 0 };
  }
  const unused = keys.filter((key) => !inUse.has(key));
  if (unused.length === 0) return { kind: 'ready', rows: rows.length, pick, deleted: 0 };

  // R2 と DB は一緒に確定できない。消す直前に、統括がまだ削除の対象かをもう一度確かめる。
  const due = await env.DB
    .prepare(`SELECT 1 AS due FROM tenants purge_tenant WHERE purge_tenant.id = ? AND ${tenantDueForPurgeCondition('purge_tenant')}`)
    .bind(...dueParams)
    .first();
  if (!due) return { kind: 'stop', failedObjects: 0, deleted: 0 };

  try {
    await env.IMAGES.delete(unused);
  } catch {
    // 呼び出し側が媒体・添付の行と鍵を保持し、次回の削除へ回す。
    logger.error('tenant_data_purge.delete_r2_objects_failed');
    return { kind: 'stop', failureCode: 'r2_delete_failed', failedObjects: unused.length, deleted: 0 };
  }
  return { kind: 'ready', rows: rows.length, pick, deleted: unused.length };
}
