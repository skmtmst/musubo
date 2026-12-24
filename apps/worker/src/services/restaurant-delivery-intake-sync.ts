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
 *   ただし配備の切り替え中に前の版の Worker が書いた行（その店×サービスで最初の版つきの行の少し前以降）は、競合として読む。
 * - 接続は環境×サービスで1つで、要求に店の識別子が無い。ほかの店も使い得る接続では自動で送らず（停止も再開も）、要確認にする。
 *   手で押した送信は今までどおり送る。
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
  /** 版。版なしの行（前の版の Worker が書いた行）は null のまま（数に直して比べない）。 */
  target_version: number | null;
  sent_stop_until: number | null;
  started_at_ms: number | null;
  completed_at_ms: number | null;
  created_at: number;
  completed_at: number | null;
  /** 版なしの行で、確認の境目（［確かめました］の行）より後に書かれていれば 1。 */
  legacy_unchecked?: number;
  error_code?: string | null;
}
/** 自動の送信が、同じ接続の別の店の手動の操作と重なった印（重なった両方の店の台帳に、同じ batch で残す）。 */
const SHARED_OVERLAP = 'delivery_shared_overlap';
/** 確かめ待ち：自動の送信の行に、権利を取る時に書く。共有の照合と重なりの印の保存が済んだ時だけ外す。 */
const OVERLAP_PENDING = 'delivery_overlap_pending';
/** 確認の境目：［確かめました］が通った時に足す行（届いていない・版は確認済みの版）。版なしの行の確認済みはこれより前かで決める。 */
const CHECK_CONFIRMED = 'delivery_check_confirmed';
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
  /** 要確認の理由（要確認でなければ null）。 */
  checkReason: IntakeCheckReason | null;
  /** 確認していない版なしの行（前の版の Worker が書いた行）が望む状態と違うので、自動では送らない（確かめてから）。 */
  autoHold: boolean;
  /** 自分の店に確かめ待ちの行がある（共有の照合が済んでいない）。 */
  checking: boolean;
  /** 次に送ってよい時刻（秒）。 */
  nextAttemptAt: number;
  /** 自動で送るならこの版の試みとして記録する（今の版の次。状態を書けばこの版になる）。 */
  targetVersion: number;
}

/** 読んだ履歴。truncated は効いたかもしれない行・確認していない行を読み切れなかった（要確認に倒す）。 */
export interface IntakeHistory { ops: OpRow[]; truncated: boolean }
/**
 * 要確認の理由。unconfirmed＝結果が分からない操作が残る、auto_blocked＝この接続では自動で送れない（店を区別できない接続を別の店も使っている）、
 * auto_refused＝自動の送り直しが間隔を使い切っても断られ続けている。shared_overwrite＝自動の送信と同じ接続の別の店の手動の操作が重なり、
 * どちらかの店の受付が上書きされたかもしれない。
 */
export type IntakeCheckReason = 'unconfirmed' | 'shared_overwrite' | 'auto_blocked' | 'auto_refused';
/** 自動の送り直しが、間隔（1→5→15分）を使い切ってなお断られた回数。これに達したら要確認にする（送り直しは15分おきに続ける）。 */
export const INTAKE_REFUSED_CHECK_FAILURES = INTAKE_RETRY_SECONDS.length + 1;

/** 要確認の理由を決める（重なりの印を最優先。両方の店で同じ印から同じ理由になる）。 */
function intakeCheckReason(flags: { overlap: boolean; unconfirmed: boolean; autoBlocked: boolean; refusedOut: boolean }): IntakeCheckReason | null {
  if (flags.overlap) return 'shared_overwrite';
  if (flags.unconfirmed) return 'unconfirmed';
  if (flags.autoBlocked) return 'auto_blocked';
  return flags.refusedOut ? 'auto_refused' : null;
}

export function analyzeIntake(
  state: StateRow,
  allOps: readonly OpRow[],
  now: number,
  options: { truncated?: boolean; sharedConnection?: boolean; connectionChecking?: boolean } = {},
): IntakeView {
  const desired = desiredOp(state, now);
  const checkedThrough = state.checked_through_version;
  // 確認済みか：版つきは確認済みの版より後か、版なしは確認の境目より後に書かれたか（版なしを版0として比べない）。
  const unchecked = (op: OpRow) => op.target_version === null
    ? op.legacy_unchecked === 1
    : checkedThrough === null || op.target_version > checkedThrough;
  // 確認済みの版なしの行は読まない（人が相手の画面で確かめた後の物として扱う）。
  const ops = allOps.filter((op) => op.target_version !== null || unchecked(op));
  const pending = ops.filter((op) => op.status === 'pending');
  const busy = pending.some((op) => op.created_at > now - INTAKE_SENDING_SECONDS);
  const lost = pending.some((op) => op.created_at <= now - INTAKE_SENDING_SECONDS);
  // 確かめ待ちの行（自分の店・同じ接続のほかの店）がある間は、そろったと言わない。
  const ownChecking = ops.filter((op) => op.error_code === OVERLAP_PENDING);
  const checking = ownChecking.length > 0 || options.connectionChecking === true;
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
  const settled = sameOp(desired, literalOp(state)) && !busy && !lost && !truncated && !checking
    && (lastsAfterConflicts || (conflicts.length === 0 && !unsureDesired));
  // 要確認は、保存した状態（押した結果・自動の再開を書いた結果）と比べる。時間がたって期限が過ぎただけでは消えない。
  const unsureResult = (op: OpRow) => op.reach === 'unknown' || (op.status === 'pending' && op.created_at <= now - INTAKE_SENDING_SECONDS);
  const unsureOps = ops.filter((op) => op.target_version !== null && unsureResult(op) && unchecked(op) && !sameOp(rowOp(op), literalOp(state)));
  // 版なしの行は、結果を問わず、望む状態か保存した状態と違えば要確認。望む状態と違えば自動の補正・再開もしない。
  const legacyRows = ops.filter((op) => op.target_version === null);
  const legacyUnsure = legacyRows.some((op) => !sameOp(rowOp(op), desired) || !sameOp(rowOp(op), literalOp(state)));
  const autoHold = legacyRows.some((op) => !sameOp(rowOp(op), desired));
  // 重なりの印は、操作の一致を問わず、確認されるまで要確認。
  const overlap = ops.some((op) => op.error_code === SHARED_OVERLAP && unchecked(op));
  const checkingStale = ownChecking.some((op) => op.created_at <= now - INTAKE_SENDING_SECONDS);
  const unconfirmed = truncated || unsureOps.length > 0 || legacyUnsure || checkingStale;
  // 間隔：今の版の後に始めた（自動の）同じ操作の届かなかった試みの数。手で押すと状態の版が進むので数え直しになる。版なしは数えない。
  const failed = ops.filter((op) => op.status !== 'pending' && op.reach !== 'delivered'
    && op.target_version !== null && op.target_version > state.version && sameOp(rowOp(op), desired));
  const lastFailedAt = failed.reduce((latest, op) => Math.max(latest, op.completed_at ?? op.created_at), 0);
  const nextAttemptAt = failed.length === 0 ? 0 : lastFailedAt + intakeRetrySeconds(failed.length);
  const refusedOut = !settled && failed.length >= INTAKE_REFUSED_CHECK_FAILURES;
  // 店を区別できない接続を別の店も使っている間は、そろっていなくても自動では送らない（別の店の受付まで変えるため）。
  const autoBlocked = options.sharedConnection === true && !settled && !busy;
  const checkReason = intakeCheckReason({ overlap, unconfirmed, autoBlocked, refusedOut });
  const needsCheck = checkReason !== null;
  return {
    desired,
    settled,
    busy,
    needsCheck,
    checkReason,
    autoHold,
    checking: ownChecking.length > 0,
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

/** 読む行の値。版なしの行（配備の切り替え中に前の版の Worker が書いた行）は、記録の列を秒の列から補う。 */
function effective(a: string) {
  return {
    // 版なしの行は届いたかの記録が無く、前の版は時間切れ（HTTP 408）も断られたと同じ符号で残す。成功＝届いた、ほか＝分からない。
    reach: `COALESCE(${a}.reach, CASE WHEN ${a}.target_version IS NOT NULL OR ${a}.status = 'pending' THEN NULL
        WHEN ${a}.status = 'succeeded' THEN 'delivered' ELSE 'unknown' END)`,
    started: `COALESCE(${a}.started_at_ms, ${a}.created_at * 1000)`,
    // 前の版は返事を受けた後も送り始めの秒を完了に書く。返事は作ってから INTAKE_SENDING_SECONDS 後までに届いたとみなす
    // （待つ長さを決めるためだけ。結果の分からない行はこの時刻を過ぎても自動では送らない）。
    completed: `COALESCE(${a}.completed_at_ms, CASE WHEN ${a}.target_version IS NULL AND ${a}.status <> 'pending'
        THEN (${a}.created_at + ${INTAKE_SENDING_SECONDS}) * 1000 END)`,
  };
}
/**
 * 読む受付の行：版つきの行と、切り替え中の版なしの行。切り替え中＝その店×サービスで最初に版つきの行が書かれた時刻の
 * INTAKE_SENDING_SECONDS 前以降に書かれた版なしの行。版つきの行が1つも無い間は版なしの行を読まない（昔の行を一斉に送り直さない）。
 */
function intakeRowsSql(a: string, store: string, service: string): string {
  return `${a}.store_id = ${store} AND ${a}.target_kind = 'service' AND ${a}.target_id = ${service}
      AND ${a}.action IN ('intake_stop', 'intake_resume')
      AND (${a}.target_version IS NOT NULL OR ${a}.created_at >= (SELECT MIN(v.created_at) FROM rt_delivery_dispatches v
        WHERE v.store_id = ${store} AND v.target_kind = 'service' AND v.target_id = ${service} AND v.target_version IS NOT NULL) - ${INTAKE_SENDING_SECONDS})`;
}
/** 版なしの行が、確認の境目（［確かめました］の行）より後に書かれたか（SQL の 1/0。版つきの行は 0）。 */
function legacyUncheckedSql(a: string): string {
  return `(CASE WHEN ${a}.target_version IS NULL THEN NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches m
      WHERE m.store_id = ${a}.store_id AND m.target_kind = 'service' AND m.target_id = ${a}.target_id
        AND m.error_code = '${CHECK_CONFIRMED}' AND m.rowid > ${a}.rowid) ELSE 0 END)`;
}
/** 確認していない行か（SQL）。版つきは確認済みの版より後、版なしは確認の境目より後。 */
function uncheckedSql(a: string, checkedThrough: string): string {
  return `(CASE WHEN ${a}.target_version IS NULL THEN ${legacyUncheckedSql(a)} ELSE ${a}.target_version > ${checkedThrough} END)`;
}
/**
 * 同じ接続（環境×サービスで1つ。要求に店の識別子が無い）を、ほかの店も使い得るか。統括・店の状態を問わず、
 * そのサービスの受付の状態の行か受付の操作の行を持つ店は全部数える（止めている店・つながりが切れた店も、受付を変えたことがある）。
 */
function otherStoreOnConnectionSql(store: string, service: string): string {
  return `(EXISTS (SELECT 1 FROM rt_delivery_service_states o WHERE o.service = ${service} AND o.store_id <> ${store})
      OR EXISTS (SELECT 1 FROM rt_delivery_dispatches o WHERE o.target_kind = 'service' AND o.target_id = ${service}
        AND o.action IN ('intake_stop', 'intake_resume') AND o.store_id <> ${store}))`;
}
/** 行の操作が、今の望む操作（期限の過ぎた停止なら再開）と同じか（SQL。k は店・サービス・今の時刻）。 */
function matchesDesiredSql(a: string): string {
  const stoppedNow = `FROM rt_delivery_service_states s WHERE s.store_id = k.store_id AND s.service = k.service
        AND s.intake_status = 'stopped' AND s.stop_until IS NOT NULL AND s.stop_until > k.now`;
  return `((${a}.action = 'intake_stop' AND ${a}.sent_stop_until = (SELECT s.stop_until ${stoppedNow}))
      OR (${a}.action = 'intake_resume' AND NOT EXISTS (SELECT 1 ${stoppedNow})))`;
}

interface IntakeSnapshot { state: StateRow; history: IntakeHistory; count: number; sharedConnection: boolean; connectionChecking: boolean; view: IntakeView }

/**
 * 状態・履歴・試みの数・接続の共有を、1回の batch（同じ時点）で読む。送る権利と確認の印（checkMark）は、
 * 読んだ履歴と同じ時点の試みの数で照合する（別々に読むと、間に終わった試みを履歴に含まないまま数だけ進む）。
 * 履歴は、新しい方から HISTORY_LIMIT 行に、確認していない「結果が分からない・送信中」の行と、一番新しく届いた望む操作と
 * その後も効いたかもしれない行を足す（断られた行が多くても、そろっていない操作が押し出されないように）。
 */
async function readSnapshot(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<IntakeSnapshot> {
  const k = `WITH k(store_id, service, now) AS (SELECT ?, ?, ?)`;
  const e = effective('a');
  const eb = effective('b');
  const columns = `a.rowid AS seq, a.id, a.target_id, a.action, a.status, ${e.reach} AS reach, a.target_version,
        a.sent_stop_until, ${e.started} AS started_at_ms, ${e.completed} AS completed_at_ms, a.created_at, a.completed_at,
        ${legacyUncheckedSql('a')} AS legacy_unchecked, a.error_code`;
  const rows = `${k} SELECT ${columns} FROM rt_delivery_dispatches a, k WHERE ${intakeRowsSql('a', 'k.store_id', 'k.service')}`;
  const latestDesiredStart = `(SELECT MAX(${eb.started}) FROM rt_delivery_dispatches b
        WHERE ${intakeRowsSql('b', 'k.store_id', 'k.service')} AND ${eb.reach} = 'delivered' AND ${matchesDesiredSql('b')})`;
  const params = [storeId, service, now];
  const [stateResult, countResult, sharedResult, recent, unchecked, open, latest] = await db.batch([
    db.prepare(`SELECT intake_status, stop_until, version, needs_check_since, needs_check_version, checked_through_version
        FROM rt_delivery_service_states WHERE store_id = ? AND service = ?`).bind(storeId, service),
    db.prepare(`SELECT COUNT(*) AS attempts FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?`)
      .bind(storeId, service),
    db.prepare(`${k} SELECT ${otherStoreOnConnectionSql('k.store_id', 'k.service')} AS shared,
        EXISTS (SELECT 1 FROM rt_delivery_dispatches f WHERE f.target_kind = 'service' AND f.target_id = k.service
          AND f.store_id <> k.store_id AND f.error_code = '${OVERLAP_PENDING}') AS checking FROM k`).bind(...params),
    db.prepare(`${rows} ORDER BY a.rowid DESC LIMIT ${HISTORY_LIMIT}`).bind(...params),
    db.prepare(`${rows} AND (${uncheckedSql('a', `COALESCE((SELECT s.checked_through_version FROM rt_delivery_service_states s
        WHERE s.store_id = k.store_id AND s.service = k.service), -1)`)} AND (a.target_version IS NULL OR ${e.reach} = 'unknown' OR a.status = 'pending')
        OR a.error_code = '${OVERLAP_PENDING}') ORDER BY a.rowid DESC LIMIT ${UNCHECKED_LIMIT}`).bind(...params),
    db.prepare(`${rows} AND (${e.reach} IN ('delivered', 'unknown') OR a.status = 'pending')
        AND (${e.completed} IS NULL OR ${e.completed} >= COALESCE(${latestDesiredStart}, -1)) ORDER BY a.rowid DESC LIMIT ${UNCHECKED_LIMIT}`).bind(...params),
    db.prepare(`${rows} AND ${e.reach} = 'delivered' AND ${matchesDesiredSql('a')} ORDER BY ${e.started} DESC LIMIT 1`).bind(...params),
  ]);
  const state = (stateResult?.results?.[0] as StateRow | undefined) ?? NO_STATE;
  const count = Number((countResult?.results?.[0] as { attempts?: number } | undefined)?.attempts ?? 0);
  const sharedRow = sharedResult?.results?.[0] as { shared?: number; checking?: number } | undefined;
  const sharedConnection = Number(sharedRow?.shared ?? 1) !== 0;
  const connectionChecking = Number(sharedRow?.checking ?? 1) !== 0;
  const byId = new Map<string, OpRow>();
  for (const result of [recent, unchecked, open, latest]) {
    for (const row of (result?.results ?? []) as OpRow[]) byId.set(row.id, row);
  }
  const ops = [...byId.values()].sort((left, right) => Number(left.seq) - Number(right.seq));
  const truncated = (unchecked?.results?.length ?? 0) >= UNCHECKED_LIMIT || (open?.results?.length ?? 0) >= UNCHECKED_LIMIT;
  return { state, history: { ops, truncated }, count, sharedConnection, connectionChecking, view: analyzeIntake(state, ops, now, { truncated, sharedConnection, connectionChecking }) };
}

/**
 * 送信者が落ちて残った送信中の行を、結果が分からない試みとして閉じる（版つきの行と、切り替え中の版なしの行）。
 * 終わりの時刻は送り始めの時刻にする（送り直しの間隔は送り始めから数え、落ちたと分かった時にはもう1分たっている）。
 */
async function closeLostSends(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_dispatches
      SET status = 'failed', reach = 'unknown',
          error_code = CASE WHEN error_code = '${OVERLAP_PENDING}' THEN error_code ELSE 'delivery_sender_lost' END,
          completed_at = created_at, completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE ${intakeRowsSql('rt_delivery_dispatches', '?', '?')} AND status = 'pending' AND created_at <= ?`)
    .bind(now, storeId, service, storeId, service, now - INTAKE_SENDING_SECONDS).run();
}

/**
 * 送り始めの行を、外へ送る前に書き終える。guard を渡すと（自動の送信）、読んだ時から状態の版と試みの数が変わっておらず、
 * 同じ接続をほかの店が使っていない時だけ書ける（同じ版への送り直しの権利は1つだけ。途中で2店目がつながっても送らない）。
 * 自動の送信の行は確かめ待ちで書く（共有の照合と重なりの印の保存が済むまで外さない）。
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
        AND status = 'pending' AND (target_version IS NOT NULL OR created_at > ?))
      AND NOT ${otherStoreOnConnectionSql('?', '?')}` : '';
  // 操作の名前は決まった2つだけなので、SQL の文の中に書く（台帳の行の種類が文から読める）。
  const action = op.action === 'intake_stop' ? 'intake_stop' : 'intake_resume';
  const result = await db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at,
       target_version, sent_stop_until, started_at_ms, error_code)
    SELECT ?, ?, ?, ?, '${action}', 'service', ?, 'pending', 0, ?, ?, ?, ?, ?, ${orderedNowMs('?', '?')},
      ${guard ? `'${OVERLAP_PENDING}'` : 'NULL'} ${guardSql}`)
    .bind(id, store.lineAccountId, store.id, service, service, now, now, now, targetVersion,
      op.action === 'intake_stop' ? op.stopUntil : null, store.id, service,
      ...(guard ? [store.id, service, guard.stateVersion, store.id, service, guard.opCount, store.id, service, now - INTAKE_SENDING_SECONDS,
        service, store.id, service, store.id] : []))
    .run();
  return Number(result.meta?.changes ?? 0) === 1 ? id : null;
}

function reachOf(result: DeliveryDispatchResult): Reach {
  return result.ok ? 'delivered' : result.reach ?? 'not_sent';
}

/** 返事を受けた後に記録する。書けなかった行は送信中のまま残り、後で結果が分からない試みとして閉じる。確かめ待ちは外さない。 */
async function finishOp(db: D1Database, id: string, result: DeliveryDispatchResult, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_dispatches
      SET status = ?, error_code = CASE WHEN error_code = '${OVERLAP_PENDING}' THEN error_code ELSE ? END, attempts = attempts + 1, next_attempt_at = NULL, reach = ?,
          completed_at = ?, completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE id = ? AND status = 'pending'`)
    .bind(result.ok ? 'succeeded' : result.error.retryable ? 'retryable_failed' : 'failed', result.ok ? null : result.error.code, reachOf(result), now, now, id)
    .run();
}

async function send(env: Env['Bindings'], db: D1Database, id: string, service: DeliveryService, op: IntakeOp, now: number): Promise<{ reach: Reach; code: string | null }> {
  let result: DeliveryDispatchResult;
  try {
    result = await dispatchToDeliveryService(
      env,
      { service, action: op.action, externalId: null, body: op.action === 'intake_stop' ? { stop_until: op.stopUntil } : undefined },
      { completedAttempts: 0, now: new Date(now * 1000) },
    );
  } catch {
    return { reach: 'unknown', code: 'delivery_sender_lost' };
  }
  try {
    await finishOp(db, id, result, now);
  } catch {
    return { reach: 'unknown', code: 'delivery_sender_lost' };
  }
  return { reach: reachOf(result), code: result.ok ? null : result.error.code };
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

/** 同じ接続をほかの店が使っているか（自動の送信の直前に確かめる）。 */
async function otherStoreAppeared(db: D1Database, storeId: string, service: DeliveryService): Promise<boolean> {
  const row = await db.prepare(`SELECT ${otherStoreOnConnectionSql('?', '?')} AS other_store`)
    .bind(service, storeId, service, storeId).first<{ other_store: number }>();
  // 確かめられなければ、使っているとみなす（送らない）。
  return row === null || Number(row.other_store) !== 0;
}

/** 送らなかった自動の試みを閉じる（送っていないので届いていない）。 */
async function abandonOp(db: D1Database, id: string, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_dispatches
      SET status = 'failed', reach = 'not_sent', error_code = 'delivery_shared_connection', completed_at = ?,
          completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE id = ? AND status = 'pending'`)
    .bind(now, now, id).run();
}

/**
 * 確かめ待ちの自動の送信を、共有の照合で閉じる（送り直しはしない）。返事の記録が済んだ行（送信中でない行）だけを扱う。
 * 権利を取った後に同じ接続のほかの店が操作を始めていたら（手動の操作）、どちらの店の受付も上書きされたかもしれない。
 * 1つの batch で、相手の店の台帳に「この操作が届いたかもしれない」重なりの印を足し、自分の行も重なりの印にし、
 * 重ならなければ確かめ待ちを結果の符号に戻す（途中で落ちれば何も書かれず、確かめ待ちのまま残って次の見回りがやり直す）。
 * 重なっていれば true。
 */
async function resolveOverlapCheck(db: D1Database, id: string, resultCode: string | null, now: number): Promise<boolean> {
  const mine = `(SELECT m.rowid FROM rt_delivery_dispatches m WHERE m.id = ? AND m.error_code = '${OVERLAP_PENDING}' AND m.status <> 'pending')`;
  // 重なりの印の行（どこかの自動の送信が足した行）は相手の操作として数えない。
  const laterOther = `FROM rt_delivery_dispatches o, rt_delivery_dispatches me WHERE me.id = ? AND o.target_kind = 'service' AND o.target_id = me.target_id
      AND o.action IN ('intake_stop', 'intake_resume') AND o.store_id <> me.store_id AND o.rowid > ${mine}
      AND IFNULL(o.error_code, '') <> '${SHARED_OVERLAP}'`;
  const [, overlapped] = await db.batch([
    db.prepare(`INSERT INTO rt_delivery_dispatches
        (id, account_id, store_id, service, action, target_kind, target_id, status, reach, error_code, attempts, requested_at, created_at, updated_at,
         completed_at, target_version, sent_stop_until, started_at_ms, completed_at_ms)
      SELECT lower(hex(randomblob(16))), x.account_id, x.store_id, me.service, me.action, 'service', me.target_id, 'failed', 'unknown',
        '${SHARED_OVERLAP}', 0, ?, ?, ?, ?,
        COALESCE((SELECT st.version FROM rt_delivery_service_states st WHERE st.store_id = x.store_id AND st.service = me.target_id), 0) + 1,
        me.sent_stop_until, me.started_at_ms, me.completed_at_ms
      FROM (SELECT DISTINCT o.store_id, o.account_id ${laterOther}) x, rt_delivery_dispatches me
      WHERE me.id = ? AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches dup WHERE dup.store_id = x.store_id
        AND dup.target_kind = 'service' AND dup.target_id = me.target_id AND dup.error_code = '${SHARED_OVERLAP}'
        AND dup.action = me.action AND dup.started_at_ms = me.started_at_ms)`)
      .bind(now, now, now, now, id, id, id),
    db.prepare(`UPDATE rt_delivery_dispatches SET status = 'failed', reach = 'unknown', error_code = '${SHARED_OVERLAP}',
        version = version + 1, updated_at = ?
      WHERE id = ? AND EXISTS (SELECT 1 ${laterOther})`).bind(now, id, id, id),
    db.prepare(`UPDATE rt_delivery_dispatches SET error_code = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND error_code = '${OVERLAP_PENDING}' AND status <> 'pending'`).bind(resultCode, now, id),
  ]);
  return Number(overlapped?.meta?.changes ?? 0) > 0;
}

/**
 * 返事の記録が済んだのに確かめ待ちが残った自分の行（照合の途中で落ちた）を、照合だけやり直して閉じる（送り直さない）。
 * 届いていて重ならなかった自動の再開は、送った処理が書けなかった状態（受付中）を、権利を取った時の版のままなら書く。
 */
async function recoverOverlapChecks(db: D1Database, store: IntakeStore, service: DeliveryService, now: number): Promise<void> {
  const rows = await db.prepare(`SELECT id, status, action, target_version FROM rt_delivery_dispatches
      WHERE store_id = ? AND target_kind = 'service' AND target_id = ? AND error_code = '${OVERLAP_PENDING}' AND status <> 'pending'
      ORDER BY rowid`).bind(store.id, service).all<{ id: string; status: string; action: string; target_version: number | null }>();
  for (const row of rows.results ?? []) {
    // 結果の符号は残っていないので、届いた行は無し、ほかは結果の分からない符号にする。
    const overlapped = await resolveOverlapCheck(db, row.id, row.status === 'succeeded' ? null : 'delivery_sender_lost', now);
    if (!overlapped && row.status === 'succeeded' && row.action === 'intake_resume' && row.target_version !== null) {
      const state = await readState(db, store.id, service);
      if (state.version === row.target_version - 1 && state.intake_status === 'stopped' && sameOp(desiredOp(state, now), { action: 'intake_resume' })) {
        await writeState(db, store, service, state.version, now, { action: 'intake_resume' }, null);
      }
    }
  }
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
    // 照合の途中で落ちた自分の送信は、照合だけやり直す（送り直さない）。失敗したら投げ、確かめ待ちのまま残る。
    await recoverOverlapChecks(db, store, service, at);
    const { state, view, count } = await readSnapshot(db, store.id, service, at);
    // 別の店も使う接続かは、送り始めの行を書く時に同じ条件で確かめる（startOp の guard）。
    if (view.settled || view.busy || view.checking || view.autoHold || at < view.nextAttemptAt) break;
    const op = view.desired;
    const id = await startOp(db, store, service, op, view.targetVersion, at, { stateVersion: state.version, opCount: count });
    if (!id) break;
    attempts += 1;
    // 権利を取った後にほかの店が同じ接続を使い始めていたら、送らない（要確認は共有の接続として出る）。
    // この確かめから HTTP までの間（1秒未満）に始まった手動の操作は防げないので、送った後にもう一度確かめる。
    if (await otherStoreAppeared(db, store.id, service)) {
      await abandonOp(db, id, clock());
      break;
    }
    const sent = await send(env, db, id, service, op, at);
    let reach = sent.reach;
    // 照合と印の保存は1つの batch。失敗したら投げる（確かめ待ちが残り、表示は送信中・60秒後に要確認、毎分の見回りがやり直す）。
    if (await resolveOverlapCheck(db, id, sent.code, clock())) reach = 'unknown';
    // 自動の再開（期限の過ぎた停止）が届いた時だけ、状態を受付中にする。結果が分からない時は停止のまま送り直す。
    if (!sameOp(op, literalOp(state)) && reach === 'delivered') {
      await writeState(db, store, service, state.version, clock(), op, null);
    }
    if (reach !== 'delivered' && sameOp(desiredOp(await readState(db, store.id, service), clock()), op)) break;
  }
  const { state, view } = await readSnapshot(db, store.id, service, clock());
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
    const { state, view, count } = await readSnapshot(db, storeId, service, now);
    views.set(service, { ...view, version: state.version, checkMark: count });
  }));
  return views;
}

/** そろえる処理が要るか（読むだけ）。送信中・間隔待ちは要らない側。確かめ待ちの照合のやり直しは要る側。 */
export function intakeNeedsWork(view: IntakeView, now: number): boolean {
  // 確かめ待ちが残っていれば、照合のやり直しが要る（送り直しはしない）。
  if (view.checking && !view.busy) return true;
  return !view.settled && !view.busy && !view.autoHold && now >= view.nextAttemptAt;
}

export type CheckConfirmResult = { kind: 'confirmed'; version: number } | { kind: 'stale' } | { kind: 'sending' } | { kind: 'nothing' } | { kind: 'blocked' };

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
  const { state, history, view, count, connectionChecking } = await readSnapshot(db, store.id, service, now);
  // 送信中・確かめ待ち（この接続のどの店でも）の間は、確認済みにしない。
  if (view.busy || view.checking || connectionChecking || history.ops.some((op) => op.status === 'pending')) return { kind: 'sending' };
  if (state.version !== seen.version || count !== seen.checkMark) return { kind: 'stale' };
  if (!view.needsCheck) return { kind: 'nothing' };
  // 自動で送れない接続だけが理由なら、確かめても変わらない（停止・再開のボタンで送る）。
  if (view.checkReason === 'auto_blocked') return { kind: 'blocked' };
  const unchanged = `(SELECT COUNT(*) FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?) = ?
      AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches WHERE store_id = ? AND target_kind = 'service' AND target_id = ?
        AND status = 'pending' AND (target_version IS NOT NULL OR created_at > ?))
      AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches WHERE target_kind = 'service' AND target_id = ? AND error_code = '${OVERLAP_PENDING}')`;
  const guardBinds = [store.id, service, seen.checkMark, store.id, service, now - INTAKE_SENDING_SECONDS, service];
  const checked = seen.version + 1;
  // 確認の境目：状態を書けた時だけ（同じ batch・状態が確認済みの版になっている時だけ）、届いていない行を1つ足す。
  // 版なしの行は、この行より前に書かれた物だけを確認済みとみなす（版を数に直して比べない）。
  const boundary = db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, reach, error_code, attempts, requested_at, created_at, updated_at,
       completed_at, target_version, sent_stop_until, started_at_ms, completed_at_ms)
    SELECT lower(hex(randomblob(16))), ?, s.store_id, s.service,
      CASE WHEN s.intake_status = 'stopped' THEN 'intake_stop' ELSE 'intake_resume' END, 'service', s.service, 'failed', 'not_sent',
      '${CHECK_CONFIRMED}', 0, ?, ?, ?, ?, s.version, CASE WHEN s.intake_status = 'stopped' THEN s.stop_until END,
      ${orderedNowMs('?', '?')}, ${orderedNowMs('?', '?')}
    FROM rt_delivery_service_states s WHERE s.store_id = ? AND s.service = ? AND s.version = ? AND s.checked_through_version = ? AND s.updated_at = ?`)
    .bind(store.lineAccountId, now, now, now, now, store.id, service, store.id, service, store.id, service, checked, checked, now);
  const [stateWrite] = await db.batch([seen.version === 0
    ? db.prepare(`INSERT INTO rt_delivery_service_states
          (account_id, store_id, service, intake_status, version, checked_through_version, created_at, updated_at)
        SELECT ?, ?, ?, 'open', 1, 1, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM rt_delivery_service_states WHERE store_id = ? AND service = ?) AND ${unchanged}`)
      .bind(store.lineAccountId, store.id, service, now, now, store.id, service, ...guardBinds)
    : db.prepare(`UPDATE rt_delivery_service_states
          SET version = version + 1, checked_through_version = version + 1, needs_check_since = NULL, needs_check_version = NULL, updated_at = ?
        WHERE store_id = ? AND service = ? AND version = ? AND ${unchanged}`)
      .bind(now, store.id, service, seen.version, ...guardBinds), boundary]);
  return Number(stateWrite?.meta?.changes ?? 0) === 1 ? { kind: 'confirmed', version: checked } : { kind: 'stale' };
}

/** 受付の行の操作が今の状態と同じか（SQL）。状態の行が無ければ受付中とみなす。 */
function matchesStateSql(row: string): string {
  // 期限の記録が無い停止（前の版の行）は、保存した停止と一致しない（NULL のまま否定で漏れないよう 0 にする）。
  return `((${row}.action = 'intake_stop' AND COALESCE(s.intake_status, 'open') = 'stopped' AND IFNULL(${row}.sent_stop_until = s.stop_until, 0))
    OR (${row}.action = 'intake_resume' AND COALESCE(s.intake_status, 'open') = 'open'))`;
}

/**
 * 毎分の定期処理から、そろっていないかもしれないサービスを拾う（新しい cron は足さない）。拾うのは
 * 期限の過ぎた停止・落ちた送信中の行・直近1日に相手で効いたかもしれない操作のうち、今の状態と違う（または結果が分からない）のに、
 * その後に今の状態の操作が届いていない物。最後の1行だけでは見ない。最終の判断（送るか）は syncIntake がする。
 * 送る必要は無くても、要確認の印をまだ付けていない（確認していない結果の分からない操作がある）物も拾い、印を付ける。
 * 候補は待ちの長い順に CANDIDATE_PAGE 件ずつ、続きから読み進める（先頭に対象外の店が並んでも、後ろの店まで届く）。
 * 対象外の店・送る必要の無かった物は上限に数えない。時刻は店ごとに取り直し、新しい店を始める前に処理全体の時間の上限を見る。
 */
const CANDIDATE_PAGE = 500;
export async function sweepIntakeSync(
  env: Env['Bindings'],
  allowed: (accountId: string) => Promise<boolean>,
  options: { limit?: number; budgetMs?: number; clock?: () => number; pageSize?: number } = {},
): Promise<{ checked: number; attempted: number; failed: number }> {
  const db = dbFor(env);
  const clock = options.clock ?? (() => Math.floor(Date.now() / 1000));
  const limit = options.limit ?? 20;
  const pageSize = options.pageSize ?? CANDIDATE_PAGE;
  // 処理全体の時間は本物の経過時間で測る（Date は試験で止められるので使わない）。
  const startedAt = performance.now();
  const budgetMs = options.budgetMs ?? 25_000;
  const now = clock();
  const ed = effective('d');
  const el = effective('later');
  const lastTry = `(SELECT MAX(d.created_at) FROM rt_delivery_dispatches d WHERE d.store_id = due.store_id
      AND d.target_kind = 'service' AND d.target_id = due.service AND d.target_version IS NOT NULL)`;
  const candidates = `SELECT store_id, service, account_id, last_try FROM (
      SELECT due.store_id, due.service, due.account_id, COALESCE(${lastTry}, -1) AS last_try FROM (
        SELECT store_id, service, account_id FROM rt_delivery_service_states
          WHERE intake_status = 'stopped' AND stop_until <= ?
        UNION
        SELECT p.store_id, p.target_id AS service, p.account_id FROM rt_delivery_dispatches p
          WHERE p.status = 'pending' AND ${intakeRowsSql('p', 'p.store_id', 'p.target_id')} AND p.created_at <= ?
        UNION
        SELECT d.store_id, d.target_id AS service, d.account_id FROM rt_delivery_dispatches d
          LEFT JOIN rt_delivery_service_states s ON s.store_id = d.store_id AND s.service = d.target_id
          WHERE d.target_kind = 'service' AND d.target_id IN ('ubereats', 'demaecan', 'rocketnow') AND d.requested_at >= ?
            AND ${intakeRowsSql('d', 'd.store_id', 'd.target_id')} AND ${ed.reach} IN ('delivered', 'unknown')
            AND (${ed.reach} = 'unknown' OR NOT ${matchesStateSql('d')})
            AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches later WHERE ${intakeRowsSql('later', 'd.store_id', 'd.target_id')}
              AND ${el.reach} = 'delivered' AND ${matchesStateSql('later')} AND ${el.started} > ${ed.completed})
        UNION
        SELECT d.store_id, d.target_id AS service, d.account_id FROM rt_delivery_dispatches d
          JOIN rt_delivery_service_states s ON s.store_id = d.store_id AND s.service = d.target_id
          WHERE d.target_kind = 'service' AND d.target_id IN ('ubereats', 'demaecan', 'rocketnow') AND d.requested_at >= ?
            AND s.needs_check_since IS NULL AND ${intakeRowsSql('d', 'd.store_id', 'd.target_id')}
            AND (d.target_version IS NULL OR ${ed.reach} = 'unknown')
            AND ${uncheckedSql('d', 'COALESCE(s.checked_through_version, -1)')} AND NOT ${matchesStateSql('d')}
        UNION
        SELECT c.store_id, c.target_id AS service, c.account_id FROM rt_delivery_dispatches c
          WHERE c.target_kind = 'service' AND c.error_code = '${OVERLAP_PENDING}' AND c.status <> 'pending'
      ) due
    ) WHERE (last_try, store_id, service) > (?, ?, ?) ORDER BY last_try, store_id, service LIMIT ${pageSize}`;
  const allowedByAccount = new Map<string, boolean>();
  const visited = new Set<string>();
  let checked = 0;
  let attempted = 0;
  let failed = 0;
  let cursor: [number, string, string] = [-2, '', ''];
  for (;;) {
    const page = await db.prepare(candidates)
      .bind(now, now - INTAKE_SENDING_SECONDS, now - 24 * 60 * 60, now - 24 * 60 * 60, ...cursor)
      .all<{ store_id: string; service: DeliveryService; account_id: string; last_try: number }>();
    const rows = page.results ?? [];
    for (const row of rows) {
      if (attempted >= limit || performance.now() - startedAt >= budgetMs) return { checked, attempted, failed };
      // 送った店は待ちの時刻が進んで後ろのページにまた出るので、1回の処理で同じ店×サービスは1度だけ見る。
      const key = `${row.store_id}\u0000${row.service}`;
      if (visited.has(key)) continue;
      visited.add(key);
      checked += 1;
      try {
        if (!allowedByAccount.has(row.account_id)) allowedByAccount.set(row.account_id, await allowed(row.account_id));
        if (!allowedByAccount.get(row.account_id)) continue;
        const result = await syncIntake(env, { id: row.store_id, lineAccountId: row.account_id }, row.service, clock());
        if (result.attempts > 0) attempted += 1;
      } catch {
        failed += 1;
      }
    }
    if (rows.length < pageSize) break;
    const last = rows[rows.length - 1]!;
    cursor = [Number(last.last_try), last.store_id, last.service];
  }
  return { checked, attempted, failed };
}
