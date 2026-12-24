import { DEFAULT_TENANT_ID } from '@line-crm/shared';

/*
 * シナリオが指す物が、同じ統括の物か。
 *
 * 全店共通のシナリオは既定統括の物として扱い、既定統括のどの店の物でも使える。
 * 別の統括の物は保存・公開・実行のどこでも使わない。
 * ここは「別の統括の物があるか」だけを見る。無い・消された・別の店の物の扱いは、呼ぶ側の決まりに任せる。
 */

/** 持ち主の店から統括を求める SQL。店の指定が無い行は既定統括、店の行が消えていれば NULL。 */
export const tenantOfAccountSql = (account: string): string =>
  `CASE WHEN ${account} IS NULL THEN '${DEFAULT_TENANT_ID}'
        ELSE (SELECT COALESCE(a.tenant_id, '${DEFAULT_TENANT_ID}') FROM line_accounts a WHERE a.id = ${account}) END`;

/** シナリオの持ち主の統括。店の指定が無ければ既定統括。 */
export async function getScenarioOwnerTenant(db: D1Database, accountId: string | null): Promise<string> {
  if (accountId === null) return DEFAULT_TENANT_ID;
  const row = await db.prepare('SELECT tenant_id FROM line_accounts WHERE id = ?').bind(accountId).first<{ tenant_id: string | null }>();
  return row?.tenant_id ?? DEFAULT_TENANT_ID;
}

export type ScenarioResourceKind =
  'tag' | 'scenario' | 'template' | 'reminder' | 'event' | 'friend_field' | 'support_mark' | 'form';
export interface ScenarioResourceRef { kind: ScenarioResourceKind; id: string }

const LABELS: Record<ScenarioResourceKind, string> = {
  tag: 'タグ', scenario: 'シナリオ', template: 'テンプレート', reminder: 'リマインダ',
  event: 'イベント', friend_field: '友だち情報欄', support_mark: '対応マーク', form: '回答フォーム',
};

/** 照合する側の統括と店。どの文も、束縛は (統括, 店, ID の配列) の順にそろえる。 */
const OWNER = '(SELECT ? AS tenant, ? AS account) own';
/** 全店共通の物と、照合する店そのものの物は、いつでも使えるので対象にしない。 */
const byAccount = (table: string) =>
  `SELECT r.id FROM ${OWNER} JOIN ${table} r WHERE r.id IN (SELECT value FROM json_each(?))
    AND r.line_account_id IS NOT NULL AND r.line_account_id IS NOT own.account
    AND ${tenantOfAccountSql('r.line_account_id')} IS NOT own.tenant LIMIT 1`;
const byScope = (table: string, scope: string, column: string) =>
  `SELECT r.id FROM ${OWNER} JOIN ${table} r LEFT JOIN ${scope} s ON s.${column} = r.id
    WHERE r.id IN (SELECT value FROM json_each(?)) AND COALESCE(s.tenant_id, '${DEFAULT_TENANT_ID}') IS NOT own.tenant LIMIT 1`;

/** 別の統括の物を1つ返す。 */
const OTHER_TENANT_SQL: Record<ScenarioResourceKind, string> = {
  tag: byAccount('tags'),
  scenario: byAccount('scenarios'),
  template: byAccount('templates'),
  reminder: byAccount('reminders'),
  event: byAccount('events'),
  friend_field: byScope('friend_fields', 'friend_field_scopes', 'field_id'),
  support_mark: byScope('support_marks', 'support_mark_scopes', 'mark_id'),
  // フォームは複数の店で使える。どの店でも使わないフォームは、持ち主を決められないので対象にしない。
  form: `SELECT r.id FROM ${OWNER} JOIN forms r WHERE r.id IN (SELECT value FROM json_each(?))
          AND EXISTS (SELECT 1 FROM form_accounts fa WHERE fa.form_id = r.id)
          AND NOT EXISTS (SELECT 1 FROM form_accounts fa WHERE fa.form_id = r.id
            AND (fa.line_account_id IS own.account OR ${tenantOfAccountSql('fa.line_account_id')} IS own.tenant)) LIMIT 1`,
};

/** 別の統括の物を指している。ID の有無を教えないよう、文は「見つからない」と同じにする。 */
export class ScenarioReferenceTenantError extends Error {
  readonly userMessage: string;
  constructor(readonly kind: ScenarioResourceKind) {
    super('SCENARIO_REFERENCE_UNAVAILABLE');
    this.userMessage = scenarioResourceMissingMessage(kind);
  }
}

export const scenarioResourceMissingMessage = (kind: ScenarioResourceKind): string =>
  `${LABELS[kind]}が見つかりません。選び直してください。`;

/** 別の統括の物があれば、その種類を返す。 */
export async function findOtherTenantResource(
  db: D1Database,
  accountId: string | null,
  refs: ScenarioResourceRef[],
): Promise<ScenarioResourceKind | null> {
  const ids = new Map<ScenarioResourceKind, Set<string>>();
  for (const ref of refs) ids.set(ref.kind, (ids.get(ref.kind) ?? new Set<string>()).add(ref.id));
  if (ids.size === 0) return null;
  const tenant = await getScenarioOwnerTenant(db, accountId);
  for (const [kind, values] of ids) {
    if (await db.prepare(OTHER_TENANT_SQL[kind]).bind(tenant, accountId, JSON.stringify([...values])).first()) return kind;
  }
  return null;
}

const idsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter((id): id is string => typeof id === 'string' && id !== '');

/** アクションの設定が指す物。共通情報は友だちの店の値だけを使うので、ここでは集めない。 */
export function collectActionResources(actionType: string, config: unknown): ScenarioResourceRef[] {
  const c = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>;
  const refs = (kind: ScenarioResourceKind, value: unknown) => idsOf(value).map((id) => ({ kind, id }));
  switch (actionType) {
    case 'tag': return refs('tag', c.tagIds);
    case 'scenario': return refs('scenario', c.scenarioId);
    case 'send_template': return refs('template', c.templateId);
    case 'reminder': return refs('reminder', c.reminderId);
    case 'event_booking': return refs('event', c.eventId);
    case 'friend_field': return refs('friend_field', c.fieldId);
    case 'support_mark': return refs('support_mark', c.markId);
    default: return [];
  }
}

type QuestionLike = { choices?: unknown };

/** 質問の選択肢が直接指す物と、選択肢に付けたアクションが指す物。 */
export function collectQuestionResources(question: QuestionLike | null | undefined): ScenarioResourceRef[] {
  if (!Array.isArray(question?.choices)) return [];
  return question.choices.flatMap((raw: unknown) => {
    const choice = (raw && typeof raw === 'object' ? raw : {}) as {
      behavior?: unknown; addTagIds?: unknown; removeTagIds?: unknown; formId?: unknown;
      field?: { fieldId?: unknown } | null; scenario?: { scenarioId?: unknown } | null; actions?: unknown;
    };
    const refs: ScenarioResourceRef[] = [
      ...[...idsOf(choice.addTagIds), ...idsOf(choice.removeTagIds)].map((id) => ({ kind: 'tag' as const, id })),
      ...idsOf(choice.field?.fieldId).map((id) => ({ kind: 'friend_field' as const, id })),
    ];
    // 動きに使われる物だけを見る。選び直す前の値が残っていても、保存を止めない。
    if (choice.behavior === 'scenario') refs.push(...idsOf(choice.scenario?.scenarioId).map((id) => ({ kind: 'scenario' as const, id })));
    if (choice.behavior === 'form') refs.push(...idsOf(choice.formId).map((id) => ({ kind: 'form' as const, id })));
    if (choice.behavior === 'action' && Array.isArray(choice.actions)) {
      for (const action of choice.actions as Array<{ actionType?: unknown; config?: unknown }>) {
        refs.push(...collectActionResources(String(action?.actionType ?? ''), action?.config));
      }
    }
    return refs;
  });
}
