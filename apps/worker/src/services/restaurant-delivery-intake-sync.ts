import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';
import { dispatchToDeliveryService, type DeliveryDispatchResult } from './restaurant-delivery.js';
import { DELIVERY_SERVICES, type DeliveryService } from './delivery-service-types.js';

/**
 * 受付の停止・再開を、受付の状態の行（版つき）と送信の台帳でそろえる。
 *
 * - 手動の停止・再開はその場で1回送る。届いた・結果が分からない時は状態をその操作にし、版を1つ進める。
 *   はっきり断られた・送れなかった時は状態を変えない。結果が分からない手動の操作は送り直さず「確かめて」にする。
 * - 同じ店×サービスへは自動と手動を一度に1つだけ送る。自動の再開が送信中（返事を受けて受付中を書き終えるまで）の間は、
 *   同じ接続の別店を含め、手動の操作を相手へ送る前に断る。手動が送信中の間は、自動は送る権利を取らない。どちらも権利を取る文の条件で決める。
 * - 自動で送るのは、期限の過ぎた停止の再開だけ。送る権利は「状態の版と台帳の行の数が読んだ時のまま」の時だけ
 *   台帳に送信中の行を書けた1人が持つ。受付中への切り替えは「状態の版が権利を取った時のまま」の時だけ書く
 *   （誰が書いても同じ条件・同じ値なので、2回書いても1回しか効かない）。
 * - 自動の再開は、はっきり断られた（429）時は 1分→5分→15分（以後15分）、外へ出す前に止めた時（送信を止める設定・接続先が未設定など。
 *   相手へ届いていないので二重にならない）は15分あけて送り直し、停止の期限から2時間でやめる。外へ出す前に止めた回数は断られた回数に数えない。
 *   一度でも結果が分からなければ（時間切れ・通信失敗・5xx・429 以外の 4xx・3xx・送信者が落ちた）、その停止にはもう送らず「確かめて」。
 *   つながりの鍵が無効（401・403）の時は、送り直さず「つながりと送信の設定を確かめて」。
 * - 再開をこの仕組みから送れないサービス（Uber Eats）は、期限が過ぎても自動で送らず、そのサービスの画面で受付を開けてもらう。
 *   開けた後の［確かめました］で受付中と記録する。
 * - 手動の操作が相手に届いた後に状態の行を書けなかった時は、古い状態のまま自動で再開せず「確かめて」（少しの間は送信中）。
 * - 送信中か・送信者が落ちたかは、行を書いた時の Worker の時刻（秒）で数える。手動で複数のサービスを順に送る時も、
 *   行を書く・記録する直前に時刻を取り直す（押した時刻のままだと、送っている途中の行を落ちた送信と取り違える）。
 * - 別の操作と時間が重なった（どちらが後に相手へ届いたか分からない）時は、書き込まずに、読む時に両方の店で「確かめて」を出す。
 * - 版の無い行（この仕組みより前・入れ替えの途中に前の版の Worker が書いた行）は読まない。
 *   前の版が書いた停止（台帳に版つきの停止の行が無い停止）は、期限が過ぎたら自動で再開せず「確かめて」。
 * - 接続は環境×サービスで1つで、要求に店の識別子が無い。ほかの店も使い得る接続では自動で再開しない。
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
/**
 * 送っている途中とみなす長さ（送る権利の期限）。送信の時間切れ（10秒）に記録の書き込みの分を少し足した長さ。
 * これを過ぎた送信中の行は送信者が落ちたとみなし、結果が分からない試みとして閉じる。
 */
export const INTAKE_SENDING_SECONDS = 20;
/** 外へ出す前に止めた自動の再開を送り直すまでの長さ。 */
export const INTAKE_NOT_SENT_RETRY_SECONDS = 15 * 60;
/** 停止の期限からこの長さを過ぎたら、自動の再開はもう送らず「確かめて」にする。 */
export const INTAKE_AUTO_GIVE_UP_SECONDS = 2 * 60 * 60;
/** 自動の再開が断られ続けていると知らせる回数（1回目と、1・5・15分あけた3回）。以後も15分おきに送る。 */
export const INTAKE_REFUSED_CHECK_FAILURES = INTAKE_RETRY_SECONDS.length + 1;
/**
 * はっきり断られたと言える返事（許可の一覧）。配達サービスごとの返事の仕様が文書で確かめられないので、
 * HTTP の決まりで処理していないと言える 429（混み合い）と、つながりの鍵の 401・403 だけにする。
 * そのほかの 4xx（408・409・425 を含む）・3xx・1xx・一覧に無い番号は、相手が処理したか分からない扱いにする。
 */
const REFUSED_CODES: ReadonlySet<string> = new Set(['delivery_rate_limited', 'delivery_authentication_failed']);
/** 送り直しても通らない断られ方（つながりの鍵が無効）。 */
const CONNECTION_ERRORS = `('delivery_authentication_failed')`;
/** 受付の再開をこの仕組みから送れないサービス。期限が過ぎたら、そのサービスの画面で開けてもらう。 */
const RESUME_UNSUPPORTED: ReadonlySet<DeliveryService> = new Set<DeliveryService>(['ubereats']);
/** 返事の記録が無い送信中の行の終わりの時刻の代わり（どの送り始めより後）。 */
const OPEN_END = '9000000000000000';

export type IntakeOp = { action: 'intake_stop'; stopUntil: number } | { action: 'intake_resume' };
export type IntakeSync = 'confirmed' | 'sending' | 'needs_check';
type Reach = 'not_sent' | 'rejected' | 'unknown' | 'delivered';
export interface IntakeStore { id: string; lineAccountId: string }

interface StateRow {
  intake_status: 'open' | 'stopped';
  stop_until: number | null;
  version: number;
  needs_check_since: number | null;
  checked_through_version: number | null;
}
const NO_STATE: StateRow = { intake_status: 'open', stop_until: null, version: 0, needs_check_since: null, checked_through_version: null };

export function intakeRetrySeconds(failures: number): number {
  if (failures <= 0) return 0;
  return INTAKE_RETRY_SECONDS[Math.min(failures, INTAKE_RETRY_SECONDS.length) - 1]!;
}
function expiredStop(state: StateRow, now: number): boolean {
  return state.intake_status === 'stopped' && state.stop_until !== null && state.stop_until <= now;
}

/**
 * 「確かめて」の理由。強い順に並べ、いちばん強い1つを出す。
 * unrecorded＝手動の操作が届いたのに記録できず、画面の状態が古い（もう一度押して記録し直すまで自動で送らない）、
 * stop_unconfirmed・resume_unconfirmed＝その操作が届いたか分からない（停止は注文が入り続け得るので先に出す）、overlap＝別の操作と重なりどちらが後に届いたか分からない、
 * connection＝つながりの鍵が無効か、外へ出す前に止めた（送信を止める設定など）ので自動の再開を送れない（外へ出す前に止めた時は期限から2時間まで15分おきに送り直す）、
 * auto_refused＝自動の再開が断られ続けている（期限から2時間までは15分おきに送る）、open_on_service＝再開をこの仕組みから送れないサービスなので、そのサービスの画面で開けてもらう、
 * auto_stopped＝停止の期限から2時間たっても再開が通らず、自動の再開をやめた、
 * auto_blocked＝同じ接続をほかの店も使うので自動で再開しない、legacy_stop＝入れ替えの途中に受けた停止なので自動で再開しない。
 */
export type IntakeCheckReason = 'unrecorded' | 'stop_unconfirmed' | 'overlap' | 'resume_unconfirmed' | 'connection' | 'auto_refused' | 'auto_stopped' | 'auto_blocked' | 'legacy_stop' | 'open_on_service';
const REASON_ORDER: readonly IntakeCheckReason[] = ['unrecorded', 'stop_unconfirmed', 'overlap', 'resume_unconfirmed', 'connection', 'auto_refused', 'auto_stopped', 'auto_blocked', 'legacy_stop', 'open_on_service'];
/**
 * 文は「何が起きたか」と「何を確かめるか」まで。押すボタンは画面が権限を見て足す（押せない人に押す案内を出さないため）。
 */
export const INTAKE_CHECK_MESSAGES: Record<IntakeCheckReason, string> = {
  stop_unconfirmed: '受付の停止が配達サービスに届いたか分かりません。注文が入り続けているかもしれません。配達サービスの画面で受付が止まっているか確かめてください',
  overlap: '受付の停止と再開が同時に送られ、どちらが後に届いたか分かりません。配達サービスの画面で受付の状態を確かめてください',
  resume_unconfirmed: '受付の再開が配達サービスに届いたか分かりません。配達サービスの画面で受付が開いているか確かめてください',
  unrecorded: '受付の停止・再開は配達サービスへ送りましたが、この画面への記録に失敗しました。配達サービスの画面で受付の状態を確かめてください',
  connection: '停止の期限が過ぎた後の受付の再開を、配達サービスへ送れませんでした。つながりと送信の設定を確かめ、配達サービスの画面で受付の状態を確かめてください',
  auto_refused: '停止の期限が過ぎた後の受付の再開が、配達サービスに何度も断られています（期限から2時間までは自動で送り直します）。配達サービスの画面で受付の状態を確かめてください',
  auto_stopped: '停止の期限から2時間たっても受付の再開が通らなかったため、自動の再開をやめました。配達サービスの画面で受付の状態を確かめてください',
  auto_blocked: 'この配達サービスはほかの店と同じつながりを使うため、期限が過ぎても自動では再開しません。配達サービスの画面で受付の状態を確かめてください',
  legacy_stop: 'この停止は仕組みの入れ替えの途中に受けたため、期限が過ぎても自動では再開しません。配達サービスの画面で受付の状態を確かめてください',
  open_on_service: '停止の期限が過ぎました。このサービスの受付の再開はこの画面からは送れないため、Uber Eatsの画面で受付を開けてください',
};
/** 外へ出す前に止めた自動の再開を、まだ送り直している間の文。 */
const CONNECTION_RETRYING_MESSAGE = '停止の期限が過ぎた後の受付の再開を、配達サービスへ送れませんでした。つながりと送信の設定を確かめてください（期限から2時間までは15分おきに自動で送り直します）';
/** 期限の違う停止どうしが重なった時の文（再開は送っていない）。 */
const OVERLAP_STOPS_MESSAGE = '受付の停止が続けて送られ、どちらの期限が配達サービスに残ったか分かりません。配達サービスの画面で受付の状態と期限を確かめてください';

/** 1回の読み取り（同じ時点）で数えた事実。 */
interface IntakeFacts {
  state: StateRow;
  /** 店×サービスの台帳の行の数（［確かめました］で送り返す印 checkMark と、送る権利の照合に使う）。 */
  attempts: number;
  shared: boolean;
  busy: boolean;
  unknownStop: boolean;
  unknownResume: boolean;
  overlap: boolean;
  /** 重なった2行に停止と再開の両方がある（無ければ期限の違う停止どうし）。 */
  overlapMixed: boolean;
  /** 今の停止が、版つきの停止の行で送られた物か（前の版の Worker が書いた停止でないか）。 */
  versionedStop: boolean;
  /** 再開をこの仕組みから送れないサービス。 */
  resumeUnsupported: boolean;
  /** 手動の操作が届いたのに状態の行を書けていない。fresh は書いている途中かもしれない（送信中とみなす長さの内）。unknown は結果が分からない手動の操作が未記録。 */
  unsaved: { any: boolean; fresh: boolean; unknown: boolean };
  /** 送信中または記録途中の操作の向き。画面の「確認中です」が逆向きにならないようサーバーから渡す。 */
  sendingAction: 'stop' | 'resume' | null;
  /** 今の停止への自動の再開の試み。lastNotSent は最後の試みが外へ出す前に止めた物だったか。 */
  auto: { refused: number; lastNotSent: boolean; deliveredVersion: number | null; unsure: boolean; connectionFailed: boolean; lastAt: number | null };
}

export interface IntakeView {
  sync: IntakeSync;
  busy: boolean;
  needsCheck: boolean;
  /** 「確かめて」の理由（要確認でなければ null）と、お店の人へ出す文。 */
  checkReason: IntakeCheckReason | null;
  checkMessage: string | null;
  /** 停止の期限が過ぎている（直すのは［再開］。［確かめました］では変わらない）。 */
  expired: boolean;
  /** 自動の再開を今送ってよい。 */
  autoDue: boolean;
  /** 届いた自動の再開の受付中がまだ書けていない（同じ条件で書き直す）。 */
  saveDue: boolean;
  /** 次に自動の再開を送ってよい時刻（秒）。 */
  nextAttemptAt: number;
  /** 断られた（外へ出す前に止めた）ので、この時刻（秒）まで自動の再開を送らずに待っている。送っている途中・待っていない時・次が2時間の上限を過ぎる時は null。 */
  autoRetryAt: number | null;
  /** 次の送り直しが2時間の上限を過ぎるので、この時刻（秒）で自動の再開をやめる。そうでない時は null。 */
  autoGiveUpAt: number | null;
  /** 確認中（sync = 'sending'）の操作の向き。確認中でない時は null。 */
  syncDirection: 'stop' | 'resume' | null;
}

export function analyzeIntake(facts: IntakeFacts, now: number): IntakeView {
  const { state, auto } = facts;
  const expired = expiredStop(state, now);
  const reasons = new Set<IntakeCheckReason>();
  const busy = facts.busy || facts.unsaved.fresh;
  if (facts.unsaved.any && !facts.unsaved.fresh) reasons.add('unrecorded');
  if (facts.unknownStop) reasons.add('stop_unconfirmed');
  if (facts.overlap) reasons.add('overlap');
  if (facts.unknownResume) reasons.add('resume_unconfirmed');
  let waiting = false;
  let nextAttemptAt = 0;
  const giveUpAt = state.stop_until === null ? Number.POSITIVE_INFINITY : state.stop_until + INTAKE_AUTO_GIVE_UP_SECONDS;
  const saveDue = expired && auto.deliveredVersion !== null && auto.deliveredVersion - 1 === state.version;
  // 届いた・結果が分からない手動の操作を記録できていない間は、古い停止の期限で自動の再開を送らない。
  if (expired && auto.deliveredVersion === null && !facts.unsaved.any && !facts.unsaved.unknown) {
    if (facts.resumeUnsupported) reasons.add('open_on_service');
    else if (!facts.versionedStop) reasons.add('legacy_stop');
    else if (facts.shared) reasons.add('auto_blocked');
    else if (auto.connectionFailed) reasons.add('connection');
    else if (auto.unsure) {
      if (!busy) reasons.add('resume_unconfirmed');
    } else if (now >= giveUpAt) {
      reasons.add('auto_stopped');
    } else {
      waiting = true;
      const lastAt = auto.lastAt ?? 0;
      if (auto.lastNotSent) {
        nextAttemptAt = lastAt + INTAKE_NOT_SENT_RETRY_SECONDS;
        reasons.add('connection');
      } else {
        nextAttemptAt = auto.refused > 0 ? lastAt + intakeRetrySeconds(auto.refused) : 0;
      }
      if (auto.refused >= INTAKE_REFUSED_CHECK_FAILURES) reasons.add('auto_refused');
    }
  }
  const checkReason = REASON_ORDER.find((reason) => reasons.has(reason)) ?? null;
  const pausing = waiting && !busy && nextAttemptAt > 0 && now < nextAttemptAt;
  const sync: IntakeSync = checkReason ? 'needs_check' : busy || waiting || saveDue ? 'sending' : 'confirmed';
  return {
    sync,
    busy,
    needsCheck: checkReason !== null,
    checkReason,
    checkMessage: checkMessageOf(checkReason, facts, waiting),
    expired,
    autoDue: waiting && !busy && now >= nextAttemptAt,
    saveDue,
    nextAttemptAt,
    autoRetryAt: pausing && nextAttemptAt < giveUpAt ? nextAttemptAt : null,
    autoGiveUpAt: pausing && nextAttemptAt >= giveUpAt ? giveUpAt : null,
    syncDirection: sync === 'sending' ? (facts.sendingAction ?? 'resume') : null,
  };
}

function checkMessageOf(reason: IntakeCheckReason | null, facts: IntakeFacts, waiting: boolean): string | null {
  if (!reason) return null;
  if (reason === 'overlap' && !facts.overlapMixed) return OVERLAP_STOPS_MESSAGE;
  if (reason === 'connection' && waiting) return CONNECTION_RETRYING_MESSAGE;
  return INTAKE_CHECK_MESSAGES[reason];
}

/** 同じ操作か（SQL）。再開どうしは同じ、停止は期限まで同じ時だけ同じ（期限を相手へ送っているため）。 */
function sameOpSql(a: string, b: string): string {
  return `(${a}.action = ${b}.action AND (${a}.action = 'intake_resume' OR IFNULL(${a}.sent_stop_until = ${b}.sent_stop_until, 0)))`;
}
/** 相手で効いたかもしれない行（届いた・分からない・送信中）。 */
function mayApplySql(a: string): string {
  return `(${a}.reach IN ('delivered', 'unknown') OR ${a}.status = 'pending')`;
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

/**
 * 状態と事実を1つの文（同じ時点）で読む。読むのは版つきの受付の行だけ。
 * 分からない行は、確認済みの版より後で、後から同じ操作が届いていない物（届いた送り始めが、その行の終わりより後）。
 * 重なりは、違う操作の効いたかもしれない2行の送り始めと終わりが重なり、その後に届いた行が無い物。相手の行は同じ接続のほかの店の行も見る。
 */
async function readFacts(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<IntakeFacts> {
  const checked = `COALESCE((SELECT checked_through_version FROM st), -1)`;
  const unknownRow = (u: string) => `${u}.target_version > ${checked}
      AND (${u}.reach = 'unknown' OR (${u}.status = 'pending' AND ${u}.created_at <= k.now - ${INTAKE_SENDING_SECONDS}))
      AND NOT EXISTS (SELECT 1 FROM r b WHERE b.reach = 'delivered' AND ${sameOpSql(u, 'b')} AND b.started_at_ms > COALESCE(${u}.completed_at_ms, ${OPEN_END}))`;
  const overlapSql = (extra: string) => `EXISTS (SELECT 1 FROM r a, rt_delivery_dispatches b WHERE a.target_version > ${checked} AND ${mayApplySql('a')}
        AND b.target_kind = 'service' AND b.target_id = k.service AND b.action IN ('intake_stop', 'intake_resume')
        AND b.target_version IS NOT NULL AND b.id <> a.id AND ${mayApplySql('b')} AND NOT ${sameOpSql('a', 'b')} ${extra}
        AND COALESCE(a.completed_at_ms, ${OPEN_END}) >= b.started_at_ms AND COALESCE(b.completed_at_ms, ${OPEN_END}) >= a.started_at_ms
        AND NOT EXISTS (SELECT 1 FROM r c WHERE c.reach = 'delivered' AND c.started_at_ms > COALESCE(a.completed_at_ms, ${OPEN_END})
          AND c.started_at_ms > COALESCE(b.completed_at_ms, ${OPEN_END})))`;
  // 今の停止への自動の再開。期限が同じ値の停止を後から受けても（「本日中」を23:59:59にもう一度押した時など）、版が進むので前の停止の行は数えない。
  const autoRow = (a: string) => `${a}.action = 'intake_resume' AND ${a}.sent_stop_until = (SELECT stop_until FROM st WHERE intake_status = 'stopped')
      AND ${a}.target_version = (SELECT version FROM st) + 1`;
  // 手動の操作（停止と、停止の期限を持たない再開）が届いたか結果が分からないのに、状態の行がその版まで進んでいない（書く前に落ちた）。
  const unsavedManualRow = (m: string, reachSql: string) => `(${m}.action = 'intake_stop' OR ${m}.sent_stop_until IS NULL) AND ${reachSql}
      AND ${m}.target_version > COALESCE((SELECT version FROM st), 0) AND ${m}.target_version > ${checked}`;
  const unsavedRow = (m: string) => unsavedManualRow(m, `${m}.reach = 'delivered'`);
  const row = await db.prepare(`WITH k(store_id, service, now) AS (SELECT ?, ?, ?),
      st AS (SELECT s.* FROM rt_delivery_service_states s, k WHERE s.store_id = k.store_id AND s.service = k.service),
      r AS (SELECT a.* FROM rt_delivery_dispatches a, k WHERE a.store_id = k.store_id AND a.target_kind = 'service' AND a.target_id = k.service
        AND a.action IN ('intake_stop', 'intake_resume') AND a.target_version IS NOT NULL)
    SELECT st.intake_status, st.stop_until, st.version, st.needs_check_since, st.checked_through_version,
      (SELECT COUNT(*) FROM rt_delivery_dispatches a WHERE a.store_id = k.store_id AND a.target_kind = 'service' AND a.target_id = k.service) AS attempts,
      ${otherStoreOnConnectionSql('k.store_id', 'k.service')} AS shared,
      EXISTS (SELECT 1 FROM r WHERE r.status = 'pending' AND r.created_at > k.now - ${INTAKE_SENDING_SECONDS}) AS busy,
      EXISTS (SELECT 1 FROM r u WHERE u.action = 'intake_stop' AND ${unknownRow('u')}) AS unknown_stop,
      EXISTS (SELECT 1 FROM r u WHERE u.action = 'intake_resume' AND ${unknownRow('u')}) AS unknown_resume,
      ${overlapSql('')} AS overlap,
      ${overlapSql('AND a.action <> b.action')} AS overlap_mixed,
      EXISTS (SELECT 1 FROM r WHERE r.action = 'intake_stop' AND r.sent_stop_until = st.stop_until) AS versioned_stop,
      EXISTS (SELECT 1 FROM r m WHERE ${unsavedRow('m')}) AS unsaved,
      EXISTS (SELECT 1 FROM r m WHERE ${unsavedRow('m')} AND m.completed_at > k.now - ${INTAKE_SENDING_SECONDS}) AS unsaved_fresh,
      EXISTS (SELECT 1 FROM r m WHERE ${unsavedManualRow('m', `m.reach = 'unknown'`)}) AS unsaved_unknown,
      (SELECT a.action FROM r a WHERE (a.status = 'pending' AND a.created_at > k.now - ${INTAKE_SENDING_SECONDS})
        OR (${unsavedRow('a')} AND a.completed_at > k.now - ${INTAKE_SENDING_SECONDS})
        ORDER BY a.started_at_ms DESC LIMIT 1) AS sending_action,
      (SELECT COUNT(*) FROM r a WHERE ${autoRow('a')} AND a.reach = 'rejected') AS auto_refused,
      (SELECT a.reach = 'not_sent' FROM r a WHERE ${autoRow('a')} ORDER BY COALESCE(a.completed_at, a.created_at) DESC, a.started_at_ms DESC LIMIT 1) AS auto_last_not_sent,
      (SELECT MAX(a.target_version) FROM r a WHERE ${autoRow('a')} AND a.reach = 'delivered') AS auto_delivered_version,
      EXISTS (SELECT 1 FROM r a WHERE ${autoRow('a')} AND (a.reach = 'unknown' OR a.status = 'pending')) AS auto_unsure,
      EXISTS (SELECT 1 FROM r a WHERE ${autoRow('a')} AND a.error_code IN ${CONNECTION_ERRORS}) AS auto_connection_failed,
      (SELECT MAX(COALESCE(a.completed_at, a.created_at)) FROM r a WHERE ${autoRow('a')}) AS auto_last_at
    FROM k LEFT JOIN st ON 1 = 1`).bind(storeId, service, now).first<Record<string, number | string | null>>();
  if (!row) throw new Error('intake facts unavailable');
  const flag = (name: string) => Number(row[name] ?? 0) !== 0;
  const state: StateRow = row.version === null || row.version === undefined ? NO_STATE : {
    intake_status: row.intake_status === 'stopped' ? 'stopped' : 'open',
    stop_until: row.stop_until === null ? null : Number(row.stop_until),
    version: Number(row.version),
    needs_check_since: row.needs_check_since === null ? null : Number(row.needs_check_since),
    checked_through_version: row.checked_through_version === null ? null : Number(row.checked_through_version),
  };
  return {
    state,
    attempts: Number(row.attempts ?? 0),
    shared: flag('shared'),
    busy: flag('busy'),
    unknownStop: flag('unknown_stop'),
    unknownResume: flag('unknown_resume'),
    overlap: flag('overlap'),
    overlapMixed: flag('overlap_mixed'),
    versionedStop: flag('versioned_stop'),
    resumeUnsupported: RESUME_UNSUPPORTED.has(service),
    unsaved: { any: flag('unsaved'), fresh: flag('unsaved_fresh'), unknown: flag('unsaved_unknown') },
    sendingAction: row.sending_action === 'intake_stop' ? 'stop' : row.sending_action === 'intake_resume' ? 'resume' : null,
    auto: {
      refused: Number(row.auto_refused ?? 0),
      lastNotSent: flag('auto_last_not_sent'),
      deliveredVersion: row.auto_delivered_version === null ? null : Number(row.auto_delivered_version),
      unsure: flag('auto_unsure'),
      connectionFailed: flag('auto_connection_failed'),
      lastAt: row.auto_last_at === null ? null : Number(row.auto_last_at),
    },
  };
}

async function readState(db: D1Database, storeId: string, service: DeliveryService): Promise<StateRow> {
  return await db.prepare(`SELECT intake_status, stop_until, version, needs_check_since, checked_through_version
      FROM rt_delivery_service_states WHERE store_id = ? AND service = ?`)
    .bind(storeId, service).first<StateRow>() ?? NO_STATE;
}

/** 送信者が落ちて残った送信中の行を、結果が分からない試みとして閉じる（送り直さない）。 */
async function closeLostSends(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<void> {
  await closeLostSendsStatement(db, storeId, service, now).run();
}
function closeLostSendsStatement(db: D1Database, storeId: string, service: DeliveryService, now: number): D1PreparedStatement {
  return db.prepare(`UPDATE rt_delivery_dispatches
      SET status = 'failed', reach = 'unknown', error_code = 'delivery_sender_lost',
          completed_at = created_at, completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE store_id = ? AND target_kind = 'service' AND target_id = ? AND action IN ('intake_stop', 'intake_resume')
      AND target_version IS NOT NULL AND status = 'pending' AND created_at <= ?`)
    .bind(now, storeId, service, now - INTAKE_SENDING_SECONDS);
}

/**
 * 手動の送り始めの行を、外へ送る前に書き終える。落ちた送信を閉じるのと同じ batch で、自動の再開が送信中でない
 * （送信中の自動の行が無く、届いた自動の再開の受付中も書き終えている）時だけ書ける。書けなければ null（何も送らない）。
 */
async function startManualOp(db: D1Database, store: IntakeStore, service: DeliveryService, op: IntakeOp, targetVersion: number, now: number): Promise<string | null> {
  const id = crypto.randomUUID();
  // 操作の名前は決まった2つだけなので、SQL の文の中に書く（台帳の行の種類が文から読める）。
  const action = op.action === 'intake_stop' ? 'intake_stop' : 'intake_resume';
  const insert = db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at,
       target_version, sent_stop_until, started_at_ms)
    SELECT ?, ?, ?, ?, '${action}', 'service', ?, 'pending', 0, ?, ?, ?, ?, ?, ${orderedNowMs('?', '?')}
    WHERE NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches a WHERE a.target_kind = 'service' AND a.target_id = ?
        AND a.action = 'intake_resume' AND a.sent_stop_until IS NOT NULL AND a.target_version IS NOT NULL AND a.status = 'pending'
        AND a.created_at > ?)
      AND NOT EXISTS (SELECT 1 FROM rt_delivery_service_states s JOIN rt_delivery_dispatches a
          ON a.store_id = s.store_id AND a.target_kind = 'service' AND a.target_id = s.service
        WHERE s.store_id = ? AND s.service = ? AND s.intake_status = 'stopped' AND a.action = 'intake_resume' AND a.reach = 'delivered'
          AND a.sent_stop_until = s.stop_until AND a.target_version = s.version + 1)`)
    .bind(id, store.lineAccountId, store.id, service, service, now, now, now, targetVersion,
      op.action === 'intake_stop' ? op.stopUntil : null, store.id, service, service, now - INTAKE_SENDING_SECONDS, store.id, service);
  const results = await db.batch([closeLostSendsStatement(db, store.id, service, now), insert]);
  return Number(results[1]?.meta?.changes ?? 0) === 1 ? id : null;
}

/**
 * 自動の再開の送る権利を取る。状態の版と店×サービスの台帳の行の数が読んだ時のままで、停止の期限が過ぎていて、
 * 手動の送信中の行が無く、同じ接続をほかの店が使っていない時だけ、送信中の行を書ける（読んだ後に誰かが送り始めた・押した・断られた行が増えていれば書けない）。
 * 行の版は今の版＋1、停止で送った期限の列には「どの停止への再開か」として今の停止の期限を入れる。
 */
async function claimAutoResume(db: D1Database, store: IntakeStore, service: DeliveryService, facts: IntakeFacts, now: number): Promise<string | null> {
  const id = crypto.randomUUID();
  const result = await db.prepare(`INSERT INTO rt_delivery_dispatches
      (id, account_id, store_id, service, action, target_kind, target_id, status, attempts, requested_at, created_at, updated_at,
       target_version, sent_stop_until, started_at_ms)
    SELECT ?, ?, s.store_id, s.service, 'intake_resume', 'service', s.service, 'pending', 0, ?, ?, ?, s.version + 1, s.stop_until,
      ${orderedNowMs('s.store_id', 's.service')}
    FROM rt_delivery_service_states s
    WHERE s.store_id = ? AND s.service = ? AND s.version = ? AND s.intake_status = 'stopped' AND s.stop_until <= ?
      AND (SELECT COUNT(*) FROM rt_delivery_dispatches d WHERE d.store_id = s.store_id AND d.target_kind = 'service' AND d.target_id = s.service) = ?
      AND NOT EXISTS (SELECT 1 FROM rt_delivery_dispatches p WHERE p.store_id = s.store_id AND p.target_kind = 'service' AND p.target_id = s.service
        AND p.target_version IS NOT NULL AND p.status = 'pending' AND p.created_at > ?)
      AND NOT ${otherStoreOnConnectionSql('s.store_id', 's.service')}`)
    .bind(id, store.lineAccountId, now, now, now, store.id, service, facts.state.version, now, facts.attempts, now - INTAKE_SENDING_SECONDS)
    .run();
  return Number(result.meta?.changes ?? 0) === 1 ? id : null;
}

function reachOf(result: DeliveryDispatchResult): Reach {
  if (result.ok) return 'delivered';
  const reach = result.reach ?? 'not_sent';
  return reach === 'rejected' && !REFUSED_CODES.has(result.error.code) ? 'unknown' : reach;
}

/** 返事を受けた後に自分の行だけを記録する。書けなかった行は送信中のまま残り、送る権利の期限を過ぎたら結果が分からない試みとして閉じる。 */
async function finishOp(db: D1Database, id: string, result: DeliveryDispatchResult, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_dispatches
      SET status = ?, error_code = ?, attempts = attempts + 1, next_attempt_at = NULL, reach = ?,
          completed_at = ?, completed_at_ms = ${ROW_ORDERED_NOW_MS}, version = version + 1, updated_at = ?
    WHERE id = ? AND status = 'pending'`)
    .bind(result.ok ? 'succeeded' : result.error.retryable ? 'retryable_failed' : 'failed', result.ok ? null : result.error.code, reachOf(result), now, now, id)
    .run();
}

async function dispatchIntake(env: Env['Bindings'], service: DeliveryService, op: IntakeOp, now: number): Promise<DeliveryDispatchResult> {
  try {
    return await dispatchToDeliveryService(
      env,
      { service, action: op.action, externalId: null, body: op.action === 'intake_stop' ? { stop_until: op.stopUntil } : undefined },
      { completedAttempts: 0, now: new Date(now * 1000) },
    );
  } catch {
    return { ok: false, error: { code: 'delivery_temporary_failure', message: '', retryable: true }, nextAttemptAt: null, reach: 'unknown' };
  }
}

/**
 * 届いた自動の再開の受付中を書く。権利を取った時の版（行の版−1）のままで、同じ停止が残っている時だけ書き、版を1つ進める。
 * 送った処理も、後で読んだ処理も同じ文で書くので、2回書いても1回しか効かない。押された操作で版が進んでいれば書かない。
 */
async function saveAutoResume(db: D1Database, storeId: string, service: DeliveryService, now: number): Promise<void> {
  await db.prepare(`UPDATE rt_delivery_service_states
      SET intake_status = 'open', stop_until = NULL, resumed_at = ?, version = version + 1, updated_at = ?
    WHERE store_id = ? AND service = ? AND intake_status = 'stopped' AND stop_until <= ?
      AND EXISTS (SELECT 1 FROM rt_delivery_dispatches a WHERE a.store_id = rt_delivery_service_states.store_id
        AND a.target_kind = 'service' AND a.target_id = rt_delivery_service_states.service AND a.action = 'intake_resume'
        AND a.reach = 'delivered' AND a.sent_stop_until = rt_delivery_service_states.stop_until
        AND a.target_version = rt_delivery_service_states.version + 1)`)
    .bind(now, now, storeId, service, now).run();
}

/** 手で押した操作の結果を状態に書く（版 expectedVersion の時だけ）。 */
async function writeState(
  db: D1Database,
  store: IntakeStore,
  service: DeliveryService,
  expectedVersion: number,
  now: number,
  op: IntakeOp,
  requestedBy: string | null,
): Promise<boolean> {
  const stopUntil = op.action === 'intake_stop' ? op.stopUntil : null;
  if (expectedVersion === 0) {
    const inserted = await db.prepare(`INSERT OR IGNORE INTO rt_delivery_service_states
        (account_id, store_id, service, intake_status, stop_until, stop_requested_at, stop_requested_by, resumed_at, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .bind(store.lineAccountId, store.id, service, op.action === 'intake_stop' ? 'stopped' : 'open', stopUntil,
        op.action === 'intake_stop' ? now : null, op.action === 'intake_stop' ? requestedBy : null,
        op.action === 'intake_resume' ? now : null, now, now)
      .run();
    return Number(inserted.meta?.changes ?? 0) === 1;
  }
  const set = op.action === 'intake_stop'
    ? `intake_status = 'stopped', stop_until = ?, stop_requested_at = ?, stop_requested_by = ?,`
    : `intake_status = 'open', stop_until = NULL, resumed_at = ?,`;
  const binds = op.action === 'intake_stop' ? [op.stopUntil, now, requestedBy] : [now];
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
 * 自動の再開。一覧の読み込みと毎分の定期処理から呼ぶ。1回の呼び出しで送るのは1回まで。
 * attempts は実際に送り始めた数。
 */
export async function syncIntake(env: Env['Bindings'], store: IntakeStore, service: DeliveryService, now: number): Promise<{ view: IntakeView; attempts: number }> {
  const db = dbFor(env, store.id);
  // 送信に時間がかかっても、次の書き込みは今の時刻で（前の時刻のままだと、送信中の行を落ちた送信と取り違える）。
  const clock = () => Math.max(now, Math.floor(Date.now() / 1000));
  let attempts = 0;
  await closeLostSends(db, store.id, service, clock());
  const facts = await readFacts(db, store.id, service, clock());
  const view = analyzeIntake(facts, clock());
  if (view.saveDue) {
    await saveAutoResume(db, store.id, service, clock());
  } else if (view.autoDue) {
    const id = await claimAutoResume(db, store, service, facts, clock());
    if (id) {
      attempts = 1;
      const result = await dispatchIntake(env, service, { action: 'intake_resume' }, clock());
      try {
        await finishOp(db, id, result, clock());
      } catch {
        // 送信中のまま残り、送る権利の期限を過ぎたら結果が分からない試みとして閉じる（送り直さない）。
      }
      if (result.ok) await saveAutoResume(db, store.id, service, clock());
    }
  }
  const after = await readFacts(db, store.id, service, clock());
  const finalView = analyzeIntake(after, clock());
  if ((after.state.needs_check_since !== null) !== finalView.needsCheck) await saveNeedsCheck(db, store.id, service, finalView.needsCheck, clock());
  return { view: finalView, attempts };
}

export type ManualIntakeResult =
  | { kind: 'applied'; reach: 'delivered' | 'unknown' }
  /** 自動の再開を送っているところなので、何も送らずに断った。 */
  | { kind: 'auto_sending' }
  | { kind: 'refused'; code: string; retryable: boolean }
  /** 画面が見ていた版から変わっていた。sent は相手へ送った後だったか。 */
  | { kind: 'conflict'; sent: Reach | null };

/**
 * 手で押した停止・再開。待たせず、その場で1回送る。届いた・結果が分からない時は状態をこの操作にする。
 * はっきり断られた・送れなかった時は状態を変えない。送っている間にほかの操作が状態を書いていたら上書きしない。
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
  // 前のサービスへの送信に時間がかかっても、行を書く・記録する時刻は今の時刻で（syncIntake と同じ）。
  const clock = () => Math.max(now, Math.floor(Date.now() / 1000));
  // 届いた自動の再開の受付中がまだ書けていなければ先に書く（書けないままだと、手動の操作は送らずに断る）。
  await saveAutoResume(db, store.id, service, clock());
  const state = await readState(db, store.id, service);
  if (options.expectedVersion !== undefined && state.version !== options.expectedVersion) return { kind: 'conflict', sent: null };
  const id = await startManualOp(db, store, service, op, state.version + 1, clock());
  if (!id) return { kind: 'auto_sending' };
  const result = await dispatchIntake(env, service, op, clock());
  const sentReach = reachOf(result);
  let reach = sentReach;
  // 記録に失敗しても、断られた・外へ出していないと分かった操作は状態に書かない（残った送信中の行は、期限を過ぎたら「分からない」で閉じる）。
  try { await finishOp(db, id, result, clock()); } catch { if (sentReach === 'delivered') reach = 'unknown'; }
  if (reach !== 'delivered' && reach !== 'unknown') {
    return { kind: 'refused', code: result.ok ? 'delivery_temporary_failure' : result.error.code, retryable: result.ok ? true : result.error.retryable };
  }
  const written = await writeState(db, store, service, state.version, clock(), op, options.requestedBy);
  return written ? { kind: 'applied', reach } : { kind: 'conflict', sent: reach };
}

/** 画面へ出すそろい具合。version は状態の版、checkMark は見た時の台帳の行の数（［確かめました］で送り返す）。 */
export type IntakeServiceView = IntakeView & { version: number; checkMark: number };

/** 一覧などで見せる、サービスごとのそろい具合（読むだけ。送らない）。 */
export async function intakeViews(env: Env['Bindings'], storeId: string, services: readonly DeliveryService[], now: number): Promise<Map<DeliveryService, IntakeServiceView>> {
  const db = dbFor(env, storeId);
  const views = new Map<DeliveryService, IntakeServiceView>();
  await Promise.all(services.map(async (service) => {
    const facts = await readFacts(db, storeId, service, now);
    views.set(service, { ...analyzeIntake(facts, now), version: facts.state.version, checkMark: facts.attempts });
  }));
  return views;
}

/** 自動の処理が要るか（読むだけ）。自動の再開を送る時と、届いた再開の受付中を書き直す時。 */
export function intakeNeedsWork(view: IntakeView): boolean {
  return view.autoDue || view.saveDue;
}

/** blocked＝期限が過ぎていて［再開］で直す、redo＝届いた操作を記録できていないので、もう一度押して記録し直す。 */
export type CheckConfirmResult = { kind: 'confirmed'; version: number } | { kind: 'stale' } | { kind: 'sending' } | { kind: 'nothing' } | { kind: 'blocked' } | { kind: 'redo' };

/**
 * ［確かめました］。画面が見た状態の版と台帳の行の数（checkMark）のまま、送信中の操作が無い時だけ、ここまでの試みを確認済みにする。
 * 状態の版を1つ進め、確認済みの版をその版にする（ここまでの試みは全部その版以下、これから始まる試みはその次の版以上になる）。
 * 状態の行がまだ無い店では、受付中の行を作る。停止の期限が過ぎている時は［再開］で直す（確かめても変わらない）。
 * ただし再開をこの仕組みから送れないサービスは、そのサービスの画面で開けた後に押すので、受付中と記録する。
 * 届いた操作を記録できていない時は、確かめただけでは画面の状態が古いままなので断る（もう一度押して記録し直す）。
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
  const facts = await readFacts(db, store.id, service, now);
  const view = analyzeIntake(facts, now);
  if (view.busy) return { kind: 'sending' };
  if (facts.state.version !== seen.version || facts.attempts !== seen.checkMark) return { kind: 'stale' };
  if (!view.needsCheck) return { kind: 'nothing' };
  const openedOnService = facts.resumeUnsupported && view.expired;
  if (facts.unsaved.any && !facts.resumeUnsupported) return { kind: 'redo' };
  if (view.expired && !openedOnService) return { kind: 'blocked' };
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
          SET ${openedOnService ? `intake_status = 'open', stop_until = NULL, resumed_at = ?,` : ''}
            version = version + 1, checked_through_version = version + 1, needs_check_since = NULL, needs_check_version = NULL, updated_at = ?
        WHERE store_id = ? AND service = ? AND version = ? AND ${unchanged}`)
      .bind(...(openedOnService ? [now] : []), now, store.id, service, seen.version, ...guardBinds).run();
  return Number(result.meta?.changes ?? 0) === 1 ? { kind: 'confirmed', version: seen.version + 1 } : { kind: 'stale' };
}

/**
 * 毎分の定期処理から、自動の処理が要るかもしれないサービスを拾う（新しい cron は足さない）。拾うのは
 * 期限の過ぎた停止（自動をやめた後の1時間まで。やめた印を付けるため）・落ちた送信中の行・確認していない分からない行があるのに要確認の印をまだ付けていない物。
 * 最終の判断（送るか）は syncIntake がする。候補は待ちの長い順に CANDIDATE_PAGE 件ずつ、続きから読み進める。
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
  const lastTry = `(SELECT MAX(d.created_at) FROM rt_delivery_dispatches d WHERE d.store_id = due.store_id
      AND d.target_kind = 'service' AND d.target_id = due.service AND d.target_version IS NOT NULL)`;
  const candidates = `SELECT store_id, service, account_id, last_try FROM (
      SELECT due.store_id, due.service, due.account_id, COALESCE(${lastTry}, -1) AS last_try FROM (
        SELECT store_id, service, account_id FROM rt_delivery_service_states
          WHERE intake_status = 'stopped' AND stop_until <= ? AND stop_until > ?
        UNION
        SELECT p.store_id, p.target_id AS service, p.account_id FROM rt_delivery_dispatches p
          WHERE p.target_kind = 'service' AND p.action IN ('intake_stop', 'intake_resume') AND p.target_version IS NOT NULL
            AND p.status = 'pending' AND p.created_at <= ?
        UNION
        SELECT d.store_id, d.target_id AS service, d.account_id FROM rt_delivery_dispatches d
          JOIN rt_delivery_service_states s ON s.store_id = d.store_id AND s.service = d.target_id
          WHERE d.target_kind = 'service' AND d.target_id IN (${DELIVERY_SERVICES.map(service => `'${service}'`).join(', ')})
            AND d.action IN ('intake_stop', 'intake_resume') AND d.requested_at >= ?
            AND s.needs_check_since IS NULL AND d.target_version > COALESCE(s.checked_through_version, -1)
            AND (d.reach = 'unknown' OR (d.reach = 'delivered' AND d.target_version > s.version AND (d.action = 'intake_stop' OR d.sent_stop_until IS NULL)))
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
      .bind(now, now - INTAKE_AUTO_GIVE_UP_SECONDS - 60 * 60, now - INTAKE_SENDING_SECONDS, now - 24 * 60 * 60, ...cursor)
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
