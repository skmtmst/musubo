import { getFriendFieldMap } from '@line-crm/db';
import type { BroadcastRenderContext } from './render-message.js';
import { contentNeedsFriendFields } from './interpolation-context.js';
import { resolveRecipientInterpolationValues } from './recipient-interpolation-context.js';

/** 共通情報の固定値は読み直さず、本人ごとに違う情報だけを追加する。 */
export async function recipientBroadcastContext(
  db:D1Database,
  recipient:{friendId:string;accountId:string|null;displayName:string|null},
  content:string,
  wide:BroadcastRenderContext,
):Promise<BroadcastRenderContext> {
  const personal=await resolveRecipientInterpolationValues(db,recipient.friendId,content,
    {expectedAccountId:recipient.accountId},wide.deliveredAt?.toISOString());
  const fields=contentNeedsFriendFields(content)?await getFriendFieldMap(db,recipient.friendId):undefined;
  return {...wide,displayName:recipient.displayName,fields,answers:personal.answers,reservationVars:personal.reservationVars};
}
