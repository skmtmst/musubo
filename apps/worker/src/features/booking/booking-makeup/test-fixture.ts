import {expect,vi} from 'vitest';
import {gapFixture,gapApp,gapCall,gapOwner} from '../../../test-utils/gap1.js';
import {useSqliteClock} from '../../../test-utils/sqlite-clock.js';
import {bookingMakeup} from '../../../routes/booking-makeup.js';
export const testMode={DEPLOY_ENV:'staging',BOOKING_MAKEUP_TEST_ENABLED:'true'};
export const staff={...gapOwner,id:'s',name:'担当',role:'staff' as const,permissionKeys:['/booking/bookings','/events']};
export function makeupFixture(){
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
 const f=gapFixture();useSqliteClock(f.raw,()=>new Date());
 const rule={enabled:true,cutoffHours:3,validDays:30,monthlyCap:2,target:'same_kind',targetIds:[]};
 f.raw.prepare(`INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status,makeup_rule_json) VALUES('class','a','教室',1,'published',?)`).run(JSON.stringify(rule));
 f.raw.exec(`INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('source','class','2030-01-10T01:00:00Z','2030-01-10T02:00:00Z',10,1),('target','class','2030-01-20T01:00:00Z','2030-01-20T02:00:00Z',1,1);
 UPDATE staff_members SET permission_keys='["/booking/bookings","/events"]' WHERE id='s';`);
 vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('external_forbidden');}));
 const input={friendId:'f',sourceEventId:'class',expiresAt:'2030-02-10T14:59:59.000Z',reason:'休講の補償'};
 const app=(who=gapOwner,env:Record<string,unknown>=testMode,impersonation=false)=>gapApp(f,[bookingMakeup],who,impersonation,env);
 const call=(path='',body:unknown=input,key='grant',who=gapOwner,env:Record<string,unknown>=testMode,im=false)=>gapCall(app(who,env,im),'/api/booking/admin/makeup-credits'+path+'?account_id=a','POST',body,key);
 const grant=async(key='grant',body:unknown=input)=>{const r=await call('',body,key);expect(r.status).toBe(201);return (await r.json() as {data:{credit:{id:string;version:number};operationId:string}}).data;};
 return {...f,rule,input,app,call,grant};
}
