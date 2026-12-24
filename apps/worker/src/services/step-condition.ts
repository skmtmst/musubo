import { logger } from '@line-crm/shared/server';
import { matchesCondition, parseCondition } from './segment-query.js';
import { resolveMetadata } from './step-metadata.js';

/** 配信時に評価できる、シナリオの条件種別。 */
export const SUPPORTED_CONDITION_TYPES = [
  'tag_exists',
  'tag_not_exists',
  'metadata_equals',
  'metadata_not_equals',
] as const;
export type ConditionType = (typeof SUPPORTED_CONDITION_TYPES)[number];

export function isSupportedConditionType(value: unknown): value is ConditionType {
  return typeof value === 'string' && (SUPPORTED_CONDITION_TYPES as readonly string[]).includes(value);
}

export type StepConditionFields = {
  condition_type?: string | null;
  condition_value?: string | null;
  target_condition_json?: string | null;
};

export type AudienceConditionOutcome =
  | { matched: true }
  | { matched: false; reason: 'audience_invalid' | 'audience_unmatched' };

export type StepConditionOutcome =
  | { matched: true }
  | { matched: false; reason: 'branch_unmatched' | 'target_invalid' | 'target_unmatched' };

/** 1通目の送信前に条件判定が必要か。すべて空なら判定の問い合わせを省ける。 */
export function hasStepDeliveryConditions(
  audienceConditionJson: string | null | undefined,
  step: StepConditionFields,
): boolean {
  return Boolean(audienceConditionJson || step.condition_type || step.target_condition_json);
}

/**
 * シナリオ全体の配信対象（audience_condition_json）を判定する。
 *
 * 読めない条件は安全側（不一致）へ倒し、定期配信と即時配信で同じ判定を使う。
 */
export async function evaluateAudienceCondition(
  db: D1Database,
  friendId: string,
  audienceConditionJson: string | null | undefined,
): Promise<AudienceConditionOutcome> {
  if (!audienceConditionJson) return { matched: true };
  const audience = parseCondition(audienceConditionJson);
  if (!audience) {
    logger.error("step_delivery.parse_audience_failed");
    return { matched: false, reason: 'audience_invalid' };
  }
  const ok = await matchesCondition(db, friendId, audience);
  return ok ? { matched: true } : { matched: false, reason: 'audience_unmatched' };
}

/**
 * 1通ごとの分岐条件（condition_type）と絞り込み条件（target_condition_json）を判定する。
 *
 * 定期配信（step-delivery）と即時1通目（immediate-first-step）の両方からこの1関数だけを呼ぶ。
 */
export async function evaluateStepConditions(
  db: D1Database,
  friendId: string,
  step: StepConditionFields,
): Promise<StepConditionOutcome> {
  if (step.condition_type) {
    const conditionMet = await evaluateCondition(db, friendId, {
      condition_type: step.condition_type,
      condition_value: step.condition_value ?? null,
    });
    if (!conditionMet) {
      return { matched: false, reason: 'branch_unmatched' };
    }
  }
  if (step.target_condition_json) {
    const stepTarget = parseCondition(step.target_condition_json);
    if (!stepTarget) {
      logger.error("step_delivery.parse_step_target_failed");
      return { matched: false, reason: 'target_invalid' };
    }
    const stepTargeted = await matchesCondition(db, friendId, stepTarget);
    if (!stepTargeted) {
      return { matched: false, reason: 'target_unmatched' };
    }
  }
  return { matched: true };
}

/** 条件なしは通常配信、条件ありで値なし・未知の種類・不正 JSON は省略して記録する。空の条件値を全員一致と解釈して過剰配信しないよう、有効な組だけを評価する。 */
export async function evaluateCondition(
  db: D1Database,
  friendId: string,
  step: { condition_type: string | null; condition_value: string | null },
): Promise<boolean> {
  // 条件自体が設定されていなければ通常どおり配信する。
  if (!step.condition_type) return true;

  if (!isSupportedConditionType(step.condition_type)) {
    logger.error("step_delivery.validate_condition_type_failed");
    return false;
  }

  if (!step.condition_value) {
    logger.error("step_delivery.validate_condition_value_failed");
    return false;
  }

  switch (step.condition_type) {
    case 'tag_exists': {
      const tag = await db
        .prepare(
          `SELECT 1 FROM friend_tags ft
           INNER JOIN friends tagged_friend ON tagged_friend.id = ft.friend_id
           WHERE ft.tag_id = ?
             AND (
               tagged_friend.id = ?
               OR tagged_friend.user_id = (
                 SELECT user_id FROM friends WHERE id = ? AND user_id IS NOT NULL
               )
             )
           LIMIT 1`,
        )
        .bind(step.condition_value, friendId, friendId)
        .first();
      return !!tag;
    }
    case 'tag_not_exists': {
      const tag = await db
        .prepare(
          `SELECT 1 FROM friend_tags ft
           INNER JOIN friends tagged_friend ON tagged_friend.id = ft.friend_id
           WHERE ft.tag_id = ?
             AND (
               tagged_friend.id = ?
               OR tagged_friend.user_id = (
                 SELECT user_id FROM friends WHERE id = ? AND user_id IS NOT NULL
               )
             )
           LIMIT 1`,
        )
        .bind(step.condition_value, friendId, friendId)
        .first();
      return !tag;
    }
    case 'metadata_equals':
    case 'metadata_not_equals': {
      let raw: unknown;
      try {
        raw = JSON.parse(step.condition_value);
      } catch {
        logger.error("step_delivery.parse_metadata_condition_failed");
        return false;
      }
      if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        typeof (raw as { key?: unknown }).key !== 'string' ||
        !('value' in (raw as Record<string, unknown>))
      ) {
        // 既存行や直接 INSERT された行で {"key":"x"} のように value が欠落しているケースは
        // friend.metadata[x] === undefined と比較されて「key 不在の全友だち」に一致する
        // (= 同じ OSS issue  の over-delivery を再現する) ので明示的にスキップする。
        logger.error("step_delivery.validate_metadata_condition_failed");
        return false;
      }
      const parsed = raw as { key: string; value: unknown };
      const friend = await db
        .prepare('SELECT user_id, metadata, line_account_id FROM friends WHERE id = ?')
        .bind(friendId)
        .first<{ user_id: string | null; metadata: string | null; line_account_id: string | null }>();
      const metadata = await resolveMetadata(db, {
        user_id: friend?.user_id ?? null,
        metadata: friend?.metadata ?? null,
        line_account_id: friend?.line_account_id ?? null,
      });
      const actual = metadata[parsed.key];
      return step.condition_type === 'metadata_equals'
        ? actual === parsed.value
        : actual !== parsed.value;
    }
  }
}
