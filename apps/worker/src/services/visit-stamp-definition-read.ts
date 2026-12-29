import {stampDefinitionRead} from './visit-stamp-read-scope.js';
import type {VisitStampCard,VisitStampSettings,VisitStampRewardRule} from '@line-crm/shared';
import {StampError,stampId} from './visit-stamp-rules.js';
export interface CardRow {id:string;tenant_id:string;name:string;settings_json:string;active:number;version:number;reward_rule:VisitStampRewardRule;series_id:string|null;is_current:number;group_policy_json?:string|null}
export const stampSeriesId=(card:CardRow)=>card.series_id??card.id;
export async function rawStampCard(db:D1Database,id:string,tenantId?:string):Promise<CardRow>{
 return stampDefinitionRead(db,JSON.stringify(['rawStampCard',stampId(id),tenantId??null]),async()=>{
 const row=await db.prepare('SELECT * FROM visit_stamp_cards WHERE id=? AND (? IS NULL OR tenant_id=?)').bind(stampId(id),tenantId??null,tenantId??null).first<CardRow>();
 if(!row)throw new StampError('カードが見つかりません',404);return row;
 });
}
export async function latestStampCard(db:D1Database,id:string,tenantId?:string):Promise<CardRow>{
 return stampDefinitionRead(db,JSON.stringify(['latestStampCard',stampId(id),tenantId??null]),async()=>{
 const row=await db.prepare(`SELECT latest.* FROM visit_stamp_cards original JOIN visit_stamp_cards latest
 ON COALESCE(latest.series_id,latest.id)=COALESCE(original.series_id,original.id) AND latest.is_current=1
 WHERE original.id=? AND (? IS NULL OR original.tenant_id=?)`).bind(stampId(id),tenantId??null,tenantId??null).first<CardRow>();
 if(!row)throw new StampError('カードが見つかりません',404);return row;
 });
}
export async function stampCard(db:D1Database,id:string,tenantId?:string):Promise<CardRow>{
 const card=await rawStampCard(db,id,tenantId),live=card.is_current?card:await latestStampCard(db,id,tenantId);
 return {...card,active:live.active};
}
export async function readStampCardState(db:D1Database,row:CardRow,fixedEdition=false):Promise<{card:VisitStampCard;latestRule:VisitStampRewardRule}>{
 const r=fixedEdition||row.is_current?row:await latestStampCard(db,row.id,row.tenant_id),seriesId=stampSeriesId(r);
 const operational=r.is_current?r:await latestStampCard(db,r.id,r.tenant_id);
 const accounts=await db.prepare('SELECT line_account_id FROM visit_stamp_card_accounts WHERE card_id=? ORDER BY line_account_id').bind(operational.id).all<{line_account_id:string}>();
 const settings=JSON.parse(r.settings_json) as VisitStampSettings;
 const look=operational.id===r.id?settings:JSON.parse(operational.settings_json) as VisitStampSettings;
 const {backgroundColor:_bc,backgroundImageUrl:_bi,instructions:_in,...issuedSettings}=settings;
 const mergedSettings:VisitStampSettings={
  slotCount:Math.max(...settings.rewards.map(x=>x.stamps)),
  stackingOrder:'bonus_then_multipliers',
  ...issuedSettings,
  ...(look.backgroundColor!==undefined?{backgroundColor:look.backgroundColor}:{}),
  ...(look.backgroundImageUrl!==undefined?{backgroundImageUrl:look.backgroundImageUrl}:{}),
  ...(look.instructions!==undefined?{instructions:look.instructions}:{}),
 };
 return {
  card:{id:seriesId,name:operational.name,settings:mergedSettings,active:!!operational.active,version:r.version,expectedVersion:r.version,accountIds:accounts.results.map(x=>x.line_account_id),
   ...(r.reward_rule==='milestone'||r.series_id||!row.is_current?{rewardRule:r.reward_rule,seriesId,editionId:r.id}:{})},
  latestRule:operational.reward_rule,
 };
}
export async function readStampCard(db:D1Database,row:CardRow,fixedEdition=false):Promise<VisitStampCard>{
 return (await readStampCardState(db,row,fixedEdition)).card;
}
export async function stampProgramCards(db:D1Database,id:string):Promise<CardRow[]>{
 let current=await latestStampCard(db,id);const seen=new Set<string>();
 for(let depth=0;depth<100;depth++){
  const root=stampSeriesId(current);if(seen.has(root))throw new StampError('カードの種類のつながりを確認してください',409);seen.add(root);
  const parents=(await db.prepare(`SELECT * FROM visit_stamp_cards WHERE tenant_id=? AND is_current=1
    AND json_extract(settings_json,'$.completion')='next_card' AND json_extract(settings_json,'$.nextCardId')=?`).bind(current.tenant_id,root).all<CardRow>()).results;
  if(parents.length>1)throw new StampError('同じ種類に複数のカードがつながっています。管理者が設定を確認してください',409);
  if(!parents.length)break;current=parents[0];
 }
 const cards:CardRow[]=[];seen.clear();
 for(let depth=0;depth<100;depth++){
  const root=stampSeriesId(current);if(seen.has(root))throw new StampError('カードの種類が循環しています',409);seen.add(root);cards.push(current);
  const settings=JSON.parse(current.settings_json) as VisitStampSettings;
  if(settings.completion!=='next_card'||!settings.nextCardId)return cards;
  current=await latestStampCard(db,settings.nextCardId,cards[0].tenant_id);
 }
 throw new StampError('カードの種類が多すぎます',409);
}
