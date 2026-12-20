import {beforeEach,afterEach,describe,expect,it} from 'vitest';
import {emptyLayout} from '@line-crm/shared';
import {getFriendById} from '@line-crm/db';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {resolveRecipientInterpolationValues} from './recipient-interpolation-context.js';
import {resolveSendInterpolationExtra,expandSendCommonVars} from './interpolation-context.js';
import {expandVariables} from './message-interpolation.js';
import {renderChatMessageContent} from './manual-send-interpolation.js';
import {previewAutoReplyContent} from '../features/auto-replies/index.js';
import {validateTemplateMessage,assertResolvedRecipientMessage} from './template-message-validation.js';
let f:SqliteD1;
const token='{{answer:form-a:block-a}}';
function answer(id:string,friend:string,value:string,created='2026-12-12T10:00:00') {
  f.raw.prepare('INSERT INTO form_submissions(id,form_id,friend_id,form_version_id,is_test,data,created_at) VALUES(?,?,?,?,0,?,?)').run(id,'form-a',friend,'version-a',JSON.stringify({answer:value}),created);
}
beforeEach(()=>{
  f=createTestD1();
  f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token) VALUES('account-a','channel-a','見本の店','unused','unused'),('account-b','channel-b','見本の別店','unused','unused');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('friend-a','user-a','見本A','account-a'),('friend-b','user-b','見本B','account-a'),('friend-c','user-c','見本C','account-b');
    INSERT INTO forms(id,name) VALUES('form-a','見本のフォーム');
    INSERT INTO form_accounts(form_id,line_account_id) VALUES('form-a','account-a');`);
  const layout=emptyLayout();layout.header=[{id:'block-a',kind:'input',type:'textarea',name:'answer',label:'見本の質問'}];
  f.raw.prepare(`INSERT INTO form_versions(id,form_id,version_number,source_content_revision,name,fields,layout,save_to_metadata,published_at,created_at) VALUES('version-a','form-a',2,2,'見本のフォーム','[]',?,0,?,?)`).run(JSON.stringify(layout),'2026-12-12','2026-12-12');
  f.raw.exec("UPDATE forms SET content_revision=2,current_published_version_id='version-a' WHERE id='form-a'");
});
afterEach(()=>f.raw.close());
describe('回答を保存した後の本文解決',()=>{
  it('シナリオと初回で使う共通口は本人ごとの値を返す',async()=>{
    answer('a','friend-a','見本Aの答え');answer('b','friend-b','見本Bの答え');
    const a=await resolveSendInterpolationExtra(f.db,'friend-a',token,{kind:'scenario',id:'sample-scenario'});
    const b=await resolveSendInterpolationExtra(f.db,'friend-b',token,{kind:'first_step',id:'sample-first'});
    expect(expandVariables(token,{id:'friend-a',display_name:'見本A',user_id:null},undefined,'text',a)).toBe('見本Aの答え');
    expect(expandVariables(token,{id:'friend-b',display_name:'見本B',user_id:null},undefined,'text',b)).toBe('見本Bの答え');
  });
  it('回答後の直接送信では契機の回答を優先し、最新へ置き換えない',async()=>{
    answer('a','friend-a','契機の答え');answer('z','friend-a','後の答え');
    expect(await expandSendCommonVars(f.db,token,{kind:'form_reply',id:'form-a',triggerFormId:'form-a',triggerSubmissionId:'a'},{friendId:'friend-a',messageType:'text'})).toBe('契機の答え');
  });
  it('自動応答の見本も実行と同じ回答を読む',async()=>{
    answer('a','friend-a','見本の回答');
    const friend=(await getFriendById(f.db,'friend-a'))!;
    const rule={response_type:'text',response_content:token,template_id:null} as Parameters<typeof previewAutoReplyContent>[2];
    expect((await previewAutoReplyContent(f.db,friend,rule)).content).toBe('見本の回答');
  });
  it('別店・未回答は理由付きで止まり、本文や値をエラーへ入れない',async()=>{
    answer('a','friend-a','秘密の見本値');
    await expect(resolveRecipientInterpolationValues(f.db,'friend-c',token)).rejects.toMatchObject({failures:[{token:'answer:form-a:block-a',reason:'form_unavailable'}]});
    const result=await renderChatMessageContent(f.db,{id:'friend-b',display_name:'見本B',line_account_id:'account-a'},'text',token);
    expect(result.unresolved).toEqual(['answer:form-a:block-a']);expect(JSON.stringify(result.failures)).not.toContain('秘密の見本値');
  });
  it('値の中の参照記法は再実行せず、JSONを壊さない',async()=>{
    const value='見本 "回答"\n$& {{var.secret}}';answer('a','friend-a',value);
    const content=JSON.stringify({type:'bubble',body:{type:'text',text:token}});
    const extra=await resolveSendInterpolationExtra(f.db,'friend-a',content,{kind:'scenario',id:'sample'});
    expect(JSON.parse(expandVariables(content,{id:'friend-a',display_name:'見本A',user_id:null},undefined,'flex',extra)).body.text).toBe(value);
    const rendered=await renderChatMessageContent(f.db,{id:'friend-a',display_name:'見本A',line_account_id:'account-a'},'text',token);
    expect(rendered.content).toBe(value);expect(rendered.unresolved).toEqual([]);
  });
  it('長い参照記法のカードは保存でき、展開後に上限を超えると送信を止める',async()=>{
    const column=[{title:token,text:'見本の本文',actions:[{type:'message',label:'見本',text:'見本'}]}];
    expect(validateTemplateMessage('carousel',JSON.stringify(column))).toEqual({ok:true});
    answer('a','friend-a','あ'.repeat(41));
    const extra=await resolveSendInterpolationExtra(f.db,'friend-a',JSON.stringify(column),{kind:'scenario',id:'sample'});
    expect(()=>expandVariables(JSON.stringify(column),{id:'friend-a',display_name:'見本A',user_id:null},undefined,'carousel',extra)).toThrow('recipient_interpolation_unresolved');
  });
  it('新しい値をURLやpostbackへ差し込まない',async()=>{
    answer('a','friend-a','見本の回答');
    const content=JSON.stringify({type:'bubble',action:{type:'postback',label:'見本',data:token}});
    expect(validateTemplateMessage('flex',content)).toMatchObject({ok:false});
  });
});

it('旧い札の保存用の数え方と送信実値の上限も分ける',()=>{
  const original='あ'.repeat(4999)+'{{field.sample_long_field_key}}';
  expect(validateTemplateMessage('text',original)).toEqual({ok:true});
  expect(()=>assertResolvedRecipientMessage('text',original,'あ'.repeat(5001))).toThrow('recipient_interpolation_unresolved');
});

it('新しい回答と紹介コードを一緒に使っても紹介の条件を失わない',async()=>{
  answer('a','friend-a','見本の答え');
  f.raw.exec("UPDATE friends SET ref_code='sample-ref' WHERE id='friend-a'");
  expect(await expandSendCommonVars(f.db,`${token} {{#if_ref}}紹介:{{ref}}{{/if_ref}}`,{kind:'form_reply',id:'sample'},{friendId:'friend-a',messageType:'text'})).toBe('見本の答え 紹介:sample-ref');
});
it('質問つきflexの控え本文をJSONとして検査しない',()=>{
  expect(validateTemplateMessage('flex','控え {{answer:sample-form:sample-block}}',false)).toEqual({ok:true});
});

it('店変更の失敗に名前や配信日を混ぜず、本人参照だけを示す',async()=>{
  await expect(resolveRecipientInterpolationValues(f.db,'friend-a',`{{name}} {{date}} ${token}`,{expectedAccountId:'account-b'})).rejects.toMatchObject({failures:[{token:'answer:form-a:block-a',reason:'account_changed'}]});
});
it('通知文脈の予約値は欠けた項目だけを失敗として示す',async()=>{
  await expect(resolveRecipientInterpolationValues(f.db,'friend-a','{{reservation.reservation_datetime}} {{reservation.meet_url}}',{
    reservationValues:{reservation_datetime:'2027-01-01 10:00'},
  })).rejects.toMatchObject({failures:[{token:'reservation.meet_url',reason:'reservation_unavailable'}]});
});
