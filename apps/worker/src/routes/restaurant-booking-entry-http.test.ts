import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { liffRoutes } from './liff.js';
import { restaurantBookingLocation } from '../client/restaurant-booking-entry.js';
let sql: SqliteD1;
beforeEach(()=>{
 sql=createTestD1();
 sql.raw.exec(`
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('account','channel','QA-1209-店','','','liff'),('foreign','other','別店','','','other-liff');
 INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES('account','restaurant',datetime('now'),datetime('now'));
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','QA-1209-店');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','QA-1209-店','store','account'),('foreign-store','org','別店','other','foreign');
 INSERT INTO rt_reservation_links(store_id,token) VALUES('store','own-entry'),('foreign-store','foreign-entry');
 `);
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({basicId:'@fixture'})));
});
afterEach(()=>{sql.raw.close();vi.unstubAllGlobals();});
async function config(){const app=new Hono<Env>();app.route('/',liffRoutes);const response=await app.request('/api/liff/config?liffId=liff',{}, {DB:sql.db} as Env['Bindings']);expect(response.status).toBe(200);return response.json() as Promise<{data:{style:string;restaurantBookingUrl:string|null}}>}
it('飲食店では既存の席予約入口を返し、古いサロンリンクも席予約へ進む',async()=>{
 const {data}=await config();expect(data.style).toBe('restaurant');
 expect(data.restaurantBookingUrl).toBe('/o?liffId=liff&page=restaurant&token=own-entry');
 const location=restaurantBookingLocation('https://fixture.test/o?liffId=liff&page=salon-book&ref=qa',data.restaurantBookingUrl!);
 const url=new URL(location,'https://fixture.test');expect(url.searchParams.get('page')).toBe('restaurant');expect(url.searchParams.get('token')).toBe('own-entry');expect(url.searchParams.get('ref')).toBe('qa');
});
it('店舗が停止・未設定なら他店の入口を選ばない。サロンには席予約を返さない',async()=>{
 sql.raw.exec("DELETE FROM rt_reservation_links WHERE store_id='store'");expect((await config()).data.restaurantBookingUrl).toBeNull();
 sql.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','own-entry');UPDATE rt_stores SET status='archived' WHERE id='store'");expect((await config()).data.restaurantBookingUrl).toBeNull();
 sql.raw.exec("UPDATE rt_stores SET status='active' WHERE id='store';UPDATE account_styles SET style='salon'");expect((await config()).data.restaurantBookingUrl).toBeNull();
});
it('同じ店舗のリンクを重複登録できず、既存の席予約入口を返す',async()=>{
 expect(()=>sql.raw.exec("INSERT INTO rt_reservation_links(store_id,token) VALUES('store','second-entry')")).toThrow(/UNIQUE constraint failed: rt_reservation_links.store_id/);
 expect((await config()).data.restaurantBookingUrl).toBe('/o?liffId=liff&page=restaurant&token=own-entry');
});
it('同じLINEアカウントに複数の店舗を保存できず、元の店舗の入口を返す',async()=>{
 expect(()=>sql.raw.exec("INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('second-store','org','QA-1209-別店','second','account')")).toThrow(/UNIQUE constraint failed: rt_stores.line_account_id/);
 expect((await config()).data.restaurantBookingUrl).toBe('/o?liffId=liff&page=restaurant&token=own-entry');
});
it.each(['salon-book','book'])('配布済みのpage=%s&view=historyも席予約の履歴へ移す',page=>{
 const url=new URL(restaurantBookingLocation(`https://fixture.test/o?liffId=liff&page=${page}&view=history&ref=qa`,'/o?liffId=liff&page=restaurant&token=own'),'https://fixture.test');
 expect(url.searchParams.get('page')).toBe('restaurant');expect(url.searchParams.get('view')).toBe('mine');expect(url.searchParams.get('ref')).toBe('qa');
});
it('履歴の行き先と流入情報を保ち、外部の入口は受け入れない',()=>{
 const url=new URL(restaurantBookingLocation('https://fixture.test/booking/history?ref=qa','/o?liffId=liff&page=restaurant&token=own'),'https://fixture.test');
 expect(url.searchParams.get('view')).toBe('mine');expect(url.searchParams.get('ref')).toBe('qa');
 expect(()=>restaurantBookingLocation('https://fixture.test/o','https://other.test/o?page=restaurant&token=other')).toThrow();
});
