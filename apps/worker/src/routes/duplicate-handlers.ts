import { getReminderDraftVersion, getReminderVersionById, getScenarioById, parseReminderVersionSettings, prepareReminderDraftCreation, type ScenarioStep } from '@line-crm/db';
import type { SegmentCondition } from '@line-crm/shared';
import type { Context } from 'hono';
import { inputError } from '../lib/input-errors.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { DuplicateRefused, duplicateGuard, runDuplicateOnce, type DuplicatePlan } from '../services/duplicate-operation.js';
import { isValidIdempotencyKey } from '../services/outbound-idempotency.js';
import { prepareScenarioDuplicate, prepareScenarioStepDuplicate } from '../services/scenario-duplicate.js';
import type { Env } from '../worker-env.js';
import { readDraftSettings, validateReminderDraftReferences, validateReminderFolder, versionResponse } from './reminders-definition.js';
import { serializeScenario, serializeStep } from './scenarios-definition.js';

const badRequest = (message: string, code: string) => new DuplicateRefused(400, code, message);
const gone = () => new DuplicateRefused(410, 'duplicate_unavailable', '前に複製したものは、もう削除されています。もう一度複製すると、新しく作ります。');

function operationKey(c: Context<Env>): string {
  const key = c.req.header('Idempotency-Key');
  if (!isValidIdempotencyKey(key)) throw badRequest('操作を確認するキーがありません。画面を開き直してください', 'invalid_idempotency_key');
  return key;
}

function copyName(value: unknown, label: string): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw badRequest(`${label}を入力してください`, 'name_required');
  return name;
}

async function respond(c: Context<Env>, run: () => Promise<{ data: unknown; replayed: boolean }>): Promise<Response> {
  try {
    const { data, replayed } = await run();
    return c.json({ success: true, data }, replayed ? 200 : 201);
  } catch (error) {
    if (!(error instanceof DuplicateRefused)) throw error;
    return inputError(c, { success: false, code: error.code, error: error.message, ...error.detail }, error.status,
      error.code === 'name_required' || error.code === 'name_too_long' ? ['name'] : []);
  }
}

/** POST /api/scenarios/:id/duplicate — 停止中の別のシナリオとして、中身を全部写す。 */
export const postScenarioDuplicate = (c: Context<Env, '/api/scenarios/:id/duplicate'>) => respond(c, async () => {
  const id = c.req.param('id'), db = c.env.DB;
  const key = operationKey(c);
  const name = copyName((await c.req.json<{ name?: unknown }>()).name, 'シナリオ名');
  if (name.length > 60) throw badRequest('シナリオ名は60文字以内で入力してください', 'name_too_long');
  const source = await getScenarioById(db, id);
  if (!source) throw new DuplicateRefused(404, 'scenario_not_found', 'シナリオが見つかりません');
  const lineAccountId = source.line_account_id ?? null;
  const { resourceId, replayed } = await runDuplicateOnce(db, {
    action: `scenario_duplicate:${lineAccountId ?? ''}`, key, content: { id, name }, staff: c.get('staff'), lineAccountId,
  }, () => prepareScenarioDuplicate(db, id, name));
  const copy = await getScenarioById(db, resourceId);
  if (!copy) throw gone();
  return { data: serializeScenario(copy), replayed };
});

/** POST /api/scenarios/:id/steps/:stepId/duplicate — この通をすぐ下へ写す。 */
export const postScenarioStepDuplicate = (c: Context<Env, '/api/scenarios/:id/steps/:stepId/duplicate'>) => respond(c, async () => {
  const id = c.req.param('id'), stepId = c.req.param('stepId'), db = c.env.DB;
  const key = operationKey(c);
  const { expectedContentRevision: revision } = await c.req.json<{ expectedContentRevision?: unknown }>();
  if (!Number.isSafeInteger(revision) || Number(revision) < 1) throw badRequest('読み込んだ版の番号を指定してください', 'invalid_revision');
  const source = await getScenarioById(db, id);
  if (!source) throw new DuplicateRefused(404, 'scenario_not_found', 'シナリオが見つかりません');
  const lineAccountId = source.line_account_id ?? null;
  const { resourceId, replayed } = await runDuplicateOnce(db, {
    action: `scenario_step_duplicate:${lineAccountId ?? ''}`, key, content: { id, stepId }, staff: c.get('staff'), lineAccountId,
  }, () => prepareScenarioStepDuplicate(db, id, stepId, Number(revision)));
  const copy = await db.prepare('SELECT * FROM scenario_steps WHERE id = ? AND scenario_id = ?').bind(resourceId, id).first<ScenarioStep>();
  if (!copy) throw gone();
  return { data: serializeStep(copy), replayed };
});

/** 元の下書きを読み、別のリマインダの初版の下書きとして入れる文を用意する。 */
async function prepareReminderDuplicate(c: Context<Env>, id: string, lineAccountId: string | null, name: string): Promise<DuplicatePlan> {
  const db = c.env.DB;
  const draft = await getReminderDraftVersion(db, id);
  if (!draft) throw new DuplicateRefused(404, 'reminder_draft_not_found', '下書きが見つかりません');
  const saved = parseReminderVersionSettings(draft);
  const row = await db.prepare('SELECT leap_year_policy FROM reminders WHERE id = ?').bind(id).first<{ leap_year_policy: 'feb28' | 'mar1' | 'skip' }>();
  const parsed = readDraftSettings({ ...saved, name, leapYearPolicy: saved.leapYearPolicy ?? row?.leap_year_policy ?? 'feb28' });
  if (!parsed.ok) throw new DuplicateRefused(422, 'duplicate_source_invalid', parsed.error);
  if (parsed.value.lineAccountId !== lineAccountId) throw new DuplicateRefused(404, 'reminder_not_found', 'リマインダが見つかりません');
  const folderError = await validateReminderFolder(db, parsed.value.folderId, parsed.value.lineAccountId,
    async () => (await getVisibleLineAccountScope(db, c.get('staff'))).canSeeUnassigned);
  if (folderError) throw new DuplicateRefused(422, 'duplicate_source_invalid', folderError);
  const referenceError = await validateReminderDraftReferences(db, parsed.value, { existingConditions: [saved.targetCondition as SegmentCondition] });
  if (referenceError) throw new DuplicateRefused(422, 'duplicate_source_invalid', referenceError);
  const { versionId, statements } = prepareReminderDraftCreation(db, parsed.value);
  return {
    resourceId: versionId,
    statements: [
      duplicateGuard(db, `EXISTS (SELECT 1 FROM reminders r JOIN reminder_versions v ON v.id = r.current_draft_version_id
        WHERE r.id = ? AND r.deleted_at IS NULL AND r.line_account_id IS ? AND v.id = ? AND v.status = 'draft' AND v.updated_at = ?)`,
      [id, lineAccountId, draft.id, draft.updated_at]),
      ...statements,
    ],
  };
}

/** POST /api/reminders/:id/duplicate — 今の下書きを、別のリマインダの下書きとして写す。 */
export const postReminderDuplicate = (c: Context<Env, '/api/reminders/:id/duplicate'>) => respond(c, async () => {
  const id = c.req.param('id'), db = c.env.DB;
  const key = operationKey(c);
  const name = copyName((await c.req.json<{ name?: unknown }>()).name, 'リマインダ名');
  const source = await db.prepare('SELECT line_account_id FROM reminders WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ line_account_id: string | null }>();
  if (!source) throw new DuplicateRefused(404, 'reminder_not_found', 'リマインダが見つかりません');
  const { resourceId, replayed } = await runDuplicateOnce(db, {
    action: `reminder_duplicate:${source.line_account_id ?? ''}`, key, content: { id, name }, staff: c.get('staff'), lineAccountId: source.line_account_id,
  }, () => prepareReminderDuplicate(c, id, source.line_account_id, name));
  const version = await getReminderVersionById(db, resourceId);
  const alive = version && await db.prepare('SELECT id FROM reminders WHERE id = ? AND deleted_at IS NULL').bind(version.reminder_id).first();
  if (!version || !alive) throw gone();
  return { data: { id: version.reminder_id, ...versionResponse(version) }, replayed };
});
