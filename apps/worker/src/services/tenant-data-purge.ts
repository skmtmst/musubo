import {deleteAccountPayoutCsvFiles} from './affiliate-payout-files.js';
import { clearRemainingStaffPersonalRows, clearTenantPersonalRows, hasPendingPersonalSharedRows, personalSharedLinkCondition, type PersonalPurgePrepare } from './tenant-personal-data-purge.js';
import { logger } from '@line-crm/shared/server';
import {
  backfillBillingInvoiceArchives,
  expireBillingInvoiceArchives,
  personalStaffProtection,
  personalDirtyCondition,
  protectedPersonalStaffCondition,
  reopenApprovedTenantPersonalPurge,
  listTenantsDueForPurge,
  markExpiredTrialRetentionAnchors,
  markEndedMusuboRetentionAnchors,
  tenantPurgePermissionCondition,
  markTenantDataPurged,
  ownerTraceKeepCondition,
  ownerTraceLinks,
  PURGE_CYCLE_BREAKS,
  PURGE_KEPT_ROWS,
  PURGE_KEY_LEDGER,
  purgeKeptLedgerTables,
  purgeLedgerTables,
  R2_KEY_REFERENCE_COLUMNS,
  RETENTION_TABLES,
  purgeKeepReferencedCondition,
  purgeTableReferencesItself,
  purgeTablesChildFirst,
  recordTenantDataPurgeAudit,
  sharedRowsKeptCondition,
  tenantScopeConditionFor,
  recordAuditEvent,
  tenantDueForPurgeCondition,
  tenantDueForPurgeParams,
  tenantPurgeFinishedCondition,
  tenantScopeCondition,
  toJstString,
  type R2KeyColumn,
  type TenantRetention,
} from '@line-crm/db';
import { MEDIA_REFERENCE_SOURCES } from '../features/media/index.js';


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
const R2_KEY_COLUMNS_BY_TABLE = R2_KEY_REFERENCE_COLUMNS.reduce<Record<string, R2KeyColumn[]>>(
  (acc, entry) => {
    (acc[entry.table] ??= []).push(entry);
    return acc;
  },
  {},
);

/** 住所（URL・本文・JSON の中）で画像を使う列のうち、画像を消す前に確かめる物。 */
export interface UrlReferenceCheck {
  table: string;
  columns: string[];
  /**
   * 複数の統括にまたがって残り得る表（共有の根とその子孫）なら、消す統括の削除で選ばれない行（残る行）の条件。
   * 行は表の名前で指し、`purge_target` が消す統括。無ければ残す記録・基盤の表で、全ての行が残る。
   */
  rows?: string;
}

/**
 * 画像の住所を持つ列（media-reference-sources の一覧）を、退会後の削除で確かめる物と確かめない物に分ける。
 * 残す記録（retain）と基盤（global）の表は全ての行を確かめる。
 * 削除対象の表は、複数の統括にまたがって残る行（共有の根とその子孫。sharedRowsKeptCondition が分類表の親子から求める）を確かめる。
 * それ以外の削除対象の表の行は、消す統括の物なら消え、別の統括の物は確かめない（REPORT に残る隙として書く）。
 */
function urlReferenceChecks(): { checked: UrlReferenceCheck[]; unchecked: string[] } {
  const columns = new Map<string, Set<string>>();
  for (const source of MEDIA_REFERENCE_SOURCES) {
    for (const column of [...(source.text ?? []), ...(source.coveredText ?? [])]) {
      const set = columns.get(source.table) ?? new Set<string>();
      set.add(column);
      columns.set(source.table, set);
    }
  }
  const checked: UrlReferenceCheck[] = [];
  const unchecked: string[] = [];
  for (const [table, set] of columns) {
    const category = RETENTION_TABLES[table]?.category;
    // 共有の根の子孫は、消す統括の削除で消えない行（選ばれない行と、まだ指されているので残す行）を全て確かめる。
    // 紐づきの行で絞ると、紐づきが先に消えた後に、残る共有の行の画像を消してしまう。
    // 消し終えた統括の残りを片付ける時も同じ条件で、その統括の削除で消えない行を確かめる。
    const shared = sharedRowsKeptCondition(table, '(SELECT id FROM purge_target)')
      ? `NOT (${tenantScopeConditionFor(table, '(SELECT id FROM purge_target)')}${purgeKeepReferencedCondition(table)})`
      : null;
    if (category === 'retain' || category === 'global') checked.push({ table, columns: [...set] });
    else if (shared) checked.push({ table, columns: [...set], rows: shared });
    else unchecked.push(table);
  }
  return { checked, unchecked };
}

export const PURGE_URL_REFERENCES = urlReferenceChecks();

export interface TenantDataPurgeEnv {
  TENANT_PERSONAL_DATA_PURGE_ENABLED?: string;
  DB: D1Database;
  IMAGES?: R2Bucket;
}

export interface TenantDataPurgeResult {
  reprocessAccepted?: boolean;
  /** 無料体験が切れていて保存起点を入れた統括の数。 */
  personalDataDisabled: boolean;
  clearedRows: number;
  protectedStaff: number;
  missingArchiveItems: number;
  archiveIncompleteTenants: number;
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
  /** 消し終えた統括の残りを片付けた行と画像の数。 */
  leftoverRows: number;
  leftoverObjects: number;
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

/** 文を流すその時点で、統括がまだ削除の対象か。`?` は統括IDと tenantDueForPurgeParams の3つ。 */
// 条件は FROM の副問い合わせに置き、外側の式の深さ（D1 は100段まで）に数えさせない。
const stillDue = (enabled: boolean) => ` AND EXISTS (SELECT 1 FROM (SELECT purge_tenant_d.id FROM tenants purge_tenant_d
  WHERE purge_tenant_d.id = ? AND ${tenantDueForPurgeCondition('purge_tenant_d')} AND ${tenantPurgePermissionCondition('purge_tenant_d', enabled)}) purge_tenant)`;

/**
 * 消し終えた統括の残り（STILL_PURGED）。消し終えて契約にも戻っていない統括（tenantPurgeFinishedCondition）の行は、
 * 全て消し終えた時に残した物。複数の統括にまたがる行を残すかの判定と同じ式で決める。`?` は統括ID。
 */
// 条件は FROM の副問い合わせに置き、外側の式の深さ（D1 は100段まで）に数えさせない。
const stillPurged = (enabled: boolean) => ` AND EXISTS (SELECT 1 FROM (SELECT purge_tenant_t.id FROM tenants purge_tenant_t
  WHERE ${tenantPurgeFinishedCondition('purge_tenant_t')} AND ${tenantPurgePermissionCondition('purge_tenant_t', enabled)}) purge_tenant WHERE purge_tenant.id = ?)`;

/** 1回のcronで残りを片付ける、消し終えた統括の数。 */
const LEFTOVER_TENANTS_PER_RUN = 2;
// ログインは画像などの残置行と独立した枠で先に処理する。
const LOGIN_TENANTS_PER_RUN = 2;
const LOGIN_ROWS_PER_RUN = 500;

/**
 * 消し終えた統括の残りを片付ける表。複数の統括にまたがって残した行が、後から一覧の最後の統括の削除で消えると、
 * 先に消し終えた統括の画像の台帳（鍵を持つ行）と店の行が、もう誰にも使われずに残る。それを子から順に消す。
 * 消す時の保護（統括の印が付く表）が要る表は、消し終えた統括では印を付けられないので入れない。
 */
const STAFF_LOGIN_TABLES = new Set(['staff_members','auth_known_devices','auth_trusted_logins','staff_two_factor_setup_attempts','staff_passkey_challenges','staff_passkeys']);
const LEFTOVER_TABLES = (() => {
  // 台帳（行を残す台帳・鍵の残置台帳と、統括の削除の後にもう一度できることのある台帳）と、台帳の持ち主をたどる途中の表（店・本部の台帳）。
  // 台帳が無くなった後に途中の行も片付ける。
  const wanted = new Set([...purgeLedgerTables(), ...ownerTraceLinks().keys(), 'line_accounts', ...STAFF_LOGIN_TABLES]);
  return purgeTablesChildFirst().filter((table) => wanted.has(table) && !GUARDED_PURGE_TABLES.has(table));
})();

/**
 * 統括 t に、片付ける表（LEFTOVER_TABLES）の行が残っているか。台帳の種類（店・本部のメディア・統括の列を持つ問い合わせなど）を
 * 全部、それぞれの所属（scope）で見る。店や本部の台帳だけを見ると、統括の列だけで持ち主の分かる台帳が拾われずに残る。
 */
const LOGIN_LEFTOVER_TABLES = LEFTOVER_TABLES.filter(table=>STAFF_LOGIN_TABLES.has(table));
const IMAGE_LEFTOVER_TABLES = LEFTOVER_TABLES.filter(table=>!STAFF_LOGIN_TABLES.has(table));
const LEFTOVER_ROWS_REMAIN = anyOf(IMAGE_LEFTOVER_TABLES.map(table=>
  `EXISTS (SELECT 1 FROM ${table} WHERE ${tenantScopeConditionFor(table,'t.id')})`));
const LOGIN_ROWS_REMAIN = anyOf([...LOGIN_LEFTOVER_TABLES.map(table=>
  `EXISTS (SELECT 1 FROM ${table} WHERE ${tenantScopeConditionFor(table,'t.id')}${personalStaffProtection(table)}${purgeKeepReferencedCondition(table)})`),
  `EXISTS (SELECT 1 FROM (SELECT tenant_id FROM staff_members WHERE NOT ${protectedPersonalStaffCondition('staff_members.id',false)} AND ${personalDirtyCondition('staff_members',true)}) dirty_staff WHERE dirty_staff.tenant_id=t.id)`]);

/** 統括を消す回の決まり。due は保存期限の過ぎた統括を全部の表で、leftover は消し終えた統括の残りを片付ける。 */
interface PurgePass {
  kind: 'due' | 'leftover';
  loginOnly?: boolean;
  tables: string[];
  /** 文を流す時点でもその統括が対象のままかを確かめる条件（先頭に AND）と、その `?` の値。 */
  still: string;
  stillParams: unknown[];
}

function duePass(tenantId: string, now: string, enabled: boolean): PurgePass {
  return { kind: 'due', tables: purgeTablesChildFirst(), still: stillDue(enabled), stillParams: [tenantId, ...tenantDueForPurgeParams(now)] };
}

function leftoverPass(tenantId: string, enabled: boolean, loginOnly=false): PurgePass {
  return { kind: 'leftover', loginOnly, tables: loginOnly ? LOGIN_LEFTOVER_TABLES : IMAGE_LEFTOVER_TABLES, still: stillPurged(enabled), stillParams: [tenantId] };
}

/** 条件を OR で二分木に組む。D1 の式の深さの上限に当てない。 */
function anyOf(terms: string[]): string {
  if (terms.length === 1) return terms[0];
  const half = Math.ceil(terms.length / 2);
  return `(${anyOf(terms.slice(0, half))} OR ${anyOf(terms.slice(half))})`;
}

/** JSON 配列の列を json_each で開ける形にする。読めない JSON は空の配列として扱う（json_each を失敗させない）。 */
function jsonArrayOf(expression: string): string {
  return `CASE WHEN json_valid(${expression}) THEN ${expression} ELSE '[]' END`;
}

/**
 * 渡した鍵のうち、今回消す行（同じ表の rowid）のほかに、まだどこかの行が使っている物を返す文。
 * `?` は4つで、鍵の JSON 配列、今回消す行の JSON（[{r: rowid, ...}]）、
 * 住所の中で探す書き方の JSON（[[鍵, 書き方], ...]）、消す統括のID。
 * 鍵の列は、残す記録（retain）・ほかの統括の行も含めて全ての表を見る。
 * 住所の列は PURGE_URL_REFERENCES.checked の行（削除の後も残る行）を見る。
 */
function keysStillUsedSql(table: string): string {
  const columnTerms = R2_KEY_REFERENCE_COLUMNS.map((entry) => {
    const self = entry.table === table ? ` AND purge_other.rowid NOT IN (SELECT r FROM purge_picked)` : '';
    const when = entry.when ? ` AND ${entry.when('purge_other')}` : '';
    if (entry.json) {
      return `k IN (SELECT purge_item.value FROM ${entry.table} purge_other, json_each(${jsonArrayOf(`purge_other.${entry.column}`)}) purge_item
        WHERE purge_item.value IN (SELECT k FROM purge_key_use)${when}${self})`;
    }
    return `k IN (SELECT purge_other.${entry.column} FROM ${entry.table} purge_other
      WHERE purge_other.${entry.column} IN (SELECT k FROM purge_key_use)${when}${self})`;
  });
  // 残る行の条件は行を表の名前で指すので、別名を付けずに読む。
  const urlTerm = ({ table: other, columns, rows }: UrlReferenceCheck) => {
    const match = anyOf(columns.map((column) => `instr(${other}.${column}, purge_key_text.v) > 0`));
    return `EXISTS (SELECT 1 FROM ${other} WHERE ${match}${rows ? ` AND ${rows}` : ''})`;
  };
  const lasting = PURGE_URL_REFERENCES.checked.filter((entry) => !entry.rows).map(urlTerm);
  const shared = PURGE_URL_REFERENCES.checked.filter((entry) => entry.rows).map(urlTerm);
  // shared が 1 の鍵は、複数の統括にまたがって残る行だけが住所で使っている。その行が後で消える時に画像も消せるよう、
  // 鍵を持つ行（台帳）を消さずに残す。
  return `WITH purge_key_use(k) AS (SELECT DISTINCT value FROM json_each(?)),
    purge_picked(r) AS (SELECT json_extract(value, '$.r') FROM json_each(?)),
    purge_key_text(k, v) AS (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)),
    purge_target(id) AS (SELECT ?)
    SELECT k, 0 AS shared FROM purge_key_use WHERE ${anyOf(columnTerms)}
    UNION SELECT purge_key_text.k, 0 FROM purge_key_text WHERE ${anyOf(lasting)}
    UNION SELECT purge_key_text.k, 1 FROM purge_key_text WHERE ${anyOf(shared)}`;
}

/**
 * 鍵が住所や JSON の中に書かれる時の書き方。画像の住所は `/images/<鍵>` で、
 * `/` が `\/`・`%2F`・`%2f` に書き換わることがある。`private/` で始まる鍵は、住所では頭を外して書くことがある。
 * 多めに探して見つかれば消さない側に倒す。
 */
export function keyTextForms(key: string): string[] {
  const bases = key.startsWith('private/') && key.length > 'private/'.length ? [key, key.slice('private/'.length)] : [key];
  const forms = new Set<string>();
  for (const base of bases) {
    forms.add(base);
    forms.add(base.replaceAll('/', '\\/'));
    forms.add(base.replaceAll('/', '%2F'));
    forms.add(base.replaceAll('/', '%2f'));
  }
  return [...forms];
}

/** keysStillUsedSql に渡す値。picked は今回消す行の JSON（無ければ `[]`）。 */
function keysStillUsedParams(keys: string[], picked: string, tenantId: string): unknown[] {
  const texts = keys.flatMap((key) => keyTextForms(key).map((form) => [key, form]));
  return [JSON.stringify(keys), picked, JSON.stringify(texts), tenantId];
}

/** 列の値から R2 の鍵を取り出す。JSON 配列の列は中の文字を、条件付きの列は条件に合う行だけを鍵とする。 */
function keysOf(entry: R2KeyColumn, raw: unknown, applies: unknown): string[] {
  if (entry.when && !applies) return [];
  if (typeof raw !== 'string' || raw.length === 0) return [];
  if (!entry.json) return [raw];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string' && key.length > 0) : [];
  } catch {
    return [];
  }
}

function deleteFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return DELETE_GUARD_CODES.find(([guard]) => message.includes(guard))?.[1] ?? 'delete_failed';
}

export async function processTenantDataPurge(
  env: TenantDataPurgeEnv,
  options: { now?: string; reprocessApproval?: { tenantId: string; previousPurgedAt: string } } = {},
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
  await markEndedMusuboRetentionAnchors(env.DB, now);
  const anchoredTrials = await markExpiredTrialRetentionAnchors(env.DB, now);
  const musuboPurgeEnabled = env.TENANT_PERSONAL_DATA_PURGE_ENABLED === 'true';

  const reprocessAccepted = options.reprocessApproval
    ? env.TENANT_PERSONAL_DATA_PURGE_ENABLED === 'true'
      && await reopenApprovedTenantPersonalPurge(env.DB, options.reprocessApproval, now)
    : undefined;

  const tenants = await listTenantsDueForPurge(env.DB, { now, limit: TENANTS_PER_RUN, musuboPurgeEnabled });
  const result: TenantDataPurgeResult = {
    ...(reprocessAccepted === undefined ? {} : {reprocessAccepted}),
    personalDataDisabled: env.TENANT_PERSONAL_DATA_PURGE_ENABLED !== 'true',
    clearedRows: 0, protectedStaff: 0, missingArchiveItems: 0, archiveIncompleteTenants: 0,
    anchoredTrials,
    tenants: tenants.length,
    completed: 0,
    deletedRows: 0,
    deletedObjects: 0,
    failedObjects: 0,
    failedTenants: 0,
    leftoverRows: 0,
    leftoverObjects: 0,
  };

  // 許可なしでも従来の解約・体験終了の削除は続ける。musubo終了だけの会社は共通の許可条件で止める。
  if (!result.personalDataDisabled) {
    try { await expireBillingInvoiceArchives(env.DB, now); }
    catch { logger.error('tenant_data_purge.archive_expiry_failed'); }
  }

  // 行数の上限は統括をまたいで共有する。1回のcronの仕事量を一定に保つ。
  let budget = ROWS_PER_RUN;
  for (const tenant of tenants) {
    if (budget <= 0) break;
    const progress: OneTenantResult = { deletedRows: 0, deletedObjects: 0, failedObjects: 0, finished: true };
    let purged: OneTenantResult;
    try { purged = await purgeOneTenant(env, tenant, now, budget, progress, duePass(tenant.id, now, musuboPurgeEnabled)); }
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
    result.clearedRows += purged.clearedRows ?? 0;
    result.protectedStaff += purged.protectedStaff ?? 0;
    result.missingArchiveItems += purged.missingArchiveItems ?? 0;
    if (purged.archiveIncomplete) result.archiveIncompleteTenants++;
    budget -= purged.deletedRows + (purged.clearedRows ?? 0);
    result.deletedRows += purged.deletedRows;
    result.deletedObjects += purged.deletedObjects;
    result.failedObjects += purged.failedObjects;
    if (purged.finished) result.completed += 1;
    if (purged.failure) result.failedTenants += 1;
  }

  // 完了したログインは候補から外れる。画像の共有が続く会社に枠を取らせない。
  const processedLogins:string[]=[];
  for(const loginOnly of musuboPurgeEnabled ? [true,false] : [false]) {
    let remaining=loginOnly ? LOGIN_ROWS_PER_RUN : budget;
    if(remaining<=0)continue;
    let leftovers:TenantRetention[]=[];
    try {
      const excluded=loginOnly ? [] : processedLogins;
      const exclude=excluded.length ? ` AND t.id NOT IN (${excluded.map(()=>'?').join(',')})` : '';
      const found=await env.DB.prepare(`SELECT id, name, plan_status, trial_ends_at, retention_anchor_at, purge_requested_at, data_purged_at
        FROM tenants t WHERE ${tenantPurgeFinishedCondition('t')} AND ${tenantPurgePermissionCondition('t',musuboPurgeEnabled)}
        AND ${loginOnly ? LOGIN_ROWS_REMAIN : LEFTOVER_ROWS_REMAIN}${exclude}
        ORDER BY random() LIMIT ?`).bind(...excluded,loginOnly ? LOGIN_TENANTS_PER_RUN : LEFTOVER_TENANTS_PER_RUN).all<TenantRetention>();
      leftovers=found.results??[];
    } catch {
      logger.error(loginOnly ? 'tenant_data_purge.login_leftover_list_failed' : 'tenant_data_purge.leftover_list_failed');
    }
    for(const tenant of leftovers){
      if(remaining<=0)break;
      const progress:OneTenantResult={deletedRows:0,deletedObjects:0,failedObjects:0,finished:true};
      if(loginOnly)processedLogins.push(tenant.id);
      try {await purgeOneTenant(env,tenant,now,remaining,progress,leftoverPass(tenant.id,musuboPurgeEnabled,loginOnly));}
      catch {logger.error(loginOnly ? 'tenant_data_purge.login_leftover_failed' : 'tenant_data_purge.leftover_failed');}
      remaining-=progress.deletedRows+(progress.clearedRows??0);
      result.leftoverRows+=progress.deletedRows;
      result.clearedRows+=progress.clearedRows??0;
      result.leftoverObjects+=progress.deletedObjects;
      result.failedObjects+=progress.failedObjects;
    }
    if(!loginOnly)budget=remaining;
  }

  return result;
}

interface OneTenantResult {
  archiveIncomplete?: boolean;
  clearedRows?: number;
  missingArchiveItems?: number;
  protectedStaff?: number;
  deletedRows: number;
  deletedObjects: number;
  failedObjects: number;
  finished: boolean;
  failure?: { table: string; failureCode: string; r2DeletedBeforeFailure: number; failedObjects?: number };
}

async function purgeOneTenant(
  env: TenantDataPurgeEnv,
  tenant: TenantRetention,
  now: string,
  budget: number,
  out: OneTenantResult,
  pass: PurgePass,
): Promise<OneTenantResult> {
  if (await env.DB.prepare(`SELECT 1 FROM salon_visit_chart_photos p JOIN line_accounts a ON a.id=p.line_account_id WHERE a.tenant_id=? AND p.purge_status='uploading' AND julianday(p.upload_expires_at)>julianday(?) LIMIT 1`).bind(tenant.id,now).first()) {
    out.finished = false;
    out.failure = { table: 'salon_visit_chart_photos', failureCode: 'upload_lease_running', r2DeletedBeforeFailure: 0 };
    return out;
  }
  const allowed=await env.DB.prepare(`SELECT 1 WHERE 1=1${pass.still}`).bind(...pass.stillParams).first();
  if(allowed && !pass.loginOnly) {
    const accounts=(await env.DB.prepare('SELECT id FROM line_accounts WHERE tenant_id=? UNION SELECT line_account_id AS id FROM affiliate_payout_batches WHERE organization_id=?').bind(tenant.id,tenant.id).all<{id:string}>()).results;
    if(!env.IMAGES && await env.DB.prepare('SELECT 1 FROM affiliate_payout_batches WHERE organization_id=? LIMIT 1').bind(tenant.id).first()) {out.finished=false;out.failure={table:'affiliate_payout_batches',failureCode:'r2_unavailable',r2DeletedBeforeFailure:0};return out;}
    if(env.IMAGES) for(const account of accounts) await deleteAccountPayoutCsvFiles(env.IMAGES,account.id);
  }
  const startedAt = now;
  const dueParams = pass.stillParams;
  const byTable: Record<string, number> = {};
  let remaining = budget;
  // 816の実行者がR2を操作中なら、台帳も参照も残して次回へ回す。
  // 期限切れ担当の復活（heartbeat）と競合しないよう、失効と確認は同じbatch。
  // 期限が空・読めない担当は失効として外す（816 側も期限の読めない担当には書かせない）。
  // 担当中で止めた統括は失敗として残し、次の回から24時間は後ろに回して、後ろの統括を先に進める。
  const leases = await env.DB.batch([
    env.DB.prepare(`UPDATE hq_media_cleanup_jobs SET lease_token=NULL,lease_expires_at=NULL
      WHERE tenant_id=? AND lease_token IS NOT NULL
        AND (julianday(lease_expires_at) IS NULL OR julianday(lease_expires_at)<=julianday(?))`)
      .bind(tenant.id, now),
    env.DB.prepare(`SELECT 1 FROM hq_media_cleanup_jobs WHERE tenant_id=? AND lease_token IS NOT NULL LIMIT 1`)
      .bind(tenant.id),
  ]);
  if (leases[1].results.length) {
    out.finished = false;
    out.failure = { table: 'hq_media_cleanup_jobs', failureCode: 'media_cleanup_running', r2DeletedBeforeFailure: 0 };
  }

  const preparePersonalChunk: PersonalPurgePrepare = async (table, condition, params, limit) => {
    const columns = R2_KEY_COLUMNS_BY_TABLE[table] ?? [];
    if (!columns.length) return { pickSql: `SELECT rowid FROM ${table} WHERE ${condition} ORDER BY rowid LIMIT ?`, pickParams: [...params, limit] };
    const step = await removeImagesFirst(env, table, condition, columns, params, pass, limit, []);
    if (step.kind !== 'ready') return null;
    const before: D1PreparedStatement[] = [];
    if (step.parked.length) {
      const id = `tenant-purge:${crypto.randomUUID()}`;
      before.push(env.DB.prepare(`INSERT INTO ${PURGE_KEY_LEDGER}(id,tenant_id,media_id,kind,subject_id,keys_json,state,destructive_started)
        SELECT ?,?,?,'media',?,?,'manual',0 WHERE 1=1${pass.still}`)
        .bind(id,tenant.id,`tenant-purge:${table}`,id,JSON.stringify(step.parked),...dueParams));
    }
    return {pickSql:step.pick.sql,pickParams:step.pick.params,before,deletedObjects:step.deleted,
      after:async()=>{ if(step.kept.length) await removeImagesLeftBehind(env,table,step.kept,tenant.id,pass); }};
  };
  const clearPersonal = async (phase: 'before'|'after'|'tenant') => {
    const cleared=await clearTenantPersonalRows(env.DB,tenant.id,now,phase,preparePersonalChunk,remaining,env.TENANT_PERSONAL_DATA_PURGE_ENABLED === 'true');
    out.clearedRows=(out.clearedRows??0)+cleared.cleared;
    out.deletedObjects+=cleared.objects;
    remaining-=cleared.cleared;
    if(!cleared.finished){out.finished=false;out.failure={table:cleared.table??'personal_data',failureCode:'personal_data_left',r2DeletedBeforeFailure:0};}
  };
  const personalEnabled = env.TENANT_PERSONAL_DATA_PURGE_ENABLED === 'true';
  if(pass.kind==='leftover' && personalEnabled && pass.tables.includes('staff_members')){
    const cleared=await clearRemainingStaffPersonalRows(env.DB,tenant.id,pass.still,dueParams,remaining);
    out.clearedRows=(out.clearedRows??0)+cleared;
    remaining-=cleared;
  }
  let archiveReady = true;
  if (pass.kind === 'due' && !out.failure) {
    try {
      const archive = await backfillBillingInvoiceArchives(env.DB,tenant.id,
        {sql:`EXISTS (SELECT 1 FROM tenants pd_t WHERE pd_t.id=? AND ${tenantDueForPurgeCondition('pd_t')} AND ${tenantPurgePermissionCondition('pd_t', personalEnabled)})`,values:dueParams},now);
      out.missingArchiveItems=archive.missingItems;
      archiveReady = !await env.DB.prepare(`SELECT 1 FROM billing_invoices bi WHERE bi.tenant_id=? AND NOT EXISTS
        (SELECT 1 FROM billing_invoice_archives a WHERE a.invoice_id=bi.id AND a.tenant_id=bi.tenant_id) LIMIT 1`).bind(tenant.id).first();
    } catch { archiveReady = false; }
    out.archiveIncomplete = !archiveReady;
    if (personalEnabled) {
      const protectedRow=await env.DB.prepare(`SELECT count(*) AS n FROM staff_members WHERE tenant_id=? AND ${protectedPersonalStaffCondition('staff_members.id')}`)
        .bind(tenant.id).first<{n:number}>();
      out.protectedStaff=protectedRow?.n??0;
      if(archiveReady) await clearPersonal('before');
    }
  }

  // 子が先、親が後。親を先に消すと子が親をたどれなくなって消し残る。
  if (!out.failure) tables: for (const table of pass.tables) {
    if (remaining <= 0) {
      out.finished = false;
      break;
    }
    if(pass.kind==='leftover' && !personalEnabled && STAFF_LOGIN_TABLES.has(table))continue;
    // 統括をまたいで使い回す行（回答フォームとその子）は、tenantScopeCondition が選ばない。
    // まだ指されている行は残す。指されたまま消すと外部キーに拒まれて止まるか、残す記録が消える。
    // 最後に、文を流すその時点でも統括が削除の対象のままかを確かめる。途中で契約に戻ったら何も消さない。
    // 残す台帳の持ち主をたどる行（店・本部のメディアの台帳・親の行）も残す。たどれなくなると片付けで拾えない。
    const condition = tenantScopeCondition(table) + (personalEnabled ? personalStaffProtection(table) + personalSharedLinkCondition(table) : personalStaffProtection(table)) + purgeKeepReferencedCondition(table) + ownerTraceKeepCondition(table) + pass.still;
    const tenantParams = [tenant.id, ...dueParams];
    const keyColumns = R2_KEY_COLUMNS_BY_TABLE[table] ?? [];
    // 訂正・取り消しのように同じ表の行を指す表は、指す側から順に消すので、1文で上限に届かなくても続ける。
    const peelsInLayers = purgeTableReferencesItself(table);
    // 読んだ行を1行も消せなかった時に、読み直す回数。
    let rereads = 1;
    // 画像の台帳として残す行。同じ回で読み直さない。
    const ledger: number[] = [];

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
      let read = 0;
      let r2DeletedBeforeFailure = 0;
      let keptKeys: string[] = [];
      let parkedKeys: string[] = [];
      if (keyColumns.length > 0) {
        const step = await removeImagesFirst(env, table, condition, keyColumns, tenantParams, pass, chunk, ledger);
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
        read = step.read;
        keptKeys = step.kept;
        parkedKeys = step.parked;
        if (step.ledger.length > 0) {
          ledger.push(...step.ledger);
          // 読んだ行が全て台帳なら消す物は無い。読んだ数が上限に届いていれば、続きを読む。
          if (picked === 0) {
            if (step.read < chunk) break;
            continue;
          }
        }
      }

      let deleted: D1Result;
      try {
        const statement = env.DB.prepare(`DELETE FROM ${table} WHERE rowid IN (${pick.sql})`).bind(...pick.params);
        const cycleClears = PURGE_CYCLE_BREAKS.filter((cut) => cut.table === table && cut.clear);
        const batch: D1PreparedStatement[] = [];
        if (parkedKeys.length > 0) {
          // 行を消すのと同じ batch で、まだ使われる鍵を残置台帳へ移す（統括と鍵だけ）。片付けの実行・剪定・取り消しのどれにも
          // 拾われない状態（人の確認待ち・破壊前）で置き、消し終えた統括の残りの片付けが、使い手が消えた後に画像と一緒に消す。
          const parkedId = `tenant-purge:${crypto.randomUUID()}`;
          batch.push(env.DB.prepare(`INSERT INTO ${PURGE_KEY_LEDGER} (id, tenant_id, media_id, kind, subject_id, keys_json, state, destructive_started)
            SELECT ?, ?, ?, 'media', ?, ?, 'manual', 0 WHERE 1 = 1${pass.still}`)
            .bind(parkedId, tenant.id, `tenant-purge:${table}`, parkedId, JSON.stringify(parkedKeys), ...dueParams));
        }
        if (GUARDED_PURGE_TABLES.has(table)) {
          batch.push(env.DB.prepare(`INSERT INTO tenant_purge_guard (tenant_id, table_name)
            VALUES ((SELECT id FROM tenants WHERE id = ? AND ${tenantDueForPurgeCondition()} AND ${tenantPurgePermissionCondition('tenants', personalEnabled)}), ?)`)
            .bind(...dueParams, table));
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
        // 1行も消せなければ1度だけ読み直し、それでも消せなければ失敗として残して止める。
        // 失敗として残した統括は、次の回から24時間は後ろに回り、後ろの統括の削除が先に進む。
        if (changes === 0) {
          if (rereads > 0) {
            rereads -= 1;
            continue;
          }
          out.finished = false;
          out.failure = { table, failureCode: 'row_pick_mismatch', r2DeletedBeforeFailure };
          break tables;
        }
        // ほかの行が使うので残した画像は、行の削除の後にもう一度確かめる。
        // 並んで走る別の削除がその行を先に消していれば、最後の使い手はこちらなので、ここで消す。
        if (keptKeys.length > 0) out.deletedObjects += await removeImagesLeftBehind(env, table, keptKeys, tenant.id,pass);
        if (changes < picked || read === chunk || peelsInLayers) continue;
        break;
      }
      // 上限ちょうどで切れた場合も、次の回が同じ表をもう一度見る。
      if (changes === 0 || (changes < chunk && !peelsInLayers)) break;
    }
  }

  if (pass.kind === 'leftover') {
    // 残りの片付けは、消えた件数と止まった理由だけを監査に残す。消し終えた印はもう付いている。
    if (out.deletedRows > 0 || out.deletedObjects > 0 || out.failure) {
      try {
        await recordAuditEvent(env.DB, {
          category: 'business', action: out.failure ? 'tenant_data.purge_leftover_failed' : 'tenant_data.purge_leftover', tenantId: tenant.id,
          actorPrincipalId: 'system:retention', targetKind: 'tenant', targetId: tenant.id,
          result: out.failure ? 'failed' : 'success',
          after: { ...(out.failure ?? {}), deletedRows: out.deletedRows, deletedRowsByTable: byTable, deletedObjects: out.deletedObjects },
          retentionClass: 'security', createdAt: now,
        });
      } catch { logger.error('tenant_data_purge.audit_failed'); }
    }
    return out;
  }

  if (out.finished && personalEnabled && !archiveReady) {
    out.finished=false;out.failure={table:'billing_invoice_archives',failureCode:'archive_incomplete',r2DeletedBeforeFailure:0};
  }
  if (out.finished && personalEnabled && await hasPendingPersonalSharedRows(env.DB,tenant.id)) out.finished=false;
  if (out.finished && personalEnabled) await clearPersonal('after');
  if (out.finished && personalEnabled && await hasPendingPersonalSharedRows(env.DB,tenant.id)) out.finished=false;
  if (out.finished && personalEnabled) await clearPersonal('tenant');
  if (out.finished) {
    // 残す行の中身を空にし、行を残さない台帳（個人情報を持つ添付など）に行が残っていないことを確かめる。
    // 個人情報が残るうちは、消し終えた印を付けない（次の回にもう一度消す）。
    const left = await clearKeptRows(env, tenant.id, pass);
    if (left) {
      out.finished = false;
      out.failure ??= { table: left, failureCode: 'personal_data_left', r2DeletedBeforeFailure: 0 };
    }
  }
  if (out.finished) {
    // 最後の表まで来ても、途中で契約に戻っていたら消し終えた扱いにしない。
    const due = await env.DB.prepare(`SELECT 1 AS due FROM tenants purge_tenant WHERE purge_tenant.id = ? AND ${tenantDueForPurgeCondition('purge_tenant')} AND ${tenantPurgePermissionCondition('purge_tenant', personalEnabled)}`)
      .bind(...dueParams).first();
    if (!due) out.finished = false;
  }
  const finishedAt = out.finished ? now : null;
  try {
    // 早期削除の要請は、消す時の判定（tenantDueForPurgeCondition）と同じ比べ方で、今より前の時刻の時だけ理由にする。
    // 未来・読めない・空の要請のまま保存期限で消す時は、期限切れとして残す。
    const asked = await env.DB.prepare(`SELECT 1 AS asked WHERE julianday(?) <= julianday(?)`)
      .bind(tenant.purge_requested_at, now).first();
    await recordTenantDataPurgeAudit(
      env.DB,
      {
        id: crypto.randomUUID(),
        tenantId: tenant.id,
        reason: asked ? 'immediate' : 'expired',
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
  if (out.finished && !(await markTenantDataPurged(env.DB, tenant.id, now, personalEnabled))) out.finished = false;

  return out;
}

/**
 * 統括の削除の終わりに、行を残してよい表（PURGE_KEPT_ROWS）の、残してよい列のほかを空にする。
 * そのうえで、残す行に中身が残っていないか、行を残さない台帳に消してよい統括の行が残っていないかを確かめ、残っている表の名前を返す。
 * 空にする文や確かめが失敗した時も、消し終えた扱いにしないよう名前を返す。
 */
async function clearKeptRows(env: TenantDataPurgeEnv, tenantId: string, pass: PurgePass): Promise<string | null> {
  const clearing = Object.entries(PURGE_KEPT_ROWS).filter(([, rule]) => Object.keys(rule.clear).length > 0);
  try {
    if (clearing.length > 0) {
      await env.DB.batch(clearing.map(([table, rule]) => env.DB.prepare(`UPDATE ${table}
        SET ${Object.entries(rule.clear).map(([column, value]) => `${column} = ${value}`).join(', ')}
        WHERE ${tenantScopeCondition(table)}${pass.still}`).bind(tenantId, ...pass.stillParams)));
    }
    const checks = [
      ...clearing.map(([table, rule]) => ({
        table,
        sql: `SELECT 1 FROM ${table} WHERE ${tenantScopeCondition(table)}
          AND NOT (${Object.entries(rule.clear).map(([column, value]) => `${column} IS ${value}`).join(' AND ')}) LIMIT 1`,
      })),
      // 行を残さない台帳で、消してよいのに残っている行（保持の記録・ほかの統括の行が指していて残す行は数えない）。
      ...[...purgeLedgerTables()].filter((table) => !purgeKeptLedgerTables().has(table)).map((table) => ({
        table,
        sql: `SELECT 1 FROM ${table} WHERE ${tenantScopeCondition(table)}${purgeKeepReferencedCondition(table)}${ownerTraceKeepCondition(table)} LIMIT 1`,
      })),
    ];
    const found = await env.DB.batch(checks.map((check) => env.DB.prepare(check.sql).bind(tenantId)));
    const index = found.findIndex((result) => (result.results ?? []).length > 0);
    return index < 0 ? null : checks[index].table;
  } catch {
    logger.error('tenant_data_purge.clear_kept_rows_failed');
    return 'kept_rows';
  }
}

interface RowPick {
  /** 消す行の rowid を返す SELECT。 */
  sql: string;
  params: unknown[];
}

type ImageStep =
  | { kind: 'empty'; deleted: 0 }
  /**
   * rows は消す行の数、read は読んだ行の数。kept は、ほかの行が使うので残した鍵。
   * ledger は、複数の統括にまたがって残る行だけが住所で使う鍵を持つので、鍵の台帳として残す行（rowid。行を残す台帳だけ）。
   * parked は、行を残さない台帳（個人情報を持つ添付・写真など）の、同じ理由で残す鍵。行は消し、鍵は残置台帳へ移す。
   */
  | { kind: 'ready'; rows: number; read: number; pick: RowPick; deleted: number; kept: string[]; ledger: number[]; parked: string[] }
  | { kind: 'stop'; failureCode?: string; failedObjects: number; deleted: 0 };

/**
 * 消す行を読み、その行だけが使っている画像を R2 から消す。行はまだ消さない。
 *
 * - 同じ鍵をほかの行（残す記録・ほかの統括の行・同じ表の残る行・残る行の住所）が使っていれば、その鍵は消さない。
 *   行は消してよい。最後に使う行を消す時に、その行の削除が画像を消す。
 * - 使われているかを確かめる問い合わせが失敗したら、何も消さずに止める。
 * - 消す直前に、統括がまだ削除の対象かをもう一度確かめる。
 * 返す pick は、読んだ行を rowid と鍵の値で指す。鍵が変わった行・別の削除が先に片付けた行は選ばれない。
 */
async function removeImagesFirst(
  env: TenantDataPurgeEnv,
  table: string,
  condition: string,
  columns: R2KeyColumn[],
  params: unknown[],
  pass: PurgePass,
  chunk: number,
  ledgerRows: number[],
): Promise<ImageStep> {
  // 列そのままの値（行を指し直す照合に使う）と、条件付きの列は条件に合うか、を読む。
  const reads = columns.flatMap((entry, index) => [
    `${table}.${entry.column} AS purge_c${index}`,
    ...(entry.when ? [`(${entry.when(table)}) AS purge_w${index}`] : []),
  ]);
  const selected = await env.DB
    .prepare(
      `SELECT ${table}.rowid AS purge_rowid, ${reads.join(', ')}
         FROM ${table} WHERE ${condition} AND ${table}.rowid NOT IN (SELECT value FROM json_each(?)) ORDER BY ${table}.rowid LIMIT ?`,
    )
    .bind(...params, JSON.stringify(ledgerRows), chunk)
    .all<Record<string, string | number | null>>();
  const read = selected.results ?? [];
  if (read.length === 0) return { kind: 'empty', deleted: 0 };
  let rows = read;

  // 変数の数を増やさないよう、読んだ行は1つの JSON にまとめて渡す（1文の ? は鍵の数によらず一定）。
  const pickedJson = JSON.stringify(rows.map((row) => {
    const entry: Record<string, unknown> = { r: row.purge_rowid };
    columns.forEach((_column, index) => { entry[`k${index}`] = row[`purge_c${index}`] ?? null; });
    return entry;
  }));
  const keyMatch = columns.map((entry, index) => `${table}.${entry.column} IS json_extract(purge_pick.value, '$.k${index}')`);
  const pick: RowPick = {
    sql: `SELECT ${table}.rowid FROM ${table} JOIN json_each(?) AS purge_pick ON ${table}.rowid = json_extract(purge_pick.value, '$.r')
      WHERE ${keyMatch.join(' AND ')} AND ${condition}`,
    params: [pickedJson, ...params],
  };

  const keysOfRow = (row: Record<string, string | number | null>) => columns.flatMap((entry, index) =>
    keysOf(entry, row[`purge_c${index}`], row[`purge_w${index}`]));
  const keys = [...new Set(rows.flatMap(keysOfRow))];
  const ready = (deleted: number, kept: string[], ledger: number[], parked: string[] = []): ImageStep =>
    ({ kind: 'ready', rows: rows.length, read: read.length, pick: pickOf(rows), deleted, kept, ledger, parked });
  const pickOf = (chosen: typeof rows): RowPick => (chosen === read ? pick : {
    sql: pick.sql,
    params: [JSON.stringify(JSON.parse(pickedJson).filter((entry: { r: unknown }) => chosen.some((row) => row.purge_rowid === entry.r))), ...params],
  });
  if (keys.length === 0) return ready(0, [], []);
  if (!env.IMAGES) return { kind: 'stop', failureCode: 'r2_unavailable', failedObjects: keys.length, deleted: 0 };

  let inUse: Set<string>;
  let heldByShared: Set<string>;
  try {
    const used = await env.DB.prepare(keysStillUsedSql(table))
      .bind(...keysStillUsedParams(keys, pickedJson, String(pass.stillParams[0])))
      .all<{ k: string; shared: number }>();
    inUse = new Set((used.results ?? []).map((row) => row.k));
    heldByShared = new Set((used.results ?? []).filter((row) => row.shared === 1).map((row) => row.k));
  } catch {
    logger.error('tenant_data_purge.r2_key_check_failed');
    return { kind: 'stop', failureCode: 'r2_check_failed', failedObjects: 0, deleted: 0 };
  }
  // 複数の統括にまたがって残る行だけが住所で使う鍵を持つ行は、行を残す台帳なら鍵の台帳として残す。
  // 行を残さない台帳（個人情報を持つ添付・写真・問い合わせなど）は、行は消し、その鍵を残置台帳へ移す。
  const held = rows.filter((row) => keysOfRow(row).some((key) => heldByShared.has(key)));
  const keepsRows = purgeKeptLedgerTables().has(table);
  const ledger = keepsRows ? held : [];
  if (ledger.length > 0) rows = rows.filter((row) => !ledger.includes(row));
  const ledgerIds = ledger.map((row) => Number(row.purge_rowid));
  const parked = keepsRows ? [] : [...new Set(held.flatMap(keysOfRow).filter((key) => heldByShared.has(key)))];
  const unused = keys.filter((key) => !inUse.has(key));
  const kept = keys.filter((key) => inUse.has(key));
  if (unused.length === 0) return ready(0, kept, ledgerIds, parked);

  // R2 と DB は一緒に確定できない。消す直前に、統括がまだ対象かをもう一度確かめる。
  const due = await env.DB
    .prepare(`SELECT 1 AS due WHERE 1 = 1${pass.still}`)
    .bind(...pass.stillParams)
    .first();
  if (!due) return { kind: 'stop', failedObjects: 0, deleted: 0 };

  try {
    await env.IMAGES.delete(unused);
  } catch {
    // 呼び出し側が媒体・添付の行と鍵を保持し、次回の削除へ回す。
    logger.error('tenant_data_purge.delete_r2_objects_failed');
    return { kind: 'stop', failureCode: 'r2_delete_failed', failedObjects: unused.length, deleted: 0 };
  }
  return ready(unused.length, kept, ledgerIds, parked);
}

/**
 * ほかの行が使うので残した鍵を、行の削除の後にもう一度確かめ、もう誰も使っていない物を R2 から消す。
 * 同じ鍵を持つ2つの削除が並んで走ると、どちらも「相手がまだ使う」と読んで残し、行だけが両方消えることがある。
 * 後から行を片付けた側がここで拾う。確かめや削除に失敗しても、行はもう消えているので止めずに記録だけ残す。
 */
async function removeImagesLeftBehind(
  env: TenantDataPurgeEnv,
  table: string,
  keys: string[],
  tenantId: string,
  pass: PurgePass,
): Promise<number> {
  if (!env.IMAGES) return 0;
  try {
    const used = await env.DB.prepare(keysStillUsedSql(table))
      .bind(...keysStillUsedParams(keys, '[]', tenantId))
      .all<{ k: string }>();
    const inUse = new Set((used.results ?? []).map((row) => row.k));
    const unused = keys.filter((key) => !inUse.has(key));
    if (unused.length === 0) return 0;
    const allowed=await env.DB.prepare(`SELECT 1 WHERE 1=1${pass.still}`).bind(...pass.stillParams).first();
    if(!allowed)return 0;
    await env.IMAGES.delete(unused);
    return unused.length;
  } catch {
    logger.error('tenant_data_purge.r2_left_behind_failed');
    return 0;
  }
}
