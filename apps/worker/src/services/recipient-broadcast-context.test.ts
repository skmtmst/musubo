import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {emptyLayout,needsPerRecipientDelivery} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {recipientBroadcastContext} from './recipient-broadcast-context.js';
import {renderBroadcastMessageContent} from './render-message.js';
const delivery=vi.hoisted(()=>({push:vi.fn(async()=>({requestId:'sample-request'})),multicast:vi.fn(async()=>({requestId:'sample-multicast'}))}));
vi.mock('@line-crm/line-sdk',async original=>({...await original<typeof import('@line-crm/line-sdk')>(),LineClient:vi.fn().mockImplementation(function(){return {pushMessageWithRequestId:delivery.push,pushMessage:delivery.push,multicast:delivery.multicast};})}));
let testDb:SqliteD1;
const token='{{answer:sample-form:sample-block}}';
beforeEach(()=>{
  vi.clearAllMocks();
  testDb=createTestD1();
  testDb.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token) VALUES('sample-account','sample-channel','見本の店','unused','unused');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('sample-a','sample-user-a','見本A','sample-account'),('sample-b','sample-user-b','見本B','sample-account');`);
  const layout=emptyLayout();layout.header=[{id:'sample-block',kind:'input',type:'text',name:'answer',label:'見本の質問'}];
  testDb.raw.prepare('INSERT INTO forms(id,name,layout) VALUES(?,?,?)').run('sample-form','見本のフォーム',JSON.stringify(layout));
  testDb.raw.exec("INSERT INTO form_accounts(form_id,line_account_id) VALUES('sample-form','sample-account')");
  for(const [id,answer] of [['a','見本Aの答え {{var.literal}}'],['b','見本Bの答え']])testDb.raw.prepare(`INSERT INTO form_submissions(id,form_id,friend_id,form_version_id,is_test,data) VALUES(?,'sample-form',?,'form-version-v1-sample-form',0,?)`).run(`sample-${id}`,`sample-${id}`,JSON.stringify({answer}));
});
afterEach(()=>testDb.raw.close());
describe('一斉配信の本人値と固定済み共通情報',()=>{
  it('A/Bの回答を分け、予約保存した共通情報を読み直さない',async()=>{
    const content=`{{name}} ${token} {{var.hours}}`;
    const fixedVars={hours:'予約時に固定した見本の営業時間 {{var.literal}}'};
    const wide={vars:fixedVars,deliveredAt:new Date('2026-12-12T00:00:00Z')};
    testDb.raw.exec("INSERT INTO common_vars(id,line_account_id,name,var_key,value) VALUES('sample-current-var','sample-account','見本の営業時間','hours','変更後の値')");
    const outputs=[];
    for(const [id,name] of [['a','見本A'],['b','見本B']]) {
      const context=await recipientBroadcastContext(testDb.db,{friendId:`sample-${id}`,accountId:'sample-account',displayName:name},content,wide);
      expect(context.vars).toBe(fixedVars);
      outputs.push(renderBroadcastMessageContent('text',content,context));
    }
    expect(outputs).toEqual(['見本A 見本Aの答え {{var.literal}} 予約時に固定した見本の営業時間 {{var.literal}}','見本B 見本Bの答え 予約時に固定した見本の営業時間 {{var.literal}}']);
    expect(needsPerRecipientDelivery(content)).toBe(true);
  });
  it('未回答の人だけを解決不能にし、別の人の回答を流用しない',async()=>{
    testDb.raw.exec("DELETE FROM form_submissions WHERE friend_id='sample-b'");
    await expect(recipientBroadcastContext(testDb.db,{friendId:'sample-b',accountId:'sample-account',displayName:'見本B'},token,{})).rejects.toMatchObject({failures:[{token:'answer:sample-form:sample-block'}]});
    const context=await recipientBroadcastContext(testDb.db,{friendId:'sample-a',accountId:'sample-account',displayName:'見本A'},token,{});
    expect(renderBroadcastMessageContent('text',token,context)).toContain('見本Aの答え');
  });
});

it('実際のキュー配信もA/Bを分け、本文中の札を再解釈せず再cronでも重複しない',async()=>{
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'all',?,'sending',0,0,'sample-account')`).run(token,JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.multicast).not.toHaveBeenCalled();
  expect(delivery.push).toHaveBeenCalledTimes(2);
  const texts=delivery.push.mock.calls.map(args=>(args as unknown as [string,Array<{text:string}>])[1][0].text);
  expect(texts).toEqual(expect.arrayContaining(['見本Aの答え {{var.literal}}','見本Bの答え']));
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(2);
});

it('共通情報の見本と通知欄も一度だけ展開し、実値内の札はそのまま送る',async()=>{
  const {renderMessageParts,assertMessagePartsResolved}=await import('../features/broadcasts/broadcast-message-set.js');
  const parts=[{id:'sample',messageType:'text',messageContent:'{{var.hours}}',altText:'{{name}}'}];
  const rendered=renderMessageParts(parts,{vars:{hours:'見本 {{var.literal}}'},displayName:'見本 {{name}}'});
  expect(()=>assertMessagePartsResolved(rendered)).not.toThrow();
  expect(rendered[0]).toMatchObject({messageContent:'見本 {{var.literal}}',altText:'見本 {{name}}'});
});

it('未回答の先頭は未送信失敗にし、回答済みの次の人へ送り続ける',async()=>{
  testDb.raw.exec("DELETE FROM form_submissions WHERE friend_id='sample-a'");
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'all',?,'sending',0,0,'sample-account')`).run(token,JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(1);
  const claims=testDb.raw.prepare('SELECT friend_id,state,dispatched_at,error_code FROM broadcast_send_claims ORDER BY friend_id').all();
  expect(claims).toEqual([expect.objectContaining({friend_id:'sample-a',state:'failed',dispatched_at:null,error_code:'recipient_interpolation_unresolved'}),expect.objectContaining({friend_id:'sample-b',state:'sent'})]);
  expect(JSON.stringify(claims)).not.toContain('unknown');
});
it('カードの長い参照記法を展開前に実値として検査せず、本人の短い値を送る',async()=>{
  for(const id of ['a','b'])testDb.raw.prepare('UPDATE form_submissions SET data=? WHERE friend_id=?').run(JSON.stringify({answer:id.toUpperCase()}),`sample-${id}`);
  const content=JSON.stringify({cards:[{title:token,description:'見本の説明',actionType:'message',actionLabel:token,actionText:'見本'}]});
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,message_bubbles_json,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text','見本',?,'all',?,'sending',0,0,'sample-account')`).run(JSON.stringify([{id:'sample-card',type:'card_message',content:JSON.parse(content)}]),JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(delivery.push.mock.calls)).not.toContain('answer:');
});

it('未回答の相手は回答登録後の明示再送で送信し、送達済みの相手は除外する',async()=>{
  testDb.raw.exec("DELETE FROM form_submissions WHERE friend_id='sample-a'");
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'all',?,'sending',0,0,'sample-account')`).run(token,JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  const {getRetryableRecipientIds,reopenFailedClaims,beginBroadcastRetryAttempt}=await import('@line-crm/db');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(1);
  expect(await getRetryableRecipientIds(testDb.db,'sample-broadcast')).toEqual(['sample-a']);
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(1);
  testDb.raw.prepare(`INSERT INTO form_submissions(id,form_id,friend_id,form_version_id,is_test,data) VALUES('sample-fixed','sample-form','sample-a','form-version-v1-sample-form',0,?)`).run(JSON.stringify({answer:'見本Aの修正した答え'}));
  const version=testDb.raw.prepare("SELECT lock_version FROM broadcasts WHERE id='sample-broadcast'").get() as {lock_version:number};
  expect(await beginBroadcastRetryAttempt(testDb.db,{id:'sample-broadcast',expectedVersion:version.lock_version,segmentConditions:null})).toMatchObject({changes:1,attemptNo:2});
  expect(await reopenFailedClaims(testDb.db,'sample-broadcast',2)).toBe(1);
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(2);
  expect(delivery.push).toHaveBeenLastCalledWith('sample-user-a',[{type:'text',text:'見本Aの修正した答え'}],expect.any(String),expect.anything());
});

it('送信権が変わった後や外へ出した台帳を未送信失敗に書き換えない',async()=>{
  const {recordBroadcastPreparationFailure,getRetryableRecipientIds,reopenFailedClaims}=await import('@line-crm/db');
  testDb.raw.exec("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,line_account_id) VALUES('sample-broadcast','見本','text','見本','all','sending','sample-account')");
  const input={broadcastId:'sample-broadcast',friendId:'sample-a',accountId:'sample-account',attemptNo:1,lockVersion:1};
  expect(await recordBroadcastPreparationFailure(testDb.db,{...input,lockVersion:2})).toBe(false);
  expect(await recordBroadcastPreparationFailure(testDb.db,input)).toBe(false);
  testDb.raw.exec("UPDATE broadcasts SET batch_offset=-1 WHERE id='sample-broadcast'");
  expect(await recordBroadcastPreparationFailure(testDb.db,input)).toBe(true);
  expect(testDb.raw.prepare("SELECT dispatched_at FROM broadcast_send_claims").get()).toEqual({dispatched_at:null});
  for(const state of ['sent','unknown','failed']) {
    testDb.raw.prepare("UPDATE broadcast_send_claims SET state=?,dispatched_at='2026-12-12 10:00:00'").run(state);
    expect(await recordBroadcastPreparationFailure(testDb.db,input)).toBe(false);
    expect(await getRetryableRecipientIds(testDb.db,'sample-broadcast')).toEqual([]);
    expect(await reopenFailedClaims(testDb.db,'sample-broadcast',2)).toBe(0);
  }
});

it('重複除外配信でも本人の回答を使い、未回答者の修正再送を分離する',async()=>{
  testDb.raw.exec("DELETE FROM form_submissions WHERE friend_id='sample-a'");
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,account_ids,dedup_priority,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'multi-account-dedup',?,?,'sending',0,0,'sample-account')`).run(token,JSON.stringify(['sample-account']),JSON.stringify(['sample-account']));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  const {beginBroadcastRetryAttempt,reopenFailedClaims}=await import('@line-crm/db');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.multicast).not.toHaveBeenCalled();
  expect(delivery.push).toHaveBeenCalledTimes(1);
  expect(delivery.push.mock.calls[0]).toEqual(expect.arrayContaining(['sample-user-b',[{type:'text',text:'見本Bの答え'}]]));
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(1);
  testDb.raw.prepare(`INSERT INTO form_submissions(id,form_id,friend_id,form_version_id,is_test,data) VALUES('sample-fixed','sample-form','sample-a','form-version-v1-sample-form',0,?)`).run(JSON.stringify({answer:'見本Aの答え'}));
  const version=testDb.raw.prepare("SELECT lock_version FROM broadcasts WHERE id='sample-broadcast'").get() as {lock_version:number};
  expect(await beginBroadcastRetryAttempt(testDb.db,{id:'sample-broadcast',expectedVersion:version.lock_version,segmentConditions:null})).toMatchObject({changes:1,attemptNo:2});
  expect(await reopenFailedClaims(testDb.db,'sample-broadcast',2)).toBe(1);
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(2);
  expect(delivery.push.mock.calls[1]).toEqual(expect.arrayContaining(['sample-user-a',[{type:'text',text:'見本Aの答え'}]]));
});

it('予約情報の一斉配信は相手ごとの相談URLを送り、共通送信にまとめない',async()=>{
  for(const id of ['a','b'])testDb.raw.prepare(`INSERT INTO meet_consultations(id,external_event_id,friend_id,title,starts_at,ends_at,meet_url,status) VALUES(?,?,?,'見本の相談','2099-01-01T01:00:00Z','2099-01-01T02:00:00Z',?,'confirmed')`).run(`sample-meet-${id}`,`sample-event-${id}`,`sample-${id}`,`https://meet.google.com/sample-${id}`);
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text','{{reservation.meet_url}}','all',?,'sending',0,0,'sample-account')`).run(JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.multicast).not.toHaveBeenCalled();
  expect(delivery.push).toHaveBeenCalledTimes(2);
  for(const id of ['a','b'])expect(delivery.push).toHaveBeenCalledWith(`sample-user-${id}`,[{type:'text',text:`https://meet.google.com/sample-${id}`}],expect.any(String),expect.anything());
});
it('展開した通知欄の文字数超過も、送信前の理由付き失敗として扱う',async()=>{
  const {renderMessageParts}=await import('../features/broadcasts/broadcast-message-set.js');
  expect(()=>renderMessageParts([{id:'sample',messageType:'text',messageContent:'見本',altText:'{{name}}'}],{displayName:'あ'.repeat(401)})).toThrowError(expect.objectContaining({failures:[{token:'altText',reason:'message_too_long'}]}));
});

it('共通情報の実値にある札を宛先分類や未対応判定で再走査しない',async()=>{
  const literal='見本 {{name}} {{answer:sample-form:sample-block}} {{unknown}}';
  testDb.raw.prepare("INSERT INTO common_vars(id,line_account_id,name,var_key,value) VALUES('sample-var','sample-account','見本','hours',?)").run(literal);
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text','{{var.hours}}','all',?,'sending',0,0,'sample-account')`).run(JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).not.toHaveBeenCalled();
  expect(delivery.multicast).toHaveBeenCalledTimes(1);
  expect(delivery.multicast.mock.calls[0]).toEqual(expect.arrayContaining([[{type:'text',text:literal}]]));
  expect(testDb.raw.prepare("SELECT status,batch_offset FROM broadcasts WHERE id='sample-broadcast'").get()).toMatchObject({status:'sent',batch_offset:2});
});
it('重複除外配信は通知欄だけの共通情報も店別に解決する',async()=>{
  testDb.raw.exec("INSERT INTO common_vars(id,line_account_id,name,var_key,value) VALUES('sample-var','sample-account','見本','hours','見本の営業時間')");
  const bubble={type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'text',text:'見本の本文'}]}};
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,alt_text,target_type,account_ids,dedup_priority,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','flex',?,'{{var.hours}}','multi-account-dedup',?,?,'sending',0,0,'sample-account')`).run(JSON.stringify(bubble),JSON.stringify(['sample-account']),JSON.stringify(['sample-account']));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.multicast).toHaveBeenCalledTimes(1);
  expect(delivery.multicast.mock.calls[0]).toEqual(expect.arrayContaining([[{type:'flex',altText:'見本の営業時間',contents:bubble}]]));
});
it('本人の所属が変わっても未送信失敗の記録でバッチを進められる',async()=>{
  const {recordBroadcastPreparationFailure}=await import('@line-crm/db');
  testDb.raw.exec("INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,batch_offset,line_account_id) VALUES('sample-broadcast','見本','text','見本','all','sending',-1,'sample-account');UPDATE friends SET line_account_id=NULL WHERE id='sample-a'");
  expect(await recordBroadcastPreparationFailure(testDb.db,{broadcastId:'sample-broadcast',friendId:'sample-a',accountId:'sample-account',attemptNo:1,lockVersion:1})).toBe(true);
});

it('名前を使わない回答配信は表示名が空でも本人別キューへ登録する',async()=>{
  testDb.raw.exec("UPDATE friends SET display_name=NULL");
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'all','draft',0,0,'sample-account')`).run(token);
  const {processBroadcastSend,processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processBroadcastSend(testDb.db,{} as never,'sample-broadcast');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.multicast).not.toHaveBeenCalled();expect(delivery.push).toHaveBeenCalledTimes(2);
});
it('通知欄の旧店舗名の札も共通情報の正規キーへそろえる',async()=>{
  const {parseBroadcastMessageParts,combinedMessageContent}=await import('../features/broadcasts/broadcast-message-set.js');
  const parts=parseBroadcastMessageParts({messageType:'text',messageContent:'見本',altText:'{店の電話番号} {予約ページ}'});
  expect(combinedMessageContent(parts)).toBe('見本\n{{var.store_phone}} {{var.reservation_url}}');
});

it.each(['missing','archived','foreign'])('一斉配信は%sの友だち情報をLINEへ出さない',async state=>{
  testDb.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token) VALUES('other-account','other-channel','別の店','unused','unused')");
  if(state!=='missing') {
    testDb.raw.prepare("INSERT INTO friend_fields(id,name,field_key,type,status) VALUES('insert-field','見本の項目','insert_value','text',?)").run(state==='archived'?'archived':'active');
    testDb.raw.prepare("INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) SELECT 'insert-field',COALESCE(tenant_id,'00000000-0000-4000-8000-000000000001'), id,'2027-01-01T00:00:00Z' FROM line_accounts WHERE id=?").run(state==='foreign'?'other-account':'sample-account');
  }
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'all',?,'sending',0,0,'sample-account')`).run('{{field.insert_value}}',JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).not.toHaveBeenCalled();
  expect(delivery.multicast).not.toHaveBeenCalled();
});

it('すぐ送ると同じキューで名前・情報・回答・配信日・店を送信直前まで解決する',async()=>{
  testDb.raw.exec(`UPDATE line_accounts SET liff_id='sample-liff' WHERE id='sample-account';
    UPDATE form_submissions SET data='{"answer":"見本の回答"}';
    INSERT INTO friend_fields(id,name,field_key,type) VALUES('insert-field','見本の項目','insert_value','text');
    INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) SELECT 'insert-field',COALESCE(tenant_id,'00000000-0000-4000-8000-000000000001'),id,'2027-01-01T00:00:00Z' FROM line_accounts WHERE id='sample-account';
    INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('sample-a','insert-field','見本の値');
    INSERT INTO common_vars(id,line_account_id,name,var_key,value) VALUES('insert-var','sample-account','営業時間','hours','10時から');
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('insert-staff','sample-account','見本の担当','見本の担当');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('insert-menu','sample-account','見本の相談',60,0);`);
  for(const id of ['a','b'])testDb.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at,meeting_url)
    VALUES(?,'sample-account',?,'insert-staff','insert-menu','2030-02-01T00:00:00Z','2030-02-01T01:00:00Z','2030-02-01T01:00:00Z','confirmed',0,'2027-01-01T00:00:00Z','https://meet.google.com/sample-only')`).run(`insert-booking-${id}`,`sample-${id}`);
  const content=`{{name}} {{field.insert_value}} {{var.hours}} ${token} {{date:ymd}} {{date+1:md}} {{days_until:2030-01-01}} {{account.name}} {{liff_id}} {{reservation.reservation_datetime}} {{reservation.course_name}} {{reservation.menu_name}} {{reservation.guest_count}} {{reservation.staff_name}} {{reservation.meet_url}}`;
  testDb.raw.prepare(`INSERT INTO broadcasts(id,title,message_type,message_content,target_type,segment_conditions,status,batch_offset,track_links,line_account_id) VALUES('sample-broadcast','見本の配信','text',?,'all',?,'sending',0,0,'sample-account')`).run(content,JSON.stringify([{type:'is_following',value:true}]));
  const {processQueuedBroadcasts}=await import('../features/broadcasts/broadcast.js');
  await processQueuedBroadcasts(testDb.db,{} as never);
  expect(delivery.push).toHaveBeenCalledTimes(2);
  const texts=delivery.push.mock.calls.map(args=>(args as unknown as [string,Array<{text:string}>])[1][0].text);
  for(const text of texts) {expect(text).not.toContain('{{');expect(text).toContain('見本の店');expect(text).toContain('見本の回答');expect(text).toContain('10時から');}
  expect(texts.some(text=>text.includes('見本の値'))).toBe(true);
});
