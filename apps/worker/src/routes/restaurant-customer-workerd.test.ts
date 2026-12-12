import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Miniflare } from 'miniflare';
import { redirectWorker } from '../test-utils/workerd-redirect.js';

let worker: Miniflare;
beforeAll(async () => {
  worker = await redirectWorker(`
    import { Hono } from 'hono';
    import { resolveSelfBookingCaller } from './routes/booking/identity.ts';
    import { restaurantCustomerBooking } from './routes/restaurant-customer-booking.ts';
    const app = new Hono();
    // 本番のサロン本人確認と同じ処理を同じworkerd・D1・トークンで比較する。
    app.get('/salon-self', async c => {
      const self = await resolveSelfBookingCaller(c);
      return c.json(self, self.ok ? 200 : self.status);
    });
    app.route('/', restaurantCustomerBooking);
    export default { fetch(request, env, ctx) {
      return app.fetch(request, { ...env, DEPLOY_ENV:'test', RESTAURANT_TEST_ENABLED:'true' }, ctx);
    } };
  `, { d1: true, destinationScript: `
    let stolen = 0;
    export default { async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/seen') return Response.json({ stolen });
      if (url.hostname !== 'api.line.me') { stolen++; return Response.json({ sub:'Ufixture',aud:'login',exp:9999999999 }); }
      if (url.pathname !== '/oauth2/v2.1/verify' || request.method !== 'POST') return new Response(null,{status:400});
      const form = new URLSearchParams(await request.text());
      if(form.get('client_id') !== 'login') return new Response(null,{status:400});
      const token = form.get('id_token');
      if(token === 'redirect') return new Response(null,{status:302,headers:{Location:'https://other.test/stolen'}});
      if(token === 'invalid') return new Response(null,{status:400});
      return Response.json({ sub:token === 'unknown'?'Uother':'Ufixture',aud:token === 'wrong-aud'?'other-login':'login',exp:token === 'expired'?1:9999999999 });
    } }
  ` });
  const db = await worker.getD1Database('DB');
  const sql = readFileSync(resolve(process.cwd(), '../../packages/db/bootstrap.sql'), 'utf8')
    .split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n');
  const statements = sql.split('\n').reduce<string[]>((out, line) => {
    const last = out.length - 1;
    out[last] = out[last] ? `${out[last]}\n${line}` : line;
    if (line.trimEnd().endsWith(';')) out.push('');
    return out;
  }, ['']).map(s => s.trim()).filter(Boolean);
  for(let i=0;i<statements.length;i+=50) await db.batch(statements.slice(i,i+50).map(s=>db.prepare(s)));
  await db.batch([
    db.prepare(`UPDATE tenants SET feature_packs='["restaurant"]'`),
    db.prepare(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id) VALUES('account','channel','QA-1209-店','','','login','liff')`),
    db.prepare(`INSERT INTO users(id,display_name) VALUES('user','QA-1209-本人')`),
    db.prepare(`INSERT INTO friends(id,line_user_id,line_account_id,display_name,user_id) VALUES('friend','Ufixture','account','QA-1209-本人','user')`),
    db.prepare(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','QA-1209-店')`),
    db.prepare(`INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','QA-1209-店','store','account')`),
    db.prepare(`INSERT INTO rt_reservation_links(store_id,token) VALUES('store','entry')`),
    db.prepare(`INSERT INTO rt_menu_items(id,store_id,name,kind,price,status,duration_minutes) VALUES('course','store','QA-1209-コース','course',3000,'active',90)`),
    db.prepare(`INSERT INTO booking_settings(id,line_account_id,booking_window_days,cutoff_minutes_before) VALUES('settings','account',365,0)`),
    db.prepare(`INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES('table','store','1','卓1','table',4)`),
    db.prepare(`INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'fixture')`)
      .bind(JSON.stringify(Array.from({length:7},(_,weekday)=>({weekday,periods:[{opensAt:'12:00',closesAt:'16:00'}]})))),
    db.prepare(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,login_channel_id,liff_id) VALUES('other-account','other-channel','別の店','','','other-login','other-liff')`),
    // 同じ本人が他店の友だちでも、こちらのLIFFからは他店の内容を見せない。
    db.prepare(`INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('other-friend','musubo-scope:other-friend:Ufixture','other-account','同じ本人')`),
    db.prepare(`INSERT INTO rt_organizations(id,account_id,name) VALUES('other-org','other-account','別の組織')`),
    db.prepare(`INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('other-store','other-org','別の店','other','other-account')`),
    db.prepare(`INSERT INTO rt_reservation_links(store_id,token) VALUES('other-store','other-entry')`),
  ]);
},120_000);
afterAll(async()=>{await worker?.dispose()});
const date = new Date(Date.now()+7*86400000).toISOString().slice(0,10);
const paths=['/api/liff/restaurant/link/entry','/api/liff/restaurant/courses?storeId=store','/api/liff/restaurant/menu?storeId=store',`/api/liff/restaurant/availability?storeId=store&date=${date}&guestCount=2&courseId=course`];
function get(path:string,token:string|null='good') {
  return worker.dispatchFetch('https://caller.test'+path+(path.includes('?')?'&':'?')+'liffId=liff', {headers:token?{Authorization:`Bearer ${token}`}:{}});
}
it('実workerdとD1で本人確認後に入口・コース・メニューを返す',async()=>{
  const salon = await get('/salon-self');
  expect(salon.status).toBe(200);
  expect(await salon.json()).toMatchObject({ok:true,accountId:'account',lineUserId:'Ufixture'});
  for(const path of paths){const r=await get(path);expect(r.status).toBe(200);expect(await r.json()).toMatchObject({success:true});}
  expect(await (await get(paths[1])).json()).toMatchObject({data:[{id:'course',name:'QA-1209-コース'}]});
  expect(await (await get(paths[2])).json()).toMatchObject({data:{storeId:'store',items:[{id:'course'}]}});
  const availability = await (await get(paths[3])).json() as {data:{slots:unknown[]}};
  expect(availability.data.slots.length).toBeGreaterThan(0);
});
it('同じ本人でも他店の入口・コース・メニュー・枠は返さない',async()=>{
  for(const path of paths){
    const otherPath = path.replace('/entry','/other-entry').replace('storeId=store','storeId=other-store');
    expect((await get(otherPath)).status).toBe(404);
  }
});
it.each([null,'invalid','expired','wrong-aud','redirect'])('不正な本人確認 %s は拒否し、検証先の転送を追わない',async token=>{
  for(const path of paths)expect((await get(path,token)).status).toBe(401);
  expect(await (await (await worker.getWorker('destination')).fetch('https://fixture.test/seen')).json()).toEqual({stolen:0});
});
it('別のLINE利用者は友だち境界で拒否する',async()=>{
  for(const path of paths) expect((await get(path,'unknown')).status).toBe(403);
});
