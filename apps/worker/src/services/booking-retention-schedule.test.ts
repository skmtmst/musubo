import {expect,it,vi} from 'vitest';
const captured=vi.hoisted(()=>({names:[] as string[]}));
vi.mock('./scheduled-job-isolation.js',()=>({runIsolatedScheduledJobs:vi.fn(async(jobs:Array<{name:string}>)=>{captured.names=jobs.map(j=>j.name)})}));
import {runSixHourlyHeavyJobs} from '../cron/six-hourly.js';
import type {Env} from '../worker-env.js';
it('定期処理へ会計・予約監査の自動削除を登録しない',async()=>{
 await runSixHourlyHeavyJobs({scheduledTime:Date.now()} as ScheduledEvent,{} as Env['Bindings']);
 expect(captured.names).toContain('personal data retention');
 expect(captured.names).not.toContain('booking audit retention');
 expect(captured.names).not.toContain('booking financial retention');
});
