import {expect,it,vi} from 'vitest';
import type {Env} from '../worker-env.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {runHqMediaPurgeTick} from './hq-media-purge-tick.js';

it.each([['free',20],['paid',400]] as const)('専用起動の全処理を含めても%sの%d回以内で再開し、最後に確定できる',async(plan,maximum)=>{
  const t=createTestD1({foreignKeys:true});vi.useFakeTimers();vi.setSystemTime(new Date('2030-03-01T00:00:00Z'));
  const key='private/hq-media/tick-tenant/tick-original.png';
  const remove=vi.fn(async()=>{}),logs:Array<{code:string;count:number;durationMs?:number}>=[];
  const info=vi.spyOn(console,'info').mockImplementation(message=>{if(typeof message==='string' && message.startsWith('{'))logs.push(JSON.parse(message));});
  try{
    t.raw.exec("INSERT INTO tenants(id,name) VALUES('tick-tenant','fixture');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('tick-original','image','fixture','image/png',1,'private/hq-media/tick-tenant/tick-original.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('tick-hqm','tick-tenant','tick-original','upload');INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES('tick-hqm','tick-tenant','2030-01-01','manual')");
    const env={DB:t.db,IMAGES:{list:async()=>({objects:[],truncated:false}),get:async()=>null,delete:remove},HQ_MEDIA_PURGE_ENABLED:'true',HQ_MEDIA_PURGE_D1_PLAN:plan,SLACK_BOT_TOKEN:'synthetic-token',SLACK_ERROR_CHANNEL_ID:'synthetic-error',SLACK_TASK_CHANNEL_ID:'synthetic-task'} as unknown as Env['Bindings'];
    for(let i=0;i<200 && !t.raw.prepare("SELECT 1 FROM hq_media_cleanup_jobs WHERE state='done'").get();i++)await runHqMediaPurgeTick(env);
    expect(t.raw.prepare("SELECT state FROM hq_media_cleanup_jobs").get()).toEqual({state:'done'});
    const ticks=logs.filter(log=>log.code==='HQ_MEDIA_PURGE_TICK');
    expect(ticks.length).toBeGreaterThanOrEqual(1);if(plan==='free')expect(ticks.length).toBeGreaterThan(1);expect(Math.max(...ticks.map(log=>log.count))).toBeLessThanOrEqual(maximum);
    expect(ticks.every(log=>Number.isInteger(log.count) && log.count>=0 && log.durationMs!>=0)).toBe(true);
    expect(logs.filter(log=>log.code==='HQ_MEDIA_PURGE_STATEMENTS')).toHaveLength(ticks.length);
    expect(logs.filter(log=>log.code==='HQ_MEDIA_PURGE_R2_CALLS')).toHaveLength(ticks.length);
    expect(remove).toHaveBeenCalledWith(key);expect(t.raw.pragma('foreign_key_check')).toEqual([]);
    info.mockRestore();console.info('HQ_MEDIA_SYNTHETIC_FULL_TICK',{plan,ticks:ticks.length,calls:ticks.reduce((n,row)=>n+row.count,0),statements:logs.filter(log=>log.code==='HQ_MEDIA_PURGE_STATEMENTS').reduce((n,row)=>n+row.count,0),maximum:Math.max(...ticks.map(row=>row.count))});
  }finally{info.mockRestore();vi.useRealTimers();t.raw.close();}
},15000);
