import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import {
  checkScenarioMoveTarget, collectQuestionResources, extractBroadcastTemplateIds, getFolderById, jstNow, planSyncTemplateReferenceStatements, tenantOfAccountSql, validateScenarioActionReferences,
  type InheritedAction, type Scenario, type ScenarioStep,
} from '@line-crm/db';
import { DEFAULT_TENANT_ID, type SegmentCondition } from '@line-crm/shared';
import { parseQuestion } from '../features/scenarios/scenario-question/index.js';
import { validateConditionForStorage } from '../routes/scenario-condition-validation.js';
import { validateActionConfig, validateQuestionForStorage, validateStepCondition, validateStepSchedule } from '../routes/scenarios-definition.js';
import { boundStatement, DuplicateRefused, duplicateGuard, duplicateSourceChanged, type DuplicatePlan } from './duplicate-operation.js';
import { hasOtherTenantTagInFolder, hasUnusableBroadcast } from './duplicate-tenant-refs.js';
import { checkAutomatedEventBookingConfig } from './event-questions.js';
import { prepareQuestionActionsDetail, questionInheritedActions } from './question-choice-actions.js';
import { validateConditionReferences } from './segment-condition-owner.js';
import { validateTemplateMessage } from './template-message-validation.js';

/*
 * シナリオと1通の複製。
 *
 * 保管済みの対応マーク・回答フォーム・友だち情報欄を引き継ぐ根拠は、ここで DB から読んだ元の行だけ。
 * 削除済み・別の店の項目は、元に入っていても断る。検査は1通ずつ足す口と同じ関数を通す。
 */

type ActionRow = {
  hook: string; step_id: string | null; choice_index: number | null; sort_order: number;
  action_type: string; config_json: string; condition_json: string | null; repeat_on_refire: number;
};
type TriggerRow = { kind: string; tag_id: string | null };
type SourceStep = ScenarioStep & { message_bubbles_json?: string | null };

/**
 * D1 は1回のリクエストで 1,000 回まで問い合わせられる（batch は1回と数える）。
 * 認証や読み直しの分を残し、検査に使う回数の見積もりがこれを超える複製は書く前に断る。
 */
const MAX_CHECK_QUERIES = 850;

const refuse = (message: string, detail: Record<string, unknown> = {}, code = 'duplicate_source_invalid') =>
  new DuplicateRefused(422, code, message, detail);

/** 保存されている JSON を読む。壊れている条件を「条件なし」に読み替えると全員へ届くので、断る。 */
function readJson(raw: string | null | undefined, label: string): unknown {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    throw refuse(`${label}：保存されている内容を読めません。元を開いて設定し直してください。`);
  }
}

async function checkedCondition(
  db: D1Database,
  accountId: string | null,
  raw: string | null | undefined,
  label: string,
  branch?: { stepConditionType: string | null; stepConditionValue: string | null },
): Promise<string | null> {
  const saved = readJson(raw, label);
  const checked = validateConditionForStorage(saved, label);
  if (!checked.ok) throw refuse(`${label}：${checked.error}`, checked.code ? { reason: checked.reason, kind: checked.kind } : {}, checked.code);
  if (!checked.json && !branch?.stepConditionType) return null;
  const condition = checked.json ? JSON.parse(checked.json) as SegmentCondition : null;
  const result = await validateConditionReferences(db, accountId, condition, branch, { existingConditions: [condition] });
  if (!result.ok) throw refuse(`${label}：${result.error}`, { reason: result.reason, kind: result.kind }, 'CONDITION_REFERENCE_INVALID');
  if (await hasUnusableBroadcast(db, accountId, [condition])) {
    throw refuse(`${label}：条件に使っている配信が見つかりません。元を開いて選び直してください。`, { reason: 'missing', kind: 'broadcast' }, 'CONDITION_REFERENCE_INVALID');
  }
  return checked.json;
}

/** 配信方式に合う時刻の欄だけを残す。 */
function scheduleOf(mode: Scenario['delivery_mode'], step: SourceStep) {
  if (mode === 'elapsed') return { offsetDays: step.offset_days ?? 0, offsetMinutes: step.offset_minutes ?? 0 };
  if (mode === 'absolute_time') return { offsetDays: step.offset_days ?? 0, deliveryTime: step.delivery_time ?? '09:00' };
  return { delayMinutes: step.delay_minutes };
}

/** 元の1通を検査し、別の ID と番号で入れる文を返す。 */
async function copyStepStatement(
  db: D1Database,
  checks: D1Database,
  scenario: Scenario,
  step: SourceStep,
  target: { id: string; scenarioId: string; stepOrder: number; nextStepOnFalse: number | null },
  now: string,
): Promise<D1PreparedStatement> {
  const label = `${step.step_order}通目`;
  const accountId = scenario.line_account_id ?? null;
  const message = validateTemplateMessage(step.message_type, step.message_content);
  if (!message.ok) throw refuse(`${label}：${message.error}`);
  const schedule = scheduleOf(scenario.delivery_mode, step);
  const scheduleCheck = validateStepSchedule(scenario.delivery_mode ?? 'relative', schedule);
  if (!scheduleCheck.ok) throw refuse(`${label}：配信する時刻の設定が正しくありません。元の通を開いて設定し直してください。`);
  const branch = validateStepCondition(step.condition_type, step.condition_value);
  if (!branch.ok) throw refuse(`${label}：分岐の条件が正しくありません。元の通を開いて設定し直してください。`);
  const target_condition = await checkedCondition(checks, accountId, step.target_condition_json, `${label}の配信対象`, {
    stepConditionType: step.condition_type ?? null, stepConditionValue: step.condition_value ?? null,
  });

  const question = validateQuestionForStorage(readJson(step.question_json, `${label}の質問`));
  if (!question.ok) throw refuse(`${label}：${question.error}`);
  const parsed = parseQuestion(question.json);
  if (parsed) {
    const issue = await prepareQuestionActionsDetail(checks, parsed, accountId, true, 'question',
      async () => questionInheritedActions(step.question_json));
    if (issue) throw refuse(`${label}：${issue.message}`);
    if (parsed.choices.some((choice) => choice.behavior === 'action')) question.json = JSON.stringify(parsed);
  }
  if (step.message_type === 'text' && step.message_content.trim() === '' && question.json === null) {
    throw refuse(`${label}：本文または質問が入っていません。元の通に入力してから複製してください。`);
  }
  return boundStatement(db,
    `INSERT INTO scenario_steps
       (id, scenario_id, step_order, delay_minutes, message_type, message_content, message_bubbles_json,
        offset_days, offset_minutes, delivery_time, template_id, on_reach_tag_id,
        condition_type, condition_value, next_step_on_false, after_send,
        target_condition_json, question_json, is_draft, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [target.id, target.scenarioId, target.stepOrder, schedule.delayMinutes ?? 0, step.message_type, step.message_content, step.message_bubbles_json ?? null,
    schedule.offsetDays ?? null, schedule.offsetMinutes ?? null, schedule.deliveryTime ?? null, step.template_id ?? null, step.on_reach_tag_id ?? null,
    step.condition_type ?? null, step.condition_value ?? null, target.nextStepOnFalse, step.after_send === 'pause' ? 'pause' : 'continue',
    target_condition, question.json, step.is_draft ? 1 : 0, now],
  );
}

const templateIdsOf = (steps: SourceStep[]) => [...new Set(steps.flatMap((step) => [
  ...(step.template_id ? [step.template_id] : []), ...extractBroadcastTemplateIds(step.message_bubbles_json ?? null),
]))];

/**
 * 通が使うテンプレートとタグが今もあり、配信の時にも使える物であることをまとめて確かめる。
 * 店のシナリオは自分の店と全店共通の物、全店共通のシナリオは既定統括の物を使える。
 */
async function checkStepReferences(db: D1Database, scenario: Scenario, steps: SourceStep[]): Promise<void> {
  const accountId = scenario.line_account_id ?? null;
  const missing = async (table: 'templates' | 'tags', ids: string[]) => {
    if (ids.length === 0) return new Set<string>();
    const usableHere = accountId === null
      ? `${tenantOfAccountSql('r.line_account_id')} = '${DEFAULT_TENANT_ID}'` : '(r.line_account_id IS NULL OR r.line_account_id = ?)';
    const found = await db.prepare(`SELECT r.id FROM ${table} r WHERE ${usableHere} AND r.id IN (SELECT value FROM json_each(?))`)
      .bind(...(accountId === null ? [] : [accountId]), JSON.stringify(ids)).all<{ id: string }>();
    const usable = new Set(found.results.map((row) => row.id));
    return new Set(ids.filter((id) => !usable.has(id)));
  };
  const lostTemplates = await missing('templates', templateIdsOf(steps));
  const lostTags = await missing('tags', [...new Set(steps.flatMap((step) => step.on_reach_tag_id ? [step.on_reach_tag_id] : []))]);
  for (const step of steps) {
    if (templateIdsOf([step]).some((id) => lostTemplates.has(id))) throw refuse(`${step.step_order}通目：使っているテンプレートが見つかりません。元の通で選び直してください。`);
    if (step.on_reach_tag_id && lostTags.has(step.on_reach_tag_id)) throw refuse(`${step.step_order}通目：届いたときに付けるタグが見つかりません。元の通で選び直してください。`);
  }
}

/** シナリオ本体ときっかけが直接指すタグと移動先が、元の店で使えることを確かめる。 */
async function checkScenarioReferences(checks: D1Database, scenario: Scenario, triggers: TriggerRow[]): Promise<void> {
  const accountId = scenario.line_account_id ?? null;
  const tagIds = [...new Set([scenario.trigger_tag_id, ...triggers.map((trigger) => trigger.tag_id)].filter((id): id is string => Boolean(id)))];
  if (!(await validateScenarioActionReferences(checks, accountId, 'tag', { tagIds })).ok) {
    throw refuse('開始のきっかけ：使っているタグが見つかりません。元のシナリオで選び直してください。');
  }
  if (scenario.on_complete_scenario_id && !(await checkScenarioMoveTarget(checks, scenario.id, scenario.on_complete_scenario_id)).ok) {
    throw refuse('「別のシナリオへ移動」の移動先が見つかりません。元のシナリオで選び直してください。');
  }
}

/** フォルダは送信に関わらないので、使えない時は複製を断らず未分類にする。 */
async function usableFolderId(checks: D1Database, scenario: Scenario): Promise<string | null> {
  if (!scenario.folder_id) return null;
  const folder = await getFolderById(checks, scenario.folder_id);
  return folder?.kind === 'scenario' && (folder.account_id === null || folder.account_id === (scenario.line_account_id ?? null)) ? folder.id : null;
}

/** 読んだ時の版のまま、権限を確かめた店に書けることを、書き込みの先頭で照合する。 */
const sourceGuard = (db: D1Database, scenario: Scenario, accountId: string | null) => duplicateGuard(db,
  'EXISTS (SELECT 1 FROM scenarios WHERE id = ? AND content_revision = ? AND line_account_id IS ?)',
  [scenario.id, scenario.content_revision, accountId]);

/**
 * シナリオ全体を、停止中の別のシナリオとして写す文を用意する。
 * accountId は権限を確かめた店。参照の検査は、読んだ行を控える checks で行う。
 */
export async function prepareScenarioDuplicate(db: D1Database, checks: D1Database, sourceId: string, accountId: string | null, name: string): Promise<DuplicatePlan> {
  const [scenarioRows, stepRows, triggerRows, actionRows] = await db.batch<unknown>([
    db.prepare('SELECT * FROM scenarios WHERE id = ?').bind(sourceId),
    db.prepare('SELECT * FROM scenario_steps WHERE scenario_id = ? ORDER BY step_order').bind(sourceId),
    db.prepare('SELECT kind, tag_id FROM scenario_triggers WHERE scenario_id = ? ORDER BY kind, created_at, id').bind(sourceId),
    db.prepare(`SELECT hook, step_id, choice_index, sort_order, action_type, config_json, condition_json, repeat_on_refire
      FROM scenario_actions WHERE scenario_id = ? ORDER BY hook, step_id, choice_index, sort_order, id`).bind(sourceId),
  ]);
  const scenario = scenarioRows.results[0] as Scenario | undefined;
  if (!scenario || (scenario.line_account_id ?? null) !== accountId) throw duplicateSourceChanged();
  const steps = stepRows.results as SourceStep[];
  const triggers = triggerRows.results as TriggerRow[];
  const actions = actionRows.results as ActionRow[];

  const actionConfigs = new Map<string, unknown>();
  for (const action of actions) actionConfigs.set(`${action.action_type}:${action.config_json}`, readJson(action.config_json, 'アクション'));
  const perConfig = (config: unknown) => 8 + ((config as { tagIds?: unknown[] } | null)?.tagIds?.length ?? 0);
  // 条件に配信があると、送った店を確かめる問い合わせが1回増える。
  const conditionCost = (raw: string | null | undefined) => !raw ? 0 : raw.includes('broadcast_link_clicked') ? 2 : 1;
  const questionCost = (raw: string | null | undefined) => raw ? 1 + new Set(collectQuestionResources(parseQuestion(raw)).map((ref) => ref.kind)).size : 0;
  const estimate = triggers.length + templateIdsOf(steps).length * 2
    + actions.reduce((sum, action) => sum + conditionCost(action.condition_json), 0)
    + [...actionConfigs.values()].reduce<number>((sum, config) => sum + perConfig(config), 0)
    + steps.reduce((sum, step) => sum + 1 + conditionCost(step.target_condition_json) + questionCost(step.question_json) + questionInheritedActions(step.question_json).reduce((n, item) => n + 1 + perConfig(item.config), 0), 0);
  if (estimate > MAX_CHECK_QUERIES) {
    throw refuse('通やアクションの数が多すぎるため、1回で複製できません。元を分けてから複製してください。', {}, 'duplicate_too_large');
  }

  if (scenario.on_complete_mode === 'move' && !scenario.on_complete_scenario_id) {
    throw refuse('「別のシナリオへ移動」の移動先がありません。元のシナリオで選び直してください。');
  }
  const audience = await checkedCondition(checks, accountId, scenario.audience_condition_json, 'シナリオの配信対象');
  await checkScenarioReferences(checks, scenario, triggers);
  const folderId = await usableFolderId(checks, scenario);
  await checkStepReferences(checks, scenario, steps);

  const copyId = crypto.randomUUID();
  const now = jstNow();
  const statements: D1PreparedStatement[] = [
    sourceGuard(db, scenario, accountId),
    boundStatement(db,
      `INSERT INTO scenarios
         (id, name, description, trigger_type, trigger_tag_id, is_active, delivery_mode, line_account_id, folder_id,
          allow_concurrent, audience_condition_json, on_complete_mode, on_complete_scenario_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [copyId, name, scenario.description, scenario.trigger_type, scenario.trigger_tag_id, scenario.delivery_mode ?? 'relative', accountId,
      folderId, scenario.allow_concurrent ?? 1, audience, scenario.on_complete_mode ?? 'pause', scenario.on_complete_scenario_id ?? null, now, now]),
  ];

  const stepIds = new Map(steps.map((step) => [step.id, crypto.randomUUID()]));
  for (const step of steps) {
    statements.push(await copyStepStatement(db, checks, scenario, step, {
      id: stepIds.get(step.id)!, scenarioId: copyId, stepOrder: step.step_order, nextStepOnFalse: step.next_step_on_false ?? null,
    }, now));
  }

  for (const trigger of triggers) {
    statements.push(db.prepare('INSERT INTO scenario_triggers (id, scenario_id, kind, tag_id) VALUES (?, ?, ?, ?)')
      .bind(crypto.randomUUID(), copyId, trigger.kind, trigger.tag_id));
  }

  for (const [key, config] of actionConfigs) {
    const actionType = key.slice(0, key.indexOf(':'));
    const shape = validateActionConfig(actionType, config);
    if (!shape.ok) throw refuse(`アクション：${shape.error}`);
    const inherited: InheritedAction[] = [{ actionType, config }];
    const reference = await validateScenarioActionReferences(checks, accountId, actionType, config, async () => inherited);
    if (!reference.ok) throw refuse(`アクション：${reference.issue.message}`);
    const folderId = actionType === 'tag' ? (config as { folderId?: unknown } | null)?.folderId : null;
    if (typeof folderId === 'string' && folderId && await hasOtherTenantTagInFolder(checks, accountId, folderId)) {
      throw refuse('アクション：タグのフォルダが見つかりません。選び直してください。');
    }
    if (actionType === 'event_booking') {
      const answers = await checkAutomatedEventBookingConfig(checks, config, 'config');
      if (!answers.ok) throw refuse(`アクション：${answers.message}`);
    }
  }
  for (const action of actions) {
    const stepId = action.step_id === null ? null : stepIds.get(action.step_id);
    // 通が消えて残ったアクションは、動く場所が無いので写さない。
    if (stepId === undefined) continue;
    statements.push(boundStatement(db,
      `INSERT INTO scenario_actions
         (id, scenario_id, hook, step_id, choice_index, sort_order, action_type, config_json, condition_json, repeat_on_refire)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), copyId, action.hook, stepId, action.choice_index, action.sort_order, action.action_type, action.config_json,
      await checkedCondition(checks, accountId, action.condition_json, 'アクションの実行'), action.repeat_on_refire]));
  }
  statements.push(...await planSyncTemplateReferenceStatements(db, 'scenario', copyId, templateIdsOf(steps)));
  return { resourceId: copyId, statements };
}

/** 1通を同じシナリオのすぐ下へ写し、後ろの番号と分岐先を一緒にずらす文を用意する。 */
export async function prepareScenarioStepDuplicate(
  db: D1Database,
  checks: D1Database,
  scenarioId: string,
  accountId: string | null,
  stepId: string,
  expectedRevision: number,
): Promise<DuplicatePlan> {
  const [scenarioRows, stepRows] = await db.batch<unknown>([
    db.prepare('SELECT * FROM scenarios WHERE id = ?').bind(scenarioId),
    db.prepare('SELECT * FROM scenario_steps WHERE scenario_id = ? ORDER BY step_order').bind(scenarioId),
  ]);
  const scenario = scenarioRows.results[0] as Scenario | undefined;
  const steps = stepRows.results as SourceStep[];
  const source = steps.find((step) => step.id === stepId);
  if (!scenario || (scenario.line_account_id ?? null) !== accountId || !source || scenario.content_revision !== expectedRevision) throw duplicateSourceChanged();
  await checkStepReferences(checks, scenario, [source]);

  const moved = steps.filter((step) => step.step_order > source.step_order);
  const movedIds = JSON.stringify(moved.map((step) => step.id));
  const movedOrders = moved.map((step) => step.step_order);
  const next = source.next_step_on_false ?? null;
  const copyId = crypto.randomUUID();
  const insert = await copyStepStatement(db, checks, scenario, source, {
    id: copyId, scenarioId, stepOrder: source.step_order + 1,
    nextStepOnFalse: next !== null && movedOrders.includes(next) ? next + 1 : next,
  }, jstNow());
  return {
    resourceId: copyId,
    statements: [
      sourceGuard(db, scenario, accountId),
      // UNIQUE(scenario_id, step_order) に当たらないよう、いったん負の番号へ逃がしてから1つ後ろへ置く。
      db.prepare('UPDATE scenario_steps SET step_order = -1 - step_order WHERE scenario_id = ? AND id IN (SELECT value FROM json_each(?))').bind(scenarioId, movedIds),
      db.prepare('UPDATE scenario_steps SET step_order = -step_order WHERE scenario_id = ? AND id IN (SELECT value FROM json_each(?))').bind(scenarioId, movedIds),
      db.prepare('UPDATE scenario_steps SET next_step_on_false = next_step_on_false + 1 WHERE scenario_id = ? AND next_step_on_false IN (SELECT value FROM json_each(?))')
        .bind(scenarioId, JSON.stringify(movedOrders)),
      insert,
      db.prepare('UPDATE scenarios SET content_revision = content_revision + 1 WHERE id = ?').bind(scenarioId),
    ],
  };
}
