import {freezeLegacyStampMembers,stampCasGuard} from './visit-stamp-members.js';
import type {VisitStampCardInput,VisitStampCard,VisitStampSettings} from '@line-crm/shared';
import {StampError,stampId,validateStampSettings,storedStampExpiry} from './visit-stamp-rules.js';
import {stampCard,readStampCard,latestStampCard,stampSeriesId,stampProgramCards,type CardRow} from './visit-stamp-definition-read.js';

export async function saveLegacyStampCard(db:D1Database,tenantId:string,input:VisitStampCardInput,id?:string):Promise<VisitStampCard> {
  if(!input||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||typeof input.active!=='boolean'||!Number.isSafeInteger(input.expectedVersion)
    ||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>100||new Set(input.accountIds).size!==input.accountIds.length)throw new StampError('カードと店舗の設定を確認してください', 400, ["name","active","expectedVersion","accountIds"]);
  validateStampSettings(input.settings);
  for(const a of input.accountIds){stampId(a);if(!await db.prepare('SELECT id FROM line_accounts WHERE id=? AND tenant_id=? AND archived_at IS NULL').bind(a,tenantId).first())throw new StampError('指定した店舗は使えません',403);}
  const cardId=id?stampId(id):crypto.randomUUID();if(id)await stampCard(db,id,tenantId);else if(input.expectedVersion!==0)throw new StampError('新しいカードの版は0です', 400, ["expectedVersion"]);
  if (input.settings.completion === 'next_card') {
    const next = await stampCard(db, input.settings.nextCardId!, tenantId);
    if (next.id === cardId || !next.active) throw new StampError('次のカードには別の有効なカードを選んでください');
    const allowed = (await readStampCard(db, next)).accountIds;
    if (input.accountIds.some(a => !allowed.includes(a))) throw new StampError('次のカードは同じ店舗で使えるカードを選んでください', 400, ["accountIds"]);
    const seen=new Set([cardId]);let cursor:CardRow|undefined=next;
    while(cursor){if(seen.has(cursor.id))throw new StampError('次のカードが循環しています');seen.add(cursor.id);
      const s=JSON.parse(cursor.settings_json) as VisitStampSettings;cursor=s.completion==='next_card'&&s.nextCardId?await stampCard(db,s.nextCardId,tenantId):undefined;}
  }
  const token=crypto.randomUUID();
  const statements=[db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token) SELECT ?,?,?,?,?,? WHERE ?=0
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,settings_json=excluded.settings_json,active=excluded.active,write_token=excluded.write_token,version=version+1,updated_at=datetime('now') WHERE tenant_id=? AND version=?`)
    .bind(cardId,tenantId,input.name.trim(),JSON.stringify(input.settings),input.active?1:0,token,id?0:input.expectedVersion,tenantId,input.expectedVersion)];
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

export async function saveStampCard(db:D1Database,tenantId:string,input:VisitStampCardInput,id?:string):Promise<VisitStampCard>{
 if(!input)throw new StampError('入力を確認してください');
 const old=id?await latestStampCard(db,id,tenantId):null;
 if(input.rewardRule!=='milestone'){
  if(old?.reward_rule==='milestone')throw new StampError('画面を読み直してから保存してください',409);
  return saveLegacyStampCard(db,tenantId,input,id);
 }
 if(!input||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||typeof input.active!=='boolean'||!Number.isSafeInteger(input.expectedVersion)
   ||!Array.isArray(input.accountIds)||!input.accountIds.length||input.accountIds.length>100||new Set(input.accountIds).size!==input.accountIds.length)throw new StampError('カードと店舗の設定を確認してください');
 validateStampSettings(input.settings);
 if(!Number.isSafeInteger(input.settings.slotCount)||input.settings.slotCount!<1||input.settings.rewards.some(r=>r.stamps>input.settings.slotCount!))throw new StampError('マスの数と特典の場所を確認してください');
 if(input.expectedVersion!==(old?.version??0))throw new StampError('カードが更新されました。読み直してください',409);
 for(const account of input.accountIds){stampId(account);if(!await db.prepare('SELECT 1 FROM line_accounts WHERE id=? AND tenant_id=? AND archived_at IS NULL').bind(account,tenantId).first())throw new StampError('指定した店舗は使えません',403);}
 const definition=crypto.randomUUID(),series=old?stampSeriesId(old):definition,token=crypto.randomUUID(),settings={...input.settings};
 if(settings.completion==='next_card'){
  const next=await latestStampCard(db,settings.nextCardId!,tenantId);settings.nextCardId=stampSeriesId(next);
  if(stampSeriesId(next)===series||!next.active)throw new StampError('別の有効な次のカードを選んでください');
  const allowed=(await readStampCard(db,next)).accountIds;if(input.accountIds.some(a=>!allowed.includes(a)))throw new StampError('次のカードは同じ店舗で使えるカードを選んでください');
  const seen=new Set([series]);let cursor:CardRow|undefined=next;
  while(cursor){const root=stampSeriesId(cursor);if(seen.has(root))throw new StampError('次のカードが循環しています');seen.add(root);const s=JSON.parse(cursor.settings_json) as VisitStampSettings;cursor=s.completion==='next_card'&&s.nextCardId?await latestStampCard(db,s.nextCardId,tenantId):undefined;}
  const other=await db.prepare(`SELECT id FROM visit_stamp_cards WHERE tenant_id=? AND is_current=1
    AND json_extract(settings_json,'$.completion')='next_card' AND json_extract(settings_json,'$.nextCardId')=?
    AND COALESCE(series_id,id)<>? LIMIT 1`).bind(tenantId,settings.nextCardId,series).first();
  if(other)throw new StampError('次の種類は別のカードからも使われています。設定を確認してください',409);
 }
 if(old?.reward_rule==='balance'&&await db.prepare(`SELECT 1 FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
 WHERE w.card_id=? AND a.tenant_id=? AND f.user_id IS NOT NULL GROUP BY f.user_id HAVING COUNT(*)>1 LIMIT 1`).bind(old.id,old.tenant_id).first())throw new StampError('同じお客さまに別々の発行済みカードがあります。管理者が確認してください',409);
 const statements:D1PreparedStatement[]=[];
 if(old)statements.push(db.prepare('UPDATE visit_stamp_cards SET is_current=0,write_token=? WHERE id=? AND is_current=1 AND version=?').bind(token,old.id,old.version));
 statements.push(db.prepare(`INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active,write_token,version,reward_rule,series_id,is_current)
 SELECT ?,?,?,?,?,?,?,'milestone',?,1 WHERE ? IS NULL OR EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`)
 .bind(definition,tenantId,input.name.trim(),JSON.stringify(settings),input.active?1:0,token,(old?.version??0)+1,old?series:null,old?.id??null,old?.id??null,token));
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
