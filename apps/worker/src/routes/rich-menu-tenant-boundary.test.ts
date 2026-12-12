import {it,expect,vi} from 'vitest';
import {Hono} from 'hono';
import {createTestD1,insertFriend} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
const calls=vi.hoisted(()=>({link:vi.fn(),unlink:vi.fn(),list:vi.fn()}));
vi.mock('@line-crm/line-sdk',()=>({LineClient:class {linkRichMenuToUser=calls.link;unlinkRichMenuFromUser=calls.unlink;getRichMenuList=calls.list;}}));
import {richMenus} from './rich-menus.js';
it.each(['POST','DELETE'])('tenant boundary: friend rich menu %s',async method=>{
 const f=createTestD1();try{
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','Other');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','a','A','fixture','fixture',NULL),('b','b','B','fixture','fixture','other');`);
 insertFriend(f.raw,'own',{line_account_id:'a'});insertFriend(f.raw,'other',{line_account_id:'b'});
 calls.list.mockResolvedValue({richmenus:[{richMenuId:'menu'}]});
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false});await next()});app.route('/',richMenus);
 const request=(id:string,menu='menu')=>app.request('/api/friends/'+id+'/rich-menu',{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify({richMenuId:menu})}:{})},{DB:f.db,LINE_CHANNEL_ACCESS_TOKEN:'fixture'} as Env['Bindings']);
 expect((await request('other')).status).toBe(404);
 expect(calls.link).not.toHaveBeenCalled();expect(calls.unlink).not.toHaveBeenCalled();
 if(method==='POST')expect((await request('own','missing')).status).toBe(404);
 expect((await request('own')).status).toBe(200);
 expect(method==='POST'?calls.link:calls.unlink).toHaveBeenCalledOnce();
 }finally{f.raw.close()}
});
