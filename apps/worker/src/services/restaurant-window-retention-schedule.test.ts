import {expect,it,vi} from 'vitest';
import type {Env} from '../worker-env.js';
const m=vi.hoisted(()=>({jobs:[] as Array<{name:string;run:()=>Promise<unknown>}>,purge:vi.fn(async()=>0),raw:vi.fn(async()=>({deleted:0,failed:0}))}));
vi.mock('./scheduled-job-isolation.js',()=>({runIsolatedScheduledJobs:vi.fn(async(jobs:typeof m.jobs)=>{m.jobs=jobs})}));
vi.mock('./restaurant-inventory-window-notices.js',()=>({purgeExpiredInventoryWindowNotices:m.purge}));
vi.mock('./restaurant-email-intake.js',()=>({deleteExpiredRestaurantRawEmails:m.raw}));
import {runSixHourlyHeavyJobs} from '../cron/six-hourly.js';
it('既存の飲食店の片付けで通知2表の期限処理も呼ぶ',async()=>{
 const db={} as D1Database;const at=Date.parse('2030-05-01T00:00:00Z');
 await runSixHourlyHeavyJobs({scheduledTime:at} as ScheduledEvent,{DB:db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
 const job=m.jobs.find(j=>j.name==='restaurant raw mail retention');expect(job).toBeTruthy();await job!.run();
 expect(m.raw).toHaveBeenCalledTimes(1);expect(m.purge).toHaveBeenCalledWith(db,new Date(at));
});
