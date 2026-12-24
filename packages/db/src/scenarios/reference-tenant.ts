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

/** 照合する側の統括と店。束縛は (統括, 店)。 */
const BOUND_OWNER = '(SELECT ? AS tenant, ? AS account) own';
/** 書き込みの瞬間に、シナリオの行から読む持ち主。束縛は (シナリオの ID)。 */
const SCENARIO_OWNER = `(SELECT COALESCE(${tenantOfAccountSql('s.line_account_id')}, '${DEFAULT_TENANT_ID}') AS tenant, s.line_account_id AS account
    FROM scenarios s WHERE s.id = ?) own`;
/** 照合する ID の JSON 配列。 */
const BOUND_IDS = '?';

/** 全店共通の物と、照合する店そのものの物は、いつでも使えるので対象にしない。 */
const byAccount = (table: string) => (owner: string, ids: string) =>
  `SELECT r.id FROM ${owner} JOIN ${table} r WHERE r.id IN (SELECT value FROM json_each(${ids}))
    AND r.line_account_id IS NOT NULL AND r.line_account_id IS NOT own.account
    AND ${tenantOfAccountSql('r.line_account_id')} IS NOT own.tenant LIMIT 1`;
const byScope = (table: string, scope: string, column: string) => (owner: string, ids: string) =>
  `SELECT r.id FROM ${owner} JOIN ${table} r LEFT JOIN ${scope} s ON s.${column} = r.id
    WHERE r.id IN (SELECT value FROM json_each(${ids})) AND COALESCE(s.tenant_id, '${DEFAULT_TENANT_ID}') IS NOT own.tenant LIMIT 1`;

/** 種類ごとの表と、別の統括の物を1つ返す文。束縛は、持ち主・ID の順。 */
const RESOURCES: Record<ScenarioResourceKind, { table: string; otherTenant: (owner: string, ids: string) => string }> = {
  tag: { table: 'tags', otherTenant: byAccount('tags') },
  scenario: { table: 'scenarios', otherTenant: byAccount('scenarios') },
  template: { table: 'templates', otherTenant: byAccount('templates') },
  reminder: { table: 'reminders', otherTenant: byAccount('reminders') },
  event: { table: 'events', otherTenant: byAccount('events') },
  friend_field: { table: 'friend_fields', otherTenant: byScope('friend_fields', 'friend_field_scopes', 'field_id') },
  support_mark: { table: 'support_marks', otherTenant: byScope('support_marks', 'support_mark_scopes', 'mark_id') },
  // フォームは複数の店で使える。どの店でも使わないフォームは、持ち主を決められないので対象にしない。
  form: {
    table: 'forms',
    otherTenant: (owner, ids) => `SELECT r.id FROM ${owner} JOIN forms r WHERE r.id IN (SELECT value FROM json_each(${ids}))
          AND EXISTS (SELECT 1 FROM form_accounts fa WHERE fa.form_id = r.id)
          AND NOT EXISTS (SELECT 1 FROM form_accounts fa WHERE fa.form_id = r.id
            AND (fa.line_account_id IS own.account OR ${tenantOfAccountSql('fa.line_account_id')} IS own.tenant)) LIMIT 1`,
  },
};

/** 書き込みの文の WHERE に足す条件。確かめてから書くまでの間の変更を通さない。 */
export interface WriteCondition { sql: string; binds: readonly unknown[] }

/** 参照の持ち主。シナリオなら、書き込みの瞬間の店をシナリオの行から読む。 */
export type ScenarioReferenceOwner = { scenarioId: string } | { accountId: string | null };
const ownerOf = (owner: ScenarioReferenceOwner): { sql: string; bind: string | null } => 'scenarioId' in owner
  ? { sql: SCENARIO_OWNER, bind: owner.scenarioId }
  : { sql: `(SELECT COALESCE(${tenantOfAccountSql('p.account')}, '${DEFAULT_TENANT_ID}') AS tenant, p.account AS account FROM (SELECT ? AS account) p) own`, bind: owner.accountId };

/**
 * 友だちの店 friend と、持ち主の店 owner の統括が違うか。両方の店が分かる時だけ真にする。
 * 店が決まっていない友だちは統括を決められず、全店共通の物はどの店の友だちも使うので、どちらも含めない。
 */
export const foreignFriendSql = (friend: string, owner: string): string =>
  `${friend} IS NOT NULL AND ${owner} IS NOT NULL AND ${tenantOfAccountSql(friend)} <> ${tenantOfAccountSql(owner)}`;
/** 書き込む瞬間に、友だちが持ち主と別の統括の店へ移っていないか。同じ統括の別の店なら成り立つ。 */
export function friendOfOwnerCondition(friendId: string, owner: ScenarioReferenceOwner): WriteCondition {
  const [source, bind] = 'scenarioId' in owner
    ? ['scenarios s ON s.id = ?', owner.scenarioId] : ['(SELECT ? AS line_account_id) s', owner.accountId];
  return {
    sql: `NOT EXISTS (SELECT 1 FROM friends f JOIN ${source} WHERE f.id = ? AND ${foreignFriendSql('f.line_account_id', 's.line_account_id')})`,
    binds: [bind, friendId],
  };
}

/**
 * アクションや質問から、その友だちへそのタグ・シナリオを使えるか（isResourceInScenarioAccount と同じ決まり）。
 * 店の物はその店からだけ、全店共通のシナリオからは既定統括のどの店の物でも使える。
 */
export function ownedResourceCondition(kind: 'tag' | 'scenario', id: string, owner: ScenarioReferenceOwner, friendId: string): WriteCondition {
  const own = ownerOf(owner);
  return allConditions({
    sql: `EXISTS (SELECT 1 FROM ${own.sql} JOIN ${RESOURCES[kind].table} r ON r.id = ? WHERE r.line_account_id IS NULL
        OR r.line_account_id = own.account OR (own.account IS NULL AND ${tenantOfAccountSql('r.line_account_id')} = own.tenant))`,
    binds: [own.bind, id],
  }, friendOfOwnerCondition(friendId, owner));
}
/** その友だちへの情報欄・対応マークに、別の統括の物を使っていないか。 */
export function sameTenantResourceCondition(kind: 'friend_field' | 'support_mark', id: string, owner: ScenarioReferenceOwner, friendId: string): WriteCondition {
  const own = ownerOf(owner);
  return allConditions({ sql: `NOT EXISTS (${RESOURCES[kind].otherTenant(own.sql, BOUND_IDS)})`, binds: [own.bind, JSON.stringify([id])] },
    friendOfOwnerCondition(friendId, owner));
}

export const allConditions = (...conditions: Array<WriteCondition | null | undefined>): WriteCondition => {
  const present = conditions.filter((condition): condition is WriteCondition => Boolean(condition));
  return { sql: present.map(({ sql }) => `(${sql})`).join(' AND ') || '1', binds: present.flatMap(({ binds }) => [...binds]) };
};
/** 書き込みが0件だった時に、条件のために書かなかったのかを見分ける。 */
export const conditionHolds = async (db: D1Database, condition: WriteCondition): Promise<boolean> =>
  Boolean(await db.prepare(`SELECT 1 AS ok WHERE ${condition.sql}`).bind(...condition.binds).first());

/** シナリオが今そのタグをその友だちへ付けられるか。タグが無い時と、タグか友だちが別の統括の物になった時は成り立たない。 */
export const scenarioTagCondition = (scenarioId: string, tagId: string, friendId: string): WriteCondition => allConditions({
  sql: `EXISTS (SELECT 1 FROM tags WHERE id = ?) AND NOT EXISTS (${RESOURCES.tag.otherTenant(SCENARIO_OWNER, BOUND_IDS)})`,
  binds: [tagId, scenarioId, JSON.stringify([tagId])],
}, friendOfOwnerCondition(friendId, { scenarioId }));

/** batch の中で条件が成り立たなければ、batch 全体を失敗させて書き込みを戻す。 */
export const abortUnless = (db: D1Database, condition: WriteCondition): D1PreparedStatement =>
  db.prepare(`SELECT json(CASE WHEN ${condition.sql} THEN '{}' ELSE 'CONDITION_CHANGED' END)`).bind(...condition.binds);
/** abortUnless と同じ働きをする、書き込みの文だけの形。読みの文を混ぜられない batch で、情報欄の書き込みの前に置く。 */
export const abortFieldWriteUnless = (db: D1Database, fieldId: string, condition: WriteCondition): D1PreparedStatement =>
  db.prepare(`UPDATE friend_fields SET name = name WHERE id = ? AND json(CASE WHEN ${condition.sql} THEN '{}' ELSE 'CONDITION_CHANGED' END) IS NOT NULL`)
    .bind(fieldId, ...condition.binds);
export const isAbortedByCondition = (error: unknown): boolean => /malformed JSON/i.test(String(error));

/** 公開と同じ batch で流す照合。公開する物と、いまのきっかけのタグに、別の統括の物があれば公開ごと戻す。 */
export function scenarioReferenceGuards(db: D1Database, scenarioId: string, refs: ScenarioResourceRef[]): D1PreparedStatement[] {
  return [
    ...[...groupIds(refs)].map(([kind, ids]) => abortUnless(db, {
      sql: `NOT EXISTS (${RESOURCES[kind].otherTenant(SCENARIO_OWNER, BOUND_IDS)})`, binds: [scenarioId, JSON.stringify([...ids])],
    })),
    abortUnless(db, {
      sql: `NOT EXISTS (${RESOURCES.tag.otherTenant(SCENARIO_OWNER, '(SELECT json_group_array(tag_id) FROM scenario_triggers WHERE scenario_id = ? AND tag_id IS NOT NULL)')})`,
      binds: [scenarioId, scenarioId],
    }),
  ];
}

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

function groupIds(refs: ScenarioResourceRef[]): Map<ScenarioResourceKind, Set<string>> {
  const ids = new Map<ScenarioResourceKind, Set<string>>();
  for (const ref of refs) ids.set(ref.kind, (ids.get(ref.kind) ?? new Set<string>()).add(ref.id));
  return ids;
}

/**
 * 別の統括の物があれば、その種類を返す。
 * includeMissing なら無い物も同じ扱いにする。片方だけを断ると、別の統括にその ID があるかどうかが分かってしまう。
 */
export async function findOtherTenantResource(
  db: D1Database,
  accountId: string | null,
  refs: ScenarioResourceRef[],
  options: { includeMissing?: boolean } = {},
): Promise<ScenarioResourceKind | null> {
  const groups = groupIds(refs);
  if (groups.size === 0) return null;
  const tenant = await getScenarioOwnerTenant(db, accountId);
  for (const [kind, values] of groups) {
    const { table, otherTenant } = RESOURCES[kind];
    const ids = JSON.stringify([...values]);
    if (await db.prepare(otherTenant(BOUND_OWNER, BOUND_IDS)).bind(tenant, accountId, ids).first()) return kind;
    if (options.includeMissing
      && await db.prepare(`SELECT value FROM json_each(?) WHERE value NOT IN (SELECT id FROM ${table}) LIMIT 1`).bind(ids).first()) return kind;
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
