import {expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {unstable_readConfig} from 'wrangler';
import {fileURLToPath} from 'node:url';
import {scheduled} from './scheduled.js';
import {scheduledLane,SCHEDULED_CRONS,STAGING_LINE_TOKEN_REFRESH_CRON,STAGING_BANNER_GENERATION_CRON} from '../services/scheduled-job-isolation.js';
import type {Env} from '../worker-env.js';
it('店の掃除はほかのlaneと異なるscheduledイベントで起動する',()=>{
 const all=[...Object.values(SCHEDULED_CRONS),STAGING_LINE_TOKEN_REFRESH_CRON,STAGING_BANNER_GENERATION_CRON];
 expect(new Set(all).size).toBe(all.length);expect(scheduledLane('4-59/5 * * * *')).toBe('shopMediaPurge');
});
it.each(['wrangler.toml','wrangler.staging.toml'])('%sの既定はOFF/free',file=>{
 const cfg=unstable_readConfig({config:fileURLToPath(new URL(`../../${file}`,import.meta.url))});
 expect(cfg.vars.SHOP_MEDIA_PURGE_ENABLED).toBe('false');expect(cfg.vars.SHOP_MEDIA_PURGE_D1_PLAN).toBe('free');expect(cfg.triggers.crons).toContain(SCHEDULED_CRONS.shopMediaPurge);
});
it('未設定の店cronでは他のジョブもDBも動かさない',async()=>{
 const prepare=vi.fn(()=>{throw new Error('unexpected DB call');});
 await scheduled({cron:SCHEDULED_CRONS.shopMediaPurge,scheduledTime:Date.now()} as ScheduledEvent,{DB:{prepare}} as unknown as Env['Bindings'],{} as ExecutionContext);
 expect(prepare).not.toHaveBeenCalled();
});
