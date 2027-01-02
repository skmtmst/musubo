import { listInterpolations } from '@line-crm/shared';
import { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';
import { validateQueuedHqDefinitionReferences } from './interpolation-definition-references.js';
import { getFriendFieldMap } from '@line-crm/db';
import type { BroadcastRenderContext } from './render-message.js';
import { contentNeedsFriendFields } from './interpolation-context.js';
import { resolveRecipientInterpolationValues } from './recipient-interpolation-context.js';

/** 共通情報の固定値は読み直さず、本人ごとに違う情報だけを追加する。 */
export async function recipientBroadcastContext(
  db:D1Database,
  recipient:{fixedCommonVars?:{entries?:Array<{id:string;version:number;varKey:string}>};broadcastId?:string;friendId:string;accountId:string|null;displayName:string|null},
  content:string,
  wide:BroadcastRenderContext,
):Promise<BroadcastRenderContext> {
  if(recipient.broadcastId&&recipient.accountId)await validateQueuedHqDefinitionReferences(db,recipient.broadcastId,recipient.accountId,content);
  const personal=await resolveRecipientInterpolationValues(db,recipient.friendId,content,
    {expectedAccountId:recipient.accountId,fixedCommonVars:recipient.fixedCommonVars},wide.deliveredAt?.toISOString());
  const fieldTokens=listInterpolations(content).filter(token=>/^field\.[a-z][a-z0-9_]*$/.test(token));
  if(fieldTokens.length) {
    const definitions=await db.prepare(`SELECT f.field_key FROM friend_fields f
      JOIN line_accounts a ON a.id=?
      LEFT JOIN friend_field_scopes scope ON scope.field_id=f.id
      LEFT JOIN friend_fixed_fields fixed ON fixed.field_id=f.id
      WHERE f.status='active' AND COALESCE(f.type_v8,f.type_v6,f.type) NOT IN ('image','pdf')
        AND (fixed.field_id IS NOT NULL OR (COALESCE(scope.tenant_id,'00000000-0000-4000-8000-000000000001')=COALESCE(a.tenant_id,'00000000-0000-4000-8000-000000000001')
          AND (scope.line_account_id IS NULL OR scope.line_account_id=a.id)))`)
      .bind(recipient.accountId).all<{field_key:string}>();
    const keys=new Set(definitions.results.map(row=>row.field_key));
    const missing=fieldTokens.filter(token=>!keys.has(token.slice(6)));
    if(missing.length)throw new RecipientInterpolationError(missing.map(token=>({token,reason:'definition_unavailable'})));
  }
  const fields=contentNeedsFriendFields(content)?await getFriendFieldMap(db,recipient.friendId):undefined;
  return {...wide,displayName:recipient.displayName,fields,answers:personal.answers,reservationVars:personal.reservationVars};
}
