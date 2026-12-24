import type { D1Database } from '@cloudflare/workers-types';
import { selectCompoundParts, type CompoundPart } from '@line-crm/db/src/compound-select.js';
import { DEFAULT_TENANT_ID, type SegmentCondition, type SegmentRule } from '@line-crm/shared';

/**
 * 絞り込み条件木・分岐条件に含まれる参照 ID の所有境界と空の会員ランク ID を検査する。
 *
 * 「〜を持っていない」（tag_not_exists / tag_not_all / support_mark exclude /
 * friend_field not_exists / scenario_state not_subscribed 等）に別アカウントの
 * ID や削除済みの ID が入ると、全員に一致して誤配信へ広がる。
 *
 * 保存口・公開口・予約口・確認口・送信口からこの 1 か所を呼び、
 * 条件の数が増えても SQL の往復は 1 回で済ませる（D1 の上限に合わせて文は分ける）。
 */

export type ConditionReferenceKind =
  | 'tag'
  | 'member_tier'
  | 'support_mark'
  | 'friend_field'
  | 'scenario'
  | 'form'
  | 'broadcast';

const KIND_LABELS: Record<ConditionReferenceKind, string> = {
  tag: 'タグ',
  member_tier: '会員ランク',
  support_mark: '対応マーク',
  friend_field: '友だち情報欄',
  scenario: 'シナリオ',
  form: '回答フォーム',
  broadcast: '配信',
};

export type ConditionReferenceIssueReason = 'empty' | 'missing' | 'cross_account' | 'archived';

export type ConditionReferenceFailure = {
  ok: false;
  reason: ConditionReferenceIssueReason;
  kind: ConditionReferenceKind;
  error: string;
  ids: string[];
};

export type ConditionReferenceValidationResult =
  | { ok: true }
  | ConditionReferenceFailure;

export type ExtraConditionRefs = {
  stepConditionType?: string | null;
  stepConditionValue?: string | null;
};

export type ValidateConditionOptions = {
  /**
   * 更新前の条件（または遅延取得関数）。
   * すでに条件へ入っていた同一アカウントの保管（アーカイブ）済み項目（対応マーク・回答フォーム・友だち情報欄）は、
   * 別の箇所を直す保存・公開・送信でもそのまま通す。新しく条件へ足された保管済み項目は断る。
   */
  existingConditions?:
    | Array<SegmentCondition | null | undefined>
    | (() => Promise<Array<SegmentCondition | null | undefined>> | Array<SegmentCondition | null | undefined>);
  /** 件数集計など保存を伴わない読み取り口で、同一アカウントの保管済み項目の集計を許すか。 */
  allowArchived?: boolean;
};

export type CollectedConditionRefs = Record<ConditionReferenceKind, string[]> & {
  emptyMemberTier: boolean;
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 条件木（入れ子の groups 含む）とステップ分岐条件から、すべての参照 ID を種別ごとに集める。 */
export function collectConditionReferenceIds(
  condition: SegmentCondition | null | undefined,
  extra?: ExtraConditionRefs,
): CollectedConditionRefs {
  const sets: Record<ConditionReferenceKind, Set<string>> = {
    tag: new Set(),
    member_tier: new Set(),
    support_mark: new Set(),
    friend_field: new Set(),
    scenario: new Set(),
    form: new Set(),
    broadcast: new Set(),
  };
  let emptyMemberTier = false;

  const visitRule = (rule: SegmentRule) => {
    switch (rule.type) {
      case 'tag_exists':
      case 'tag_not_exists': {
        if (typeof rule.value === 'string' && rule.value.trim() !== '') {
          sets.tag.add(rule.value);
        }
        break;
      }
      case 'tag_all':
      case 'tag_not_all': {
        if (Array.isArray(rule.value)) {
          for (const id of rule.value) {
            if (typeof id === 'string' && id.trim() !== '') sets.tag.add(id);
          }
        }
        break;
      }
      case 'member_tier': {
        if (typeof rule.value !== 'string' || rule.value.trim() === '') {
          emptyMemberTier = true;
        } else {
          sets.member_tier.add(rule.value.trim());
        }
        break;
      }
      case 'support_mark': {
        const obj = asObject(rule.value);
        if (obj && Array.isArray(obj.markIds)) {
          for (const id of obj.markIds) {
            if (typeof id === 'string' && id.trim() !== '') sets.support_mark.add(id);
          }
        }
        break;
      }
      case 'friend_field': {
        const obj = asObject(rule.value);
        if (obj && typeof obj.fieldId === 'string' && obj.fieldId.trim() !== '') {
          sets.friend_field.add(obj.fieldId);
        }
        break;
      }
      case 'scenario_subscribed': {
        if (typeof rule.value === 'string' && rule.value.trim() !== '') {
          sets.scenario.add(rule.value);
        }
        break;
      }
      case 'scenario_state': {
        const obj = asObject(rule.value);
        if (obj && typeof obj.scenarioId === 'string' && obj.scenarioId.trim() !== '') {
          sets.scenario.add(obj.scenarioId);
        }
        break;
      }
      case 'form_answered': {
        if (typeof rule.value === 'string' && rule.value.trim() !== '') {
          sets.form.add(rule.value);
        }
        break;
      }
      case 'broadcast_link_clicked': {
        const obj = asObject(rule.value);
        if (obj && typeof obj.broadcastId === 'string' && obj.broadcastId.trim() !== '') {
          sets.broadcast.add(obj.broadcastId.trim());
        }
        break;
      }
      default:
        break;
    }
  };

  const visit = (node: SegmentCondition | null | undefined) => {
    if (!node) return;
    for (const rule of node.rules ?? []) visitRule(rule);
    for (const group of node.groups ?? []) visit(group);
  };
  visit(condition);

  if (
    (extra?.stepConditionType === 'tag_exists' || extra?.stepConditionType === 'tag_not_exists')
    && typeof extra.stepConditionValue === 'string'
    && extra.stepConditionValue.trim() !== ''
  ) {
    sets.tag.add(extra.stepConditionValue);
  }

  return {
    tag: [...sets.tag],
    member_tier: [...sets.member_tier],
    support_mark: [...sets.support_mark],
    friend_field: [...sets.friend_field],
    scenario: [...sets.scenario],
    form: [...sets.form],
    broadcast: [...sets.broadcast],
    emptyMemberTier,
  };
}

function buildErrorMessage(kind: ConditionReferenceKind, reason: ConditionReferenceIssueReason): string {
  const label = KIND_LABELS[kind];
  if (reason === 'empty') {
    return `条件の${label}を選んでください。`;
  }
  if (reason === 'cross_account') {
    return `別のLINEアカウントの${label}は条件に使えません。このアカウントの${label}を選び直してください。`;
  }
  if (reason === 'archived') {
    return `保管済みの${label}は新しく条件に追加できません。有効な${label}を選び直してください。`;
  }
  return `条件に含まれる${label}が見つかりません（削除された可能性があります）。条件から外すか選び直してから保存してください。`;
}

/** 構文組み立てより先に空の会員ランク ID を日本語で検出する。 */
export function findEmptyMemberTierIssue(
  condition: SegmentCondition | null | undefined,
  extra?: ExtraConditionRefs,
): ConditionReferenceFailure | null {
  if (!collectConditionReferenceIds(condition, extra).emptyMemberTier) return null;
  return {
    ok: false,
    reason: 'empty',
    kind: 'member_tier',
    ids: [],
    error: buildErrorMessage('member_tier', 'empty'),
  };
}

const ALL_KINDS: readonly ConditionReferenceKind[] = [
  'tag',
  'member_tier',
  'support_mark',
  'friend_field',
  'scenario',
  'form',
  'broadcast',
];

async function collectExistingRefSet(
  source: ValidateConditionOptions['existingConditions'],
): Promise<Set<string>> {
  const set = new Set<string>();
  if (!source) return set;
  const list = typeof source === 'function' ? await source() : source;
  for (const cond of list) {
    if (!cond) continue;
    const collected = collectConditionReferenceIds(cond);
    for (const kind of ALL_KINDS) {
      for (const id of collected[kind]) {
        set.add(`${kind}:${id}`);
      }
    }
  }
  return set;
}

/**
 * 条件木（およびステップ分岐条件）に含まれる全参照 ID が、指定アカウントで使えるか 1 回の往復で検証する。
 *
 * - 空の会員ランク ID は常に日本語の案内文で拒否する。
 * - accountId が null（全店共通）のときは、既定統括の中に実在する参照なら店や保管の別を問わず通し、
 *   存在しない ID・別の統括の ID・アカウント固有の会員ランク ID を拒否する。
 * - accountId があるときは全 7 種別を 1 回の往復でまとめて照合し、別アカウント・存在しない ID・新規追加の保管済み ID を拒否する。
 */
export async function validateConditionReferences(
  db: D1Database,
  accountId: string | null,
  condition: SegmentCondition | null | undefined,
  extra?: ExtraConditionRefs,
  options?: ValidateConditionOptions,
): Promise<ConditionReferenceValidationResult> {
  const collected = collectConditionReferenceIds(condition, extra);
  if (collected.emptyMemberTier) {
    return {
      ok: false,
      reason: 'empty',
      kind: 'member_tier',
      ids: [],
      error: buildErrorMessage('member_tier', 'empty'),
    };
  }

  const presentKinds = ALL_KINDS.filter((kind) => collected[kind].length > 0);
  if (presentKinds.length === 0) return { ok: true };

  if (!accountId && collected.member_tier.length > 0) {
    return {
      ok: false,
      reason: 'cross_account',
      kind: 'member_tier',
      ids: collected.member_tier,
      error:
        'アカウント未設定（全アカウント共通）では会員ランクを条件に使えません。会員ランクの条件を外すか、対象のLINEアカウントを選んで新しく作成してください。',
    };
  }

  const tenantExpr = accountId
    ? `COALESCE((SELECT tenant_id FROM line_accounts WHERE id = ?), '${DEFAULT_TENANT_ID}')`
    : `'${DEFAULT_TENANT_ID}'`;
  // 全店共通の行は既定統括だけが扱う。その統括の店の行なら、どの店の行でも指してよい。
  const inDefaultTenant = (column: string) =>
    `COALESCE((SELECT a.tenant_id FROM line_accounts a WHERE a.id = ${column}), '${DEFAULT_TENANT_ID}') = '${DEFAULT_TENANT_ID}'`;
  const branches: CompoundPart[] = [];
  const own = accountId ? [accountId] : [];

  if (collected.tag.length > 0) {
    branches.push({
      sql: `SELECT 'tag' AS kind, t.id AS id,
              CASE WHEN (t.line_account_id IS NULL OR ${accountId ? 't.line_account_id = ?' : inDefaultTenant('t.line_account_id')}) THEN 1 ELSE 0 END AS usable,
              0 AS archived
         FROM tags t
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [...own, JSON.stringify(collected.tag)],
    });
  }
  if (collected.member_tier.length > 0) {
    branches.push({
      sql: `SELECT 'member_tier' AS kind, t.id AS id,
              CASE WHEN t.account_id = ? THEN 1 ELSE 0 END AS usable,
              0 AS archived
         FROM member_rank_tiers t
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [accountId, JSON.stringify(collected.member_tier)],
    });
  }
  if (collected.support_mark.length > 0) {
    branches.push({
      sql: `SELECT 'support_mark' AS kind, t.id AS id,
              CASE WHEN COALESCE(s.tenant_id, '${DEFAULT_TENANT_ID}') = ${tenantExpr}
                    AND (${accountId ? 's.line_account_id IS NULL OR s.line_account_id = ?' : '1'})
                   THEN 1 ELSE 0 END AS usable,
              CASE WHEN t.archived_at IS NOT NULL THEN 1 ELSE 0 END AS archived
         FROM support_marks t
         LEFT JOIN support_mark_scopes s ON s.mark_id = t.id
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [...own, ...own, JSON.stringify(collected.support_mark)],
    });
  }
  if (collected.friend_field.length > 0) {
    branches.push({
      sql: `SELECT 'friend_field' AS kind, t.id AS id,
              CASE WHEN COALESCE(s.tenant_id, '${DEFAULT_TENANT_ID}') = ${tenantExpr}
                    AND (${accountId ? 's.line_account_id IS NULL OR s.line_account_id = ?' : '1'})
                   THEN 1 ELSE 0 END AS usable,
              CASE WHEN t.status = 'archived' THEN 1 ELSE 0 END AS archived
         FROM friend_fields t
         LEFT JOIN friend_field_scopes s ON s.field_id = t.id
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [...own, ...own, JSON.stringify(collected.friend_field)],
    });
  }
  if (collected.scenario.length > 0) {
    branches.push({
      sql: `SELECT 'scenario' AS kind, t.id AS id,
              CASE WHEN (t.line_account_id IS NULL OR ${accountId ? 't.line_account_id = ?' : inDefaultTenant('t.line_account_id')}) THEN 1 ELSE 0 END AS usable,
              0 AS archived
         FROM scenarios t
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [...own, JSON.stringify(collected.scenario)],
    });
  }
  if (collected.form.length > 0) {
    branches.push({
      sql: `SELECT 'form' AS kind, t.id AS id,
              CASE WHEN (NOT EXISTS (SELECT 1 FROM form_accounts fa WHERE fa.form_id = t.id)
                         OR EXISTS (SELECT 1 FROM form_accounts fa WHERE fa.form_id = t.id AND ${accountId ? 'fa.line_account_id = ?' : inDefaultTenant('fa.line_account_id')}))
                   THEN 1 ELSE 0 END AS usable,
              CASE WHEN t.archived_at IS NOT NULL OR COALESCE(t.status, 'active') = 'archived' THEN 1 ELSE 0 END AS archived
         FROM forms t
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [...own, JSON.stringify(collected.form)],
    });
  }
  if (collected.broadcast.length > 0) {
    branches.push({
      sql: `SELECT 'broadcast' AS kind, t.id AS id,
              CASE WHEN t.line_account_id IS NULL
                    OR ${accountId
    ? "t.line_account_id = ? OR (t.account_ids IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(t.account_ids) a WHERE a.value = ?))"
    : inDefaultTenant('t.line_account_id')}
                   THEN 1 ELSE 0 END AS usable,
              0 AS archived
         FROM broadcasts t
        WHERE t.id IN (SELECT value FROM json_each(?))`,
      binds: [...own, ...own, JSON.stringify(collected.broadcast)],
    });
  }

  const rows = await selectCompoundParts<{ kind: ConditionReferenceKind; id: string; usable: number; archived?: number }>(db, branches);

  const found = new Map<string, { usable: number; archived: number }>();
  let hasUsableArchived = false;
  for (const row of rows) {
    const key = `${row.kind}:${row.id}`;
    const prev = found.get(key);
    const usable = (prev?.usable ?? 0) === 1 || Number(row.usable) === 1 ? 1 : 0;
    const archived = (prev?.archived ?? 0) === 1 || Number(row.archived ?? 0) === 1 ? 1 : 0;
    found.set(key, { usable, archived });
    if (usable === 1 && archived === 1) hasUsableArchived = true;
  }

  const existingSet =
    hasUsableArchived && accountId && !options?.allowArchived
      ? await collectExistingRefSet(options?.existingConditions)
      : null;

  for (const kind of presentKinds) {
    const crossIds: string[] = [];
    const missingIds: string[] = [];
    const archivedIds: string[] = [];
    for (const id of collected[kind]) {
      const key = `${kind}:${id}`;
      const state = found.get(key);
      if (state === undefined) {
        missingIds.push(id);
      } else if (state.usable === 0) {
        crossIds.push(id);
      } else if (state.archived === 1 && accountId && !options?.allowArchived && !existingSet?.has(key)) {
        archivedIds.push(id);
      }
    }
    if (crossIds.length > 0) {
      return {
        ok: false,
        reason: 'cross_account',
        kind,
        ids: crossIds,
        error: buildErrorMessage(kind, 'cross_account'),
      };
    }
    if (missingIds.length > 0) {
      return {
        ok: false,
        reason: 'missing',
        kind,
        ids: missingIds,
        error: buildErrorMessage(kind, 'missing'),
      };
    }
    if (archivedIds.length > 0) {
      return {
        ok: false,
        reason: 'archived',
        kind,
        ids: archivedIds,
        error: buildErrorMessage(kind, 'archived'),
      };
    }
  }

  return { ok: true };
}
