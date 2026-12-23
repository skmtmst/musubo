import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { liffRoutes } from '../routes/liff.js';
const mounts = vi.hoisted(() => ({ restaurant: vi.fn(), salon: vi.fn() }));
vi.mock('./restaurant/main.js', () => ({ mountRestaurant: mounts.restaurant }));
vi.mock('./salon-booking/main.js', () => ({ mountSalonBooking: mounts.salon }));
vi.mock('./customer-look.js', () => ({ applyCustomerLook: vi.fn() }));
vi.mock('./booking.js', () => ({ initBooking: vi.fn() }));
vi.mock('./form.js', () => ({ initForm: vi.fn() }));
let sql: SqliteD1;
beforeEach(() => {
 sql=createTestD1();
 sql.raw.exec(`
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id) VALUES('account','channel','QA-1209-store','','','liff');
 INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES('account','restaurant',datetime('now'),datetime('now'));
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','account','QA-1209-store');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','QA-1209-store','store','account');
 INSERT INTO rt_reservation_links(store_id,token) VALUES('store','own-entry');
 `);
});
afterEach(()=>{sql.raw.close();vi.unstubAllGlobals();});
it('共通LIFFの起動から実Workerの設定を読み、サロンではなく席予約を描く', async () => {
 sql.raw.exec("INSERT INTO users(id,display_name) VALUES('user','QA-1209-本人');INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES('friend','Ufixture','account','user');UPDATE line_accounts SET login_channel_id='login' WHERE id='account'");
 const worker = new Hono<Env>(); worker.route('/', liffRoutes);
 let location = new URL('https://fixture.test/o?liffId=liff&page=salon-book');
 const container = { innerHTML: '' };
 vi.stubGlobal('window', { get location() { return location; }, history: { state: {}, replaceState(_state: unknown, _title: string, path: string) { location = new URL(path, location); } } });
 vi.stubGlobal('document', { getElementById: () => container });
 vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
 vi.stubGlobal('liff', { init: async () => {}, isLoggedIn: () => true, isInClient: () => true, getProfile: async () => ({ userId: 'Ufixture', displayName: 'QA-1209-本人' }), getFriendship: async () => ({ friendFlag: true }), getIDToken: () => 'line-token' });
 vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
   if (String(input).startsWith('https://api.line.me/')) return Response.json({ basicId: '@fixture', sub: 'Ufixture' });
   return worker.request(new URL(String(input), location.origin).href, init, { DB: sql.db, LINE_LOGIN_CHANNEL_ID: 'login' } as Env['Bindings']);
 }));
 vi.resetModules();
 await import('./main.js');
 await vi.waitFor(() => expect(mounts.restaurant).toHaveBeenCalled());
 expect(mounts.salon).not.toHaveBeenCalled();
 expect(location.searchParams.get('page')).toBe('restaurant');
 expect(location.searchParams.get('token')).toBe('own-entry');
});
