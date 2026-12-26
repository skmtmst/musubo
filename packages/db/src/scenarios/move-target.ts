import { tenantOfAccountSql as tenantOf, type WriteCondition } from './reference-tenant.js';

/*
 * 「別のシナリオへ移動」の移動先が、そのシナリオから使える物か。
 *
 * 移動先は ID だけで持つので、同じ統括の物か、その店から使える物かを
 * 保存・公開・実行のそれぞれで確かめる。全店共通のシナリオは既定統括の物として扱い、
 * 既定統括の各店のシナリオへ移せる。
 */

export type ScenarioMoveTargetReason = 'not_selected' | 'missing' | 'cross_account';
export type ScenarioMoveTargetCheck = { ok: true } | { ok: false; reason: ScenarioMoveTargetReason; message: string };

/** 別の統括の物は「見つからない」と同じ文にし、その ID があるかどうかを教えない。 */
const MESSAGES: Record<ScenarioMoveTargetReason, string> = {
  not_selected: '「次のシナリオへ移動」の移動先が選ばれていません。移動先のシナリオを選んでください。',
  missing: '移動先のシナリオが見つかりません。移動先を選び直してください。',
  cross_account: '別のLINEアカウントのシナリオへは移動できません。移動先を選び直してください。',
};

const unusable = (reason: ScenarioMoveTargetReason): ScenarioMoveTargetCheck => ({ ok: false, reason, message: MESSAGES[reason] });

/** 使えない移動先を保存・公開しようとした。userMessage はそのまま画面に出せる。 */
export class ScenarioMoveTargetError extends Error {
  readonly reason: ScenarioMoveTargetReason;
  readonly userMessage: string;
  constructor(check: Extract<ScenarioMoveTargetCheck, { ok: false }>) {
    super('SCENARIO_MOVE_TARGET_INVALID');
    this.reason = check.reason;
    this.userMessage = check.message;
  }
}

/** シナリオ scenarioId の移動先として targetId を使えるか。 */
export async function checkScenarioMoveTarget(
  db: D1Database,
  scenarioId: string,
  targetId: string | null | undefined,
): Promise<ScenarioMoveTargetCheck> {
  if (!targetId) return unusable('not_selected');
  const row = await db.prepare(
    `SELECT s.line_account_id AS source_account, t.line_account_id AS target_account,
            ${tenantOf('s.line_account_id')} AS source_tenant, ${tenantOf('t.line_account_id')} AS target_tenant
       FROM scenarios s JOIN scenarios t ON t.id = ?
      WHERE s.id = ?`,
  ).bind(targetId, scenarioId).first<{
    source_account: string | null; target_account: string | null;
    source_tenant: string | null; target_tenant: string | null;
  }>();
  if (!row || !row.target_tenant || row.source_tenant !== row.target_tenant) return unusable('missing');
  if (row.source_account && row.target_account && row.source_account !== row.target_account) return unusable('cross_account');
  return { ok: true };
}

/** 友だちの店から移動先を使えるか。店の違う友だちは、同じ人として移動先の店の友だちとつながっている時だけ使える。 */
const FRIEND_CAN_MOVE = `CASE WHEN ${tenantOf('f.line_account_id')} IS NOT ${tenantOf('t.line_account_id')} THEN 0
                 WHEN t.line_account_id IS NULL OR f.line_account_id IS NULL OR f.line_account_id = t.line_account_id THEN 1
                 ELSE EXISTS (SELECT 1 FROM friends linked WHERE linked.user_id = f.user_id AND linked.line_account_id = t.line_account_id)
            END`;
/** 移動先が、シナリオと同じ統括で、その店から使える物か。 */
const TARGET_USABLE = `${tenantOf('s.line_account_id')} = ${tenantOf('t.line_account_id')}
        AND (s.line_account_id IS NULL OR t.line_account_id IS NULL OR s.line_account_id = t.line_account_id)`;

/** 公開の書き込みと同じ batch で確かめる条件。 */
export const moveTargetCondition = (scenarioId: string, targetId: string): WriteCondition => ({
  sql: `EXISTS (SELECT 1 FROM scenarios s JOIN scenarios t ON t.id = ? WHERE s.id = ? AND ${TARGET_USABLE})`,
  binds: [targetId, scenarioId],
});
/** 移動先への登録と同じ文で確かめる条件。 */
export const friendMoveCondition = (input: { scenarioId: string; targetId: string; friendId: string }): WriteCondition => ({
  sql: `EXISTS (SELECT 1 FROM scenarios s JOIN scenarios t ON t.id = ? JOIN friends f ON f.id = ?
         WHERE s.id = ? AND ${TARGET_USABLE} AND ${FRIEND_CAN_MOVE})`,
  binds: [input.targetId, input.friendId, input.scenarioId],
});

export type ScenarioMoveBlock = ScenarioMoveTargetReason | 'friend_account' | 'stopped' | 'unpublished';

/**
 * 読み終えた友だちを、いま移動先へ移せるか。移せれば null、移せなければその理由。
 *
 * 保存の時に確かめていても、後から移動先が消える・止まることがあり、
 * 確かめる前に保存された設定も残っているので、移す直前に全部を見直す。
 * 確かめてから登録するまでの間の変更は、登録の文に付ける friendMoveCondition で見る。
 */
export async function findScenarioMoveBlock(
  db: D1Database,
  input: { scenarioId: string; targetId: string | null; friendId: string },
): Promise<ScenarioMoveBlock | null> {
  const target = await checkScenarioMoveTarget(db, input.scenarioId, input.targetId);
  if (!target.ok) return target.reason;
  const row = await db.prepare(
    `SELECT t.is_active, t.current_published_version_id AS version_id,
            ${FRIEND_CAN_MOVE} AS friend_ok
       FROM scenarios t JOIN friends f ON f.id = ?
      WHERE t.id = ?`,
  ).bind(input.friendId, input.targetId).first<{ is_active: number; version_id: string | null; friend_ok: number }>();
  if (!row) return 'missing';
  if (!row.friend_ok) return 'friend_account';
  if (row.is_active === 0) return 'stopped';
  return row.version_id ? null : 'unpublished';
}
