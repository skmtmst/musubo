import type {VisitStampSettings} from '@line-crm/shared';
import type {StampIssueContext} from './visit-stamp-issues.js';
import {latestStampCard,stampSeriesId} from './visit-stamp-definition-read.js';
import {StampError} from './visit-stamp-rules.js';
/** 発行時の次の種類を保ち、配分先の保存済み規則を受理時点で固定する。 */
export async function stampAwardDefinitions(db:D1Database,ctx:StampIssueContext){
 const cards:Record<string,string>={};for(const card of ctx.holder.cards)cards[stampSeriesId(card)]=card.id;
 cards[ctx.member.series_id]=(await latestStampCard(db,ctx.card.id,ctx.member.tenant_id)).id;
 let cursor=ctx.card;const chain=new Set<string>();
 for(let depth=0;depth<100;depth++){
  const series=stampSeriesId(cursor);if(chain.has(series))throw new StampError('発行済みカードの種類が循環しています',409);chain.add(series);
  const settings=JSON.parse(cursor.settings_json) as VisitStampSettings;if(settings.completion!=='next_card'||!settings.nextCardId)return cards;
  cursor=await latestStampCard(db,settings.nextCardId,ctx.member.tenant_id);cards[stampSeriesId(cursor)]=cursor.id;
 }
 throw new StampError('カードの種類が多すぎます',409);
}
