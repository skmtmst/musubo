import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gapApp, gapCall, gapFixture } from '../test-utils/gap1.js';
import { useSqliteClock } from '../test-utils/sqlite-clock.js';
import { friends } from './friends.js';

const push = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@line-crm/line-sdk', async original => ({
  ...await original<typeof import('@line-crm/line-sdk')>(),
  LineClient: class { pushMessage = push; },
}));
let fixture: ReturnType<typeof gapFixture>;
beforeEach(() => {
  vi.useFakeTimers({toFake:['Date']}); vi.setSystemTime(new Date('2026-11-18T01:00:00Z'));
  fixture=gapFixture(); useSqliteClock(fixture.raw,()=>new Date()); push.mockClear();
});
afterEach(() => { fixture.raw.close(); vi.useRealTimers(); });
it('友だちへの直接送信は未解決の共通情報を送らない',async()=>{
  const app=gapApp(fixture,[friends]);
  const send=()=>gapCall(app,'/api/friends/f/messages','POST',{content:'営業時間: {{var.hours}}',trackLinks:false},'aaaaaaaa-1111-4111-8111-111111111111');
  const missing=await send(); expect(missing.status).toBe(422);
  expect(await missing.json()).toMatchObject({code:'UNRESOLVED_TEMPLATE_VARIABLES'});
  expect(push).not.toHaveBeenCalled();
  expect(fixture.raw.prepare('SELECT var_key,reason FROM common_var_resolution_failures').all()).toEqual([{var_key:'hours',reason:'missing'}]);
  fixture.raw.prepare("INSERT INTO common_vars(id,line_account_id,name,var_key,type,value) VALUES('hours','a','営業時間','hours','text','10時')").run();
  expect((await send()).status).toBe(200);
  expect(push).toHaveBeenCalledWith('Uf',[{type:'text',text:'営業時間: 10時'}],expect.any(String));
});

it('友だち直接送信の通知欄も本人値を一度だけ展開し、欠損や超過は送らない',async()=>{
  const app=gapApp(fixture,[friends]);
  const content=JSON.stringify({type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'text',text:'見本の本文'}]}});
  fixture.raw.prepare("UPDATE friends SET display_name=? WHERE id='f'").run('見本 {{name}}');
  const send=(altText:string,key:string)=>gapCall(app,'/api/friends/f/messages','POST',{messageType:'flex',content,altText,trackLinks:false},key);
  expect((await send('{{var.missing}}','aaaaaaaa-1111-4111-8111-111111111111')).status).toBe(422);
  expect((await send('あ'.repeat(401),'aaaaaaaa-1111-4111-8111-111111111112')).status).toBe(422);
  expect(push).not.toHaveBeenCalled();
  const res=await send('{{name}}へのご案内','aaaaaaaa-1111-4111-8111-111111111113');
  expect(res.status,await res.clone().text()).toBe(200);
  expect(push).toHaveBeenCalledWith('Uf',[{type:'flex',altText:'見本 {{name}}へのご案内',contents:JSON.parse(content)}],expect.any(String));
});

it('計測しない個別送信でも、追加処理の設定はLINEへ渡さない',async()=>{
  const app=gapApp(fixture,[friends]);
  const bubble=(extra:object)=>({type:'bubble',body:{type:'box',layout:'vertical',contents:[{type:'button',action:{type:'uri',label:'開く',uri:'https://example.test/open',...extra}}]}});
  const res=await gapCall(app,'/api/friends/f/messages','POST',{messageType:'flex',content:JSON.stringify(bubble({tapExtras:{tagIds:[],scoreChange:5}})),altText:'案内',trackLinks:false},'aaaaaaaa-1111-4111-8111-111111111114');
  expect(res.status,await res.clone().text()).toBe(200);
  expect(push).toHaveBeenCalledWith('Uf',[{type:'flex',altText:'案内',contents:bubble({})}],expect.any(String));
});
