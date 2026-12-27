import type {AwardPlan,StampWorkUnit} from './visit-stamp-operation-types.js';
const kinds=['award','receipt','restore','legacy_transfer'] as const;
type CompactUnit=[number,number,string|null,string|null,string|null,string|null,string|null,string|null,number,string|null,string|null,number?];
type StoredPlan=AwardPlan&{compactUnits?:CompactUnit[]};
/** 配分の監査は別表に残す。再開用のセルには未処理部分だけを短い組で保存する。 */
export function stampPlanJson(plan:AwardPlan):string{
 const units:StampWorkUnit[]|undefined=plan.units??plan.restoreParts?.map(a=>({remaining:a.delta,kind:'restore' as const,originalId:a.originalId,preferredIssueId:a.issueId,legacyMemberId:a.legacyMemberId,
 legacyCardId:a.legacyMemberId?a.legacyCardId:undefined,preferredDone:a.preferredDone,extraOperationId:a.extraOperationId,at:a.at}));
 const stored:StoredPlan={...plan,cursor:0};delete stored.units;delete stored.restoreParts;delete stored.restoreIndex;
 if(units)stored.compactUnits=units.slice(plan.cursor??0).map(u=>[u.remaining,kinds.indexOf(u.kind),u.operationId??null,u.entryId??null,u.originalId??null,u.preferredIssueId??null,
 u.legacyMemberId??null,u.legacyMemberId?u.legacyCardId??null:null,u.preferredDone?1:0,u.extraOperationId??null,u.at&&u.at!==plan.at?u.at:null,...u.refill?[1] as const:[] as const]);
 return JSON.stringify(stored);
}
export function readStampPlan(json:string):AwardPlan{
 const stored=JSON.parse(json) as StoredPlan;
 if(stored.compactUnits)stored.units=stored.compactUnits.map((u):StampWorkUnit=>({remaining:u[0],kind:kinds[u[1]],operationId:u[2]??undefined,entryId:u[3],originalId:u[4]??undefined,
 preferredIssueId:u[5],legacyMemberId:u[6]??undefined,legacyCardId:u[7]??undefined,preferredDone:u[8]===1,extraOperationId:u[9]??undefined,at:u[10]??undefined,...u[11]===1?{refill:true}:{}}));
 delete stored.compactUnits;return stored;
}
