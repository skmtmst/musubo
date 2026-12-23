import { getReminderDraftVersion, getReminderVersionById, getScenarioById, parseReminderVersionSettings, prepareReminderDraftCreation, type ScenarioStep } from '@line-crm/db';
import type { Context } from 'hono';
import { inputError } from '../lib/input-errors.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { boundStatement, DuplicateRefused, duplicateGuard, duplicateSourceChanged, runDuplicateOnce, type DuplicatePlan } from '../services/duplicate-operation.js';
import { isValidIdempotencyKey } from '../services/outbound-idempotency.js';
import { prepareScenarioDuplicate, prepareScenarioStepDuplicate } from '../services/scenario-duplicate.js';
import type { Env } from '../worker-env.js';
import { readDraftSettings, reminderConditions, validateReminderDraftReferences, validateReminderFolder, versionResponse } from './reminders-definition.js';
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

/** この人が扱える店だけを、複製の間ずっと使う店として返す。 */
async function authorizedAccount(c: Context<Env>, lineAccountId: string | null): Promise<string | null> {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  if (lineAccountId === null ? scope.canSeeUnassigned : scope.ids.includes(lineAccountId)) return lineAccountId;
  throw new DuplicateRefused(404, 'duplicate_source_not_found', '複製する元が見つかりません');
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
  const lineAccountId = await authorizedAccount(c, source.line_account_id ?? null);
  const { resourceId, replayed } = await runDuplicateOnce(db, {
    kind: 'scenario', key, content: { id, name }, staff: c.get('staff'), lineAccountId,
  }, (checks) => prepareScenarioDuplicate(db, checks, id, lineAccountId, name));
  const copy = await getScenarioById(db, resourceId);
  if (!copy) throw gone();
  return { data: { ...serializeScenario(copy), folderCleared: Boolean(source.folder_id) && !copy.folder_id }, replayed };
});

/** POST /api/scenarios/:id/steps/:stepId/duplicate — この通をすぐ下へ写す。 */
export const postScenarioStepDuplicate = (c: Context<Env, '/api/scenarios/:id/steps/:stepId/duplicate'>) => respond(c, async () => {
  const id = c.req.param('id'), stepId = c.req.param('stepId'), db = c.env.DB;
  const key = operationKey(c);
  const { expectedContentRevision: revision } = await c.req.json<{ expectedContentRevision?: unknown }>();
  if (!Number.isSafeInteger(revision) || Number(revision) < 1) throw badRequest('読み込んだ版の番号を指定してください', 'invalid_revision');
  const source = await getScenarioById(db, id);
  if (!source) throw new DuplicateRefused(404, 'scenario_not_found', 'シナリオが見つかりません');
  const lineAccountId = await authorizedAccount(c, source.line_account_id ?? null);
  const { resourceId, replayed } = await runDuplicateOnce(db, {
    kind: 'scenario_step', key, content: { id, stepId }, staff: c.get('staff'), lineAccountId,
  }, (checks) => prepareScenarioStepDuplicate(db, checks, id, lineAccountId, stepId, Number(revision)));
  const copy = await db.prepare('SELECT * FROM scenario_steps WHERE id = ? AND scenario_id = ?').bind(resourceId, id).first<ScenarioStep>();
  if (!copy) throw gone();
  return { data: serializeStep(copy), replayed };
});

/** 元の下書きを読み、別のリマインダの初版の下書きとして入れる文を用意する。 */
async function prepareReminderDuplicate(c: Context<Env>, checks: D1Database, id: string, lineAccountId: string | null, name: string): Promise<DuplicatePlan> {
  const db = c.env.DB;
  const draft = await getReminderDraftVersion(db, id);
  if (!draft) throw new DuplicateRefused(404, 'reminder_draft_not_found', '下書きが見つかりません');
  const saved = parseReminderVersionSettings(draft);
  const row = await checks.prepare('SELECT leap_year_policy FROM reminders WHERE id = ?').bind(id).first<{ leap_year_policy: 'feb28' | 'mar1' | 'skip' }>();
  const parsed = readDraftSettings({ ...saved, name, leapYearPolicy: saved.leapYearPolicy ?? row?.leap_year_policy ?? 'feb28' });
  if (!parsed.ok) throw new DuplicateRefused(422, 'duplicate_source_invalid', parsed.error);
  if (parsed.value.lineAccountId !== lineAccountId) throw duplicateSourceChanged();
  const folderError = await validateReminderFolder(checks, parsed.value.folderId, parsed.value.lineAccountId,
    async () => (await getVisibleLineAccountScope(db, c.get('staff'))).canSeeUnassigned);
  // フォルダは送信に関わらないので、使えない時は複製を断らず未分類にする。
  if (folderError) parsed.value.folderId = null;
  const referenceError = await validateReminderDraftReferences(checks, parsed.value, { existingConditions: reminderConditions(saved) });
  if (referenceError) throw new DuplicateRefused(422, 'duplicate_source_invalid', referenceError);
  // 設定は1つの列にまとめて入る。1行の上限を超える下書きは、書く前に断る。
  boundStatement(db, 'SELECT ?', [JSON.stringify(parsed.value)]);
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
  const lineAccountId = await authorizedAccount(c, source.line_account_id);
  const { resourceId, replayed } = await runDuplicateOnce(db, {
    kind: 'reminder', key, content: { id, name }, staff: c.get('staff'), lineAccountId,
  }, (checks) => prepareReminderDuplicate(c, checks, id, lineAccountId, name));
  const version = await getReminderVersionById(db, resourceId);
  const alive = version && await db.prepare('SELECT id FROM reminders WHERE id = ? AND deleted_at IS NULL').bind(version.reminder_id).first();
  if (!version || !alive) throw gone();
  const copied = versionResponse(version);
  const draft = await getReminderDraftVersion(db, id);
  const folderCleared = Boolean(draft && parseReminderVersionSettings(draft).folderId) && !copied.settings.folderId;
  return { data: { id: version.reminder_id, ...copied, folderCleared }, replayed };
});
