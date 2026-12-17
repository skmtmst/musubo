import {afterEach,beforeEach,expect,it} from 'vitest';
import type {HqInterpolationMapping} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../../test-utils/d1-sqlite.js';
import {mapHqInterpolationReferences,validateHqReferenceSources} from './hq-references.js';
import {validateLocalDefinitionReferences} from '../../services/interpolation-definition-references.js';
import {recipientBroadcastContext} from '../../services/recipient-broadcast-context.js';
import {renderBroadcastMessageContent} from '../../services/render-message.js';
let fixture:SqliteD1;
const tenant='00000000-0000-4000-8000-000000000001';
const mapping:HqInterpolationMapping={kind:'friend_field',sourceAccountId:'a',sourceDefinitionId:'field-a',sourceRevision:1,sourceKey:'source_name',targets:[{accountId:'a',definitionId:'field-a',revision:1,key:'source_name'},{accountId:'b',definitionId:'field-b',revision:1,key:'target_name'}]};
const source='{{field_ref:field-a:1:source_name}}';
beforeEach(()=>{
 fixture=createTestD1();
 fixture.raw.exec(`INSERT INTO tenants(id,name) VALUES('other-tenant','別の統括');
 INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('a','店A','a','unused','unused','${tenant}'),('b','店B','b','unused','unused','${tenant}'),('foreign','別統括の店','foreign','unused','unused','other-tenant');
 INSERT INTO friend_fields(id,name,field_key,type,status,version) VALUES('field-a','同じ名前','source_name','text','active',1),('field-b','同じ名前','target_name','text','active',1),('foreign-field','同じ名前','foreign_key','text','active',1);
 INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES('field-a','${tenant}','a','now'),('field-b','${tenant}','b','now'),('foreign-field','other-tenant','foreign','now');
 INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('friend-a','user-a','見本A','a'),('friend-b','user-b','見本B','b');
 INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('friend-a','field-a','店Aの値 {{name}}'),('friend-b','field-b','店Bの値');`);
});
afterEach(()=>fixture.raw.close());
it('明示したID対応だけで別キーの定義へ変換し、店と本人の値を分ける',async()=>{
 for(const accountId of ['a','b']) {
  const content=await mapHqInterpolationReferences(fixture.db,tenant,accountId,source,[mapping]);
  const context=await recipientBroadcastContext(fixture.db,{friendId:`friend-${accountId}`,accountId,displayName:'再解釈しない'},content,{});
  expect(renderBroadcastMessageContent('text',content,context)).toBe(accountId==='a'?'店Aの値 {{name}}':'店Bの値');
 }
});
it('同名の別店の項目を自動対応させず、未対応の店だけを止める',async()=>{
 const partial={...mapping,targets:mapping.targets.slice(0,1)};
 await expect(mapHqInterpolationReferences(fixture.db,tenant,'a',source,[partial])).resolves.toBe(source);
 await expect(mapHqInterpolationReferences(fixture.db,tenant,'b',source,[partial])).rejects.toMatchObject({status:409});
 await expect(mapHqInterpolationReferences(fixture.db,tenant,'b',source,undefined)).rejects.toMatchObject({status:409});
});
it.each(['source','target'])('別tenantの%s定義は保存時も配布時も拒否する',async side=>{
 const bad=side==='source'?{...mapping,sourceAccountId:'foreign',sourceDefinitionId:'foreign-field',sourceKey:'foreign_key'}:{...mapping,targets:[{accountId:'foreign',definitionId:'foreign-field',revision:1,key:'foreign_key'}]};
 await expect(validateHqReferenceSources(fixture.db,tenant,source,[bad])).rejects.toMatchObject({status:422});
 await expect(mapHqInterpolationReferences(fixture.db,tenant,'foreign',source,[bad])).rejects.toMatchObject({status:422});
});
it.each(['image','pdf'])('非公開添付の%sを文字へ変換しない',async type=>{
 fixture.raw.prepare('UPDATE friend_fields SET type_v6=? WHERE id=?').run(type,'field-b');
 await expect(validateHqReferenceSources(fixture.db,tenant,source,[mapping])).rejects.toMatchObject({status:422});
});
it('保存後の版変更と削除・停止を送信時に拒否する',async()=>{
 const local=await mapHqInterpolationReferences(fixture.db,tenant,'b',source,[mapping]);
 fixture.raw.exec("UPDATE friend_fields SET version=2 WHERE id='field-b'");
 await expect(validateLocalDefinitionReferences(fixture.db,'b',local)).rejects.toMatchObject({failures:[{reason:'definition_unavailable'}]});
 fixture.raw.exec("UPDATE friend_fields SET version=1,status='archived' WHERE id='field-b'");
 await expect(validateLocalDefinitionReferences(fixture.db,'b',local)).rejects.toMatchObject({failures:[{reason:'definition_unavailable'}]});
});
it('古いJSONと対応なしの通常本文を変えない',async()=>{
 await expect(mapHqInterpolationReferences(fixture.db,tenant,'a',{messageContent:'{{name}} {{var.hours}}'},undefined)).resolves.toEqual({messageContent:'{{name}} {{var.hours}}'});
});
it('元と先が交差する対応も1回だけ置換する',async()=>{
 fixture.raw.exec(`INSERT INTO friend_fields(id,name,field_key,type,status,version) VALUES('field-c','情報C','third_key','text','active',1); INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES('field-c','${tenant}','b','now')`);
 const second:HqInterpolationMapping={kind:'friend_field',sourceAccountId:'b',sourceDefinitionId:'field-b',sourceRevision:1,sourceKey:'target_name',targets:[{accountId:'b',definitionId:'field-c',revision:1,key:'third_key'}]};
 expect(await mapHqInterpolationReferences(fixture.db,tenant,'b',`${source} {{field_ref:field-b:1:target_name}}`,[mapping,second])).toBe('{{field_ref:field-b:1:target_name}} {{field_ref:field-c:1:third_key}}');
});
