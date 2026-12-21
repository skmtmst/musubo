import { afterEach, beforeEach, expect, test } from 'vitest';
import { normalizeLayout } from '@line-crm/shared';
import { formRouting } from './form-routing.js';
import { gapApp, gapCall, gapFixture, gapOwner } from '../test-utils/gap1.js';
import type { SqliteD1 } from '../test-utils/d1-sqlite.js';

let d:SqliteD1;
const layout=()=>normalizeLayout({sections:[{id:'s',blocks:[{id:'q',kind:'input',type:'radio',name:'subject',label:'内容',choices:[{id:'yes',label:'相談'}]},{id:'book',kind:'input',type:'booking',name:'book',label:'予約',booking:{menuId:'menu',routing:{enabled:true,rules:[{conditions:[{questionId:'q',op:'is',value:'相談'}],target:{menuId:'menu',staffId:'bs'}}],fallback:{menuId:'menu'}}}}]}]})!;
beforeEach(()=>{d=gapFixture();d.raw.prepare("INSERT INTO forms(id,name,fields,layout) VALUES('form','相談','[]',?)").run(JSON.stringify(layout()));d.raw.exec("INSERT INTO form_accounts(form_id,line_account_id) VALUES('form','a')")});
afterEach(()=>d.raw.close());
test('未保存の行を閲覧権限で試し、フォームは変えない',async()=>{
 const draft=layout(); const booking=draft.sections[0].blocks[1]; if(booking.kind!=='input'||!booking.booking?.routing)throw Error('fixture');
 booking.booking.routing.rules=[];
 const before=d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get();
 const r=await gapCall(gapApp(d,[formRouting],{...gapOwner,readOnly:true}),'/api/forms/form/routing/preview?account_id=a','POST',{answers:{subject:'相談'},layout:draft});
 expect(r.status).toBe(200); expect(await r.json()).toMatchObject({data:{matchedIndex:-1}});
 expect(d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get()).toEqual(before);
});
test('他の店舗のフォームは未保存の版を渡しても試せない',async()=>{
 const r=await gapCall(gapApp(d,[formRouting]),'/api/forms/form/routing/preview?account_id=b','POST',{answers:{subject:'相談'},layout:layout()});
 expect(r.status).toBe(404);
});
test('条件が壊れた試行は400で断り、保存しない',async()=>{
 const draft=JSON.parse(JSON.stringify(layout())) as {sections:Array<{blocks:Array<{booking?:{routing:{rules:Array<{conditions:unknown[]}>}}}>}>};
 draft.sections[0].blocks[1].booking!.routing.rules[0].conditions=[null];
 const before=d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get();
 const r=await gapCall(gapApp(d,[formRouting]),'/api/forms/form/routing/preview?account_id=a','POST',{answers:{subject:'相談'},layout:draft});
 expect(r.status).toBe(400);expect(d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get()).toEqual(before);
});
test('停止中と他店の行き先を保存できず、元の定義を残す',async()=>{
 const {forms}=await import('./forms.js');
 d.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('other-account','b','他店',60,0)");
 const before=d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get();
 for(const menuId of ['missing','other-account']){
  const draft=layout(); const booking=draft.sections[0].blocks[1];if(booking.kind!=='input'||!booking.booking?.routing)throw Error('fixture');
  booking.booking.routing.rules[0].target.menuId=menuId;
  const r=await gapCall(gapApp(d,[forms]),'/api/forms/form?account_id=a','PUT',{layout:draft,expectedContentRevision:1});
  expect(r.status).toBe(400);
  expect(d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get()).toEqual(before);
 }
});
test('閲覧のみと代理ログインでは振り分けを保存できない',async()=>{
 const {forms}=await import('./forms.js');
 const before=d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get();
 for(const [staff,impersonated] of [[{...gapOwner,readOnly:true},false],[gapOwner,true]] as const){
  const changed=layout(); const booking=changed.sections[0].blocks[1];if(booking.kind!=='input'||!booking.booking?.routing)throw Error('fixture');booking.booking.routing.rules=[];
  const r=await gapCall(gapApp(d,[forms],staff,impersonated),'/api/forms/form?account_id=a','PUT',{layout:changed,expectedContentRevision:1});
  expect(r.status).toBe(403);
  expect(d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get()).toEqual(before);
 }
});

test('代理ログインで振り分け以外を編集しても、既存ルールは変わらない',async()=>{
 const {forms}=await import('./forms.js');
 d.raw.exec("UPDATE menus SET is_active=0 WHERE id='menu'");
 const before=layout();
 const draft=layout();draft.sections[0].name='編集後';
 const question=draft.sections[0].blocks[0];if(question.kind!=='input')throw Error('fixture');question.label='新しい説明';
 const r=await gapCall(gapApp(d,[forms],gapOwner,true),'/api/forms/form?account_id=a','PUT',{layout:draft,expectedContentRevision:1});
 expect(r.status).toBe(200);
 const saved=JSON.parse((d.raw.prepare("SELECT layout FROM forms WHERE id='form'").get() as {layout:string}).layout);
 expect(saved.sections[0].blocks[1].booking.routing).toEqual((before.sections[0].blocks[1] as any).booking.routing);
});

test('代理ログインでは振り分けが使う質問の変更もできない',async()=>{
 const {forms}=await import('./forms.js');
 const draft=layout(); const question=draft.sections[0].blocks[0];if(question.kind!=='input')throw Error('fixture');question.name='different';
 const before=d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get();
 const r=await gapCall(gapApp(d,[forms],gapOwner,true),'/api/forms/form?account_id=a','PUT',{layout:draft,expectedContentRevision:1});
 expect(r.status).toBe(403);expect(d.raw.prepare("SELECT layout,content_revision FROM forms WHERE id='form'").get()).toEqual(before);
});
test('対象アカウントのフォーム編集権限がある人だけ同じ店舗の予約先候補を取得できる',async()=>{
 d.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('other-menu','b','他店',30,0)");
 const staff={...gapOwner,id:'s',role:'staff' as const,permissionKeys:['/form-submissions'],accountScope:'all' as const};
 const r=await gapCall(gapApp(d,[formRouting],staff),'/api/forms/form/routing/targets?account_id=a');
 expect(r.status).toBe(200);
 const body=await r.json() as {data:{menus:Array<{id:string}>;staff:Array<{id:string;menuId:string}>}};
 expect(body.data.menus.map(m=>m.id)).toContain('menu');
 expect(body.data.menus.map(m=>m.id)).not.toContain('other-menu');
 expect(body.data.staff).toEqual(expect.arrayContaining([expect.objectContaining({id:'bs',menuId:'menu'})]));
 expect((await gapCall(gapApp(d,[formRouting],staff),'/api/forms/form/routing/targets?account_id=b')).status).toBe(404);
});
test('フォーム編集権限があっても対象アカウント外なら予約先候補を取得できない',async()=>{
 d.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id,liff_id) VALUES('a2','ch-a2','2号店','test-token','secret','t','liff-a2')");
 d.raw.exec("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys) VALUES('s-scoped','店舗限定','staff','scoped-key','t','accounts','[\"/form-submissions\"]')");
 d.raw.exec("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('s-scoped','a2','2026-10-16T00:00:00Z')");
 const scoped={...gapOwner,id:'s-scoped',role:'staff' as const,permissionKeys:['/form-submissions'],accountScope:'accounts' as const};
 expect((await gapCall(gapApp(d,[formRouting],scoped),'/api/forms/form/routing/targets?account_id=a')).status).toBe(404);
});
test('フォーム編集権限がなければ予約先候補を取得できない',async()=>{
 const noPerm={...gapOwner,id:'s',role:'staff' as const,permissionKeys:[],accountScope:'all' as const};
 const viewOnly={...gapOwner,id:'s',role:'staff' as const,permissionKeys:[],viewPermissionKeys:['/form-submissions'],accountScope:'all' as const};
 expect((await gapCall(gapApp(d,[formRouting],noPerm),'/api/forms/form/routing/targets?account_id=a')).status).toBe(403);
 expect((await gapCall(gapApp(d,[formRouting],viewOnly),'/api/forms/form/routing/targets?account_id=a')).status).toBe(403);
});
test('閲覧のみ・統括閲覧・代理ログインには振り分けの候補を返さない',async()=>{
 const readOnlyOwner={...gapOwner,readOnly:true};
 const readOnlyStaff={...gapOwner,id:'s',role:'staff' as const,readOnly:true,permissionKeys:['/form-submissions'],viewPermissionKeys:['/form-submissions'],accountScope:'all' as const};
 const hqViewer={...gapOwner,id:'hq-v',role:'staff' as const,hqRole:'viewer' as const,permissionKeys:[],viewPermissionKeys:['/form-submissions'],accountScope:'all' as const};
 for(const [staff,impersonated] of [[readOnlyOwner,false],[readOnlyStaff,false],[hqViewer,false],[gapOwner,true]] as const){
  const r=await gapCall(gapApp(d,[formRouting],staff,impersonated),'/api/forms/form/routing/targets?account_id=a');
  expect(r.status).toBe(403);
  const body=await r.json() as {success:boolean;data?:unknown};
  expect(body.success).toBe(false);
  expect(body.data).toBeUndefined();
 }
});
test('候補一覧の入口はフォーム権限の経路として認可される',async()=>{
 const {permissionForApiPath}=await import('../middleware/auth/permissions/auth.js');
 expect(permissionForApiPath('/api/forms/form/routing/targets')).toBe('/form-submissions');
});
test('担当の組は、そのメニューを担当できる人が残っているか返す',async()=>{
 d.raw.exec(`INSERT INTO booking_routing_staff_groups(id,line_account_id,name,staff_ids_json) VALUES('active-group','a','有効','["bs"]'),('empty-group','a','不在','["bs2"]')`);
 const r=await gapCall(gapApp(d,[formRouting]),'/api/forms/form/routing/targets?account_id=a');
 expect(r.status).toBe(200);
 const body=await r.json() as {data:{groups:Array<{id:string;menuIds:string[]}>}};
 expect(body.data.groups).toEqual(expect.arrayContaining([expect.objectContaining({id:'active-group',menuIds:['menu']}),expect.objectContaining({id:'empty-group',menuIds:[]})]));
});
