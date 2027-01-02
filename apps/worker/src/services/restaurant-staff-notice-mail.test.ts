import {beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {sendRestaurantStaffNotice} from './restaurant-staff-notice-mail.js';
const mail=vi.hoisted(()=>vi.fn());
vi.mock('./operation-notifications.js',()=>({sendOperationEmail:mail}));
vi.mock('./feature-enforcement.js',()=>({featureJobCanRun:vi.fn(async()=>true)}));
let t:SqliteD1;
const input={accountId:'a',storeId:'store',membershipId:'member',text:'予約サイトの受付を閉じてください。',retryKey:'task-1',noticeId:'restaurant-notice:task:1'};
beforeEach(()=>{
 t=createTestD1();mail.mockReset();mail.mockResolvedValue(undefined);
 t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','試験','fixture','fixture'),('b','b','別店','fixture','fixture');
 INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','試験');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','store','a');
 INSERT INTO staff_members(id,name,email,email_verified_at,role,api_key) VALUES('staff','担当','staff@example.test','2027-01-01','owner','fixture');
 INSERT INTO rt_memberships(id,organization_id,store_id,staff_name,role,status,staff_id) VALUES('member','org','store','担当','store_manager','active','staff');`);
 vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('real_network_forbidden');}));
});
it('LINE連携が無くてもメールで1回だけ送り管理画面に残す',async()=>{
 expect(await sendRestaurantStaffNotice({DB:t.db} as never,input)).toBe(true);
 expect(await sendRestaurantStaffNotice({DB:t.db} as never,input)).toBe(true);
 expect(mail).toHaveBeenCalledTimes(1);
 expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
});
it.each(['missing','off','unlinked'])('メール不可(%s)でも管理画面に残す',async kind=>{
 if(kind==='missing')t.raw.exec('UPDATE staff_members SET email=NULL');
 if(kind==='off')t.raw.exec(`UPDATE staff_members SET notification_preferences='{"operator":{"email":false}}'`);
 if(kind==='unlinked')t.raw.exec('UPDATE rt_memberships SET staff_id=NULL');
 expect(await sendRestaurantStaffNotice({DB:t.db} as never,input)).toBe(false);
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
});
it('旧LINEのclaim済み行は自動でメールへ再送しない',async()=>{
 expect(await sendRestaurantStaffNotice({DB:t.db} as never,{...input,previousLeaseToken:'old'})).toBe(false);
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
});
it('別店の宛先ではメールも知らせも作らない',async()=>{
 expect(await sendRestaurantStaffNotice({DB:t.db} as never,{...input,accountId:'b'})).toBe(false);
 expect(mail).not.toHaveBeenCalled();expect(t.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:0});
});
