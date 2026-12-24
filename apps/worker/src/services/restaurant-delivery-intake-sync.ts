import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';
import { dispatchToDeliveryService, type DeliveryDispatchResult } from './restaurant-delivery.js';
import type { DeliveryService } from './delivery-service-types.js';

/**
 * 受付の停止・再開を「今の望む状態（受付の状態の行・版つき）」と「相手へ送った操作（送信の台帳）」でそろえる。
 *
 * - 手動の停止・再開は待たせず、その場で送る。届いた・結果が分からない時は望む状態をその操作にし、版を1つ進める。
 *   はっきり断られた・送れなかった時は状態を変えず、版だけ進める（次の試みと区別するため）。
 * - そろえる処理は、望む状態の操作が「違う結果になる前の操作がすべて返事を受けた後に送り始め、届いた」時に確認済みとする。
 *   前後は DB の時刻（ミリ秒）で、前の返事の記録 < 次の送り始めの記録 の時だけ「前が先に終わった」とする。
 *   同じ値・記録が無い時は重なったとみなし、望む状態をもう一度送る。
 * - 結果が分からない前の操作（時間切れ・送信者が落ちた）が、今の望む状態と違う結果になるなら「要確認」。
 *   相手がこちらの時間切れの後に処理する場合までは防げないので、届いた後も要確認は残す。
 *   消えるのは［確かめました］を押した時と、望む状態が変わってその操作と同じ結果になった時だけ。
 * - 送り直しは失敗が続くと 1分→5分→15分（以後15分）とあける。数えるのは今の版以降の同じ操作の試みだけ。
 * - この仕組みより前の台帳の行（target_version が NULL）は読まない。当てた直後に昔の行を送り直すことはない。
 */

/** DB の時刻（ミリ秒）。Worker の時計は Worker ごとにずれるので、前後の判断には使わない。 */
export const DB_NOW_MS = `CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)`;
/**
 * 送り始め・返事の記録に入れる時刻。DB の時刻か、同じ店×サービスの受付の記録の最後＋1 の大きい方。
 * D1 は書き込みを1本ずつ順に処理するので、同じミリ秒の中でも書いた順が数の大小に残る
 * （「返事を記録した後に送り始めた」時だけ 返事 < 送り始め になり、逆は必ず 返事 ≧ 送り始め になる）。
 */
function orderedNowMs(storeSql: string, serviceSql: string): string {
  return `MAX(${DB_NOW_MS}, COALESCE((SELECT MAX(MAX(COALESCE(o.started_at_ms, 0)), MAX(COALESCE(o.completed_at_ms, 0))) + 1
    FROM rt_delivery_dispatches o WHERE o.store_id = ${storeSql} AND o.target_kind = 'service' AND o.target_id = ${serviceSql}), 0))`;
}
const ROW_ORDERED_NOW_MS = orderedNowMs('rt_delivery_dispatches.store_id', 'rt_delivery_dispatches.target_id');
export const INTAKE_RETRY_SECONDS = [60, 5 * 60, 15 * 60] as const;
/** 送っている途中とみなす長さ。送信の時間切れ（10秒）より十分長い。これを過ぎた送信中の行は送信者が落ちたとみなす。 */
export const INTAKE_SENDING_SECONDS = 60;
/** 1回の処理の中でそろえ直す回数の上限。残りは次の機会（一覧の読み込み・毎分の定期処理）に回す。 */
export const INTAKE_SYNC_ROUNDS = 2;
const HISTORY_LIMIT = 300;
/** 確認していない「結果が分からない・送信中」の行は、履歴の上限とは別に読む。これを超えたら読み切れないので要確認に倒す。 */
const UNCHECKED_LIMIT = 500;

export type IntakeOp = { action: 'intake_stop'; stopUntil: number } | { action: 'intake_resume' };
export type IntakeSync = 'confirmed' | 'sending' | 'needs_check';
type Reach = 'not_sent' | 'rejected' | 'unknown' | 'delivered';
export interface IntakeStore { id: string; lineAccountId: string }

interface StateRow {
  intake_status: 'open' | 'stopped';
  stop_until: number | null;
  version: number;
  needs_check_since: number | null;
  needs_check_version: number | null;
  checked_through_version: number | null;
}
interface OpRow {
  id: string;
  /** 書いた順（rowid）。別々に読んだ行を並べ直すのに使う。 */
  seq?: number;
  target_id: DeliveryService;
  action: 'intake_stop' | 'intake_resume';
  status: string;
  reach: Reach | null;
  target_version: number;
  sent_stop_until: number | null;
  started_at_ms: number | null;
  completed_at_ms: number | null;
  created_at: number;
  completed_at: number | null;
}
const NO_STATE: StateRow = { intake_status: 'open', stop_until: null, version: 0, needs_check_since: null, needs_check_version: null, checked_through_version: null };

export function intakeRetrySeconds(failures: number): number {
  if (failures <= 0) return 0;
  return INTAKE_RETRY_SECONDS[Math.min(failures, INTAKE_RETRY_SECONDS.length) - 1]!;
}
function literalOp(state: StateRow): IntakeOp {
  return state.intake_status === 'stopped' && state.stop_until !== null ? { action: 'intake_stop', stopUntil: state.stop_until } : { action: 'intake_resume' };
}
/** 今の望む操作。停止の期限が過ぎていれば再開（自動の再開）。 */
function desiredOp(state: StateRow, now: number): IntakeOp {
  return state.intake_status === 'stopped' && state.stop_until !== null && state.stop_until > now
    ? { action: 'intake_stop', stopUntil: state.stop_until } : { action: 'intake_resume' };
}
/** 期限の違う停止は違う操作（相手へ期限を送っているので、後から届くと結果が変わる）。 */
function sameOp(a: IntakeOp, b: IntakeOp): boolean {
  return a.action === b.action && (a.action !== 'intake_stop' || a.stopUntil === (b as { stopUntil: number }).stopUntil);
}
function rowOp(row: OpRow): IntakeOp {
  // 期限の記録が無い停止は、どの停止とも同じとみなさない（違う結果になり得る側に倒す）。
  return row.action === 'intake_stop' ? { action: 'intake_stop', stopUntil: row.sent_stop_until ?? Number.NaN } : { action: 'intake_resume' };
}

export interface IntakeView {
  desired: IntakeOp;
  sync: IntakeSync;
  settled: boolean;
  busy: boolean;
  needsCheck: boolean;
  /** 次に送ってよい時刻（秒）。 */
  nextAttemptAt: number;
  /** 自動で送るならこの版の試みとして記録する（今の版の次。状態を書けばこの版になる）。 */
  targetVersion: number;
}

/** 読んだ履歴。truncated は確認していない行を読み切れなかった（要確認に倒す）。 */
export interface IntakeHistory { ops: OpRow[]; truncated: boolean }

export function analyzeIntake(state: StateRow, ops: readonly OpRow[], now: number, options: { truncated?: boolean } = {}): IntakeView {
  const desired = desiredOp(state, now);
  const pending = ops.filter((op) => op.status === 'pending');
  const busy = pending.some((op) => op.created_at > now - INTAKE_SENDING_SECONDS);
  const lost = pending.some((op) => op.created_at <= now - INTAKE_SENDING_SECONDS);
  // 相手で効いたかもしれない操作。届いた・結果が分からない・送っている途中。
  const mayHaveApplied = (op: OpRow) => op.reach === 'delivered' || op.reach === 'unknown' || op.status === 'pending';
  const conflicts = ops.filter((op) => mayHaveApplied(op) && !sameOp(rowOp(op), desired));
  const finishedBefore = (earlier: OpRow, later: OpRow) =>
    earlier.completed_at_ms !== null && later.started_at_ms !== null && earlier.completed_at_ms < later.started_at_ms;
  const lastsAfterConflicts = ops.some((op) => op.reach === 'delivered' && sameOp(rowOp(op), desired)
    && conflicts.every((conflict) => finishedBefore(conflict, op)));
  // 違う結果の操作が無くても、望む操作が結果の分からないまま（後で届いた試みが無い）なら、相手は前の状態のままかもしれない。
  const lastDeliveredDesired = ops.reduce((index, op, at) => (op.reach === 'delivered' && sameOp(rowOp(op), desired) ? at : index), -1);
  const unsureDesired = ops.some((op, at) => at > lastDeliveredDesired && op.reach === 'unknown' && sameOp(rowOp(op), desired));
  const truncated = options.truncated === true;
  const settled = sameOp(desired, literalOp(state)) && !busy && !lost && !truncated
    && (lastsAfterConflicts || (conflicts.length === 0 && !unsureDesired));
  // 要確認は、保存した状態（押した結果・自動の再開を書いた結果）と比べる。時間がたって期限が過ぎただけでは消えない。
  const checkedThrough = state.checked_through_version;
  const needsCheck = truncated || ops.some((op) => (op.reach === 'unknown' || (op.status === 'pending' && op.created_at <= now - INTAKE_SENDING_SECONDS))
    && !sameOp(rowOp(op), literalOp(state)) && (checkedThrough === null || op.target_version > checkedThrough));
  // 間隔：今の版の後に始めた（自動の）同じ操作の届かなかった試みの数。手で押すと状態の版が進むので数え直しになる。
  const failed = ops.filter((op) => op.status !== 'pending' && op.reach !== 'delivered'
    && op.target_version > state.version && sameOp(rowOp(op), desired));
  const lastFailedAt = failed.reduce((latest, op) => Math.max(latest, op.completed_at ?? op.created_at), 0);
  const nextAttemptAt = failed.length === 0 ? 0 : lastFailedAt + intakeRetrySeconds(failed.length);
  return {
    desired,
    settled,
    busy,
    needsCheck,
    sync: needsCheck ? 'needs_check' : settled ? 'confirmed' : 'sending',
    nextAttemptAt,
    targetVersion: state.version + 1,
  };
}

async function readState(db: D1Database, storeId: string, service: DeliveryService): Promise<StateRow> {
  return await db.prepare(`SELECT intake_status, stop_until, version, needs_check_since, needs_check_version, checked_through_version
      FROM rt_delivery_service_states WHERE store_id = ? AND service = ?`)
    .bind(storeId, service).first<StateRow>() ?? NO_STATE;
}
/**
 * 1つのサービスの履歴。新しい方から HISTORY_LIMIT 行に、確認していない「結果が分からない・送信中」の行を足す
 * （古い行に押し出されて要確認が消えないように）。サービスごとに読み、ほかのサービスの行と上限を分け合わない。
 */
async function readOps(db: D1Database, storeId: string, service: DeliveryService, checkedThrough: number | null): Promise<IntakeHistory> {
  const columns = `rowid AS seq, id, target_id, action, status, reach, target_version, sent_stop_until,
        started_at_ms, completed_at_ms, created_at, completed_at`;
  const scope = `store_id = ? AND target_kind = 'service' AND target_id = ? AND target_version IS NOT NULL
       AND action IN ('intake_stop', 'intake_resume')`;
  const [recent, unchecked] = await Promise.all([
    db.prepare(`SELECT ${columns} FROM rt_delivery_dispatches WHERE ${scope} ORDER BY rowid DESC LIMIT ${HISTORY_LIMIT}`)
      .bind(storeId, service).all<OpRow>(),
    db.prepare(`SELECT ${columns} FROM rt_delivery_dispatches WHERE ${scope}
        AND target_version > ? AND (reach = 'unknown' OR status = 'pending') ORDER BY rowid DESC LIMIT ${UNCHECKED_LIMIT}`)
      .bind(storeId, service, checkedThrough ?? -1).all<OpRow>(),
  ]);
  const byId = new Map<string, OpRow>();
  for (const row of [...(recent.results ?? []), ...(unchecked.results ?? [])]) byId.set(row.id, row);
  const ops = [...byId.values()].sort((left, right) => Number(left.seq) - Number(right.seq));
  return { ops, truncated: (unchecked.results?.length ?? 0) >= UNCHECKED_LIMIT };
}
async function readView(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<{ state: StateRow; history: IntakeHistory; view: IntakeView }> {
  const state = await readState(db, storeId, service);
  const history = await readOps(db, storeId, service, state.checked_through_version);
  return { state, history, view: analyzeIntake(state, history.ops, now, { truncated: history.truncated }) };
}
/**
 * 受付の試みの数（送る権利の照合に使う。読んだ後にほかの試みが始まっていたら書けない）。
 * 配備の途中で前の版の Worker が書く行（版なし）も数える。
 */
async function opCount(db: D1Database, storeId: string, service: DeliveryService): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM rt_delivery_dispatches
      WHERE store_id = ? AND target_kind = 'service' AND target_id = ?`)
    .bind(storeId, service).first<{ count: number }>();
  return Number(row?.count ?? 0);
}

/**
 * 送信者が落ちて残った送信中の行を、結果が分からない試みとして閉じる（版つきの行だけ）。
 * 終わりの時刻は送り始めの時刻にする（送り直しの間隔は送り始めから数え、落ちたと分かった時にはもう1分たっている）。
 */
async function closeLostSends(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_dispatches
      SET status = 'failed', reach = 'unknown', error_code = 'delivery_sender_lost',
          completed_at = created_at, completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE store_id = ? AND target_kind = 'service' AND target_id = ? AND target_version IS NOT NULL
      AND status = 'pending' AND created_at <= ?`)
    .bind(now, storeId, service, now - INTAKE_SENDING_SECONDS).run();
}

/**
 * 送り始めの行を、外へ送る前に書き終える。guard を渡すと、読んだ時から状態の版と試みの数が変わっていない時だけ書ける
 * （同じ版への送り直しの権利は1つだけ）。
 */
async function startOp(
  db: D1Database,
  store: IntakeStore,
  service: DeliveryService,
  op: IntakeOp,
  targetVersion: number,
  now: number,
  guard?: { stateVersion: number; opCount: number },
): Promise<string | null> {
  const id = crypto.randomUUID();
  // 送信中の行：版つきは閉じるまで、版なし（前の版の Worker）は送り始めから60秒まで止める。
  const guardSql = guard ? `WHERE COALESCE((SELECT version FROM rt_delivery_service_states WHERE store_id = ? AND service = ?), 0) = ?
      AND (SELECT COUNT(*) FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?) = ?
      AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?
        AND status = 'pending' AND (target_version IS NOT NULL OR created_at > ?))` : '';
  // 操作の名前は決まった2つだけなので、SQL の文の中に書く（台帳の行の種類が文から読める）。
  const action = op.action === 'intake_stop' ? 'intake_stop' : 'intake_resume';
  const result = await db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at,
       target_version, sent_stop_until, started_at_ms)
    SELECT ?, ?, ?, ?, '${action}', 'service', ?, 'pending', 0, ?, ?, ?, ?, ?, ${orderedNowMs('?', '?')} ${guardSql}`)
    .bind(id, store.lineAccountId, store.id, service, service, now, now, now, targetVersion,
      op.action === 'intake_stop' ? op.stopUntil : null, store.id, service,
      ...(guard ? [store.id, service, guard.stateVersion, store.id, service, guard.opCount, store.id, service, now - INTAKE_SENDING_SECONDS] : []))
    .run();
  return Number(result.meta?.changes ?? 0) === 1 ? id : null;
}

function reachOf(result: DeliveryDispatchResult): Reach {
  return result.ok ? 'delivered' : result.reach ?? 'not_sent';
}

/** 返事を受けた後に記録する。書けなかった行は送信中のまま残り、後で結果が分からない試みとして閉じる。 */
async function finishOp(db: D1Database, id: string, result: DeliveryDispatchResult, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_dispatches
      SET status = ?, error_code = ?, attempts = attempts + 1, next_attempt_at = NULL, reach = ?,
          completed_at = ?, completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE id = ? AND status = 'pending'`)
    .bind(result.ok ? 'succeeded' : result.error.retryable ? 'retryable_failed' : 'failed', result.ok ? null : result.error.code, reachOf(result), now, now, id)
    .run();
}

async function send(env: Env['Bindings'], db: D1Database, id: string, service: DeliveryService, op: IntakeOp, now: number): Promise<Reach> {
  let result: DeliveryDispatchResult;
  try {
    result = await dispatchToDeliveryService(
      env,
      { service, action: op.action, externalId: null, body: op.action === 'intake_stop' ? { stop_until: op.stopUntil } : undefined },
      { completedAttempts: 0, now: new Date(now * 1000) },
    );
  } catch {
    return 'unknown';
  }
  try {
    await finishOp(db, id, result, now);
  } catch {
    return 'unknown';
  }
  return reachOf(result);
}

/** 望む状態を書く（版 expectedVersion の時だけ）。op を渡さなければ版だけ進める。 */
async function writeState(
  db: D1Database,
  store: IntakeStore,
  service: DeliveryService,
  expectedVersion: number,
  now: number,
  op: IntakeOp | null,
  requestedBy: string | null,
): Promise<boolean> {
  const stopUntil = op?.action === 'intake_stop' ? op.stopUntil : null;
  if (expectedVersion === 0) {
    // まだ状態の行が無い時に断られた操作は、行を作らない（状態は変えない）。
    if (op === null) return true;
    const inserted = await db.prepare(`INSERT OR IGNORE INTO rt_delivery_service_states
        (account_id, store_id, service, intake_status, stop_until, stop_requested_at, stop_requested_by, resumed_at, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .bind(store.lineAccountId, store.id, service, op?.action === 'intake_stop' ? 'stopped' : 'open', stopUntil,
        op?.action === 'intake_stop' ? now : null, op?.action === 'intake_stop' ? requestedBy : null,
        op?.action === 'intake_resume' ? now : null, now, now)
      .run();
    return Number(inserted.meta?.changes ?? 0) === 1;
  }
  const set = op === null ? ''
    : op.action === 'intake_stop'
      ? `intake_status = 'stopped', stop_until = ?, stop_requested_at = ?, stop_requested_by = ?,`
      : `intake_status = 'open', stop_until = NULL, resumed_at = ?,`;
  const binds = op === null ? [] : op.action === 'intake_stop' ? [op.stopUntil, now, requestedBy] : [now];
  const updated = await db.prepare(`UPDATE rt_delivery_service_states
      SET ${set} version = version + 1, updated_at = ?
    WHERE store_id = ? AND service = ? AND version = ?`)
    .bind(...binds, now, store.id, service, expectedVersion)
    .run();
  return Number(updated.meta?.changes ?? 0) === 1;
}

/** 要確認の印を、計算した結果に合わせる（付けた時刻と版は最初の1回だけ）。版は進めない。 */
async function saveNeedsCheck(db: D1Database, storeId: string, service: DeliveryService, needsCheck: boolean, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_service_states
      SET needs_check_since = CASE WHEN ? THEN COALESCE(needs_check_since, ?) ELSE NULL END,
          needs_check_version = CASE WHEN ? THEN COALESCE(needs_check_version, version) ELSE NULL END
    WHERE store_id = ? AND service = ? AND (needs_check_since IS NULL) = ?`)
    .bind(needsCheck ? 1 : 0, now, needsCheck ? 1 : 0, storeId, service, needsCheck ? 1 : 0)
    .run();
}

/**
 * そろえる処理。送った処理自身が返事の後に呼ぶのが主で、一覧の読み込み・毎分の定期処理は落ちた物を拾う。
 * 1回に送るのは INTAKE_SYNC_ROUNDS 回まで。送っている間に望む状態が別の操作へ変わったら（結果が分からなくても）、
 * 続けて最新の望む状態を送る。attempts は実際に送り始めた数。
 */
export async function syncIntake(env: Env['Bindings'], store: IntakeStore, service: DeliveryService, now: number): Promise<{ view: IntakeView; attempts: number }> {
  const db = dbFor(env, store.id);
  // 送信に時間がかかっても、次の書き込みは今の時刻で（前の時刻のままだと、送信中の行を落ちた送信と取り違える）。
  const clock = () => Math.max(now, Math.floor(Date.now() / 1000));
  let attempts = 0;
  for (let round = 0; round < INTAKE_SYNC_ROUNDS; round += 1) {
    const at = clock();
    await closeLostSends(db, store.id, service, at);
    const [{ state, view }, count] = await Promise.all([readView(db, store.id, service, at), opCount(db, store.id, service)]);
    if (view.settled || view.busy || at < view.nextAttemptAt) break;
    const op = view.desired;
    const id = await startOp(db, store, service, op, view.targetVersion, at, { stateVersion: state.version, opCount: count });
    if (!id) break;
    attempts += 1;
    const reach = await send(env, db, id, service, op, at);
    // 自動の再開（期限の過ぎた停止）が届いた時だけ、状態を受付中にする。結果が分からない時は停止のまま送り直す。
    if (!sameOp(op, literalOp(state)) && reach === 'delivered') {
      await writeState(db, store, service, state.version, clock(), op, null);
    }
    if (reach !== 'delivered' && sameOp(desiredOp(await readState(db, store.id, service), clock()), op)) break;
  }
  const { state, view } = await readView(db, store.id, service, clock());
  if ((state.needs_check_since !== null) !== view.needsCheck) await saveNeedsCheck(db, store.id, service, view.needsCheck, clock());
  return { view, attempts };
}

export type ManualIntakeResult =
  | { kind: 'applied'; reach: 'delivered' | 'unknown' }
  | { kind: 'refused'; code: string; retryable: boolean }
  /** 画面が見ていた版から変わっていた。sent は相手へ送った後だったか（送った後なら、そろえる処理に任せる）。 */
  | { kind: 'conflict'; sent: Reach | null };

/**
 * 手で押した停止・再開。待たせず、その場で1回送る（送る権利の照合はしない）。
 * 届いた・結果が分からない時は望む状態をこの操作にする。断られた・送れなかった時は版だけ進める（自動の間隔の数え直し）。
 * 送っている間にほかの操作が状態を書いていたら、上書きしない（後から書かれた方を望む状態とし、そろえる処理が相手へ送り直す）。
 */
export async function sendManualIntake(
  env: Env['Bindings'],
  store: IntakeStore,
  service: DeliveryService,
  op: IntakeOp,
  now: number,
  options: { expectedVersion?: number; requestedBy: string | null },
): Promise<ManualIntakeResult> {
  const db = dbFor(env, store.id);
  const state = await readState(db, store.id, service);
  if (options.expectedVersion !== undefined && state.version !== options.expectedVersion) return { kind: 'conflict', sent: null };
  const id = await startOp(db, store, service, op, state.version + 1, now);
  if (!id) return { kind: 'refused', code: 'delivery_temporary_failure', retryable: true };
  let result: DeliveryDispatchResult;
  try {
    result = await dispatchToDeliveryService(
      env,
      { service, action: op.action, externalId: null, body: op.action === 'intake_stop' ? { stop_until: op.stopUntil } : undefined },
      { completedAttempts: 0, now: new Date(now * 1000) },
    );
  } catch {
    result = { ok: false, error: { code: 'delivery_temporary_failure', message: '', retryable: true }, nextAttemptAt: null, reach: 'unknown' };
  }
  let reach = reachOf(result);
  try { await finishOp(db, id, result, now); } catch { reach = 'unknown'; }
  const applied = reach === 'delivered' || reach === 'unknown';
  const written = await writeState(db, store, service, state.version, now, applied ? op : null, applied ? options.requestedBy : null);
  if (!applied) return refusal(result);
  return written ? { kind: 'applied', reach: reach as 'delivered' | 'unknown' } : { kind: 'conflict', sent: reach };
}

function refusal(result: DeliveryDispatchResult): ManualIntakeResult {
  return { kind: 'refused', code: result.ok ? 'delivery_temporary_failure' : result.error.code, retryable: result.ok ? true : result.error.retryable };
}

/** 画面へ出すそろい具合。version は状態の版、checkMark は見た時の試みの数（［確かめました］で送り返す）。 */
export type IntakeServiceView = IntakeView & { version: number; checkMark: number };

/** 一覧などで見せる、サービスごとのそろい具合（読むだけ。送らない）。checkMark は［確かめました］で送り返す、見た時の試みの数。 */
export async function intakeViews(env: Env['Bindings'], storeId: string, services: readonly DeliveryService[], now: number): Promise<Map<DeliveryService, IntakeServiceView>> {
  const db = dbFor(env, storeId);
  const views = new Map<DeliveryService, IntakeServiceView>();
  await Promise.all(services.map(async (service) => {
    const [{ state, view }, count] = await Promise.all([readView(db, storeId, service, now), opCount(db, storeId, service)]);
    views.set(service, { ...view, version: state.version, checkMark: count });
  }));
  return views;
}

/** そろえる処理が要るか（読むだけ）。送信中・間隔待ちは要らない側。 */
export function intakeNeedsWork(view: IntakeView, now: number): boolean {
  return !view.settled && !view.busy && now >= view.nextAttemptAt;
}

export type CheckConfirmResult = { kind: 'confirmed'; version: number } | { kind: 'stale' } | { kind: 'sending' } | { kind: 'nothing' };

/**
 * ［確かめました］。画面が見た状態の版と試みの数（checkMark）のまま、送信中の操作が無い時だけ、ここまでの試みを確認済みにする。
 * 画面が見た後に試みが増えていたら（自動の再開の時間切れなど）通さない。状態の版を1つ進め、確認済みの版をその版にする
 * （ここまでの試みは全部その版以下、これから始まる試みはその次の版以上になる）。状態の行がまだ無い店では、受付中の行を作る。
 */
export async function confirmIntakeChecked(
  env: Env['Bindings'],
  store: IntakeStore,
  service: DeliveryService,
  seen: { version: number; checkMark: number },
  now: number,
): Promise<CheckConfirmResult> {
  const db = dbFor(env, store.id);
  await closeLostSends(db, store.id, service, now);
  const [{ state, history, view }, count] = await Promise.all([readView(db, store.id, service, now), opCount(db, store.id, service)]);
  if (view.busy || history.ops.some((op) => op.status === 'pending')) return { kind: 'sending' };
  if (state.version !== seen.version || count !== seen.checkMark) return { kind: 'stale' };
  if (!view.needsCheck) return { kind: 'nothing' };
  const unchanged = `(SELECT COUNT(*) FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?) = ?
      AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?
        AND target_version IS NOT NULL AND status = 'pending')`;
  const guardBinds = [store.id, service, seen.checkMark, store.id, service];
  const result = seen.version === 0
    ? await db.prepare(`INSERT INTO rt_delivery_service_states
          (account_id, store_id, service, intake_status, version, checked_through_version, created_at, updated_at)
        SELECT ?, ?, ?, 'open', 1, 1, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM rt_delivery_service_states WHERE store_id = ? AND service = ?) AND ${unchanged}`)
      .bind(store.lineAccountId, store.id, service, now, now, store.id, service, ...guardBinds).run()
    : await db.prepare(`UPDATE rt_delivery_service_states
          SET version = version + 1, checked_through_version = version + 1, needs_check_since = NULL, needs_check_version = NULL, updated_at = ?
        WHERE store_id = ? AND service = ? AND version = ? AND ${unchanged}`)
      .bind(now, store.id, service, seen.version, ...guardBinds).run();
  return Number(result.meta?.changes ?? 0) === 1 ? { kind: 'confirmed', version: seen.version + 1 } : { kind: 'stale' };
}

/** 受付の行の操作が今の状態と同じか（SQL）。状態の行が無ければ受付中とみなす。 */
function matchesStateSql(row: string): string {
  return `((${row}.action = 'intake_stop' AND COALESCE(s.intake_status, 'open') = 'stopped' AND ${row}.sent_stop_until = s.stop_until)
    OR (${row}.action = 'intake_resume' AND COALESCE(s.intake_status, 'open') = 'open'))`;
}

/**
 * 毎分の定期処理から、そろっていないかもしれないサービスを拾う（新しい cron は足さない）。拾うのは
 * 期限の過ぎた停止・落ちた送信中の行・直近1日に相手で効いたかもしれない操作のうち、今の状態と違う（または結果が分からない）のに、
 * その後に今の状態の操作が届いていない物。最後の1行だけでは見ない。最終の判断（送るか）は syncIntake がする。
 * 対象外の店・送る必要の無かった物は上限に数えない。時刻は店ごとに取り直し、処理全体にも時間の上限を付ける。
 */
export async function sweepIntakeSync(
  env: Env['Bindings'],
  allowed: (accountId: string) => Promise<boolean>,
  options: { limit?: number; budgetMs?: number; clock?: () => number } = {},
): Promise<{ checked: number; attempted: number; failed: number }> {
  const db = dbFor(env);
  const clock = options.clock ?? (() => Math.floor(Date.now() / 1000));
  const limit = options.limit ?? 20;
  // 処理全体の時間は本物の経過時間で測る（Date は試験で止められるので使わない）。
  const startedAt = performance.now();
  const budgetMs = options.budgetMs ?? 25_000;
  const now = clock();
  const lastTry = `(SELECT MAX(d.created_at) FROM rt_delivery_dispatches d WHERE d.store_id = due.store_id
      AND d.target_kind = 'service' AND d.target_id = due.service AND d.target_version IS NOT NULL)`;
  const rows = await db.prepare(`SELECT due.store_id, due.service, due.account_id FROM (
      SELECT store_id, service, account_id FROM rt_delivery_service_states
        WHERE intake_status = 'stopped' AND stop_until <= ?
      UNION
      SELECT store_id, target_id AS service, account_id FROM rt_delivery_dispatches
        WHERE status = 'pending' AND target_kind = 'service' AND target_version IS NOT NULL AND created_at <= ?
      UNION
      SELECT d.store_id, d.target_id AS service, d.account_id FROM rt_delivery_dispatches d
        LEFT JOIN rt_delivery_service_states s ON s.store_id = d.store_id AND s.service = d.target_id
        WHERE d.target_kind = 'service' AND d.target_id IN ('ubereats', 'demaecan', 'rocketnow') AND d.requested_at >= ?
          AND d.target_version IS NOT NULL AND d.reach IN ('delivered', 'unknown')
          AND (d.reach = 'unknown' OR NOT ${matchesStateSql('d')})
          AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches later WHERE later.store_id = d.store_id
            AND later.target_kind = 'service' AND later.target_id = d.target_id AND later.target_version IS NOT NULL
            AND later.reach = 'delivered' AND ${matchesStateSql('later')} AND later.started_at_ms > d.completed_at_ms)
    ) due ORDER BY ${lastTry} ASC LIMIT 500`)
    .bind(now, now - INTAKE_SENDING_SECONDS, now - 24 * 60 * 60)
    .all<{ store_id: string; service: DeliveryService; account_id: string }>();
  const allowedByAccount = new Map<string, boolean>();
  let attempted = 0;
  let failed = 0;
  for (const row of rows.results ?? []) {
    if (attempted >= limit || performance.now() - startedAt >= budgetMs) break;
    try {
      if (!allowedByAccount.has(row.account_id)) allowedByAccount.set(row.account_id, await allowed(row.account_id));
      if (!allowedByAccount.get(row.account_id)) continue;
      const result = await syncIntake(env, { id: row.store_id, lineAccountId: row.account_id }, row.service, clock());
      if (result.attempts > 0) attempted += 1;
    } catch {
      failed += 1;
    }
  }
  return { checked: rows.results?.length ?? 0, attempted, failed };
}
