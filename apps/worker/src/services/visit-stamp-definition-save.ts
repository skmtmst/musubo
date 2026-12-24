import {freezeLegacyStampMembers,stampCasGuard} from './visit-stamp-members.js';
import type {VisitStampCardInput,VisitStampCard,VisitStampSettings} from '@line-crm/shared';
import {StampError,stampId,validateStampSettings,storedStampExpiry} from './visit-stamp-rules.js';
import {stampCard,readStampCard,latestStampCard,stampSeriesId,stampProgramCards,type CardRow} from './visit-stamp-definition-read.js';

/** 次のカードをたどる数の上限。これを超える鎖は、循環と同じく保存しない。 */
export const STAMP_CHAIN_LIMIT=50;
/**
 * 次のカードの鎖の確かめ（SQL の式）。start から今の版の「次のカード」をたどり、forbidden（系列の根）に戻る・上限を超えるなら真。
 * 保存の前の読み取り（文を出すため）と、batch の先頭の文の条件（検査の後に別のカードが変わった時に何も書かないため）の両方で、この1つを使う。
 * bind は start・テナント2つ・forbidden の数だけ。
 */
export function stampChainCycleSql(tenantId:string,start:string,forbidden:string[]):{sql:string;binds:unknown[]} {
 return {sql:`EXISTS(WITH RECURSIVE chain(id,depth) AS (SELECT ?,1 UNION ALL
  SELECT json_extract(c.settings_json,'$.nextCardId'),chain.depth+1 FROM chain
  JOIN visit_stamp_cards o ON o.id=chain.id AND o.tenant_id=?
  JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=COALESCE(o.series_id,o.id) AND c.is_current=1 AND c.tenant_id=o.tenant_id
  WHERE json_extract(c.settings_json,'$.completion')='next_card' AND chain.depth<${STAMP_CHAIN_LIMIT})
  SELECT 1 FROM chain LEFT JOIN visit_stamp_cards f ON f.id=chain.id AND f.tenant_id=?
  WHERE COALESCE(f.series_id,f.id,chain.id) IN (${forbidden.map(()=>'?').join(',')}) OR chain.depth>=${STAMP_CHAIN_LIMIT})`,
  binds:[start,tenantId,tenantId,...forbidden]};
}
/** 保存の前の読み取り。鎖が循環する（上限を超える）なら断る。 */
async function checkStampChain(db:D1Database,tenantId:string,start:string,forbidden:string[]):Promise<void> {
 const cycle=stampChainCycleSql(tenantId,start,forbidden);
 const row=await db.prepare(`SELECT ${cycle.sql} AS bad`).bind(...cycle.binds).first<{bad:number}>();
 if(row?.bad)throw new StampError('次のカードが循環しています');
}
/** batch の先頭の文に足す条件（鎖が循環しない時だけ書く）。次のカードを指さない時は条件なし。 */
function chainGuard(tenantId:string,settings:VisitStampSettings,forbidden:string[]):{sql:string;binds:unknown[]} {
 if(settings.completion!=='next_card'||!settings.nextCardId)return {sql:'',binds:[]};
 const cycle=stampChainCycleSql(tenantId,settings.nextCardId,forbidden);return {sql:` AND NOT ${cycle.sql}`,binds:cycle.binds};
}

/** 残高の決まりのカードの入力（名前・有効・版・店・設定）と、店が同じテナントで使えるか。 */
async function checkLegacyCardInput(db:D1Database,tenantId:string,input:VisitStampCardInput):Promise<void> {
  if(!input||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||typeof input.active!=='boolean'||!Number.isSafeInteger(input.expectedVersion)
    ||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>100||new Set(input.accountIds).size!==input.accountIds.length)throw new StampError('カードと店舗の設定を確認してください', 400, ["name","active","expectedVersion","accountIds"]);
  validateStampSettings(input.settings);
  for(const a of input.accountIds){stampId(a);if(!await db.prepare('SELECT id FROM line_accounts WHERE id=? AND tenant_id=? AND archived_at IS NULL').bind(a,tenantId).first())throw new StampError('指定した店舗は使えません',403);}
}
/** 次のカードの指定（有効・同じ店で使える・循環しない）。also は鎖に入ってはいけない別のカード。 */
async function checkLegacyNextCard(db:D1Database,tenantId:string,cardId:string,input:VisitStampCardInput,also:string[]=[]):Promise<void> {
  if (input.settings.completion !== 'next_card') return;
  const next = await stampCard(db, input.settings.nextCardId!, tenantId);
  if (next.id === cardId || also.includes(next.id) || !next.active) throw new StampError('次のカードには別の有効なカードを選んでください');
  const allowed = (await readStampCard(db, next)).accountIds;
  if (input.accountIds.some(a => !allowed.includes(a))) throw new StampError('次のカードは同じ店舗で使えるカードを選んでください', 400, ["accountIds"]);
  await checkStampChain(db,tenantId,next.id,[cardId,...also]);
}

export async function saveLegacyStampCard(db:D1Database,tenantId:string,input:VisitStampCardInput,id?:string,newId?:string):Promise<VisitStampCard> {
  await checkLegacyCardInput(db,tenantId,input);
  const cardId=id?stampId(id):newId??crypto.randomUUID();if(id)await stampCard(db,id,tenantId);else if(input.expectedVersion!==0)throw new StampError('新しいカードの版は0です', 400, ["expectedVersion"]);
  await checkLegacyNextCard(db,tenantId,cardId,input);
  const token=crypto.randomUUID(),chain=chainGuard(tenantId,input.settings,[cardId]);
  const statements=[db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token) SELECT ?,?,?,?,?,? WHERE ?=0
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,settings_json=excluded.settings_json,active=excluded.active,write_token=excluded.write_token,version=version+1,updated_at=datetime('now') WHERE tenant_id=? AND version=?${chain.sql}`)
    .bind(cardId,tenantId,input.name.trim(),JSON.stringify(input.settings),input.active?1:0,token,id?0:input.expectedVersion,tenantId,input.expectedVersion,...chain.binds)];
  // 更新の勝者だけが許可店を書き換える。UPDATEの版条件と同じトランザクション。
  statements.push(db.prepare('DELETE FROM visit_stamp_card_accounts WHERE card_id=? AND changes()=1').bind(cardId));
  for(const a of input.accountIds)statements.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_card_accounts(card_id,line_account_id)
    SELECT ?,? WHERE EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`).bind(cardId,a,cardId,token));
  if(input.settings.expiryBasis!==undefined){const expiry=storedStampExpiry(input.settings);
    statements.push(db.prepare(`UPDATE visit_stamp_wallets AS w SET expires_at=${expiry.sql} WHERE w.card_id=?
      AND EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`).bind(...expiry.args,cardId,cardId,token));}
  const result=await db.batch(statements);if(!result[0].meta.changes)throw new StampError('カードが更新されました。読み直してください',409);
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
 if(input.expectedVersion!==(old?.version??0))throw new StampError('カードが更新されました。読み直してください',409);
 for(const account of input.accountIds){stampId(account);if(!await db.prepare('SELECT 1 FROM line_accounts WHERE id=? AND tenant_id=? AND archived_at IS NULL').bind(account,tenantId).first())throw new StampError('指定した店舗は使えません',403);}
 const definition=(!old&&newId)||crypto.randomUUID(),series=old?stampSeriesId(old):definition,token=crypto.randomUUID(),settings={...input.settings};
 if(settings.completion==='next_card'){
  const next=await latestStampCard(db,settings.nextCardId!,tenantId);settings.nextCardId=stampSeriesId(next);
  if(stampSeriesId(next)===series||!next.active)throw new StampError('別の有効な次のカードを選んでください');
  const allowed=(await readStampCard(db,next)).accountIds;if(input.accountIds.some(a=>!allowed.includes(a)))throw new StampError('次のカードは同じ店舗で使えるカードを選んでください');
  await checkStampChain(db,tenantId,settings.nextCardId!,[series]);
  const other=await db.prepare(`SELECT id FROM visit_stamp_cards WHERE tenant_id=? AND is_current=1
    AND json_extract(settings_json,'$.completion')='next_card' AND json_extract(settings_json,'$.nextCardId')=?
    AND COALESCE(series_id,id)<>? LIMIT 1`).bind(tenantId,settings.nextCardId,series).first();
  if(other)throw new StampError('次の種類は別のカードからも使われています。設定を確認してください',409);
 }
 if(old?.reward_rule==='balance'&&await db.prepare(`SELECT 1 FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
 WHERE w.card_id=? AND a.tenant_id=? AND f.user_id IS NOT NULL GROUP BY f.user_id HAVING COUNT(*)>1 LIMIT 1`).bind(old.id,old.tenant_id).first())throw new StampError('同じお客さまに別々の発行済みカードがあります。管理者が確認してください',409);
 const statements:D1PreparedStatement[]=[];
 // 先頭の文に鎖の条件を入れる（検査の後に別のカードが変わって循環になるなら、何も書かずに 409）。
 const chain=chainGuard(tenantId,settings,[series]);
 if(old)statements.push(db.prepare(`UPDATE visit_stamp_cards SET is_current=0,write_token=? WHERE id=? AND is_current=1 AND version=?${chain.sql}`).bind(token,old.id,old.version,...chain.binds));
 statements.push(db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
 SELECT ?,?,?,?,?,?,?,'milestone',?,1 WHERE (? IS NULL OR EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?))${old?'':chain.sql}`)
 .bind(definition,tenantId,input.name.trim(),JSON.stringify(settings),input.active?1:0,token,(old?.version??0)+1,old?series:null,old?.id??null,old?.id??null,token,...(old?[]:chain.binds)));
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
const STAMP_CHANGED_ELSEWHERE='ほかで変わりました。画面を読み直してください';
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
export async function saveStampCardWithNextTier(db:D1Database,tenantId:string,parent:{id:string}|{newId:string},parentInput:VisitStampCardInput,nextInput:VisitStampCardInput):Promise<{card:VisitStampCard;nextCard:VisitStampCard}> {
 // 元カードの「次のカード」はサーバーが決める（送られた nextCardId は使わない）。決めた id を入れてから同じ確かめをかける。
 if(parentInput?.settings?.completion!=='next_card')throw new StampError('カードと店舗の設定を確認してください',400,['settings']);
 const nextId=crypto.randomUUID(),parentSettings={...parentInput.settings,nextCardId:nextId};
 await checkLegacyCardInput(db,tenantId,{...parentInput,settings:parentSettings});await checkLegacyCardInput(db,tenantId,nextInput);
 if(parentInput.rewardRule==='milestone'||nextInput.rewardRule==='milestone')throw new StampError('画面を読み直してから保存してください',409);
 if(nextInput.expectedVersion!==0||('newId' in parent&&parentInput.expectedVersion!==0))throw new StampError('新しいカードの版は0です',400,['expectedVersion']);
 if(!nextInput.active)throw new StampError('次のカードには別の有効なカードを選んでください');
 if(parentInput.accountIds.some(a=>!nextInput.accountIds.includes(a)))throw new StampError('次のカードは同じ店舗で使えるカードを選んでください',400,['accountIds']);
 const old='id' in parent?await latestStampCard(db,stampId(parent.id),tenantId):null;
 if(old?.reward_rule==='milestone')throw new StampError('画面を読み直してから保存してください',409);
 const parentId=old?old.id:(parent as {newId:string}).newId;
 await checkLegacyNextCard(db,tenantId,nextId,nextInput,[parentId]);
 // 元カード→次の種類→（次の種類の次のカード）… が元カードへ戻らないことも、先頭の文の条件に入れる。
 const token=crypto.randomUUID(),chain=chainGuard(tenantId,nextInput.settings,[parentId]);
 const marked='EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)';
 const statements=[
  old?db.prepare(`UPDATE visit_stamp_cards SET name=?,settings_json=?,active=?,write_token=?,version=version+1,updated_at=datetime('now')
   WHERE id=? AND tenant_id=? AND version=? AND reward_rule='balance' AND is_current=1${chain.sql}`)
   .bind(parentInput.name.trim(),JSON.stringify(parentSettings),parentInput.active?1:0,token,old.id,tenantId,parentInput.expectedVersion,...chain.binds)
   :db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token) SELECT ?,?,?,?,?,? WHERE 1${chain.sql}`)
   .bind(parentId,tenantId,parentInput.name.trim(),JSON.stringify(parentSettings),parentInput.active?1:0,token,...chain.binds),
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
