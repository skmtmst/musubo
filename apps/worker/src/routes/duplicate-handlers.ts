import { findOtherTenantResource, getReminderDraftVersion, getReminderPublishedVersion, getReminderVersionById, getScenarioById, jstNow, parseReminderVersionSettings, prepareReminderDraftCreation, type ScenarioStep } from '@line-crm/db';
import type { Context } from 'hono';
import { inputError } from '../lib/input-errors.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { boundStatement, DuplicateRefused, duplicateGuard, duplicateSourceChanged, runDuplicateOnce, type DuplicatePlan } from '../services/duplicate-operation.js';
import { hasUnusableBroadcast } from '../services/duplicate-tenant-refs.js';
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

/** 送り直しの時も、作った物が今ある店を確かめる。移った先の店の中身は返さない。 */
async function assertCopyVisible(c: Context<Env>, lineAccountId: string | null): Promise<void> {
  await authorizedAccount(c, lineAccountId).catch((error: unknown) => {
    if (!(error instanceof DuplicateRefused)) throw error;
    throw new DuplicateRefused(404, 'duplicate_unavailable', '前に複製したものは、いまの担当の店では開けません。一覧を読み直して確かめてください。');
  });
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
  await assertCopyVisible(c, copy.line_account_id ?? null);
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
  const [copy, owner] = await Promise.all([
    db.prepare('SELECT * FROM scenario_steps WHERE id = ? AND scenario_id = ?').bind(resourceId, id).first<ScenarioStep>(),
    getScenarioById(db, id),
  ]);
  if (!copy || !owner) throw gone();
  await assertCopyVisible(c, owner.line_account_id ?? null);
  return { data: serializeStep(copy), replayed };
});

/** 写す元の版。書きかけの下書きがあれば下書き、無ければ公開した版。 */
async function reminderSourceVersion(db: D1Database, id: string) {
  const draft = await getReminderDraftVersion(db, id);
  return draft ?? await getReminderPublishedVersion(db, id);
}

/** 元の版を読み、別のリマインダの初版の下書きとして入れる文を用意する。 */
async function prepareReminderDuplicate(c: Context<Env>, checks: D1Database, id: string, lineAccountId: string | null, name: string): Promise<DuplicatePlan> {
  const db = c.env.DB;
  const version = await reminderSourceVersion(db, id);
  if (!version) throw new DuplicateRefused(404, 'reminder_draft_not_found', 'このリマインダには複製できる内容がまだありません。編集画面で一度保存してから、もう一度複製してください。');
  const saved = parseReminderVersionSettings(version);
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
  if (await hasUnusableBroadcast(checks, lineAccountId, reminderConditions(parsed.value))) {
    throw new DuplicateRefused(422, 'duplicate_source_invalid', '条件に使っている配信が見つかりません。元のリマインダを開いて選び直してください。');
  }
  if (parsed.value.triggerFieldId && await findOtherTenantResource(checks, lineAccountId, [{ kind: 'friend_field', id: parsed.value.triggerFieldId }])) {
    throw new DuplicateRefused(422, 'duplicate_source_invalid', '基準日に使う友だち情報欄が見つかりません');
  }
  const { reminderId, versionId, statements } = prepareReminderDraftCreation(db, parsed.value);
  // 設定は版の行の1つの列にまとめて入る。行に入る値の合計が上限を超えるなら、書く前に断る。
  const now = jstNow();
  boundStatement(db, 'SELECT ?, ?, ?, ?, ?, ?, ?', [versionId, reminderId, 1, 'draft', JSON.stringify(parsed.value), now, now]);
  return {
    resourceId: versionId,
    origin: version.status === 'published' ? 'published' : 'draft',
    statements: [
      duplicateGuard(db, `EXISTS (SELECT 1 FROM reminders r JOIN reminder_versions v ON v.id = ?
        WHERE r.id = ? AND r.deleted_at IS NULL AND r.line_account_id IS ? AND v.status = ? AND v.updated_at = ?
          AND v.id = COALESCE((SELECT d.id FROM reminder_versions d WHERE d.id = r.current_draft_version_id AND d.status = 'draft'), r.current_published_version_id))`,
      [version.id, id, lineAccountId, version.status, version.updated_at]),
      ...statements,
    ],
  };
}

/** POST /api/reminders/:id/duplicate — 今の下書き（無ければ公開した内容）を、別のリマインダの下書きとして写す。 */
export const postReminderDuplicate = (c: Context<Env, '/api/reminders/:id/duplicate'>) => respond(c, async () => {
  const id = c.req.param('id'), db = c.env.DB;
  const key = operationKey(c);
  const name = copyName((await c.req.json<{ name?: unknown }>()).name, 'リマインダ名');
  const source = await db.prepare('SELECT line_account_id FROM reminders WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ line_account_id: string | null }>();
  if (!source) throw new DuplicateRefused(404, 'reminder_not_found', 'リマインダが見つかりません');
  const lineAccountId = await authorizedAccount(c, source.line_account_id);
  const { resourceId, origin, replayed } = await runDuplicateOnce(db, {
    kind: 'reminder', key, content: { id, name }, staff: c.get('staff'), lineAccountId,
  }, (checks) => prepareReminderDuplicate(c, checks, id, lineAccountId, name));
  const version = await getReminderVersionById(db, resourceId);
  const copy = version && await db.prepare('SELECT line_account_id FROM reminders WHERE id = ? AND deleted_at IS NULL').bind(version.reminder_id).first<{ line_account_id: string | null }>();
  if (!version || !copy) throw gone();
  await assertCopyVisible(c, copy.line_account_id);
  const copied = versionResponse(version);
  const original = await reminderSourceVersion(db, id);
  const folderCleared = Boolean(original && parseReminderVersionSettings(original).folderId) && !copied.settings.folderId;
  return { data: { id: version.reminder_id, ...copied, folderCleared, copiedFrom: origin }, replayed };
});
