import { createNotificationOnce, findForeignScenarioDelivery, jstNow, stopFriendScenario } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { LineClient, Message } from '@line-crm/line-sdk';

/** scenarioId のシナリオを、購読した友だち friendId の分として recipientId の友だちへ送る。 */
export interface ScenarioRecipient { scenarioId: string; friendId: string; recipientId?: string;
  /** 試し送り。送ってはいけない相手なら断るだけで、購読には触らない。 */
  test?: boolean }

export type ScenarioSend =
  | { via: 'push'; client: { pushMessage(to: string, messages: Message[], retryKey?: string): Promise<unknown> }; to: string; retryKey?: string }
  | { via: 'reply'; client: Pick<LineClient, 'replyMessage'>; replyToken: string };

/**
 * 友だちの店から使えないシナリオなら、購読を止めて店へ知らせる。止めるべき相手なら true。
 * 知らせには、使えないシナリオの名前や ID を出さない。
 */
export async function stopForeignScenarioDelivery(db: D1Database, input: ScenarioRecipient): Promise<boolean> {
  const foreign = await findForeignScenarioDelivery(db, {
    scenarioId: input.scenarioId, friendIds: [input.friendId, input.recipientId ?? input.friendId],
  });
  if (!foreign) return false;
  if (input.test) return true;
  if (!await stopFriendScenario(db, input.friendId, input.scenarioId)) return true;
  try {
    await createNotificationOnce(db, {
      eventType: 'scenario_move_unavailable',
      title: '使えないシナリオの配信を止めました',
      body: 'このLINEアカウントでは使えないシナリオを始めている友だちがいたため、本文を送らずに止めました。'
        + 'シナリオの「最終ステップ後の処理」の移動先に、使えないシナリオが残っていないか確認してください。',
      channel: 'dashboard',
      category: 'error',
      lineAccountId: foreign.friendAccountId,
      metadata: { reason: 'delivery_stopped', day: jstNow().slice(0, 10) },
      sameKeys: ['reason', 'day'],
    });
  } catch {
    logger.error('scenario_send.foreign_delivery_notification_failed');
  }
  return true;
}

/**
 * シナリオから友だちの LINE へ送るただ1つの口。定期の配信・登録した時の1通目・再訪・再開・
 * 質問への返信・アクションのメッセージ・試し送りのどれもここを通す。
 * 送る直前に相手を確かめ、送ってはいけない相手なら送らずに null を返す。
 */
export async function sendScenarioMessages(
  db: D1Database, recipient: ScenarioRecipient, messages: Message[], send: ScenarioSend,
): Promise<{ response: unknown } | null> {
  if (await stopForeignScenarioDelivery(db, recipient)) return null;
  return { response: send.via === 'reply'
    ? await send.client.replyMessage(send.replyToken, messages)
    : await send.client.pushMessage(send.to, messages, ...(send.retryKey === undefined ? [] : [send.retryKey])) };
}
