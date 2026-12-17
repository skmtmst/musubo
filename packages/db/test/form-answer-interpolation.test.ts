import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyLayout } from '@line-crm/shared';
import { asD1 } from './d1-test-helper.js';
import { resolveFormAnswerInterpolation, listFormAnswerDefinitions } from '../src/form-answer-interpolation.js';
import { getFriendFieldMap } from '../src/friend-fields.js';

let sqlite: Database.Database;
let db: D1Database;
function layout(type='text',label='見本の質問',name='answer_key') {
  const l = emptyLayout();
  l.header = [{id:'block-id',kind:'input',type:type as 'text',name,label,required:false}];
  return JSON.stringify(l);
}
function submit(id:string, value:unknown, friend='friend-a', test=0, created='2026-12-12 10:00:00') {
  sqlite.prepare('INSERT INTO form_submissions VALUES (?,?,?,?,?,?,?)').run(id,'form-a',friend,'version-a',test,JSON.stringify({answer_key:value}),created);
}
const input = {accountId:'account-a',friendId:'friend-a',formId:'form-a',blockId:'block-id'};
beforeEach(()=>{
  sqlite = new Database(':memory:'); db = asD1(sqlite);
  sqlite.exec(`CREATE TABLE friends(id TEXT PRIMARY KEY,line_account_id TEXT);
    CREATE TABLE line_accounts(id TEXT PRIMARY KEY,tenant_id TEXT);
    CREATE TABLE forms(id TEXT PRIMARY KEY,current_published_version_id TEXT,status TEXT,is_active INT);
    CREATE TABLE form_accounts(form_id TEXT,line_account_id TEXT);
    CREATE TABLE form_versions(id TEXT PRIMARY KEY,form_id TEXT,name TEXT,layout TEXT);
    CREATE TABLE form_submissions(id TEXT PRIMARY KEY,form_id TEXT,friend_id TEXT,form_version_id TEXT,is_test INT,data TEXT,created_at TEXT);
    INSERT INTO friends VALUES ('friend-a','account-a'),('friend-b','account-a'),('friend-c','account-b');
    INSERT INTO line_accounts VALUES ('account-a','tenant-a'),('account-b','tenant-b');
    INSERT INTO forms VALUES ('form-a','version-a','active',1);
    INSERT INTO form_accounts VALUES ('form-a','account-a');
    CREATE TABLE friend_fields(id TEXT,field_key TEXT,type TEXT,type_v8 TEXT,type_v6 TEXT,options_json TEXT,default_value TEXT,status TEXT);
    CREATE TABLE friend_field_scopes(field_id TEXT,tenant_id TEXT,line_account_id TEXT);
    CREATE TABLE friend_fixed_fields(fixed_key TEXT,field_id TEXT);
    CREATE TABLE friend_field_values(field_id TEXT,friend_id TEXT,value TEXT);`);
  sqlite.prepare('INSERT INTO form_versions VALUES (?,?,?,?)').run('version-a','form-a','見本フォーム',layout());
});
afterEach(()=>sqlite.close());
describe('本人の正常な回答を安定ブロックIDで解決する',()=>{
  it('候補には定義だけを返す',async()=>{
    submit('one','秘密の回答');
    expect(JSON.stringify(await listFormAnswerDefinitions(db,'account-a'))).not.toContain('秘密の回答');
    expect(await listFormAnswerDefinitions(db,'account-b')).toEqual([]);
  });
  it('最新の本回答、同時刻はID降順で決める',async()=>{
    submit('a','古い回答'); submit('b','最新の回答'); submit('z','試し', 'friend-a',1); submit('zz','別人','friend-b');
    expect(await resolveFormAnswerInterpolation(db,input)).toBe('最新の回答');
  });
  it('契機の回答があれば最新へ差し替えない',async()=>{
    submit('a','契機');submit('z','最新');
    expect(await resolveFormAnswerInterpolation(db,{...input,triggerSubmissionId:'a'})).toBe('契機');
  });
  it.each(['other','test','missing'])('無効な契機から別の回答へ逃がさない: %s',async kind=>{
    submit('a','本回答');submit('other','別人','friend-b');submit('test','試し','friend-a',1);
    await expect(resolveFormAnswerInterpolation(db,{...input,triggerSubmissionId:kind})).rejects.toMatchObject({reason:'submission_unavailable'});
  });
  it('匿名・壊れたJSONは最新の本回答にしない',async()=>{
    submit('a','本回答');submit('z','匿名',null as unknown as string);
    sqlite.exec("INSERT INTO form_submissions VALUES ('zz','form-a','friend-a','version-a',0,'bad json','2026-12-12 11:00:00')");
    expect(await resolveFormAnswerInterpolation(db,input)).toBe('本回答');
  });
  it('別店・別本人の参照を拒否する',async()=>{
    submit('a','秘密');
    await expect(resolveFormAnswerInterpolation(db,{...input,accountId:'account-b'})).rejects.toMatchObject({reason:'form_unavailable'});
    await expect(resolveFormAnswerInterpolation(db,{...input,friendId:'friend-c'})).rejects.toMatchObject({reason:'form_unavailable'});
  });
  it('質問の改名では当時のブロックの保存キーを使う',async()=>{
    submit('a','当時の答え');
    sqlite.prepare('INSERT INTO form_versions VALUES (?,?,?,?)').run('version-new','form-a','見本フォーム',layout('text','新しい表示名','new_key'));
    sqlite.exec("UPDATE forms SET current_published_version_id='version-new'");
    expect(await resolveFormAnswerInterpolation(db,input)).toBe('当時の答え');
  });
  it('同じ表示名でもブロックIDが変わったら結びつけない',async()=>{
    submit('a','古い答え');
    sqlite.prepare('INSERT INTO form_versions VALUES (?,?,?,?)').run('version-new','form-a','見本フォーム',layout().replace('block-id','new-block'));
    sqlite.exec("UPDATE forms SET current_published_version_id='version-new'");
    await expect(resolveFormAnswerInterpolation(db,input)).rejects.toMatchObject({reason:'question_unavailable'});
  });
  it('複数選択は回答時の表示ラベルを連結する',async()=>{
    const l=JSON.parse(layout('checkbox'));l.header[0].choices=[{id:'one',label:'見本A'},{id:'two',label:'見本B'}];
    sqlite.prepare('UPDATE form_versions SET layout=?').run(JSON.stringify(l));submit('a',['見本A','見本B']);
    expect(await resolveFormAnswerInterpolation(db,input)).toBe('見本A, 見本B');
  });
  it.each(['file','booking'])('添付と予約のオブジェクトを文字列化しない: %s',async type=>{
    sqlite.prepare('UPDATE form_versions SET layout=?').run(layout(type));submit('a',{url:'https://private.invalid/file'});
    await expect(resolveFormAnswerInterpolation(db,input)).rejects.toMatchObject({reason:type==='file'?'attachment_only':'context_required'});
  });
  it.each([['text','   ','missing_answer'],['address',{},'missing_answer'],['checkbox',[{}],'invalid_answer']] as const)('空・不正な値を文字化しない: %s',async(type,value,reason)=>{
    sqlite.prepare('UPDATE form_versions SET layout=?').run(layout(type));submit('a',value);
    await expect(resolveFormAnswerInterpolation(db,input)).rejects.toMatchObject({reason});
  });
  it('その他を許す複数選択でもオブジェクトを文字列化しない',async()=>{
    const l=JSON.parse(layout('checkbox'));l.header[0].choices=[{id:'other',label:'その他',isOther:true}];
    sqlite.prepare('UPDATE form_versions SET layout=?').run(JSON.stringify(l));submit('a',{a:1});
    await expect(resolveFormAnswerInterpolation(db,input)).rejects.toMatchObject({reason:'invalid_answer'});
  });
  it('未回答で古い回答に遡らない',async()=>{
    submit('a','古い回答');submit('z','');
    await expect(resolveFormAnswerInterpolation(db,input)).rejects.toMatchObject({reason:'missing_answer'});
  });
  it('公開停止・削除されたフォームを拒否する',async()=>{
    submit('a','答え');sqlite.exec("UPDATE forms SET status='archived'");
    await expect(resolveFormAnswerInterpolation(db,input)).rejects.toMatchObject({reason:'form_unavailable'});
  });
});
describe('情報欄の値にも店と統括の境界を掛ける',()=>{
  function field(id:string,key:string,value:string,tenant:string|null,account:string|null,status='active') {
    sqlite.prepare('INSERT INTO friend_fields VALUES (?,?,?,NULL,NULL,NULL,?,?)').run(id,key,'text',value,status);
    if(tenant!==null) sqlite.prepare('INSERT INTO friend_field_scopes VALUES (?,?,?)').run(id,tenant,account);
  }
  it('同じキーの別店の値や既定値を混ぜない',async()=>{
    field('fa','memo','見本A','tenant-a','account-a');field('fb','memo','秘密B','tenant-b','account-b');
    sqlite.exec("INSERT INTO friend_field_values VALUES ('fb','friend-a','秘密の誤所属値')");
    expect(await getFriendFieldMap(db,'friend-a')).toEqual({memo:'見本A'});
    expect(await getFriendFieldMap(db,'unknown')).toEqual({});
  });
  it('統括共通のscopeは同じ統括の各店へ残す',async()=>{
    field('shared','memo','統括の共通値','tenant-a',null);
    sqlite.exec("INSERT INTO line_accounts VALUES ('another','tenant-a'); INSERT INTO friends VALUES ('another-friend','another')");
    expect(await getFriendFieldMap(db,'friend-a')).toEqual({memo:'統括の共通値'});
    expect(await getFriendFieldMap(db,'another-friend')).toEqual({memo:'統括の共通値'});
    expect(await getFriendFieldMap(db,'friend-c')).toEqual({});
  });
  it('scope行のない古い項目は既定以外の統括でも本人の値を保つ',async()=>{
    field('legacy','memo','古い値',null,null);
    sqlite.exec("INSERT INTO friend_field_values VALUES ('legacy','friend-a','見本Aの値'),('legacy','friend-c','見本Bの値')");
    expect(await getFriendFieldMap(db,'friend-a')).toEqual({memo:'見本Aの値'});
    expect(await getFriendFieldMap(db,'friend-c')).toEqual({memo:'見本Bの値'});
  });
  it('所有不明の旧カスタム項目の既定値を別統括へ出さない',async()=>{
    field('legacy','memo','他社の既定値',null,null);
    expect(await getFriendFieldMap(db,'friend-c')).toEqual({});
  });
  it('全店共通の固定欄は別統括でも本人の値を保つ',async()=>{
    field('fixed','fixed_email','',null,null);
    sqlite.exec("INSERT INTO friend_fixed_fields VALUES ('email','fixed'); INSERT INTO friend_field_values VALUES ('fixed','friend-c','sample@example.invalid')");
    expect(await getFriendFieldMap(db,'friend-c')).toEqual({fixed_email:'sample@example.invalid'});
  });
  it('共通と店専用に同じキーがあれば実際のMapで店専用が勝つ',async()=>{
    field('z-shared','memo','共通値','tenant-a',null);field('a-local','memo','店専用値','tenant-a','account-a');
    sqlite.exec("INSERT INTO friend_field_values VALUES ('a-local','friend-a','本人の店専用値')");
    expect(await getFriendFieldMap(db,'friend-a')).toEqual({memo:'本人の店専用値'});
  });
  it('状態で既存文面を空にする変更は今回加えない',async()=>{
    field('old','memo','既存の履歴値','tenant-a','account-a','archived');
    expect(await getFriendFieldMap(db,'friend-a')).toEqual({memo:'既存の履歴値'});
  });
});
