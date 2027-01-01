import { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';
import { definitionReferences, validateLocalDefinitionReferences, validateQueuedHqDefinitionReferences } from './interpolation-definition-references.js';
import { normalizeStoreInterpolations } from '@line-crm/shared';
import {
  closeClaimsForStop,
  evaluatePinnedCommonVarEntryAt,
  type CommonVarResolutionEntry,
  type CommonVarResolutionFailureReason,
  type CommonVarRowForEvaluation,
} from '@line-crm/db';
import { resolveMusuboCommonVarsWithSourceAt } from './google-common-vars.js';
import { accountOpeningHours } from './account-opening-hours.js';


export interface BroadcastCommonVarSnapshot {
  executionAt: string;
  /** 予約したときに固定し、まだ送り始めていない版。送り始めた時点で外す。 */
  fixedAt?: 'reservation';
  accounts: Record<string, {
    values: Record<string, string>;
    entries: CommonVarResolutionEntry[];
  }>;
}

export class BroadcastCommonVarResolutionError extends Error {
  constructor(
    readonly failures: Array<{
      accountId: string;
      varKey: string;
      reason: CommonVarResolutionFailureReason;
    }>,
  ) {
    super('Broadcast common variable resolution failed');
  }
}

export function commonVarKeysInContent(content: string): string[] {
  return [...new Set(
    [...normalizeStoreInterpolations(content).matchAll(/\{\{\s*var\.([a-z][a-z0-9_]*)\s*\}\}/g)].map((match) => match[1]).concat(definitionReferences(content).filter(ref=>ref.kind==='common_var').map(ref=>ref.key)),
  )];
}

export function parseBroadcastCommonVarSnapshot(value: unknown): BroadcastCommonVarSnapshot | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = JSON.parse(value) as BroadcastCommonVarSnapshot;
    if (!parsed || typeof parsed.executionAt !== 'string' || !parsed.accounts
      || typeof parsed.accounts !== 'object' || Array.isArray(parsed.accounts)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function commonVarValuesForAccount(
  snapshot: BroadcastCommonVarSnapshot | null,
  accountId: string | null,
): Record<string, string> | undefined {
  if (!snapshot || !accountId) return undefined;
  return snapshot.accounts[accountId]?.values;
}

export type SnapshotBroadcast = {
  id: string;
  line_account_id?: string | null;
  account_ids?: string | null;
  common_var_snapshot?: string | null;
  common_var_snapshot_at?: string | null;
};

function broadcastAccountIds(broadcast: Pick<SnapshotBroadcast,'line_account_id'|'account_ids'>): string[] {
  if (broadcast.line_account_id) return [broadcast.line_account_id];
  if (!broadcast.account_ids) return [];
  try {
    const parsed = JSON.parse(broadcast.account_ids) as unknown;
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((value): value is string => typeof value === 'string' && value !== ''))]
      : [];
  } catch {
    return [];
  }
}

export type BroadcastCommonVarFailure = BroadcastCommonVarResolutionError['failures'][number];

const GOOGLE_LIVE_COMMON_VAR_KEY = 'business_hours';

/**
 * 対象アカウントの営業時間が Google 連携由来かどうかを SQL 上で照合する条件。
 * {@link accountOpeningHours} と同じく、対象店舗に Google 接続が1件でもあれば manual ではない。
 */
function hasGoogleOpeningHoursConnectionSql(accountIdExpr: string): string {
  return `EXISTS (
    SELECT 1
      FROM rt_google_connections gc
     WHERE gc.store_id = (
       SELECT s.id FROM rt_stores s
        WHERE s.line_account_id = ${accountIdExpr}
        ORDER BY s.id LIMIT 1
     )
  )`;
}

/** 本文が使う共通情報を、配信先アカウントごとに指定の時刻で解決する。保存はしない。 */
export async function resolveBroadcastCommonVarSnapshot(
  db: D1Database,
  broadcast: Pick<SnapshotBroadcast, 'line_account_id' | 'account_ids'>,
  varKeys: string[],
  executionAt: string,
): Promise<{
  snapshot: BroadcastCommonVarSnapshot;
  failures: BroadcastCommonVarFailure[];
  googleSourcedKeysByAccount: Record<string, string[]>;
}> {
  const accountIds = broadcastAccountIds(broadcast);
  const snapshot: BroadcastCommonVarSnapshot = { executionAt, accounts: {} };
  const failures: BroadcastCommonVarFailure[] = [];
  const googleSourcedKeysByAccount: Record<string, string[]> = {};
  for (const accountId of accountIds) {
    const { resolution: resolved, googleSourcedKeys } = await resolveMusuboCommonVarsWithSourceAt(
      db, accountId, varKeys, executionAt,
    );
    if (googleSourcedKeys.length > 0) googleSourcedKeysByAccount[accountId] = googleSourcedKeys;
    if (!resolved.ok) {
      failures.push(...resolved.failures.map((failure) => ({ accountId, ...failure })));
      continue;
    }
    snapshot.accounts[accountId] = { values: resolved.values, entries: resolved.entries };
  }
  if (accountIds.length === 0) {
    failures.push(...varKeys.map((varKey) => ({ accountId: '', varKey, reason: 'missing' as const })));
  }
  return { snapshot, failures, googleSourcedKeysByAccount };
}

/**
 * 解決した版が保存の瞬間も最新かを確かめる文。保存と同じ batch の先頭に置く。
 * 版が進んでいれば json('') で batch 全体を失敗させ、片方だけ残さない。
 * 予約固定（requireManualBusinessHours=true）のときは、固定した営業時間が
 * 保存の瞬間まで手入力（Google未連携）のままであることも同じ文で照合する。
 */
export function commonVarSnapshotVersionGuard(
  db: D1Database,
  snapshot: BroadcastCommonVarSnapshot,
  options?: { requireManualBusinessHours?: boolean },
): D1PreparedStatement {
  const manualHoursGuard = options?.requireManualBusinessHours
    ? `OR (json_extract(se.entry, '$.varKey') = '${GOOGLE_LIVE_COMMON_VAR_KEY}'
           AND ${hasGoogleOpeningHoursConnectionSql('se.account_id')})`
    : '';
  return db.prepare(
    `WITH snapshot_accounts AS (
       SELECT key AS account_id, value AS account_snapshot
         FROM json_each(?, '$.accounts')
     ), snapshot_entries AS (
       SELECT snapshot_accounts.account_id AS account_id, entry.value AS entry
         FROM snapshot_accounts
         JOIN json_each(snapshot_accounts.account_snapshot, '$.entries') entry
     )
     SELECT CASE WHEN NOT EXISTS (
       SELECT 1
         FROM snapshot_entries se
         LEFT JOIN common_vars cv ON cv.id = json_extract(se.entry, '$.id')
        WHERE cv.id IS NULL OR cv.archived_at IS NOT NULL
           OR cv.line_account_id != se.account_id
           OR cv.var_key != json_extract(se.entry, '$.varKey')
           OR cv.version != json_extract(se.entry, '$.version')
           ${manualHoursGuard}
     ) THEN 1 ELSE json('') END AS versions_are_current`,
  ).bind(JSON.stringify(snapshot));
}

async function validateCommonDefinitionReferences(db:D1Database,broadcast:Pick<SnapshotBroadcast,'line_account_id'|'account_ids'> & Partial<SnapshotBroadcast>,content:string) {
  const refs=definitionReferences(content).filter(ref=>ref.kind==='common_var');
  const referenceContent=refs.map(ref=>`{{${ref.token}}}`).join(' ');
  const failures:BroadcastCommonVarFailure[]=[];
  for(const accountId of broadcastAccountIds(broadcast)) {
    try {
      await validateLocalDefinitionReferences(db,accountId,referenceContent,parseBroadcastCommonVarSnapshot(broadcast.common_var_snapshot)?.accounts[accountId]);
      if(broadcast.id)await validateQueuedHqDefinitionReferences(db,broadcast.id,accountId,referenceContent);
    } catch(error) {
      if(!(error instanceof RecipientInterpolationError))throw error;
      failures.push(...refs.map(ref=>({accountId,varKey:ref.key,reason:'missing' as const})));
    }
  }
  if(failures.length)throw new BroadcastCommonVarResolutionError(failures);
}

/** 予約の保存に添える固定の値。本文に共通情報が無ければ null。 */
export interface ReservationCommonVarPin {
  snapshot: string;
  executionAt: string;
  guard: D1PreparedStatement;
}

async function isGoogleSourcedBusinessHours(db: D1Database, accountId: string): Promise<boolean> {
  const state = await accountOpeningHours(db, accountId);
  return state.source !== 'manual';
}

/**
 * 予約したときに固定する値を決める。保存はせず、呼び出し側が予約の保存と
 * 同じ batch に guard と値を入れて一緒に確定させる。
 * 解決できない共通情報があれば予約させない。
 * Google連携由来の営業時間は固定せず、送り始めの時点で解決する。
 */
export async function planReservationCommonVarPin(
  db: D1Database,
  broadcast: Pick<SnapshotBroadcast, 'line_account_id' | 'account_ids'>,
  content: string,
  scheduledAt: string,
): Promise<ReservationCommonVarPin | null> {
  await validateCommonDefinitionReferences(db,broadcast,content);
  const varKeys = commonVarKeysInContent(content);
  if (varKeys.length === 0) return null;
  const executionAt = new Date(scheduledAt).toISOString();
  const { snapshot, failures, googleSourcedKeysByAccount } = await resolveBroadcastCommonVarSnapshot(
    db, broadcast, varKeys, executionAt,
  );
  if (failures.length > 0) throw new BroadcastCommonVarResolutionError(failures);

  const pinnedAccounts: BroadcastCommonVarSnapshot['accounts'] = {};
  for (const [accountId, accountSnapshot] of Object.entries(snapshot.accounts)) {
    const excludedKeys = new Set(googleSourcedKeysByAccount[accountId] ?? []);
    if (excludedKeys.size === 0) {
      pinnedAccounts[accountId] = accountSnapshot;
      continue;
    }
    const entries = accountSnapshot.entries.filter((entry) => !excludedKeys.has(entry.varKey));
    if (entries.length === 0) continue;
    const values = { ...accountSnapshot.values };
    for (const key of excludedKeys) delete values[key];
    pinnedAccounts[accountId] = { values, entries };
  }
  if (Object.keys(pinnedAccounts).length === 0) return null;

  const pinnedBase: BroadcastCommonVarSnapshot = { executionAt, accounts: pinnedAccounts };
  const pinned: BroadcastCommonVarSnapshot = { ...pinnedBase, fixedAt: 'reservation' };
  return {
    snapshot: JSON.stringify(pinned),
    executionAt,
    guard: commonVarSnapshotVersionGuard(db, pinnedBase, { requireManualBusinessHours: true }),
  };
}

/**
 * 予約を外して下書きへ戻す UPDATE の SET に足す。予約したときの固定だけを捨て、
 * 送り始めた試行の固定は残す。SET の右辺はどれも更新前の行を読む。
 */
export const RELEASE_RESERVATION_PIN_SQL = `common_var_snapshot = CASE WHEN ${reservationPinnedSql()} THEN NULL ELSE common_var_snapshot END,
  common_var_snapshot_at = CASE WHEN common_var_snapshot IS NULL OR ${reservationPinnedSql()} THEN NULL ELSE common_var_snapshot_at END`;

function reservationPinnedSql(): string {
  return `(CASE WHEN json_valid(common_var_snapshot) THEN json_extract(common_var_snapshot, '$.fixedAt') END) = 'reservation'`;
}

export function isReservationPinnedSnapshot(value: unknown): boolean {
  return parseBroadcastCommonVarSnapshot(value)?.fixedAt === 'reservation';
}

async function stopBroadcastForCommonVarFailures(
  db: D1Database,
  broadcastId: string,
  executionAt: string,
  failures: BroadcastCommonVarFailure[],
  storedSnapshot: string | null,
  definitionFailure = false,
  preserveStarted = false,
): Promise<never> {
  const now = new Date().toISOString();
  await db.batch([
    preserveStarted ? db.prepare(`UPDATE broadcasts SET stopped_at=COALESCE(stopped_at,?),lock_version=lock_version+1
      WHERE id=? AND common_var_snapshot IS ? AND stopped_at IS NULL AND status IN ('scheduled','sending')`).bind(now,broadcastId,storedSnapshot) : db.prepare(
      `UPDATE broadcasts
          SET status = 'draft', scheduled_at = NULL, common_var_snapshot = NULL, common_var_snapshot_at = NULL
        WHERE id = ? AND common_var_snapshot IS ? AND (common_var_snapshot_at = ? OR ? = 1)
          AND stopped_at IS NULL AND status IN ('scheduled', 'sending')`,
    ).bind(broadcastId, storedSnapshot, executionAt, Number(definitionFailure)),
    ...failures.filter((failure) => failure.accountId !== '').map((failure) => db.prepare(
      `INSERT OR IGNORE INTO common_var_resolution_failures
         (id, line_account_id, source_kind, source_id, var_key, reason, execution_at, created_at)
       SELECT ?, ?, 'broadcast', ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM broadcasts
           WHERE id = ? AND ((? = 1 AND stopped_at IS NOT NULL AND common_var_snapshot IS ?)
             OR (? = 0 AND status = 'draft' AND common_var_snapshot IS NULL AND common_var_snapshot_at IS NULL))
        )`,
    ).bind(
      crypto.randomUUID(), failure.accountId, broadcastId, failure.varKey,
      failure.reason, executionAt, now, broadcastId, Number(preserveStarted), storedSnapshot, Number(preserveStarted),
    )),
  ]);
  if(preserveStarted)await closeClaimsForStop(db,broadcastId);
  throw new BroadcastCommonVarResolutionError(failures);
}

/**
 * 予約時に固定した共通情報が、送り始めの確定の瞬間まで停止中・下書き・
 * アーカイブ済み・有効期間外になっておらず、固定した営業時間も手入力（Google未連携）の
 * ままであるかを確かめる文。確定の UPDATE と同じ batch に入れ、直前の割り込みを防ぐ。
 */
function commonVarPinnedEntriesUsableGuard(
  db: D1Database,
  entries: Array<{ accountId: string; id: string; varKey: string; source: CommonVarResolutionEntry['source'] }>,
  checkAt: string,
): D1PreparedStatement {
  const outOfWindowSql = `(
    (cv.valid_from IS NOT NULL AND julianday(cv.valid_from) IS NULL)
    OR (cv.valid_until IS NOT NULL AND julianday(cv.valid_until) IS NULL)
    OR (cv.valid_from IS NOT NULL AND cv.valid_until IS NOT NULL
        AND julianday(cv.valid_from) >= julianday(cv.valid_until))
    OR (cv.valid_from IS NOT NULL AND pe.check_jd < julianday(cv.valid_from))
    OR (cv.valid_until IS NOT NULL AND pe.check_jd >= julianday(cv.valid_until))
  )`;
  const fallbackUsableSql = `(
    json_extract(pe.entry, '$.source') = 'fallback'
    AND cv.expiry_behavior = 'fallback'
    AND cv.fallback_value IS NOT NULL
    AND (
      cv.var_key NOT IN ('store_phone', 'reservation_url')
      OR trim(cv.fallback_value) != ''
    )
  )`;
  return db.prepare(
    `WITH params AS (
       SELECT ? AS entries_json, julianday(?) AS check_jd
     ), pinned_entries AS (
       SELECT value AS entry, params.check_jd AS check_jd
         FROM params, json_each(params.entries_json)
     )
     SELECT CASE WHEN (SELECT check_jd FROM params) IS NOT NULL AND NOT EXISTS (
       SELECT 1
         FROM pinned_entries pe
         LEFT JOIN common_vars cv ON cv.id = json_extract(pe.entry, '$.id')
        WHERE cv.id IS NULL OR cv.archived_at IS NOT NULL
           OR cv.line_account_id != json_extract(pe.entry, '$.accountId')
           OR cv.var_key != json_extract(pe.entry, '$.varKey')
           OR cv.status IN ('stopped', 'draft')
           OR (
             json_extract(pe.entry, '$.varKey') = '${GOOGLE_LIVE_COMMON_VAR_KEY}'
             AND ${hasGoogleOpeningHoursConnectionSql(`json_extract(pe.entry, '$.accountId')`)}
           )
           OR (
             NOT ${outOfWindowSql}
             AND (
               cv.value IS NULL
               OR (cv.var_key IN ('store_phone', 'reservation_url') AND trim(cv.value) = '')
             )
           )
           OR (${outOfWindowSql} AND NOT ${fallbackUsableSql})
     ) THEN 1 ELSE json('') END AS pinned_entries_are_usable`,
  ).bind(JSON.stringify(entries), checkAt);
}

/**
 * 予約したときに固定した版で送り始める。
 *
 * 値と版は予約時のまま使う。ただし停止中・下書き・アーカイブ済み・有効期間外の共通情報は送らない。
 * 判定規則は {@link evaluatePinnedCommonVarEntryAt} にそろえ、予約時の解決と食い違わせない。
 * 予約のあとで差し替えにより本文の差し込み名が変わった分と、Google連携由来の営業時間は、
 * 送り始めの時刻で解決して足す。最後に固定の印を外し、送り始めた版として残す。
 */
async function startFromReservationPin(
  db: D1Database,
  broadcastId: string,
  storedRaw: string,
  stored: BroadcastCommonVarSnapshot,
  claimed: SnapshotBroadcast,
  varKeys: string[],
  executionAt: string,
  sendAt: string,
): Promise<BroadcastCommonVarSnapshot> {
  const failures: BroadcastCommonVarFailure[] = [];
  const accountIds = broadcastAccountIds(claimed);
  const googleHoursAccounts = new Set<string>();
  if (varKeys.includes(GOOGLE_LIVE_COMMON_VAR_KEY)) {
    for (const accountId of accountIds) {
      if (await isGoogleSourcedBusinessHours(db, accountId)) googleHoursAccounts.add(accountId);
    }
  }
  const isPinnedKeyForAccount = (accountId: string, varKey: string): boolean =>
    !(varKey === GOOGLE_LIVE_COMMON_VAR_KEY && googleHoursAccounts.has(accountId));

  const usedEntries = accountIds.flatMap((accountId) =>
    (stored.accounts[accountId]?.entries ?? [])
      .filter((entry) => varKeys.includes(entry.varKey) && isPinnedKeyForAccount(accountId, entry.varKey))
      .map((entry) => ({ accountId, entry })));
  for (const { accountId, entry } of usedEntries) {
    const current = await db.prepare(
      `SELECT id, line_account_id, var_key, type, value, fallback_value,
              valid_from, valid_until, expiry_behavior, version, status, archived_at
         FROM common_vars WHERE id = ?`,
    ).bind(entry.id).first<CommonVarRowForEvaluation & { line_account_id: string; archived_at: string | null }>();
    const usableRow = current && current.archived_at === null
      && current.line_account_id === accountId && current.var_key === entry.varKey
      ? current
      : null;
    const failureReason = evaluatePinnedCommonVarEntryAt(usableRow, entry, sendAt);
    if (failureReason) failures.push({ accountId, varKey: entry.varKey, reason: failureReason });
  }

  const additions: BroadcastCommonVarSnapshot = { executionAt: sendAt, accounts: {} };
  for (const accountId of accountIds) {
    const pinnedKeys = new Set(
      (stored.accounts[accountId]?.entries ?? [])
        .filter((entry) => isPinnedKeyForAccount(accountId, entry.varKey))
        .map((entry) => entry.varKey),
    );
    const missingKeys = varKeys.filter((varKey) => !pinnedKeys.has(varKey));
    if (missingKeys.length === 0) continue;
    const resolved = await resolveBroadcastCommonVarSnapshot(
      db, { line_account_id: accountId, account_ids: null }, missingKeys, sendAt,
    );
    failures.push(...resolved.failures);
    Object.assign(additions.accounts, resolved.snapshot.accounts);
  }
  if (failures.length > 0) {
    return stopBroadcastForCommonVarFailures(db, broadcastId, executionAt, failures, storedRaw);
  }

  const started: BroadcastCommonVarSnapshot = { executionAt: stored.executionAt, accounts: {} };
  for (const accountId of accountIds) {
    const storedAccount = stored.accounts[accountId] ?? { values: {}, entries: [] };
    const baseEntries = storedAccount.entries.filter((entry) => isPinnedKeyForAccount(accountId, entry.varKey));
    const baseValues = { ...storedAccount.values };
    if (googleHoursAccounts.has(accountId)) delete baseValues[GOOGLE_LIVE_COMMON_VAR_KEY];
    const extra = additions.accounts[accountId] ?? { values: {}, entries: [] };
    started.accounts[accountId] = {
      values: { ...baseValues, ...extra.values },
      entries: [...baseEntries, ...extra.entries],
    };
  }
  const encoded = JSON.stringify(started);
  await db.batch([
    commonVarPinnedEntriesUsableGuard(
      db,
      usedEntries.map(({ accountId, entry }) => ({
        accountId, id: entry.id, varKey: entry.varKey, source: entry.source,
      })),
      sendAt,
    ),
    commonVarSnapshotVersionGuard(db, additions),
    db.prepare(
      `UPDATE broadcasts SET common_var_snapshot = ?
        WHERE id = ? AND common_var_snapshot = ?`,
    ).bind(encoded, broadcastId, storedRaw),
  ]);
  const persisted = await db.prepare(
    `SELECT common_var_snapshot FROM broadcasts WHERE id = ?`,
  ).bind(broadcastId).first<{ common_var_snapshot: string | null }>();
  const result = parseBroadcastCommonVarSnapshot(persisted?.common_var_snapshot);
  if (!result || result.fixedAt === 'reservation') {
    throw new Error('Broadcast common variable snapshot was not persisted');
  }
  return result;
}

/**
 * 外部送信より前に、実行時刻と共通情報の値・版をbroadcast行へ固定する。
 *
 * 予約したときに固定済みなら、その版で送り始める。予約が無い配信は
 * 時刻を先にCASで保存するため、その直後にWorkerが停止しても再試行は同じ時刻を使う。
 * 値の保存時はsnapshot内の全ID・account・versionを1文で照合し、途中更新を混ぜない。
 */
export async function prepareBroadcastCommonVarSnapshot(
  db: D1Database,
  broadcast: SnapshotBroadcast,
  content: string,
  proposedExecutionAt = new Date().toISOString(),
): Promise<BroadcastCommonVarSnapshot | null> {
  const stored = parseBroadcastCommonVarSnapshot(broadcast.common_var_snapshot);
  try {await validateCommonDefinitionReferences(db,broadcast,content);}catch(error){
    if(!(error instanceof BroadcastCommonVarResolutionError))throw error;
    return stopBroadcastForCommonVarFailures(db,broadcast.id,broadcast.common_var_snapshot_at??proposedExecutionAt,error.failures,broadcast.common_var_snapshot??null,true,!!stored&&stored.fixedAt!=='reservation');
  }
  const varKeys = commonVarKeysInContent(content);
  if (varKeys.length === 0) return null;
  if (stored && stored.fixedAt !== 'reservation') return stored;

  await db.prepare(
    `UPDATE broadcasts
        SET common_var_snapshot_at = ?
      WHERE id = ? AND common_var_snapshot_at IS NULL AND common_var_snapshot IS NULL`,
  ).bind(proposedExecutionAt, broadcast.id).run();
  const claimed = await db.prepare(
    `SELECT line_account_id, account_ids, common_var_snapshot, common_var_snapshot_at
       FROM broadcasts WHERE id = ?`,
  ).bind(broadcast.id).first<SnapshotBroadcast>();
  if (!claimed) throw new Error(`Broadcast ${broadcast.id} not found while preparing common variables`);
  const winner = parseBroadcastCommonVarSnapshot(claimed.common_var_snapshot);
  const executionAt = claimed.common_var_snapshot_at;
  if (winner?.fixedAt === 'reservation' && executionAt) {
    return startFromReservationPin(
      db, broadcast.id, claimed.common_var_snapshot!, winner, claimed, varKeys, executionAt, proposedExecutionAt,
    );
  }
  if (winner) return winner;
  if (!executionAt) throw new Error('Broadcast common variable execution time was not fixed');

  const { snapshot, failures } = await resolveBroadcastCommonVarSnapshot(db, claimed, varKeys, executionAt);
  if (failures.length > 0) {
    return stopBroadcastForCommonVarFailures(db, broadcast.id, executionAt, failures, null);
  }

  const encoded = JSON.stringify(snapshot);
  await db.batch([
    commonVarSnapshotVersionGuard(db, snapshot),
    db.prepare(
      `UPDATE broadcasts
          SET common_var_snapshot = ?
        WHERE id = ? AND common_var_snapshot IS NULL AND common_var_snapshot_at = ?`,
    ).bind(encoded, broadcast.id, executionAt),
  ]);
  const persisted = await db.prepare(
    `SELECT common_var_snapshot FROM broadcasts WHERE id = ?`,
  ).bind(broadcast.id).first<{ common_var_snapshot: string | null }>();
  const result = parseBroadcastCommonVarSnapshot(persisted?.common_var_snapshot);
  if (!result) throw new Error('Broadcast common variable snapshot was not persisted');
  return result;
}
