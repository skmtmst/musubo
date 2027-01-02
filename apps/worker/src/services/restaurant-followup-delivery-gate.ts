import { accountFeatureOffExclusionSql,isOperationCapabilityStopped } from '@line-crm/db';
import { accountFeatureAvailability } from './feature-enforcement.js';
import { readFollowupEngineGate,type FollowupEngineGate } from './restaurant-followup-engine-approval.js';

type DeliveryGate=FollowupEngineGate|{managed:true;allowed:false;reason:string};
/** 登録・承認を止めず、代替通知と画面だけで実際に送れるかを調べる。 */
export async function readRestaurantFollowupDeliveryGate(db:D1Database,input:Parameters<typeof readFollowupEngineGate>[1]):Promise<DeliveryGate>{
 const gate=await readFollowupEngineGate(db,input);
 if(!gate.managed||!gate.allowed)return gate;
 const featureId=input.engine==='automation'?'automations':'reminders';
 const capability=input.engine==='automation'?'automation_actions':'reminder_dispatch';
 const availability=await accountFeatureAvailability(db,input.lineAccountId,featureId);
 if(!availability.effectiveEnabled)return {managed:true,allowed:false,reason:`${availability.message??'機能を利用できません'}。${input.engine==='automation'?'オートメーション':'リマインダ'}の機能設定を確認し、利用できる場合はオンにしてください`};
 if(await isOperationCapabilityStopped(db,input.lineAccountId,capability))return {managed:true,allowed:false,reason:'送信する処理が停止されています。運用状態で停止理由を確認してください'};
 const sql=`(${gate.guard.sql}) AND EXISTS(SELECT 1 FROM line_accounts delivery_account WHERE delivery_account.id=?
  AND NOT ${accountFeatureOffExclusionSql('delivery_account.id',featureId)}
  AND NOT EXISTS(SELECT 1 FROM operation_control_sets oc WHERE oc.scope_key IN ('*',delivery_account.id)
   AND CASE WHEN json_valid(oc.states_json) THEN COALESCE(json_extract(oc.states_json,'$.${capability}')='stopped',0)
    ELSE oc.active_incident_id IS NOT NULL END))`;
 return {...gate,guard:{sql,binds:[...gate.guard.binds,input.lineAccountId]}};
}
