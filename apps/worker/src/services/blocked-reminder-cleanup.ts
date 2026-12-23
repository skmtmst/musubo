import { dueWhileBlockedSql } from '@line-crm/db';

/**
 * ブロック中に予定時刻が来たリマインドのうち、同じ予約に開始へより近い1通があるものを終わらせる条件。
 * 近い1通が送信済み・これから届く・同じく過ぎて待っている、のどれでも、前の分は送らない。
 *
 * r は送る候補の行。sameBookingSql は near を同じ予約の「送れる行」に絞る条件。
 */
export function supersededReminderSql(friendIdSql: string, sameBookingSql: string): string {
  const due = 'julianday(r.scheduled_at)';
  return `${dueWhileBlockedSql(friendIdSql, due)}
    AND (julianday(near.scheduled_at) > ${due}
      OR (julianday(near.scheduled_at) = ${due} AND r.kind = 'day_before' AND near.kind <> 'day_before'))
    AND near.status IN ('pending','failed','sent') AND ${sameBookingSql}`;
}
