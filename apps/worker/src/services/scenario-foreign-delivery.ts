import { createNotificationOnce, findForeignScenarioDelivery, pauseFriendScenarioDelivery } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';

/**
 * 別の統括のシナリオを始めてしまっている購読なら、本文を送らずに止めて店へ知らせる。止めたら true。
 * 知らせには、使えないシナリオの名前や ID を出さない。
 */
export async function stopForeignScenarioDelivery(db: D1Database, enrollmentId: string): Promise<boolean> {
  const foreign = await findForeignScenarioDelivery(db, enrollmentId);
  if (!foreign) return false;
  await pauseFriendScenarioDelivery(db, enrollmentId);
  const { movedFrom, noticeAccountId } = foreign;
  try {
    await createNotificationOnce(db, {
      eventType: 'scenario_move_unavailable',
      title: movedFrom ? `シナリオ「${movedFrom.name}」から移した友だちへの配信を止めました` : '使えないシナリオの配信を止めました',
      body: 'このLINEアカウントでは使えないシナリオを始めている友だちがいたため、本文を送らずに止めました。'
        + 'シナリオの「最終ステップ後の処理」で移動先を確認してください。',
      channel: 'dashboard',
      category: 'error',
      lineAccountId: noticeAccountId,
      metadata: { scenarioId: movedFrom?.id ?? null, reason: 'delivery_stopped' },
      sameKeys: ['scenarioId', 'reason'],
    });
  } catch {
    logger.error('step_delivery.foreign_delivery_notification_failed');
  }
  return true;
}
