import {logger} from '@line-crm/shared/server';
import type {Env} from '../worker-env.js';
import {purgeInvocationBudget} from './hq-media-invocation.js';
import {runHqMediaMaintenance} from './hq-media-maintenance.js';
import {pruneHqMediaCleanupJobs,reportOneHqMediaCleanupAlert} from './hq-media-cleanup-alerts.js';

/** 既存の保持期限cronと別起動。実量測定と採用判断が済むまでは必ずOFF。 */
export async function runHqMediaPurgeTick(env:Env['Bindings']){
  if(env.HQ_MEDIA_PURGE_ENABLED!=='true')return;
  // 削除途中の異常を知らせられない環境では破壊処理を開始しない。
  if(!env.SLACK_BOT_TOKEN || !env.SLACK_ERROR_CHANNEL_ID || !env.SLACK_TASK_CHANNEL_ID){
    logger.error('HQ_MEDIA_PURGE_NOTIFICATION_NOT_CONFIGURED');return;
  }
  const started=Date.now(),budget=purgeInvocationBudget(env.DB,env.HQ_MEDIA_PURGE_D1_PLAN==='paid'?'paid':'free');
  const scoped={...env,DB:budget.db,IMAGES:budget.bucket(env.IMAGES)};
  try{
    if(await reportOneHqMediaCleanupAlert(scoped))return;
    await pruneHqMediaCleanupJobs(budget.db);
    await runHqMediaMaintenance(scoped,{invocation:budget});
    if(budget.remaining>=2)await reportOneHqMediaCleanupAlert(scoped);
  }finally{
    logger.info('HQ_MEDIA_PURGE_TICK',{count:budget.used,durationMs:Date.now()-started});
    logger.info('HQ_MEDIA_PURGE_STATEMENTS',{count:budget.statements});
    logger.info('HQ_MEDIA_PURGE_R2_CALLS',{count:budget.r2Used});
  }
}
