import { CouponDeliveryBlockedError } from '../../services/coupon-delivery-error.js';
import { BLOCKED_FRIEND_CODE } from '../../services/blocked-friend-send-stop.js';
import { logger } from '@line-crm/shared/server';
import type { KeywordRule } from './auto-reply-keyword-types.js';
export type { KeywordRule } from './auto-reply-keyword-types.js';
import { replyToUnmatchedLine } from './auto-reply-unmatched.js';
import { runAutoReplyAction, type AutoReplyExecutionAction } from './auto-reply-operator-action.js';
import type { Env } from '../../worker-env.js';
import type { LineClient } from '@line-crm/line-sdk';
import { getSendPermissionForAccount } from '../../services/send-entitlements.js';
import {
  claimAutoReplyEvaluationForRetry,
  claimPermanentFailedAutoReplyActionRuns,
  ensureAutoReplyPublishedVersion,
  finishAutoReplyActionRun,
  getAutoReplyEvaluationById,
  getTemplateById,
  markAutoReplyEvaluationFinished,
  markAutoReplyEvaluationMatched,
  markAutoReplyEvaluationSkipped,
  recordAutoReplyEvaluationDetail,
  recomputeAutoReplyEvaluationFromActions,
  reserveAutoReplyActionRun,
  reserveAutoReplyEvaluation,
  isOperationCapabilityStopped,
} from '@line-crm/db';
import type { AutoReply, AutoReplyEvaluationStatus, Friend } from '@line-crm/db';
import { recordAutoReplyHit } from '@line-crm/db';



import { logOutgoingMessage } from '../../services/event-bus.js';
import { evaluateAutoReplyConditions } from './auto-reply-conditions.js';
import {
  runActionRows,
  type RunActionsResult,
  type ScenarioActionRow,
} from '../scenarios/scenario-actions/index.js';

import {
  resolveInterpolationExtra,
  resolveSendInterpolationExtra,
  type CommonVarSendSource,
} from '../../services/interpolation-context.js';
import {
  buildMessage,
  expandVariables,
  messageToLogPayload,
  resolveMetadata,
} from '../../services/step-delivery.js';

/** 大文字小文字と全角半角の違いを均す。 */
function normalizeForLooseMatch(text: string): string {
  return text
    .normalize('NFKC') // 全角英数・半角カナをそろえる
    .toLowerCase().trim();
}

/** キーワード1行ぶんの判定。 */
export function keywordRuleMatches(rule: KeywordRule, text: string): boolean {
  const keyword = rule.keyword ?? '';
  if (keyword === '') return false;
  if (rule.minLength && [...text].length < rule.minLength) return false;

  const caseSensitive = rule.caseSensitive === true;
  const haystack = caseSensitive ? text : normalizeForLooseMatch(text);
  const needle = caseSensitive ? keyword : normalizeForLooseMatch(keyword);

  if (rule.matchType === 'exact') return haystack === needle;
  if (rule.matchType === 'contains') return haystack.includes(needle);
  return false;
}

/**
 * `keywords_json` を読む。未設定なら、これまでどおり keyword / match_type を1行として扱う。
 *
 * 読めない設定は「1行も無い」ではなく**元の1行に戻す**。ここで空にすると、
 * 当たるはずのキーワードが黙って当たらなくなる。
 */
export function resolveKeywordRules(rule: {
  keyword: string;
  match_type: string;
  keywords_json?: string | null;
  normalize_keywords?: boolean;
}): KeywordRule[] {
  const fallback: KeywordRule[] = [
    { keyword: rule.keyword, matchType: rule.match_type as KeywordRule['matchType'], caseSensitive: rule.normalize_keywords === false },
  ];
  if (!rule.keywords_json) return fallback;
  try {
    const parsed = JSON.parse(rule.keywords_json) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return fallback;
    const rules = parsed.flatMap((item): KeywordRule[] => {
      if (!item || typeof item !== 'object') return [];
      const r = item as Record<string, unknown>;
      const keyword = r.keyword;
      if (typeof keyword !== 'string' || keyword === '') return [];
      const matchType = r.matchType === 'contains' ? 'contains' : 'exact';
      return [
        {
          keyword,
          matchType,
          minLength: typeof r.minLength === 'number' ? r.minLength : undefined,
          caseSensitive: rule.normalize_keywords === false,
        },
      ];
    });
    return rules.length > 0 ? rules : fallback;
  } catch {
    logger.error("auto_reply_unreadable_keywords_json_fell_back_to_the_single_keyword");
    return fallback;
  }
}

/**
 * キーワードに当たるか。
 *
 * 複数行あるときの見方は2つ（158）。
 *   'any' … どれか1つに当たれば当たり（既定）
 *   'all' … 全部そろって初めて当たり
 *
 * 'all' は絞り込みに使う。「予約」と「キャンセル」の両方が入った文にだけ返す、
 * という形。どちらか片方だけの問い合わせには返さない。
 *
 * webhook のテキスト/postback 経路と unanswered-inbox の「構造化メッセ除外」
 * 判定が、同じ解釈を共有する。未知の match_type は当てない
 * （誤って当てて inbox から隠すより安全側）。
 */
export function keywordMatches(
  rule: {
    keyword: string;
    match_type: string;
    keywords_json?: string | null;
    normalize_keywords?: boolean;
    respond_to_all?: number;
    keyword_match_mode?: string | null;
  },
  text: string,
): boolean {
  // 一律で応答するルールは、キーワードを見ない。
  // 「営業時間外は必ずこれを返す」を作るための形。時間帯や友だち条件は
  // このあとで見るので、いつでも誰にでも返るわけではない。
  if (rule.respond_to_all === 1) return true;

  const rules = resolveKeywordRules(rule);
  if (rule.keyword_match_mode === 'all') {
    // 1行も無いときに every が true を返すと、全部に当たってしまう。
    // resolveKeywordRules は最低1行を返すので通常は起きないが、明示しておく。
    return rules.length > 0 && rules.every((k) => keywordRuleMatches(k, text));
  }
  return rules.some((k) => keywordRuleMatches(k, text));
}

/**
 * 対象のメッセージ種別か。
 *
 * message_kinds_json が無ければ何でも対象。壊れていても対象にする。
 * 設定が読めないからといって返さない、では自動応答が黙って消える。
 */
export function matchesMessageKind(
  rule: { message_kinds_json?: string | null },
  kind = 'text',
): boolean {
  if (!rule.message_kinds_json) return true;
  try {
    const kinds = JSON.parse(rule.message_kinds_json) as unknown;
    if (!Array.isArray(kinds) || kinds.length === 0) return true;
    return kinds.includes(kind);
  } catch {
    return true;
  }
}

/**
 * auto_reply 行の content/type を resolve する。template_id が set なら templates
 * から取得、参照切れや NULL のときは inline response_content/response_type を使う。
 */
export async function resolveAutoReplyContent(
  db: D1Database,
  rule: Pick<AutoReply, 'template_id' | 'response_type' | 'response_content'>,
): Promise<{ messageType: string; content: string }> {
  if (rule.template_id) {
    const tpl = await getTemplateById(db, rule.template_id);
    if (tpl?.message_bubbles_json) throw new Error('MULTIPLE_MESSAGES_REQUIRE_BUNDLE_SENDER');
    if (tpl) {
      return { messageType: tpl.message_type, content: tpl.message_content };
    }
  }
  return { messageType: rule.response_type, content: rule.response_content };
}

/**
 * 送信せず、本番と同じ差し込み解決まで行った返信内容を返す。
 * source を渡すと送信経路として扱い、消えた共通情報は空文字にせず
 * CommonVarResolutionFailedError で止める（dry-run は渡さない）。
 */
export async function previewAutoReplyContent(
  db: D1Database,
  friend: Friend,
  rule: AutoReply,
  workerUrl?: string,
  source?: CommonVarSendSource,
): Promise<{ messageType: string; content: string }> {
  const resolvedMeta = await resolveMetadata(db, friend);
  const resolved = await resolveAutoReplyContent(db, rule);
  const extra = source
    ? await resolveSendInterpolationExtra(db, friend.id, resolved.content, source)
    : await resolveInterpolationExtra(db, friend.id, resolved.content);
  return {
    messageType: resolved.messageType,
    content: expandVariables(
      resolved.content,
      { ...friend, metadata: resolvedMeta },
      workerUrl,
      resolved.messageType,
      extra,
    ),
  };
}

/**
 * `actions_json` を、アクション実行が受け取れる形に読む。
 *
 * 形はシナリオのアクション（scenario_actions の行）と同じにしてある。実行そのものを
 * 1か所（runActionRows）に寄せるため、自動応答専用のアクションは作らない。
 *
 * 読めない設定は空として扱う。ここで落とすと、キーワードに当たっても
 * 返信ごと止まる。アクションが動かないより、返信が来ないほうが困る。
 */
/**
 * 自動応答のアクション1件。失敗したら止めるか続けるかを1件ずつ持つ。
 * 無指定・読めない値は `continue`（いまの動き）に倒す。
 */
export type AutoReplyActionRow = AutoReplyExecutionAction & {
  onFailure: 'stop' | 'continue';
};

export function readAutoReplyOnFailure(raw: unknown): 'stop' | 'continue' {
  const value = typeof raw === 'string' ? raw : null;
  return value === 'stop' ? 'stop' : 'continue';
}

export function parseAutoReplyActions(raw: string | null | undefined): AutoReplyActionRow[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logger.error("auto_reply_unreadable_actions_json_ignored");
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((item, index): AutoReplyActionRow[] => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const actionType = row.actionType ?? row.action_type;
    const config = row.config ?? row.config_json;
    if (typeof actionType !== 'string' || config === undefined) return [];
    return [
      {
        onFailure: readAutoReplyOnFailure(row.onFailure ?? row.on_failure),
        // 実行側は id をログにしか使わない。並び順が分かる値にしておく。
        id: `auto-reply-action-${index}`,
        // 自動応答はシナリオに属さない。'scenario' アクションで
        // 「1つ前のシナリオを再開」を選んだときの起点が無いので、空にしておく。
        scenario_id: '',
        hook: 'step_sent',
        step_id: null,
        choice_index: null,
        sort_order: index,
        action_type: actionType as AutoReplyExecutionAction['action_type'],
        config_json: typeof config === 'string' ? config : JSON.stringify(config),
        condition_json:
          typeof row.condition === 'string'
            ? row.condition
            : row.condition
              ? JSON.stringify(row.condition)
              : null,
        // 自動応答は当たるたびに動かす。「2回目以降は実行しない」を使いたい場合は
        // ルール側の「1人につき1回だけ応答する」で止める。
        repeat_on_refire: 1,
      },
    ];
  });
}

export interface MatchAndReplyResult {
  matched: boolean;
  replyTokenConsumed: boolean;
}

function normalizedInput(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 履歴一覧へ生の個人情報を残さない。本文は messages_log で権限付き表示する。 */
function maskedInputPreview(text: string): string {
  const masked = text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[メールアドレス]')
    .replace(/(?:\+?81[-\s]?)?(?:0\d{1,4}[-\s]?\d{1,4}[-\s]?\d{3,4})/g, '[電話番号]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[識別子]');
  return [...masked].slice(0, 80).join('');
}

export function matchedKeywordLabel(rule: AutoReply, text: string): string {
  if (rule.respond_to_all === 1) return 'すべてのメッセージ';
  return resolveKeywordRules(rule)
    .filter((keyword) => keywordRuleMatches(keyword, text))
    .map((keyword) => keyword.keyword)
    .join('・') || rule.keyword;
}

function addActionResult(total: RunActionsResult, current: RunActionsResult): void {
  total.executed += current.executed;
  total.skippedByCondition += current.skippedByCondition;
  total.skippedByOnce += current.skippedByOnce;
  total.failed += current.failed;
  total.skippedIncomplete += current.skippedIncomplete;
  if (current.notSent) total.notSent = (total.notSent ?? 0) + current.notSent;
  total.scenarioTouched ||= current.scenarioTouched;
}

function emptyActionResult(): RunActionsResult {
  return {
    executed: 0,
    skippedByCondition: 0,
    skippedByOnce: 0,
    failed: 0,
    skippedIncomplete: 0,
    scenarioTouched: false,
  };
}

function actionResultStatus(result: RunActionsResult): 'succeeded' | 'skipped' | 'permanent_failed' {
  if (result.failed > 0) return 'permanent_failed';
  if (result.executed > 0) return 'succeeded';
  return 'skipped';
}

/** 失敗か、ブロック中で送らなかった理由。 */
function actionErrorCode(result: RunActionsResult): string | null {
  if (result.failed > 0) return 'action_failed';
  return result.notSent ? BLOCKED_FRIEND_CODE : null;
}

function actionCounts(result: RunActionsResult): Record<string, number> {
  return {
    executed: result.executed,
    skippedByCondition: result.skippedByCondition,
    skippedByOnce: result.skippedByOnce,
    failed: result.failed,
    skippedIncomplete: result.skippedIncomplete,
    ...(result.notSent ? { notSent: result.notSent } : {}),
  };
}

function safeErrorCode(error: unknown): string {
  if (error instanceof CouponDeliveryBlockedError) return 'coupon_not_deliverable';
  if (error instanceof Error && error.name) return error.name.slice(0, 80);
  return 'unknown_error';
}

export type AutoReplyCandidateReasonCode =
  | 'message_kind_not_matched'
  | 'keyword_not_matched'
  | 'outside_active_window'
  | 'weekday_not_allowed'
  | 'operator_handling'
  | 'already_replied_once'
  | 'cooldown_active'
  | 'friend_conditions_not_met'
  | 'higher_priority_won';

export interface AutoReplyCandidateEvaluation {
  rule: AutoReply;
  order: number;
  result: 'not_matched' | 'skipped' | 'won';
  reasonCodes: AutoReplyCandidateReasonCode[];
}

/** DBのORDER BYと同じ。下書きを混ぜる試験でも本番順を変えない。 */
export function compareAutoReplyCandidates(a: AutoReply, b: AutoReply): number {
  return Number(a.line_account_id === null) - Number(b.line_account_id === null)
    || a.priority - b.priority
    || a.respond_to_all - b.respond_to_all
    || a.created_at.localeCompare(b.created_at);
}

/**
 * 本番返信と試験画面が共有する評価器。送信・記録・状態更新は一切しない。
 * 先に通った1件で止める順番も本番と同じにする。
 *
 * `continueAfterWinner` を付けるのは試験だけ。本番は最初に通った1件で
 * 止めるが、試験では「当たるのに動かない」ルールも理由つきで全部返す。
 * 勝った後に当たるルールは `higher_priority_won` の理由で skipped になる
 * ——優先順位が実行を止めていることを説明できるようにするため。
 */
export async function evaluateAutoReplyCandidates(
  db: D1Database,
  candidates: AutoReply[],
  input: {
    friendId: string;
    incomingText: string;
    receiveSource?: 'line' | 'email';
    messageKind?: string;
    now: Date;
  },
  opts?: { continueAfterWinner?: boolean },
): Promise<AutoReplyCandidateEvaluation[]> {
  const evaluations: AutoReplyCandidateEvaluation[] = [];
  let winnerFound = false;
  for (const [index, candidate] of candidates.entries()) {
    if (!(candidate.receive_sources ?? ['line']).includes(input.receiveSource ?? 'line') || !matchesMessageKind(candidate, input.messageKind)) {
      evaluations.push({
        rule: candidate,
        order: index + 1,
        result: 'not_matched',
        reasonCodes: ['message_kind_not_matched'],
      });
      continue;
    }
    if (!keywordMatches(candidate, input.incomingText)) {
      evaluations.push({
        rule: candidate,
        order: index + 1,
        result: 'not_matched',
        reasonCodes: ['keyword_not_matched'],
      });
      continue;
    }
    const condition = await evaluateAutoReplyConditions(db, candidate, input.friendId, input.now);
    if (!condition.matches) {
      evaluations.push({
        rule: candidate,
        order: index + 1,
        result: 'skipped',
        reasonCodes: condition.reasonCodes,
      });
      continue;
    }
    if (winnerFound) {
      // 勝者が決まった後にも当たるルール。本番ではここまで見ないので、
      // 「上のルールが先に動く」を実行されない理由として返す。
      evaluations.push({
        rule: candidate,
        order: index + 1,
        result: 'skipped',
        reasonCodes: ['higher_priority_won'],
      });
      continue;
    }
    evaluations.push({ rule: candidate, order: index + 1, result: 'won', reasonCodes: [] });
    winnerFound = true;
    if (!opts?.continueAfterWinner) break;
  }
  return evaluations;
}

/**
 * incomingText を auto_replies (このアカウントのルール + グローバルルール) に
 * マッチさせ、最初にマッチしたルールで replyMessage を送って messages_log に
 * outgoing を記録する。webhook のテキストメッセージ経路と postback 経路の共通部。
 *
 * - silent タイプ: 返信せず matched=true だけ返す。テキスト経路では unread /
 *   push の抑止、postback 経路では「返信なしでタグだけ付ける」構成に使う。
 * - reply 失敗時も matched=true のまま (replyTokenConsumed=false)。呼び出し側は
 *   replyTokenConsumed=false のとき replyToken をイベントバスへ引き継げる。
 *
 * NOTE: auto-reply は replyMessage (無料・push 枠を消費しない) を使う。
 * replyToken の有効期限はイベントから約1分。
 */
export async function matchAndReply(
  db: D1Database,
  lineClient: LineClient,
  friend: Friend,
  incomingText: string,
  replyToken: string,
  opts: {
    lineAccountId?: string | null;
    operatorMailEnv?: Env['Bindings'];
    workerUrl?: string;
    logContext?: string;
    /** 受け取ったメッセージの種別。省略時は text として扱う */
    messageKind?: string;
    /** LINE webhook の event ID。二重返信を防ぐため、省略不可。 */
    incomingEventId: string;
    /** 受信本文へ権限付きで辿るための messages_log ID。 */
    incomingMessageLogId?: string | null;
    /** LINE が付けた発生日時。 */
    occurredAt: string;
  },
): Promise<MatchAndReplyResult> {
  const {
    lineAccountId = null,
    workerUrl,
    logContext,
    incomingEventId,
    incomingMessageLogId = null,
    occurredAt,
  } = opts;

  // 台帳を確保できない状態で返信すると、Webhook再送時の二重実行を止められない。
  // 返信より先に必ず受信イベントを1行だけ確保する。
  const reservation = await reserveAutoReplyEvaluation(db, {
    incomingEventId,
    incomingMessageLogId,
    lineAccountId,
    friendId: friend.id,
    messageKind: opts.messageKind ?? 'text',
    normalizedTextHash: await sha256(normalizedInput(incomingText)),
    inputPreviewMasked: maskedInputPreview(incomingText),
    occurredAt,
  });
  if (!reservation.created) {
    // 同じイベントは再評価も再送もしない。進行中も下流の自動返信へ渡さない。
    if (reservation.row.status === 'skipped') {
      return { matched: false, replyTokenConsumed: false };
    }
    return { matched: true, replyTokenConsumed: true };
  }
  const evaluationId = reservation.row.id;

  // 課金の状態（トライアル終了・解約）で配信が止まっている統括は自動応答も返さない。
  // 受信そのものは受信箱に残る（運用者が手で返せる）。台帳には理由を残す。
  const permission = await getSendPermissionForAccount(db, lineAccountId ?? friend.line_account_id ?? null);
  if (!permission.allowed) {
    await markAutoReplyEvaluationSkipped(db, evaluationId, 'billing_blocked');
    return { matched: false, replyTokenConsumed: false };
  }

  // 緊急停止 : auto_reply_dispatch が止まっている統括は返さない。
  // replyToken は持ち越せないので追い送りはせず、台帳へ理由を残す。
  // 受信そのものは受信箱に残る（運用者が手で返せる）。
  if (await isOperationCapabilityStopped(db, lineAccountId ?? friend.line_account_id ?? null, 'auto_reply_dispatch')) {
    await markAutoReplyEvaluationSkipped(db, evaluationId, 'emergency_stopped');
    return { matched: false, replyTokenConsumed: false };
  }

  // グローバルルール (line_account_id IS NULL) + このアカウントのルール。
  // lineAccountId が null のときは `= NULL` が偽になるのでグローバルのみ残る。
  // 上から順に評価して、最初に当てはまった1件だけを動かす。
  // 並び順は priority が先で、同じなら作った順。一覧の並びと評価順を
  // 一致させないと、「上にあるのに動かない」という形で食い違う。
  /*
   * 並び順は priority が先で、同じなら「キーワードのあるもの」を先に見る。
   *
   * 一律で応答するルール（157）が上にあると、そこで必ず止まって、キーワードの
   * ルールが1つも動かなくなる。しかも**一律のほうは返っている**ので、
   * 壊れていることに気づけない。画面の注意書きだけでは守れないので、
   * 並び順の既定で守る。
   *
   * 明示的に順番を決めたい人は、これまでどおり priority の数字で決められる。
   * **同じ数字のときだけ**この規則が効く。
   */
  const autoReplies = await db
    .prepare(
      `SELECT ar.*,arv.definition_snapshot FROM auto_replies ar
        LEFT JOIN auto_reply_versions arv ON arv.id = ar.current_published_version_id AND arv.status = 'published'
        WHERE ar.is_active = 1 AND ar.deleted_at IS NULL
        AND (ar.line_account_id IS NULL OR ar.line_account_id = ?)
        ORDER BY CASE WHEN ar.line_account_id = ? THEN 0 ELSE 1 END,
                 ar.priority ASC, ar.respond_to_all ASC, ar.created_at ASC`,
    )
    .bind(lineAccountId, lineAccountId)
    .all<AutoReply>();

  // 公開版の実行設定を同じクエリで読む。社内メモは本文へ混ぜない。
  for (const candidate of autoReplies.results) {
    const snapshot = (candidate as AutoReply & {definition_snapshot?:string}).definition_snapshot;
    if (!snapshot) continue;
    const settings = JSON.parse(snapshot) as {receiveSources?: Array<'line'|'email'>;normalizeKeywords?:boolean;replyDelaySeconds?:number|null;unmatchedAction?:string|null};
    candidate.receive_sources = settings.receiveSources ?? ['line'];
    candidate.normalize_keywords = settings.normalizeKeywords !== false;
    candidate.reply_delay_seconds = settings.replyDelaySeconds ?? null;
    candidate.unmatched_action = settings.unmatchedAction ?? null;
  }

  // キーワードが合っても、時間帯・連投抑制・有人対応で返さないことがある。
  // 合ったものを1件だけ見るのではなく、条件まで通る最初の1件を探す。
  // 「営業時間内はAで返し、時間外はBで返す」を2行で書けるようにするため。
  const now = new Date(occurredAt);
  const candidateEvaluations = await evaluateAutoReplyCandidates(db, autoReplies.results, {
    friendId: friend.id,
    incomingText,
    messageKind: opts.messageKind,
    now,
  });
  let rule: AutoReply | undefined;
  let ruleVersionId = '';
  for (const evaluation of candidateEvaluations) {
    const version = await ensureAutoReplyPublishedVersion(db, evaluation.rule);
    await recordAutoReplyEvaluationDetail(db, {
      evaluationId,
      autoReplyId: evaluation.rule.id,
      ruleVersionId: version.id,
      order: evaluation.order,
      result: evaluation.result,
      reasonCodes: evaluation.reasonCodes,
    });
    if (evaluation.result === 'won') {
      rule = evaluation.rule;
      ruleVersionId = version.id;
    }
  }
  if (!rule) {
    // キーワード一致後に有人対応・期間・連投抑制で止まった場合は、代わりの返事で制限を回避しない。
    if (lineAccountId && (opts.messageKind === undefined || opts.messageKind === 'text') && candidateEvaluations.every(e => e.result === 'not_matched')) {
      const fallback = await replyToUnmatchedLine(db,{lineAccountId,friendId:friend.id,evaluationId,replyToken,client:lineClient});
      if (fallback) return fallback;
    }
    for (const evaluation of candidateEvaluations) {
      const candidate = evaluation.rule;
      if (!candidate.unmatched_action || !(candidate.receive_sources ?? ['line']).includes('line') || !evaluation.reasonCodes.includes('keyword_not_matched')) continue;
      const action = JSON.parse(candidate.unmatched_action) as Record<string,unknown>;
      if (action.type !== 'notify_operator' || typeof action.notificationRuleId !== 'string' || !lineAccountId || !opts.operatorMailEnv) continue;
      const { dispatchOperatorRule } = await import('../../services/operator-notification-dispatch.js');
      if (typeof action.notificationRuleId === 'string') {
        const { getNotificationRuleById } = await import('@line-crm/db');
        const target = await getNotificationRuleById(db,action.notificationRuleId,lineAccountId);
        if (target && target.is_active===1) await dispatchOperatorRule(db,opts.operatorMailEnv,target,{lineAccountId,sourceEventId:`auto-reply-unmatched:${incomingEventId}`,message:'自動応答に当たらないメッセージがあります。受信箱を確認してください',executionMode:'automatic'});
      }
      break;
    }
    await markAutoReplyEvaluationSkipped(db, evaluationId, 'no_matching_rule');
    return { matched: false, replyTokenConsumed: false };
  }

  const matchedKeyword = matchedKeywordLabel(rule, incomingText);
  await markAutoReplyEvaluationMatched(db, {
    evaluationId,
    autoReplyId: rule.id,
    versionId: ruleVersionId,
    matchedKeyword,
  });

  // 1人1回の部分失敗は消化しない。ただし届いた返信と成功済みの動作は
  // 次の一致でも繰り返さない。元の実行結果から失敗動作だけを再試行する。
  if (rule.once_per_friend === 1) {
    const partial = await db.prepare(`SELECT id FROM auto_reply_evaluations
      WHERE winning_auto_reply_id=? AND friend_id=? AND reply_status='accepted'
        AND status IN ('partial_failed','actions_running','failed') AND id!=?
      ORDER BY evaluated_at,id LIMIT 1`).bind(rule.id,friend.id,evaluationId).first<{id:string}>();
    if (partial) {
      await markAutoReplyEvaluationSkipped(db,evaluationId,'partial_failure_requires_retry');
      return {matched:true,replyTokenConsumed:false};
    }
  }

  // 設定されたアクション（タグ付け・友だち情報・対応マーク・シナリオ・共通情報）を
  // 並べた順に実行する。返信より先に動かすのは、「タグを付けてから、そのタグで
  // 差し込む文面を作る」書き方ができるようにするため。
  const actions = parseAutoReplyActions(rule.actions_json);
  const actionSummary = emptyActionResult();
  if (actions.length > 0) {
    for (const action of actions) {
      const reserved = await reserveAutoReplyActionRun(db, {
        evaluationId,
        actionStableId: action.id,
        actionType: action.action_type,
        actionSnapshot: JSON.stringify(action),
        idempotencyKey: `${incomingEventId}:${action.id}`,
      });
      if (!reserved.acquired) continue;
      // 「失敗したら止める」の指定があるアクションが失敗したら、後続は
      // 実行しない。無指定は `continue`（いまの動き）に倒してある。
      let actionFailed = false;
      let continueAfterEventBookingStop = false;
      try {
        const result = await runAutoReplyAction(db, action, friend.id, {lineAccountId,sourceEventId:`auto-reply:${evaluationId}:${action.id}`,customerReceivedAt:occurredAt,env:opts.operatorMailEnv});
        addActionResult(actionSummary, result);
        actionFailed = result.failed > 0;
        continueAfterEventBookingStop = Boolean(result.eventBookingFailure);
        try {
          await finishAutoReplyActionRun(db, {
            id: reserved.id,
            status: actionResultStatus(result),
            errorCode: result.eventBookingFailure?.code ?? actionErrorCode(result),
            result: { ...result },
          });
        } catch (finishError) {
          // 動作は済んだのに完了の記録だけ書けなかった。ここで
          // permanent_failed を書くと、成功した動作が「もう一度実行」の
          // 対象になり二度動いてしまう。行は claimed のまま残す。
          logger.error("services_auto_reply_failed");
        }
      } catch (err) {
        actionSummary.failed += 1;
        actionFailed = true;
        try {
          await finishAutoReplyActionRun(db, {
            id: reserved.id,
            status: 'permanent_failed',
            errorCode: safeErrorCode(err),
          });
        } catch (finishError) {
          logger.error("services_auto_reply_failed");
        }
        logger.error("services_auto_reply_failed");
      }
      if (actionFailed && action.onFailure === 'stop' && !continueAfterEventBookingStop) break;
    }
  }

  if (rule.response_type === 'silent') {
    const allActionsSucceeded = actions.length > 0
      && actionSummary.executed === actions.length
      && actionSummary.failed === 0
      && actionSummary.skippedByCondition === 0
      && actionSummary.skippedByOnce === 0
      && actionSummary.skippedIncomplete === 0;
    await markAutoReplyEvaluationFinished(db, {
      evaluationId,
      status: allActionsSucceeded ? 'completed' : 'partial_failed',
      replyStatus: 'not_attempted',
      actionSummary: actionCounts(actionSummary),
      errorCode: allActionsSucceeded ? null : actions.length === 0 ? 'silent_without_actions' : 'action_incomplete',
    });
    if (allActionsSucceeded) {
      await recordAutoReplyHit(db, {
        autoReplyId: rule.id,
        friendId: friend.id,
        lineAccountId,
        matchedKeyword,
      });
    }
    return { matched: true, replyTokenConsumed: false };
  }

  let replyTokenConsumed = false;
  let lineRequestId: string | null = null;
  let messageLogId: string | null = null;
  let replyError: unknown = null;
  try {
    const resolved = await previewAutoReplyContent(db, friend, rule, workerUrl, {
      kind: 'auto_reply', id: rule.id,
    });
    const replyMsg = buildMessage(resolved.messageType, resolved.content);
    if (rule.reply_delay_seconds && rule.reply_delay_seconds > 0) {
      const dueAt = new Date(Date.now() + rule.reply_delay_seconds * 1000).toISOString();
      await db.prepare(`INSERT OR IGNORE INTO auto_reply_deliveries
        (id,evaluation_id,friend_id,line_account_id,version_id,message_json,action_summary,due_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),evaluationId,friend.id,lineAccountId,ruleVersionId,JSON.stringify(replyMsg),JSON.stringify(actionCounts(actionSummary)),dueAt,new Date().toISOString()).run();
      // 返信トークンは遅延先へ持ち越さない。後のpush送信で結果を記録する。
      return { matched:true,replyTokenConsumed:false };
    }
    const response = await lineClient.replyMessageWithRequestId(replyToken, [replyMsg]);
    replyTokenConsumed = true;
    lineRequestId = response.requestId;

    // 管理画面にも実際の送信内容が残るよう、空ノード除去や解析失敗の代替処理を済ませた返信メッセージから無料の reply 送信ログを作る。
    const replyPayload = messageToLogPayload(replyMsg);
    messageLogId = await logOutgoingMessage(db, {
      friendId: friend.id,
      messageType: replyPayload.messageType,
      content: replyPayload.content,
      deliveryType: 'reply',
      source: 'auto_reply',
      lineAccountId,
    });
  } catch (err) {
    replyError = err;
    logger.error("services_auto_reply_failed");
  }

  if (replyTokenConsumed) {
    await markAutoReplyEvaluationFinished(db, {
      evaluationId,
      status: actionSummary.failed > 0 ? 'partial_failed' : 'completed',
      replyStatus: 'accepted',
      lineRequestId,
      messageLogId,
      actionSummary: actionCounts(actionSummary),
      errorCode: actionSummary.failed > 0 ? 'action_failed' : null,
    });
    try {
      if (actionSummary.failed === 0) await recordAutoReplyHit(db, {
        autoReplyId: rule.id,
        friendId: friend.id,
        lineAccountId,
        matchedKeyword,
      });
    } catch (error) {
      // LINEへの返信は既に成功している。集計の失敗を「返信失敗」へ書き換えない。
      logger.error("services_auto_reply_failed");
    }
  } else {
    await markAutoReplyEvaluationFinished(db, {
      evaluationId,
      status: actionSummary.executed > 0 ? 'partial_failed' : 'reply_failed',
      replyStatus: 'failed',
      lineRequestId,
      messageLogId,
      actionSummary: actionCounts(actionSummary),
      errorCode: safeErrorCode(replyError),
    });
  }

  return { matched: true, replyTokenConsumed };
}

const RETRY_ACTION_TYPES = new Set<AutoReplyExecutionAction['action_type']>([
  'notify_staff',
  'tag',
  'friend_field',
  'support_mark',
  'scenario',
  'common_var',
  'send_message',
  'send_template',
  'reminder',
  'event_booking',
]);
const RETRY_ACTION_HOOKS = new Set<ScenarioActionRow['hook']>([
  'step_sent',
  'scenario_completed',
  'choice_selected',
]);

/**
 * 保存済みの action_snapshot を ScenarioActionRow として厳しく読む。
 *
 * 形が違う写しは実行しない。読めない写しを `runActionRows` へ流すと、
 * 未知の action_type などが例外になって失敗扱いされる——その場合も
 * 副作用は起きないが、「何が壊れていたか」を台帳へ区別して残せるよう
 * ここで弾く。
 */
export function parseAutoReplyActionSnapshot(raw: string): AutoReplyExecutionAction | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  if (typeof row.id !== 'string' || row.id === '') return null;
  if (typeof row.scenario_id !== 'string') return null;
  if (typeof row.hook !== 'string' || !RETRY_ACTION_HOOKS.has(row.hook as ScenarioActionRow['hook'])) {
    return null;
  }
  if (row.step_id !== null && typeof row.step_id !== 'string') return null;
  if (row.choice_index !== null && !Number.isInteger(row.choice_index)) return null;
  if (!Number.isInteger(row.sort_order)) return null;
  if (typeof row.action_type !== 'string'
    || !RETRY_ACTION_TYPES.has(row.action_type as AutoReplyExecutionAction['action_type'])) {
    return null;
  }
  if (typeof row.config_json !== 'string') return null;
  try {
    JSON.parse(row.config_json);
  } catch {
    return null;
  }
  if (row.condition_json !== null && typeof row.condition_json !== 'string') return null;
  if (!Number.isInteger(row.repeat_on_refire)) return null;
  if (row.fires_key !== undefined && typeof row.fires_key !== 'string') return null;
  return {
    id: row.id,
    scenario_id: row.scenario_id,
    hook: row.hook as ScenarioActionRow['hook'],
    step_id: row.step_id,
    choice_index: row.choice_index as number | null,
    sort_order: row.sort_order as number,
    action_type: row.action_type as AutoReplyExecutionAction['action_type'],
    config_json: row.config_json,
    condition_json: row.condition_json,
    repeat_on_refire: row.repeat_on_refire as number,
    ...(typeof row.fires_key === 'string' ? { fires_key: row.fires_key } : {}),
  };
}

export class AutoReplyActionRetryError extends Error {
  constructor(
    readonly code: 'not_found' | 'not_retryable',
    message: string,
  ) {
    super(message);
    this.name = 'AutoReplyActionRetryError';
  }
}

export interface AutoReplyActionRetryOutcome {
  /** 確保して処理した行数。壊れた写しは動作せず permanent_failed へ戻る。 */
  retriedCount: number;
  /** 再計算した評価の状態。 */
  status: AutoReplyEvaluationStatus;
}

/**
 * permanent_failed の処理行だけを、保存済みの写しでやり直す。
 *
 * - LINE の返信トークン/API、受信イベント、matchAndReply には一切触れない。
 * - 現在のルール定義は読み直さない。予約時に固定した action_snapshot だけを動かす。
 * - 確保は条件付き UPDATE。同時に呼ばれても1回だけ副作用が起きる。
 * - 動作が成功したあと完了記録だけ失敗した場合は claimed のまま残す。
 *   permanent_failed へ戻すと再実行対象になり、成功した動作を二重に動かす。
 */
export async function retryAutoReplyActionRuns(
  db: D1Database,
  input: {
    evaluationId: string;
    operatorMailEnv?: Env['Bindings'];
    allowedAccountIds: string[];
    canSeeUnassigned: boolean;
  },
): Promise<AutoReplyActionRetryOutcome> {
  const evaluation = await getAutoReplyEvaluationById(db, input.evaluationId);
  const visible = evaluation && (evaluation.line_account_id == null
    ? input.canSeeUnassigned
    : input.allowedAccountIds.includes(evaluation.line_account_id));
  if (!evaluation || !visible) {
    throw new AutoReplyActionRetryError('not_found', '実行結果が見つかりません');
  }

  // 入口は評価側の条件付きUPDATE。終了済みで失敗行が残る評価だけ
  // actions_running へ進められるので、同時に来た2本はここで1本に絞られる。
  // canRetry と同じ条件——終了済み（completed 等）や見送りの評価は通さない。
  const admitted = await claimAutoReplyEvaluationForRetry(db, evaluation.id);
  if (!admitted) {
    throw new AutoReplyActionRetryError(
      'not_retryable',
      '処理中または完了済みのため、もう一度実行できません',
    );
  }
  // 失敗行の確保は1文のUPDATE。入口を通ったあと別の再実行が先に全行を
  // 取った場合だけ0件になる——その側が最後に再計算するので409だけ返す。
  const claimed = await claimPermanentFailedAutoReplyActionRuns(db, evaluation.id);
  if (claimed.length === 0) {
    throw new AutoReplyActionRetryError(
      'not_retryable',
      '処理中または完了済みのため、もう一度実行できません',
    );
  }

  let retriedCount = 0;
  for (const run of claimed) {
    const action = parseAutoReplyActionSnapshot(run.action_snapshot);
    if (!action) {
      await finishAutoReplyActionRun(db, {
        id: run.id,
        status: 'permanent_failed',
        errorCode: 'invalid_action_snapshot',
      });
      continue;
    }
    let result: RunActionsResult;
    try {
      result = await runAutoReplyAction(db, action, evaluation.friend_id, {lineAccountId:evaluation.line_account_id,sourceEventId:`auto-reply:${evaluation.id}:${action.id}`,customerReceivedAt:evaluation.evaluated_at,env:input.operatorMailEnv});
    } catch (error) {
      // 動作そのものが失敗した。失敗のまま戻し、また直せる状態にする。
      try {
        await finishAutoReplyActionRun(db, {
          id: run.id,
          status: 'permanent_failed',
          errorCode: safeErrorCode(error),
        });
      } catch (finishError) {
        logger.error("services_auto_reply_failed");
      }
      continue;
    }
    try {
      await finishAutoReplyActionRun(db, {
        id: run.id,
        status: actionResultStatus(result),
        errorCode: actionErrorCode(result),
        result: { ...result },
      });
    } catch (finishError) {
      // 動作は済んだのに完了の記録だけ書けなかった。行は claimed のまま
      // 残す——permanent_failed へ戻すと、成功した動作がもう一度動く。
      logger.error("services_auto_reply_failed");
      continue;
    }
    retriedCount += 1;
  }

  const outcome = await recomputeAutoReplyEvaluationFromActions(db, evaluation.id);
  if(outcome?.status==='completed' && evaluation.reply_status==='accepted') {
    // 失敗動作が全部済んだ時点で初めて1人1回を消化する。同時再試行でも1行。
    await db.prepare(`INSERT INTO auto_reply_hits(id,auto_reply_id,friend_id,line_account_id,matched_keyword,hit_at)
      SELECT ?,e.winning_auto_reply_id,e.friend_id,e.line_account_id,e.matched_keyword,?
      FROM auto_reply_evaluations e JOIN auto_replies r ON r.id=e.winning_auto_reply_id
      WHERE e.id=? AND r.once_per_friend=1 AND e.status='completed' AND e.reply_status='accepted'
        AND NOT EXISTS(SELECT 1 FROM auto_reply_hits h WHERE h.auto_reply_id=e.winning_auto_reply_id AND h.friend_id=e.friend_id)`)
      .bind(crypto.randomUUID(),new Date().toISOString(),evaluation.id).run();
  }
  return { retriedCount, status: outcome?.status ?? evaluation.status };
}
