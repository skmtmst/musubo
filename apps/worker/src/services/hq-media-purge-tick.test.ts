import {expect,it,vi} from 'vitest';
import type {Env} from '../worker-env.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {runHqMediaPurgeTick} from './hq-media-purge-tick.js';

it.each([['free',20],['paid',400]] as const)('専用起動の全処理を含めても%sの%d回以内で再開し、最後に確定できる',async(plan,maximum)=>{
  const t=createTestD1({foreignKeys:true});vi.useFakeTimers();vi.setSystemTime(new Date('2030-03-01T00:00:00Z'));
  const key='private/hq-media/tick-tenant/tick-original.png';
  const remove=vi.fn(async()=>{}),logs:Array<{d1Calls:number;statements:number;r2Calls:number;elapsedMs:number}>=[];
  const info=vi.spyOn(console,'info').mockImplementation((label,data)=>{if(label==='HQ_MEDIA_PURGE_TICK')logs.push(data);});
  try{
    t.raw.exec("INSERT INTO tenants(id,name) VALUES('tick-tenant','fixture');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('tick-original','image','fixture','image/png',1,'private/hq-media/tick-tenant/tick-original.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('tick-hqm','tick-tenant','tick-original','upload');INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES('tick-hqm','tick-tenant','2030-01-01','manual')");
    const env={DB:t.db,IMAGES:{list:async()=>({objects:[],truncated:false}),get:async()=>null,delete:remove},HQ_MEDIA_PURGE_ENABLED:'true',HQ_MEDIA_PURGE_D1_PLAN:plan,SLACK_BOT_TOKEN:'synthetic-token',SLACK_ERROR_CHANNEL_ID:'synthetic-error',SLACK_TASK_CHANNEL_ID:'synthetic-task'} as unknown as Env['Bindings'];
    for(let i=0;i<200 && !t.raw.prepare("SELECT 1 FROM hq_media_cleanup_jobs WHERE state='done'").get();i++)await runHqMediaPurgeTick(env);
    expect(t.raw.prepare("SELECT state FROM hq_media_cleanup_jobs").get()).toEqual({state:'done'});
    expect(logs.length).toBeGreaterThanOrEqual(1);if(plan==='free')expect(logs.length).toBeGreaterThan(1);expect(Math.max(...logs.map(log=>log.d1Calls))).toBeLessThanOrEqual(maximum);
    expect(remove).toHaveBeenCalledWith(key);expect(t.raw.pragma('foreign_key_check')).toEqual([]);
    info.mockRestore();console.info('HQ_MEDIA_SYNTHETIC_FULL_TICK',{plan,ticks:logs.length,calls:logs.reduce((n,row)=>n+row.d1Calls,0),statements:logs.reduce((n,row)=>n+row.statements,0),maximum:Math.max(...logs.map(row=>row.d1Calls))});
  }finally{info.mockRestore();vi.useRealTimers();t.raw.close();}
},15000);
