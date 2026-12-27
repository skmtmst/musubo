import {freezeLegacyStampMembers,stampCasGuard} from './visit-stamp-members.js';
import type {VisitStampCardInput,VisitStampCard,VisitStampSettings} from '@line-crm/shared';
import {StampError,stampId,validateStampSettings,storedStampExpiry} from './visit-stamp-rules.js';
import {stampCard,readStampCard,latestStampCard,stampSeriesId,stampProgramCards,type CardRow} from './visit-stamp-definition-read.js';

/** つながるカード（上流の最長の経路＋保存するカード＋下流）の枚数の上限。押印などは鎖を全部たどるので、長さを増やす保存はここで断る。 */
export const STAMP_CHAIN_LIMIT=50;
/** 鎖をたどる再帰の上限。ここに届いたら（壊れた鎖・循環）断る側に倒す。押印などがたどる上限（100）と同じ。 */
const STAMP_CHAIN_SCAN=100;
type Sql={sql:string;binds:unknown[]};

/** P→C のつながりが成り立つか：C が有効で、P の店がすべて C の店に入っている。次のカードを選ぶ保存も、選ばれているカードの保存も、この1つで見る。 */
function linkFits(cActive:Sql,pStores:Sql,cStores:Sql):Sql {
 return {sql:`${cActive.sql}=1 AND NOT EXISTS(SELECT 1 FROM (${pStores.sql}) ps WHERE ps.a NOT IN (SELECT a FROM (${cStores.sql})))`,binds:[...cActive.binds,...pStores.binds,...cStores.binds]};
}
const inputStores=(ids:string[]):Sql=>({sql:'SELECT value AS a FROM json_each(?)',binds:[JSON.stringify(ids)]});
const cardStores=(column:string):Sql=>({sql:`SELECT line_account_id AS a FROM visit_stamp_card_accounts WHERE card_id=${column}`,binds:[]});
/** start から今の版の「次のカード」をたどる再帰の読み取り。最後の SELECT の条件だけ差し替える。 */
function chainSql(tenantId:string,start:string,where:Sql):Sql {
 return {sql:`EXISTS(WITH RECURSIVE chain(id,depth) AS (SELECT ?,1 UNION ALL
  SELECT json_extract(c.settings_json,'$.nextCardId'),chain.depth+1 FROM chain
  JOIN visit_stamp_cards o ON o.id=chain.id AND o.tenant_id=?
  JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=COALESCE(o.series_id,o.id) AND c.is_current=1 AND c.tenant_id=o.tenant_id
  WHERE json_extract(c.settings_json,'$.completion')='next_card' AND chain.depth<${STAMP_CHAIN_SCAN})
  SELECT 1 FROM chain LEFT JOIN visit_stamp_cards f ON f.id=chain.id AND f.tenant_id=? WHERE ${where.sql})`,binds:[start,tenantId,tenantId,...where.binds]};
}

/** start から下へたどった枚数（start を含む）。上限で止める。 */
function downSql(tenantId:string,start:string):Sql {
 return {sql:`(WITH RECURSIVE down(id,depth) AS (SELECT ?,1 UNION ALL
  SELECT json_extract(c.settings_json,'$.nextCardId'),down.depth+1 FROM down
  JOIN visit_stamp_cards o ON o.id=down.id AND o.tenant_id=?
  JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=COALESCE(o.series_id,o.id) AND c.is_current=1 AND c.tenant_id=o.tenant_id
  WHERE json_extract(c.settings_json,'$.completion')='next_card' AND down.depth<${STAMP_CHAIN_SCAN}) SELECT MAX(depth) FROM down)`,binds:[start,tenantId]};
}
/** series を次のカードにしているカードを上へたどった最長の経路の枚数（series を含まない）。枝分かれしても、カードの次は1枚なので経路の数はカードの数まで。上限で止める。 */
function upSql(tenantId:string,series:string):Sql {
 return {sql:`(WITH RECURSIVE up(s,depth) AS (SELECT ?,0 UNION ALL
  SELECT COALESCE(p.series_id,p.id),up.depth+1 FROM up
  JOIN visit_stamp_cards n ON COALESCE(n.series_id,n.id)=up.s AND n.tenant_id=?
  JOIN visit_stamp_cards p ON p.tenant_id=n.tenant_id AND p.is_current=1 AND json_extract(p.settings_json,'$.completion')='next_card' AND json_extract(p.settings_json,'$.nextCardId')=n.id
  WHERE up.depth<${STAMP_CHAIN_SCAN}) SELECT MAX(depth) FROM up)`,binds:[series,tenantId]};
}

/** 保存する1枚。own は既にあるカードの今の版（決まりを変える保存はその行を今の版から外すので、版と is_current で足りる。新しいカードは null。同じ id があれば UNIQUE で batch 全体が戻る）。link は次のカードを指す時だけ。 */
export type StampWriteCard={
 own:{id:string;version:number}|null;
 series:string;accountIds:string[];
 link?:{nextId:string;forbidden:string[];exclusive?:boolean};
 /** 鎖の長さを見る時だけ。このカード（series）の上流を数え、added＝この保存で鎖に入る枚数、down＝その下に続くカード（無ければ null）。 */
 length?:{added:number;down:string|null};
 /** 共通カードだけ。種類どうしの店を同じ取引でそろえるので、前後のカードとの店の照合をしない。 */
 alignsStores?:boolean;
};
type Part={ok:Sql;fail:()=>StampError};
const STAMP_UPDATED='カードが更新されました。読み直してください';
const STAMP_CHANGED_ELSEWHERE='ほかで変わりました。画面を読み直してください';
/**
 * 保存の瞬間に成り立っていないと困る物（元カードの版・テナント・店・つなぐ先が在り有効で同じ店を含むこと・循環しないこと・鎖の長さ（上流＋足す枚数＋下流）・
 * ほかのカードからの重複・このカードを次のカードにしているカードとのつながり）を、1枚ずつ条件の一覧にする。
 * 保存の前の確かめ（checkStampWrite・断る理由を返す）と、batch の先頭の文の条件（stampWriteGuard・検査の後に変わったら何も書かない）の両方がこれを使う。
 */
function stampWriteParts(tenantId:string,cards:StampWriteCard[],changed=STAMP_UPDATED):Part[] {
 const parts:Part[]=[];
 for(const card of cards){
  if(card.own)parts.push({ok:{sql:`EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND tenant_id=? AND version=? AND is_current=1)`,binds:[card.own.id,tenantId,card.own.version]},fail:()=>new StampError(changed,409)});
  // 共通カードをもう使っている店は、保管した後も残せる（外す・止めるために保存できるように）。
  const kept=card.alignsStores?' OR EXISTS(SELECT 1 FROM visit_stamp_group_stores s WHERE s.line_account_id=a.id)':'';
  parts.push({ok:{sql:`NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM line_accounts a WHERE a.id=j.value AND a.tenant_id=? AND (a.archived_at IS NULL${kept})))`,binds:[JSON.stringify(card.accountIds),tenantId]},
   fail:()=>new StampError('指定した店舗は使えません',403)});
  // このカードを次のカードにしている有効なカード（別の系列）の店が、このカードの店に全部入っているか。
  // 停止は認める（停止中の次の種類は押印を止め、再開した時に押す。visit-stamp-issues の blockedNextSeriesId）ので、有効かは見ない。
  const fitsBack=linkFits({sql:'1',binds:[]},cardStores('p.id'),inputStores(card.accountIds));
  if(!card.alignsStores)parts.push({ok:{sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_cards p JOIN visit_stamp_cards n ON n.id=json_extract(p.settings_json,'$.nextCardId') AND n.tenant_id=p.tenant_id
   WHERE p.tenant_id=? AND p.is_current=1 AND p.active=1 AND json_extract(p.settings_json,'$.completion')='next_card' AND COALESCE(n.series_id,n.id)=? AND COALESCE(p.series_id,p.id)<>? AND NOT (${fitsBack.sql}))`,
   binds:[tenantId,card.series,card.series,...fitsBack.binds]},
   fail:()=>new StampError('このカードはほかのカードの次のカードです。そのカードの店舗をすべて含めてください',400,['accountIds'])});
  if(card.length){
   // 全体（上流の最長の経路＋足す枚数＋下流）が上限までなら通す。すでに超えている鎖でも、長さを増やさない保存（今の下流の枚数以下）は通す。
   // どの再帰も上限に届いたら断る。
   const up=upSql(tenantId,card.series),down=card.length.down?downSql(tenantId,card.length.down):{sql:'0',binds:[]},now=card.own?downSql(tenantId,card.series):{sql:'0',binds:[]};
   const added=card.length.added;
   parts.push({ok:{sql:`(SELECT CASE WHEN u>=${STAMP_CHAIN_SCAN} OR d>=${STAMP_CHAIN_SCAN} OR n>=${STAMP_CHAIN_SCAN} THEN 0
    WHEN u+${added}+d<=${STAMP_CHAIN_LIMIT} OR ${added}+d<=n THEN 1 ELSE 0 END FROM (SELECT COALESCE(${up.sql},0) AS u,COALESCE(${down.sql},0) AS d,COALESCE(${now.sql},0) AS n))=1`,binds:[...up.binds,...down.binds,...now.binds]},
    fail:()=>new StampError(`続くカードが多すぎます。${STAMP_CHAIN_LIMIT}種類までにしてください`)});
  }
  const link=card.link;if(!link)continue;
  const fits=card.alignsStores?{sql:'c.active=1',binds:[]}:linkFits({sql:'c.active',binds:[]},inputStores(card.accountIds),cardStores('c.id'));
  parts.push({ok:{sql:`EXISTS(SELECT 1 FROM visit_stamp_cards o JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=COALESCE(o.series_id,o.id) AND c.tenant_id=o.tenant_id AND c.is_current=1
   WHERE o.id=? AND o.tenant_id=? AND ${fits.sql})`,binds:[link.nextId,tenantId,...fits.binds]},
   fail:()=>new StampError('次のカードには、同じ店舗で使える有効なカードを選んでください',400,['accountIds'])});
  const cycle=chainSql(tenantId,link.nextId,{sql:`COALESCE(f.series_id,f.id,chain.id) IN (${link.forbidden.map(()=>'?').join(',')})`,binds:link.forbidden});
  parts.push({ok:{sql:`NOT ${cycle.sql}`,binds:cycle.binds},fail:()=>new StampError('次のカードが循環しています。別のカードを選んでください')});
  if(link.exclusive)parts.push({ok:{sql:`NOT EXISTS(SELECT 1 FROM visit_stamp_cards p WHERE p.tenant_id=? AND p.is_current=1
   AND json_extract(p.settings_json,'$.completion')='next_card' AND json_extract(p.settings_json,'$.nextCardId')=? AND COALESCE(p.series_id,p.id)<>?)`,binds:[tenantId,link.nextId,card.series]},
   fail:()=>new StampError('次の種類は別のカードからも使われています。設定を確認してください',409)});
 }
 return parts;
}
/** batch の先頭の文に足す条件（" AND (…) AND (…)"）。 */
export function stampWriteGuard(tenantId:string,cards:StampWriteCard[]):Sql {
 const parts=stampWriteParts(tenantId,cards);
 return {sql:parts.map(p=>` AND (${p.ok.sql})`).join(''),binds:parts.flatMap(p=>p.ok.binds)};
}
/** 保存の前の確かめ。同じ条件を1回の SELECT で読み、最初に成り立たない物の理由で断る。 */
export async function checkStampWrite(db:D1Database,tenantId:string,cards:StampWriteCard[],changed=STAMP_UPDATED):Promise<void> {
 const parts=stampWriteParts(tenantId,cards,changed);
 const row=await db.prepare(`SELECT ${parts.map((p,i)=>`(${p.ok.sql}) AS c${i}`).join(',')}`).bind(...parts.flatMap(p=>p.ok.binds)).first<Record<string,number>>();
 const failed=parts.findIndex((_,i)=>!row?.[`c${i}`]);
 if(failed>=0)throw parts[failed].fail();
}
/** 設定が次のカードを指す時の link。 */
export function linkOf(settings:VisitStampSettings,forbidden:string[],exclusive=false):StampWriteCard['link'] {
 return settings.completion==='next_card'&&settings.nextCardId?{nextId:settings.nextCardId,forbidden,exclusive}:undefined;
}
/** 次のカードを指す保存は鎖の長さを見る（1枚が鎖に入る）。指さない保存は長さを増やさない。 */
export const lengthOf=(settings:VisitStampSettings):StampWriteCard['length']=>settings.completion==='next_card'&&settings.nextCardId?{added:1,down:settings.nextCardId}:undefined;

/** 残高の決まりのカードの入力の形（名前・有効・版・店・設定）。店が使えるかは stampWriteParts が見る。 */
function checkLegacyCardInput(input:VisitStampCardInput):void {
  if(!input||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||typeof input.active!=='boolean'||!Number.isSafeInteger(input.expectedVersion)
    ||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>100||new Set(input.accountIds).size!==input.accountIds.length)throw new StampError('カードと店舗の設定を確認してください', 400, ["name","active","expectedVersion","accountIds"]);
  validateStampSettings(input.settings);
  for(const a of input.accountIds)stampId(a);
}
export async function saveLegacyStampCard(db:D1Database,tenantId:string,input:VisitStampCardInput,id?:string,newId?:string):Promise<VisitStampCard> {
  checkLegacyCardInput(input);
  const cardId=id?stampId(id):newId??crypto.randomUUID();if(!id&&input.expectedVersion!==0)throw new StampError('新しいカードの版は0です', 400, ["expectedVersion"]);
  if(id)await stampCard(db,id,tenantId);
  const write:StampWriteCard={own:id?{id:cardId,version:input.expectedVersion}:null,series:cardId,accountIds:input.accountIds,link:linkOf(input.settings,[cardId]),length:lengthOf(input.settings)};
  await checkStampWrite(db,tenantId,[write]);
  const token=crypto.randomUUID(),guard=stampWriteGuard(tenantId,[write]);
  const statements=[id
   ?db.prepare(`UPDATE visit_stamp_cards SET name=?,settings_json=?,active=?,write_token=?,version=version+1,updated_at=datetime('now') WHERE id=?${guard.sql}`)
    .bind(input.name.trim(),JSON.stringify(input.settings),input.active?1:0,token,cardId,...guard.binds)
   :db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token) SELECT ?,?,?,?,?,? WHERE 1${guard.sql}`)
    .bind(cardId,tenantId,input.name.trim(),JSON.stringify(input.settings),input.active?1:0,token,...guard.binds)];
  // 更新の勝者だけが許可店を書き換える。先頭の文の条件と同じトランザクション。
  statements.push(db.prepare('DELETE FROM visit_stamp_card_accounts WHERE card_id=? AND changes()=1').bind(cardId));
  for(const a of input.accountIds)statements.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_card_accounts(card_id,line_account_id)
    SELECT ?,? WHERE EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`).bind(cardId,a,cardId,token));
  if(input.settings.expiryBasis!==undefined){const expiry=storedStampExpiry(input.settings);
    statements.push(db.prepare(`UPDATE visit_stamp_wallets AS w SET expires_at=${expiry.sql} WHERE w.card_id=?
      AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`).bind(...expiry.args,cardId,cardId,token));}
  let result:D1Result[];
  try{result=await db.batch(statements);}catch(error){if(/UNIQUE constraint failed/.test(String(error)))throw new StampError(STAMP_UPDATED,409);throw error;}
  if(!result[0].meta.changes)throw new StampError(STAMP_UPDATED,409);
  return readStampCard(db,await stampCard(db,cardId,tenantId));
}

/** newId は新しいカードの id（送信の鍵）。無ければ乱数。既にある id かどうかは呼ぶ側（findCreatedStampCard）が先に見る。 */
export async function saveStampCard(db:D1Database,tenantId:string,input:VisitStampCardInput,id?:string,newId?:string):Promise<VisitStampCard>{
 if(!input)throw new StampError('入力を確認してください');
 const old=id?await latestStampCard(db,id,tenantId):null;
 if(input.rewardRule!=='milestone'){
  if(old?.reward_rule==='milestone')throw new StampError('画面を読み直してから保存してください',409);
  return saveLegacyStampCard(db,tenantId,input,id,id?undefined:newId);
 }
 if(!input||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||typeof input.active!=='boolean'||!Number.isSafeInteger(input.expectedVersion)
   ||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>100||new Set(input.accountIds).size!==input.accountIds.length)throw new StampError('カードと店舗の設定を確認してください');
 validateStampSettings(input.settings);
 if(!Number.isSafeInteger(input.settings.slotCount)||input.settings.slotCount!<1||input.settings.rewards.some(r=>r.stamps>input.settings.slotCount!))throw new StampError('マスの数と特典の場所を確認してください');
 if(!old&&input.expectedVersion!==0)throw new StampError(STAMP_UPDATED,409);
 for(const account of input.accountIds)stampId(account);
 const definition=(!old&&newId)||crypto.randomUUID(),series=old?stampSeriesId(old):definition,token=crypto.randomUUID(),settings={...input.settings};
 // 次のカードの id は系列の id にそろえる（読むだけ。つなぐ先の確かめは stampWriteParts）。
 if(settings.completion==='next_card')settings.nextCardId=stampSeriesId(await latestStampCard(db,settings.nextCardId!,tenantId));
 const write:StampWriteCard={own:old?{id:old.id,version:input.expectedVersion}:null,series,accountIds:input.accountIds,link:linkOf(settings,[series],true),length:lengthOf(settings)};
 await checkStampWrite(db,tenantId,[write]);
 if(old?.reward_rule==='balance'&&await db.prepare(`SELECT 1 FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
 WHERE w.card_id=? AND a.tenant_id=? AND f.user_id IS NOT NULL GROUP BY f.user_id HAVING COUNT(*)>1 LIMIT 1`).bind(old.id,old.tenant_id).first())throw new StampError('同じお客さまに別々の発行済みカードがあります。管理者が確認してください',409);
 const statements:D1PreparedStatement[]=[];
 // 先頭の文に保存の瞬間の条件を入れる（検査の後に変わっていたら、何も書かずに 409）。
 const guard=stampWriteGuard(tenantId,[write]);
 if(old)statements.push(db.prepare(`UPDATE visit_stamp_cards SET is_current=0,write_token=? WHERE id=?${guard.sql}`).bind(token,old.id,...guard.binds));
 statements.push(db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
 SELECT ?,?,?,?,?,?,?,'milestone',?,1 WHERE (? IS NULL OR EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?))${old?'':guard.sql}`)
 .bind(definition,tenantId,input.name.trim(),JSON.stringify(settings),input.active?1:0,token,(old?.version??0)+1,old?series:null,old?.id??null,old?.id??null,token,...(old?[]:guard.binds)));
 statements.push(db.prepare(`INSERT INTO visit_stamp_card_accounts(card_id,line_account_id)
 SELECT ?,value FROM json_each(?) WHERE EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`).bind(definition,JSON.stringify(input.accountIds),definition,token));
 if(old?.reward_rule==='balance'){
  const programCards=await stampProgramCards(db,old.id),program=stampSeriesId(programCards[0]);
  // 受領済みの上位財布も同じ本人・つながりで固定し、次回以降の設定変更で今の種類を戻さない。
  for(const [stage,legacy] of programCards.entries())if(legacy.reward_rule==='balance'){
   statements.push(stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND version=? AND reward_rule='balance' AND (?=1 OR is_current=1))`,[legacy.id,legacy.version,legacy.id===old.id?1:0]),
    ...freezeLegacyStampMembers(db,legacy,program,definition,token,stage));
  }
 }
 try{
  const results=await db.batch(statements);if(!results[0].meta.changes)throw new StampError('カードが更新されました。読み直してください',409);
 }catch(error){if(error instanceof StampError)throw error;if(/UNIQUE constraint failed.*visit_stamp_cards|STAMP_STATE_CHANGED|malformed JSON/.test(String(error)))throw new StampError('カードが更新されました。読み直してください',409);throw error;}
 return readStampCard(db,await stampCard(db,definition,tenantId));
}

/** 送信の鍵。項目が無い（前の版の画面）時だけ鍵なし。有れば UUID だけを受け付ける（null も 400）。 */
export function stampRequestKey(body:Record<string,unknown>):string|undefined {
 if(!Object.hasOwn(body,'requestId'))return undefined;
 const value=body.requestId;
 if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))throw new StampError('送信の鍵を確認してください',400,['requestId']);
 return value.toLowerCase();
}
const stable=(value:unknown):string=>Array.isArray(value)?`[${value.map(stable).join(',')}]`
 :value&&typeof value==='object'?`{${Object.keys(value).filter(k=>(value as Record<string,unknown>)[k]!==undefined).sort().map(k=>`${JSON.stringify(k)}:${stable((value as Record<string,unknown>)[k])}`).join(',')}}`:JSON.stringify(value);

/** 保存した内容（名前・有効・店・決まり・設定）と送った入力が同じか。比べられない形なら違うとする。ignoreNext は次のカードの id を比べない。 */
function sameStampCardInput(row:CardRow,card:VisitStampCard,input:VisitStampCardInput|undefined,ignoreNext:boolean):boolean {
 if(!input||typeof input!=='object'||!Array.isArray(input.accountIds))return false;
 let stored:unknown;try{stored=JSON.parse(row.settings_json);}catch{return false;}
 const settingsOf=(x:unknown)=>ignoreNext&&x&&typeof x==='object'?{...x,nextCardId:undefined}:x;
 return row.reward_rule===(input.rewardRule??'balance')&&card.name===input.name?.trim()&&card.active===input.active
  &&stable([...card.accountIds].sort())===stable([...input.accountIds].sort())&&stable(settingsOf(stored))===stable(settingsOf(input.settings));
}

/**
 * 同じ鍵（id）のカードが既にある時の扱い。無ければ null。
 * 中身を返すのは、同じテナントで、今の人が見られる店（visibleIds）と、送った店のどれかにそのカードが付いている時だけ。
 * それ以外は、別テナントと同じ 409（有無も言わない）。sameInput は送った入力と今の内容（保存した設定のまま）が同じか。
 */
export async function findCreatedStampCard(db:D1Database,tenantId:string,key:string,input:VisitStampCardInput,visibleIds:string[]):Promise<{card:VisitStampCard;sameInput:boolean}|null> {
 const row=await db.prepare('SELECT tenant_id FROM visit_stamp_cards WHERE id=?').bind(key).first<{tenant_id:string}>();
 if(!row)return null;
 const hidden=()=>new StampError(STAMP_CHANGED_ELSEWHERE,409);
 if(row.tenant_id!==tenantId)throw hidden();
 const latest=await latestStampCard(db,key,tenantId),card=await readStampCard(db,latest);
 const wanted=Array.isArray(input?.accountIds)?input.accountIds:[];
 if(!card.accountIds.some(a=>visibleIds.includes(a)&&wanted.includes(a)))throw hidden();
 // 次の種類と一緒に作った時は、次のカードの id をサーバーが決めるので元カードでは比べず、次のカードそのものを同じ関数で比べる。
 const next=(input as {next?:unknown}).next as VisitStampCardInput|undefined;
 let sameInput=sameStampCardInput(latest,card,input,next!==undefined);
 if(sameInput&&next!==undefined){
  const nextId=(JSON.parse(latest.settings_json) as VisitStampSettings).nextCardId;
  const nextRow=typeof nextId==='string'?await latestStampCard(db,nextId,tenantId).catch(()=>null):null;
  sameInput=!!nextRow&&sameStampCardInput(nextRow,await readStampCard(db,nextRow),next,false);
 }
 return {card,sameInput};
}

/**
 * 次の種類のカードを作り、元カード（残高の決まり）がそれを次のカードとして指すようにする。1つの batch で、元カードの条件が合う時だけ両方を書く。
 * 元カードが既にある時（{id}）：先頭の UPDATE が元カードの版を条件に write_token を付け、後ろの文はその印がある時だけ入る。版が違えば何も書かずに 409。
 *   再送（成功の後・通信断の後）は版が進んでいるので 409 になり、2枚目は作られない。
 * 元カードも新しい時（{newId}＝送信の鍵）：先頭の INSERT が元カードを作る。同じ鍵が既にあれば UNIQUE で batch 全体が戻り 409（ふつうは呼ぶ側が先に findCreatedStampCard で返す）。
 * 店の行は json_each の1文ずつで、店の数に関わらず bind は4つ。
 */
function checkMilestoneCardInput(input:VisitStampCardInput):void {
 if(!input||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||typeof input.active!=='boolean'||!Number.isSafeInteger(input.expectedVersion)
   ||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>100||new Set(input.accountIds).size!==input.accountIds.length)throw new StampError('カードと店舗の設定を確認してください');
 validateStampSettings(input.settings);
 if(!Number.isSafeInteger(input.settings.slotCount)||input.settings.slotCount!<1||input.settings.rewards.some(r=>r.stamps>input.settings.slotCount!))throw new StampError('マスの数と特典の場所を確認してください');
 for(const account of input.accountIds)stampId(account);
}

/** programSwitch は、元カードより上流の旧ルールのカードを同じ batch で新ルールへ替える文（新ルールの保存の時だけ使う）。 */
export async function saveStampCardWithNextTier(db:D1Database,tenantId:string,parent:{id:string}|{newId:string},parentInput:VisitStampCardInput,nextInput:VisitStampCardInput,programSwitch:D1PreparedStatement[]=[]):Promise<{card:VisitStampCard;nextCard:VisitStampCard}> {
 // 元カードの「次のカード」はサーバーが決める（送られた nextCardId は使わない）。決めた id を入れてから同じ確かめをかける。
 if(parentInput?.settings?.completion!=='next_card')throw new StampError('カードと店舗の設定を確認してください',400,['settings']);
 const old='id' in parent?await latestStampCard(db,stampId(parent.id),tenantId):null;
 const isMilestone=parentInput?.rewardRule==='milestone'||nextInput?.rewardRule==='milestone';
 if(!isMilestone&&old?.reward_rule==='milestone')throw new StampError('画面を読み直してから保存してください',409);
 if(isMilestone&&(parentInput?.rewardRule!=='milestone'||nextInput?.rewardRule!=='milestone'))throw new StampError('画面を読み直してから保存してください',409);
 const nextId=crypto.randomUUID(),parentSettings={...parentInput.settings,nextCardId:nextId};
 if(isMilestone){checkMilestoneCardInput({...parentInput,settings:parentSettings});checkMilestoneCardInput(nextInput);}
 else{checkLegacyCardInput({...parentInput,settings:parentSettings});checkLegacyCardInput(nextInput);}
 if(nextInput.expectedVersion!==0||('newId' in parent&&parentInput.expectedVersion!==0))throw new StampError('新しいカードの版は0です',400,['expectedVersion']);
 if(!nextInput.active)throw new StampError('次のカードには別の有効なカードを選んでください');
 if(parentInput.accountIds.some(a=>!nextInput.accountIds.includes(a)))throw new StampError('次のカードは同じ店舗で使えるカードを選んでください',400,['accountIds']);
 if(isMilestone){
  const nextSettings={...nextInput.settings};
  if(nextSettings.completion==='next_card')nextSettings.nextCardId=stampSeriesId(await latestStampCard(db,nextSettings.nextCardId!,tenantId));
  const parentSeries=old?stampSeriesId(old):(parent as {newId:string}).newId,parentDefinition=old?crypto.randomUUID():parentSeries;
  const writes:StampWriteCard[]=[
   {own:old?{id:old.id,version:parentInput.expectedVersion}:null,series:parentSeries,accountIds:parentInput.accountIds,
    length:{added:2,down:nextSettings.completion==='next_card'&&nextSettings.nextCardId?nextSettings.nextCardId:null}},
   {own:null,series:nextId,accountIds:nextInput.accountIds,link:linkOf(nextSettings,[parentSeries,nextId],true)},
  ];
  await checkStampWrite(db,tenantId,writes,STAMP_CHANGED_ELSEWHERE);
  if(old?.reward_rule==='balance'&&await db.prepare(`SELECT 1 FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
   WHERE w.card_id=? AND a.tenant_id=? AND f.user_id IS NOT NULL GROUP BY f.user_id HAVING COUNT(*)>1 LIMIT 1`).bind(old.id,old.tenant_id).first())throw new StampError('同じお客さまに別々の発行済みカードがあります。管理者が確認してください',409);
  const token=crypto.randomUUID(),guard=stampWriteGuard(tenantId,writes);
  const marked='EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)';
  const anchorId=old?old.id:parentDefinition;
  const statements:D1PreparedStatement[]=[];
  if(old){
   statements.push(db.prepare(`UPDATE visit_stamp_cards SET is_current=0,write_token=? WHERE id=?${guard.sql}`).bind(token,old.id,...guard.binds));
   statements.push(db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
    SELECT ?,?,?,?,?,?,?,'milestone',?,1 WHERE ${marked}`)
    .bind(parentDefinition,tenantId,parentInput.name.trim(),JSON.stringify(parentSettings),parentInput.active?1:0,token,old.version+1,parentSeries,old.id,token));
  }else{
   statements.push(db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
    SELECT ?,?,?,?,?,?,1,'milestone',NULL,1 WHERE 1${guard.sql}`)
    .bind(parentDefinition,tenantId,parentInput.name.trim(),JSON.stringify(parentSettings),parentInput.active?1:0,token,...guard.binds));
  }
  statements.push(
   db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
    SELECT ?,?,?,?,1,?,1,'milestone',NULL,1 WHERE ${marked}`)
    .bind(nextId,tenantId,nextInput.name.trim(),JSON.stringify(nextSettings),token,anchorId,token),
   db.prepare(`INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,value FROM json_each(?) WHERE ${marked}`)
    .bind(parentDefinition,JSON.stringify(parentInput.accountIds),parentDefinition,token),
   db.prepare(`INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,value FROM json_each(?) WHERE ${marked}`)
    .bind(nextId,JSON.stringify(nextInput.accountIds),nextId,token),
  );
  if(old?.reward_rule==='balance'){
   const programCards=await stampProgramCards(db,old.id),program=stampSeriesId(programCards[0]);
   for(const [stage,legacy] of programCards.entries())if(legacy.reward_rule==='balance'){
    statements.push(stampCasGuard(db,`EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND version=? AND reward_rule='balance' AND (?=1 OR is_current=1))`,[legacy.id,legacy.version,legacy.id===old.id?1:0]),
     ...freezeLegacyStampMembers(db,legacy,program,parentDefinition,token,stage));
   }
  }
  // 固定の照合（今の版であること）の後に、上流のカードの版を替える。
  statements.push(...programSwitch);
  try{
   const result=await db.batch(statements);if(!result[0].meta.changes)throw new StampError(STAMP_CHANGED_ELSEWHERE,409);
  }catch(error){if(error instanceof StampError)throw error;if(/UNIQUE constraint failed.*visit_stamp_cards|STAMP_STATE_CHANGED|malformed JSON/.test(String(error)))throw new StampError(STAMP_CHANGED_ELSEWHERE,409);throw error;}
  return {card:await readStampCard(db,await stampCard(db,parentDefinition,tenantId)),nextCard:await readStampCard(db,await stampCard(db,nextId,tenantId))};
 }
 const parentId=old?old.id:(parent as {newId:string}).newId;
 // 元カードと次の種類の2枚。元カードの上流＋2枚＋次の種類の先が上限まで。次の種類の先は元カードへ戻らない。
 const writes:StampWriteCard[]=[
  {own:old?{id:old.id,version:parentInput.expectedVersion}:null,series:parentId,accountIds:parentInput.accountIds,
   length:{added:2,down:nextInput.settings.completion==='next_card'&&nextInput.settings.nextCardId?nextInput.settings.nextCardId:null}},
  {own:null,series:nextId,accountIds:nextInput.accountIds,link:linkOf(nextInput.settings,[parentId,nextId])},
 ];
 await checkStampWrite(db,tenantId,writes,STAMP_CHANGED_ELSEWHERE);
 const token=crypto.randomUUID(),guard=stampWriteGuard(tenantId,writes);
 const marked='EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)';
 const statements=[
  old?db.prepare(`UPDATE visit_stamp_cards SET name=?,settings_json=?,active=?,write_token=?,version=version+1,updated_at=datetime('now')
   WHERE id=?${guard.sql}`)
   .bind(parentInput.name.trim(),JSON.stringify(parentSettings),parentInput.active?1:0,token,old.id,...guard.binds)
   :db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token) SELECT ?,?,?,?,?,? WHERE 1${guard.sql}`)
   .bind(parentId,tenantId,parentInput.name.trim(),JSON.stringify(parentSettings),parentInput.active?1:0,token,...guard.binds),
  db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token) SELECT ?,?,?,?,1,? WHERE ${marked}`)
   .bind(nextId,tenantId,nextInput.name.trim(),JSON.stringify(nextInput.settings),token,parentId,token),
  db.prepare(`INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,value FROM json_each(?) WHERE ${marked}`)
   .bind(nextId,JSON.stringify(nextInput.accountIds),nextId,token),
  db.prepare(`DELETE FROM visit_stamp_card_accounts WHERE card_id=? AND ${marked}`).bind(parentId,parentId,token),
  db.prepare(`INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) SELECT ?,value FROM json_each(?) WHERE ${marked}`)
   .bind(parentId,JSON.stringify(parentInput.accountIds),parentId,token),
 ];
 if(old&&parentSettings.expiryBasis!==undefined){const expiry=storedStampExpiry(parentSettings);
  statements.push(db.prepare(`UPDATE visit_stamp_wallets AS w SET expires_at=${expiry.sql} WHERE w.card_id=? AND ${marked}`).bind(...expiry.args,parentId,parentId,token));}
 try{
  const result=await db.batch(statements);if(!result[0].meta.changes)throw new StampError(STAMP_CHANGED_ELSEWHERE,409);
 }catch(error){if(error instanceof StampError)throw error;if(/UNIQUE constraint failed/.test(String(error)))throw new StampError(STAMP_CHANGED_ELSEWHERE,409);throw error;}
 return {card:await readStampCard(db,await stampCard(db,parentId,tenantId)),nextCard:await readStampCard(db,await stampCard(db,nextId,tenantId))};
}
