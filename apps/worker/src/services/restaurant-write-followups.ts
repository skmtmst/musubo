import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { processVisitStampQueue } from './visit-stamps.js';
import { processRestaurantEvents } from './restaurant-events.js';
import { processScenarioSourceJobs } from '../features/scenarios/scenario-source-jobs/index.js';
import { processBookingWaitlists } from './waitlist-tick.js';
import { reconcileRestaurantInventory } from './restaurant-inventory-rules.js';

type Pending={line_account_id:string|null;stamps:number;waiting:number;scenarios:number;inventory:number};
/** Query presence once; empty consumers and other stores do not become synchronous work. */
export async function restaurantWriteFollowups(env:Env['Bindings'],storeId:string,insertedReservationId?:string,allowWaitlists=true,dispatch:(work:()=>Promise<void>)=>Promise<void>=work=>work()) {
  const pending=await env.DB.prepare(`SELECT s.line_account_id,
    EXISTS(SELECT 1 FROM visit_stamp_visit_queue q JOIN rt_reservations r ON r.id=q.visit_id
      WHERE q.kind='restaurant' AND r.store_id=s.id) AS stamps,
    EXISTS(SELECT 1 FROM rt_seat_waitlist w WHERE w.store_id=s.id AND w.status IN ('waiting','invited')) AS waiting,
    (EXISTS(SELECT 1 FROM scenario_source_jobs j WHERE j.line_account_id=s.line_account_id AND j.status IN ('pending','running','failed'))
      OR EXISTS(SELECT 1 FROM rt_store_followup_templates t WHERE t.store_id=s.id AND t.sending_status='active')) AS scenarios,
    EXISTS(SELECT 1 FROM rt_inventory_rule_queue q WHERE q.store_id=s.id) AS inventory
    FROM rt_stores s WHERE s.id=?`).bind(storeId).first<Pending>();
  if(!pending)return;
  // 空いた卓の優先権は応答前に確保する。連携は保存済みキューから回収する。
  if(allowWaitlists&&pending.waiting)try{await processBookingWaitlists(env,pending.line_account_id??undefined,storeId)}catch{logger.error('restaurant_write.waitlist_failed')}
  await dispatch(async()=>{
  if(pending.stamps)await processVisitStampQueue(env,{storeId});
  try{
    await processRestaurantEvents(env,storeId,true);
    if(pending.scenarios)await processScenarioSourceJobs(env);
  }catch{logger.error('restaurant_write.events_failed')}
  if(pending.inventory)try{await reconcileRestaurantInventory(env,storeId,insertedReservationId)}catch{logger.error('restaurant_write.inventory_failed')}
  });
}
