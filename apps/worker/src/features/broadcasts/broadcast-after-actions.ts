import { logger } from '@line-crm/shared/server';
import { jstNow, getWorkflowStep, workflowJson } from '@line-crm/db';
import {
  createAutomationActionExecutors,
  type AutomationActionExecutorDependencies,
} from '../automations/automation-action-executors/index.js';
import {
  type ActionDefinition,
  type AutomationActionContext,
  type AutomationActionExecutor,
} from '../automations/automation-engine/index.js';
import { validateActionShape } from '../../services/common-actions.js';
import { scopedFriendIds, storedBroadcastFriendScope } from '../../services/segment-query-scope.js';

/*
 * 一斉配信の送信後動作（タグ付け等）。
 *
 * 動かすのは LINE が受け付けた宛先（send_claims = 'sent'）だけ。失敗・
 * 送達不明の宛先には触れない。固定した公開版の action_config を実行し、
 * (broadcast_id, friend_id, action_id) の一意制約で二重実行を防ぐ。
 * 送信の成否は変えない（送ったあとの処理が落ちても送達は送達）。
 */

const MAX_EXPAND_DEPTH = 5;
const MAX_EXPANDED_ACTIONS = 100;
const DEFAULT_MAX_ATTEMPTS = 5;

export interface BroadcastAfterActionResult {
  /** 台帳に残った実行のうち、今回 done になった数。 */
  done: number;
  /** 今回実行して failed になった数。 */
  failed: number;
  /** 宛先の所属が変わった、またはブロック中のため処理を控えた数。 */
  skipped: number;
}

/**
 * 取り残しの回収。送信 tick とクラッシュのあいだに落ちた分（受理済みだが
 * 実行が終わっていない宛先・失敗して上限に届いていない行）を拾う。
 * 失敗・送達不明の宛先はここでも対象外。
 */
export async function sweepBroadcastAfterActions(
  db: D1Database,
  input: {
    limit?: number;
    executors?: Record<string, AutomationActionExecutor>;
    executorDependencies?: AutomationActionExecutorDependencies;
  } = {},
): Promise<{ broadcasts: number; done: number; failed: number }> {
  const total = { broadcasts: 0, done: 0, failed: 0 };
  const rows = await db.prepare(
    `SELECT DISTINCT c.broadcast_id AS broadcast_id
       FROM broadcast_send_claims c
       JOIN broadcasts b ON b.id = c.broadcast_id
       JOIN friends f ON f.id=c.friend_id AND f.line_account_id=b.line_account_id
       JOIN common_action_versions cav ON cav.id=b.after_action_version_id
       JOIN common_actions ca ON ca.id=cav.common_action_id AND ca.line_account_id=b.line_account_id
       LEFT JOIN workflow_steps w ON w.scope_id='line:'||b.line_account_id
         AND w.process_kind='broadcast_after_actions' AND w.subject_id=b.id AND w.step_key='plan'
      WHERE b.after_action_version_id IS NOT NULL AND c.state = 'sent'
        AND CASE WHEN json_valid(COALESCE(w.input_json,cav.action_config)) THEN json_type(COALESCE(w.input_json,cav.action_config))='array' ELSE 0 END
        AND NOT EXISTS (SELECT 1 FROM broadcast_after_action_runs running
          WHERE running.broadcast_id=c.broadcast_id AND running.friend_id=c.friend_id AND running.status='running')
        AND (NOT EXISTS (SELECT 1 FROM broadcast_after_action_runs r
          WHERE r.broadcast_id=c.broadcast_id AND r.friend_id=c.friend_id) OR EXISTS (
          SELECT 1 FROM json_each(CASE WHEN json_valid(COALESCE(w.input_json,cav.action_config)) THEN CASE WHEN json_type(COALESCE(w.input_json,cav.action_config))='array' THEN COALESCE(w.input_json,cav.action_config) ELSE '[]' END ELSE '[]' END) planned
          WHERE (w.input_json IS NULL AND json_extract(CASE WHEN planned.type='object' THEN planned.value ELSE '{}' END,'$.type')='common_action')
            OR (json_extract(CASE WHEN planned.type='object' THEN planned.value ELSE '{}' END,'$.type')!='common_action'
            AND NOT EXISTS (SELECT 1 FROM broadcast_after_action_runs r
              WHERE r.broadcast_id=c.broadcast_id AND r.friend_id=c.friend_id
                AND r.action_id=json_extract(CASE WHEN planned.type='object' THEN planned.value ELSE '{}' END,'$.id')))
        )
        )
      UNION
      SELECT DISTINCT r.broadcast_id FROM broadcast_after_action_runs r
      JOIN broadcasts b ON b.id=r.broadcast_id
      JOIN common_action_versions cav ON cav.id=b.after_action_version_id
      JOIN common_actions ca ON ca.id=cav.common_action_id AND ca.line_account_id=b.line_account_id
      JOIN friends f ON f.id=r.friend_id AND f.line_account_id=b.line_account_id
      WHERE r.status IN ('pending','failed') AND r.attempt_count < r.max_attempts
        AND NOT EXISTS (SELECT 1 FROM broadcast_after_action_runs running
          WHERE running.broadcast_id=r.broadcast_id AND running.friend_id=r.friend_id AND running.status='running')
      LIMIT ?`,
  ).bind(input.limit ?? 50).all<{ broadcast_id: string }>();
  for (const row of rows.results ?? []) {
    try {
      const result = await processBroadcastAfterActions(db, {
        broadcastId: row.broadcast_id,
        limit: 200,
        executors: input.executors,
        executorDependencies: input.executorDependencies,
      });
      total.broadcasts += 1;
      total.done += result.done;
      total.failed += result.failed;
    } catch (error) {
      logger.error("services_broadcast_after_actions_failed");
    }
  }
  return total;
}

type PinnedVersion = {
  id: string;
  ownerAccountId: string | null;
  actionConfig: string;
};

async function loadPinnedVersion(
  db: D1Database,
  versionId: string,
): Promise<PinnedVersion | null> {
  const row = await db.prepare(
    `SELECT cav.id, cav.action_config, ca.line_account_id AS owner_account
       FROM common_action_versions cav
       JOIN common_actions ca ON ca.id = cav.common_action_id
      WHERE cav.id = ?`,
  ).bind(versionId).first<{ id: string; action_config: string; owner_account: string | null }>();
  if (!row) return null;
  return { id: row.id, ownerAccountId: row.owner_account, actionConfig: row.action_config };
}

/** 入れ子の共通アクション参照を、固定した公開版へ展開する（深さ・件数に上限）。 */
async function expandActions(
  db: D1Database,
  lineAccountId: string,
  actions: ActionDefinition[],
  depth: number,
  budget: { count: number },
  prefix: string,
  asOf?: string | null,
): Promise<ActionDefinition[]> {
  if (depth > MAX_EXPAND_DEPTH) {
    throw new Error('common_action_too_deep');
  }
  const out: ActionDefinition[] = [];
  for (const action of actions) {
    budget.count += 1;
    if (budget.count > MAX_EXPANDED_ACTIONS) throw new Error('execution_plan_too_large');
    const stepKey = prefix ? `${prefix}/${action.id}` : action.id;
    if (action.type === 'common_action') {
      const refId = action.params.commonActionId;
      if (typeof refId !== 'string' || !refId.trim()) throw new Error('common_action_id_missing');
      const pinnedId = typeof action.params.commonActionVersionId === 'string' ? action.params.commonActionVersionId : null;
      const nested = await db.prepare(
        `SELECT cav.action_config
           FROM common_action_versions cav
           JOIN common_actions ca ON ca.id = cav.common_action_id
          WHERE cav.common_action_id = ? AND cav.status = 'published' AND ca.line_account_id = ?
            AND (? IS NULL OR cav.id=?)
            AND (? IS NOT NULL OR ? IS NULL OR julianday(COALESCE(cav.published_at,cav.created_at))<=julianday(?))
          ORDER BY cav.version_number DESC LIMIT 1`,
      ).bind(refId, lineAccountId,pinnedId,pinnedId,pinnedId,asOf ?? null,asOf ?? null).first<{ action_config: string }>();
      if (!nested) throw new Error('common_action_version_not_found');
      out.push(...await expandActions(
        db, lineAccountId, validateActionShape(JSON.parse(nested.action_config)),
        depth + 1, budget, stepKey, asOf,
      ));
      continue;
    }
    out.push({ ...action, id: stepKey });
  }
  return out;
}

function errorCodeOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'common_action_too_deep' || message === 'execution_plan_too_large') return message;
  if (message === 'common_action_id_missing' || message === 'common_action_version_not_found') return message;
  if (message === 'stored_action_config_invalid') return message;
  if (/^[a-z0-9_]{1,64}$/.test(message)) return message;
  return 'after_action_failed';
}

export async function processBroadcastAfterActions(
  db: D1Database,
  input: {
    broadcastId: string;
    limit?: number;
    executors?: Record<string, AutomationActionExecutor>;
    executorDependencies?: AutomationActionExecutorDependencies;
  },
): Promise<BroadcastAfterActionResult> {
  const result: BroadcastAfterActionResult = { done: 0, failed: 0, skipped: 0 };
  const limit = input.limit ?? 200;
  const broadcast = await db.prepare(
    `SELECT id, line_account_id, after_action_version_id FROM broadcasts WHERE id = ?`,
  ).bind(input.broadcastId).first<{
    id: string; line_account_id: string | null; after_action_version_id: string | null;
  }>();
  // 送信後動作の指定が無い配信は対象外。壊れた指定は送達を壊さない。
  if (!broadcast?.after_action_version_id) return result;
  const version = await loadPinnedVersion(db, broadcast.after_action_version_id);
  if (!version) return result;
  if (!broadcast.line_account_id || version.ownerAccountId !== broadcast.line_account_id) return result;
  // Keep nested action versions stable across recipients and recovery ticks.
  let plan: ActionDefinition[];
  const planRef = {scopeId: `line:${broadcast.line_account_id}`, processKind: 'broadcast_after_actions',
    subjectId: input.broadcastId, stepKey: 'plan'};
  try {
    const saved = await getWorkflowStep(db, planRef);
    if (saved) {
      plan = validateActionShape(JSON.parse(saved.input_json!));
    } else {
      const legacy = await db.prepare('SELECT MIN(created_at) AS started_at FROM broadcast_after_action_runs WHERE broadcast_id=?')
        .bind(input.broadcastId).first<{started_at:string|null}>();
      const expanded = await expandActions(
        db, broadcast.line_account_id, validateActionShape(JSON.parse(version.actionConfig)),
        0, { count: 0 }, '', legacy?.started_at,
      );
      const stampedAt = Date.now();
      await db.prepare(`INSERT OR IGNORE INTO workflow_steps
        (scope_id,process_kind,subject_id,step_key,retry_key,input_json,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'succeeded',?,?)`)
        .bind(planRef.scopeId,planRef.processKind,planRef.subjectId,planRef.stepKey,
          crypto.randomUUID(),workflowJson(expanded),stampedAt,stampedAt).run();
      const snapshot = (await getWorkflowStep(db, planRef))!;
      plan = validateActionShape(JSON.parse(snapshot.input_json!));
    }
  } catch {
    return result;
  }
  if (plan.length === 0) return result;
  const lineAccountId = broadcast.line_account_id;
  const scope = scopedFriendIds(await storedBroadcastFriendScope(db, lineAccountId));

  // 受理済みで、まだ実行し終えていない宛先だけを拾う。失敗・送達不明は
  // 最初から対象外（送達台帳の state が 'sent' の行だけ見る）。
  const targets = await db.prepare(
    `SELECT c.friend_id AS friend_id
       FROM broadcast_send_claims c
      WHERE c.broadcast_id = ? AND c.state = 'sent' AND c.friend_id IN (${scope.sql})
        AND NOT EXISTS (SELECT 1 FROM broadcast_after_action_runs running
          WHERE running.broadcast_id=c.broadcast_id AND running.friend_id=c.friend_id AND running.status='running')
        AND (
          EXISTS (SELECT 1 FROM json_each(?) planned WHERE NOT EXISTS (
            SELECT 1 FROM broadcast_after_action_runs r
            WHERE r.broadcast_id=c.broadcast_id AND r.friend_id=c.friend_id
              AND r.action_id=planned.value))
          OR EXISTS (SELECT 1 FROM broadcast_after_action_runs r
            WHERE r.broadcast_id=c.broadcast_id AND r.friend_id=c.friend_id
              AND r.status IN ('pending','failed') AND r.attempt_count < r.max_attempts)
        )
      ORDER BY c.friend_id
      LIMIT ?`,
  ).bind(input.broadcastId,...scope.bindings,JSON.stringify(plan.map(action => action.id)),limit).all<{ friend_id: string }>();

  const executors = input.executors ?? createAutomationActionExecutors(input.executorDependencies);
  for (const target of targets.results ?? []) {
    const friendId = target.friend_id;
    const owned = await db.prepare('SELECT id FROM friends WHERE id=? AND line_account_id=?').bind(friendId,lineAccountId).first();
    if (!owned) { result.skipped += 1; continue; }
    const initializedAt = jstNow();
    await db.batch(plan.map(action => db.prepare(
      `INSERT OR IGNORE INTO broadcast_after_action_runs
       (id,broadcast_id,friend_id,common_action_version_id,action_id,status,attempt_count,max_attempts,created_at,updated_at)
       SELECT ?,?,?,?,?,'pending',0,?,?,? WHERE EXISTS (SELECT 1 FROM friends WHERE id=? AND line_account_id=?)`,
    ).bind(crypto.randomUUID(),input.broadcastId,friendId,version.id,action.id,DEFAULT_MAX_ATTEMPTS,initializedAt,initializedAt,friendId,lineAccountId)));
    let stopped = false;
    for (const action of plan) {
      if (stopped) break;
      const current = await db.prepare('SELECT id FROM friends WHERE id = ? AND line_account_id = ?')
        .bind(friendId,lineAccountId).first();
      if (!current) { result.skipped += 1; break; }
      const now = jstNow();
      const claimed = await db.prepare(
        `UPDATE broadcast_after_action_runs
            SET status = 'running', attempt_count = attempt_count + 1, updated_at = ?
          WHERE broadcast_id = ? AND friend_id = ? AND action_id = ?
            AND status IN ('pending', 'failed') AND attempt_count < max_attempts`,
      ).bind(now, input.broadcastId, friendId, action.id).run();
      // done・実行中・上限到達は触らない（上限到達は人手の見直し対象として残す）。
      if (Number(claimed.meta.changes ?? 0) !== 1) {
        const row = await db.prepare(
          `SELECT status FROM broadcast_after_action_runs
            WHERE broadcast_id = ? AND friend_id = ? AND action_id = ?`,
        ).bind(input.broadcastId, friendId, action.id).first<{ status: string }>();
        if (row?.status === 'running') break;
        if (row?.status === 'failed') {
          if (action.onFailure === 'stop') stopped = true;
        }
        continue;
      }
      const executor = executors[action.type];
      if (!executor) {
        await db.prepare(
          `UPDATE broadcast_after_action_runs
              SET status = 'failed', error_code = 'unsupported_action_type', updated_at = ?
            WHERE broadcast_id = ? AND friend_id = ? AND action_id = ?`,
        ).bind(jstNow(), input.broadcastId, friendId, action.id).run();
        result.failed += 1;
        if (action.onFailure === 'stop') stopped = true;
        continue;
      }
      try {
        const context: AutomationActionContext = {
          db,
          runId: `broadcast:${input.broadcastId}`,
          lineAccountId,
          automationId: `broadcast:${input.broadcastId}`,
          automationVersionId: version.id,
          friendId,
          sourceEventId: input.broadcastId,
          inputEvent: { broadcastId: input.broadcastId },
          action,
          stepExecutionId: `${input.broadcastId}:${friendId}:${action.id}`,
          idempotencyKey: `${input.broadcastId}:${friendId}:${action.id}`,
          attemptNumber: 1,
          commonActionVersionId: version.id,
          isTest: false,
        };
        const outcome = await executor(context);
        await db.prepare(
          `UPDATE broadcast_after_action_runs
              SET status = 'done', error_code = ?, updated_at = ?
            WHERE broadcast_id = ? AND friend_id = ? AND action_id = ?`,
        ).bind(outcome?.notSent?.code ?? null, jstNow(), input.broadcastId, friendId, action.id).run();
        if (outcome?.notSent) result.skipped += 1;
        else result.done += 1;
      } catch (error) {
        await db.prepare(
          `UPDATE broadcast_after_action_runs
              SET status = 'failed', error_code = ?, updated_at = ?
            WHERE broadcast_id = ? AND friend_id = ? AND action_id = ?`,
        ).bind(errorCodeOf(error), jstNow(), input.broadcastId, friendId, action.id).run();
        result.failed += 1;
        if (action.onFailure === 'stop') stopped = true;
      }
    }
    // A terminal stop cannot make progress: close only its remaining pending actions.
    const terminalStop = await db.prepare(`SELECT action_id FROM broadcast_after_action_runs
      WHERE broadcast_id=? AND friend_id=? AND status='failed' AND attempt_count>=max_attempts`)
      .bind(input.broadcastId,friendId).all<{action_id:string}>();
    const stopIndex = plan.findIndex(action => action.onFailure==='stop'
      && terminalStop.results.some(row=>row.action_id===action.id));
    if (stopIndex>=0) await db.prepare(`UPDATE broadcast_after_action_runs
      SET status='failed',attempt_count=max_attempts,error_code='stopped_by_previous',updated_at=?
      WHERE broadcast_id=? AND friend_id=? AND status='pending'
        AND action_id IN (SELECT value FROM json_each(?))`)
      .bind(jstNow(),input.broadcastId,friendId,JSON.stringify(plan.slice(stopIndex+1).map(a=>a.id))).run();
  }
  return result;
}
