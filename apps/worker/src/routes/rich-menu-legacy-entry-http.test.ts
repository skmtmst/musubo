import { afterEach, beforeEach, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { richMenuGroups } from './rich-menu-groups.js';
let sql: SqliteD1;
beforeEach(() => {
 sql=createTestD1();
 sql.raw.exec(`
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('account','channel','QA-1209-店','','');
 INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size) VALUES('menu','account','QA-1209-見本','メニュー','large');
 INSERT INTO rich_menu_pages(id,group_id,order_index,name,alias_id) VALUES('page','menu',0,'メニュー','alias');
 INSERT INTO rich_menu_areas(id,page_id,bounds_x,bounds_y,bounds_width,bounds_height,action_type,action_data,intent,label)
 VALUES('url','page',0,0,100,100,'uri','https://example.com/menu','url','予約'),
 ('text','page',100,0,100,100,'message','お問い合わせ','text','お問い合わせ');
 `);
});
afterEach(()=>sql.raw.close());
async function read() {
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('staff',{id:'owner',name:'QA-1209-担当',role:'owner',readOnly:false});await next();});
 app.route('/',richMenuGroups);
 return app.request('/api/rich-menu-groups/menu',{}, {DB:sql.db} as Env['Bindings']);
}
it('JSON化前の見本のURLとテキストを編集画面で読み直せる',async()=>{
 const response=await read();
 expect(response.status).toBe(200);
 const body=await response.json() as {data:{pages:Array<{areas:Array<{id:string;actionData:unknown}>}>}};
 expect(body.data.pages[0]!.areas.map(a=>a.actionData)).toEqual([{uri:'https://example.com/menu'},{text:'お問い合わせ'}]);
 expect(sql.raw.prepare('SELECT action_data FROM rich_menu_areas WHERE id=?').get('url')).toEqual({action_data:'https://example.com/menu'});
});
it('現在のJSON形式はそのまま読む',async()=>{
 sql.raw.prepare('UPDATE rich_menu_areas SET action_data=? WHERE id=?').run(JSON.stringify({uri:'https://example.com/current'}),'url');
 sql.raw.prepare('UPDATE rich_menu_areas SET action_data=? WHERE id=?').run(JSON.stringify({text:'今のテキスト'}),'text');
 const response=await read();expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({data:{pages:[{areas:[{actionData:{uri:'https://example.com/current'}},{actionData:{text:'今のテキスト'}}]}]}});
});
it('数字だけの旧文章も保持し、未知の操作を推測しない',async()=>{
 sql.raw.exec("UPDATE rich_menu_areas SET action_data='123' WHERE id='text';UPDATE rich_menu_areas SET action_type='postback',action_data='invalid' WHERE id='url'");
 const response=await read();expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({data:{pages:[{areas:[{actionData:{}},{actionData:{text:'123'}}]}]}});
});
