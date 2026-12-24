import { createNotificationOnce, findScenarioMoveBlock, type ScenarioMoveBlock } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { runScenarioOp } from '../features/scenarios/scenario-actions/index.js';

type MoveInput = { enrollmentId: string; scenarioId: string; targetId: string | null; friendId: string };
type MoveFailure = ScenarioMoveBlock | 'not_started';

const FAILURE_TEXT: Record<MoveFailure, string> = {
  not_selected: '移動先のシナリオが選ばれていない',
  missing: '移動先に設定したシナリオが見つからない',
  cross_account: '移動先に別のLINEアカウントのシナリオが設定されている',
  friend_account: '友だちのLINEアカウントでは、移動先のシナリオを使えない',
  stopped: '移動先のシナリオが停止中の',
  unpublished: '移動先のシナリオがまだ公開されていない',
  not_started: '移動先のシナリオが受け付けなかった（ほかのシナリオを配信中の友だちを受け付けない設定など）',
};

/**
 * 最後まで配り終えた友だちを、設定された移動先へ移す。
 *
 * 移せない時は移動だけをやめ、理由を店のお知らせに残す。元のシナリオの完了と、
 * 完了時のアクションには影響させない。
 */
export async function moveAfterCompletion(db: D1Database, input: MoveInput): Promise<void> {
  let failure: MoveFailure | null;
  try {
    failure = await findScenarioMoveBlock(db, input);
    if (!failure) {
      await runScenarioOp(db, input.friendId, input.scenarioId, {
        op: 'start', scenarioId: input.targetId!, restart: 'from_start',
      });
    }
  } catch {
    logger.error('step_delivery.start_completion_scenario_failed');
    failure = 'not_started';
  }
  if (!failure) return;
  try {
    await notifyMoveFailure(db, input, failure);
  } catch {
    logger.error('step_delivery.completion_move_notification_failed');
  }
}

/** 同じ設定・同じ理由では1回だけ知らせる。使えない移動先の名前を知らせに出さない。 */
async function notifyMoveFailure(db: D1Database, input: MoveInput, failure: MoveFailure): Promise<void> {
  const row = await db.prepare(
    `SELECT s.name, s.line_account_id AS scenario_account, f.line_account_id AS friend_account,
            COALESCE((SELECT tenant_id FROM line_accounts WHERE id = f.line_account_id), ?) AS friend_tenant,
            (SELECT published_version_id FROM friend_scenarios WHERE id = ?) AS version_id,
            (SELECT content_revision FROM scenarios WHERE id = ?) AS target_revision
       FROM scenarios s LEFT JOIN friends f ON f.id = ?
      WHERE s.id = ?`,
  ).bind(DEFAULT_TENANT_ID, input.enrollmentId, input.targetId, input.friendId, input.scenarioId).first<{
    name: string; scenario_account: string | null; friend_account: string | null; friend_tenant: string;
    version_id: string | null; target_revision: number | null;
  }>();
  if (!row) return;
  // 全店共通のシナリオは友だちの店へ知らせる。別の統括の店には、シナリオの名前を出さない。
  const named = row.scenario_account !== null || row.friend_tenant === DEFAULT_TENANT_ID;
  const cause = FAILURE_TEXT[failure];
  await createNotificationOnce(db, {
    eventType: 'scenario_move_unavailable',
    title: `${named ? `シナリオ「${row.name}」` : 'シナリオ'}の完了後の移動ができませんでした`,
    body: `${cause}ため、配信を終えた友だちを移動せずに終えました。`
      + 'シナリオの「最終ステップ後の処理」で移動先を確認してください。変えた後に公開すると、次に始まる友だちから使われます。',
    channel: 'dashboard',
    category: 'error',
    lineAccountId: row.scenario_account ?? row.friend_account,
    metadata: {
      scenarioId: named ? input.scenarioId : null,
      reason: failure,
      versionId: row.version_id,
      targetRevision: row.target_revision,
      targetId: named ? input.targetId : null,
    },
    sameKeys: ['scenarioId', 'reason', 'versionId', 'targetRevision'],
  });
}
