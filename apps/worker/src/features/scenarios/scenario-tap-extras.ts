import { createNotificationOnce, resolveStepContent } from '@line-crm/db';
import type { ScenarioStep } from '@line-crm/db';
import { isBroadcastWideInterpolation } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { parseBroadcastMessageParts } from '../broadcasts/broadcast-message-set/index.js';
import { messageTree, tapExtrasConflictReason, tapExtrasPlaces } from '../broadcasts/broadcast-tap-extras-guard/index.js';

/** シナリオは一斉配信より多くの差し込みを使えるので、全員同じ値と分かる物の他は人ごとの値とみなす。 */
const isPersonal = (name: string): boolean => !isBroadcastWideInterpolation(name);

const placesIn = (messageType: string, messageContent: string): string[] =>
  messageType === 'text' ? [] : tapExtrasPlaces(messageTree({ messageType, messageContent }), isPersonal);

/** 追加処理が動かなくなる通の、直し方を含む理由。動く時は null。 */
export function scenarioTapExtrasProblem(messageType: string, messageContent: string): string | null {
  return tapExtrasConflictReason(placesIn(messageType, messageContent));
}

/** 公開する内容のうち、追加処理が動かなくなる最初の通を返す。テンプレートは公開で使う中身で見る。 */
export async function publishedTapExtrasProblem(db: D1Database, scenarioId: string, lineAccountId: string | null): Promise<string | null> {
  const steps = (await db.prepare('SELECT * FROM scenario_steps WHERE scenario_id=? ORDER BY step_order').bind(scenarioId).all<ScenarioStep>()).results;
  for (const [index, step] of steps.entries()) {
    if (step.is_draft) continue;
    const places: string[] = [];
    if (step.message_bubbles_json) {
      parseBroadcastMessageParts({ messageType: step.message_type, messageContent: step.message_content, messageBubblesJson: step.message_bubbles_json })
        .forEach((part, bubble) => places.push(...placesIn(part.messageType, part.messageContent).map((place) => `吹き出し${bubble + 1}の${place}`)));
    } else {
      const resolved = await resolveStepContent(db, step, lineAccountId);
      // 質問の選択肢は、答えを受け取る側が追加処理を行う。
      if (!resolved.questionJson) places.push(...placesIn(resolved.messageType, resolved.messageContent));
    }
    const reason = tapExtrasConflictReason(places.map((place) => `${index + 1}通目の${place}`));
    if (reason) return reason;
  }
  return null;
}

/** もう動いているシナリオは止めずに届けるので、動かない追加処理があることを、公開した通ごとに1回だけ店へ知らせる。 */
export async function notifyTapExtrasSkipped(
  db: D1Database, input: { scenarioId: string; versionStepId: string; stepNumber: number; lineAccountId: string | null },
): Promise<void> {
  try {
    const scenario = await db.prepare('SELECT name FROM scenarios WHERE id=?').bind(input.scenarioId).first<{ name: string }>();
    await createNotificationOnce(db, {
      eventType: 'scenario.tap_extras_skipped',
      title: `「${scenario?.name ?? 'シナリオ'}」のボタンの追加処理が動いていません`,
      body: `${input.stepNumber}通目のリンクに人によって変わる値が入っているため、押されたときの追加処理（タグを付けるなど）は動きません。リンクは正しく届いています。リンクの中の値か、追加処理のどちらかを外して公開し直してください。`,
      channel: 'dashboard', category: 'error', lineAccountId: input.lineAccountId,
      metadata: { scenarioId: input.scenarioId, versionStepId: input.versionStepId },
      sameKeys: ['scenarioId', 'versionStepId'],
    });
  } catch {
    // 知らせを残せなくても、お客さまへの案内は止めない。
    logger.error('scenario_tap_extras.notification_failed');
  }
}
