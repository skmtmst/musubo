import type { RestaurantFollowupTrigger } from '@line-crm/shared';
import type { V6WriteGuard } from '@line-crm/db';
import { readRestaurantFollowupDeliveryGate } from './restaurant-followup-delivery-gate.js';
/** 1行の送り手は1つ。新しい実物へ切り替えた行では旧bindingを数えない。 */
export const restaurantFollowupEnabledRowsSql=`
 SELECT store_id,trigger FROM rt_store_followup_targets WHERE engine IN('reminder','automation') AND enabled=1
 UNION
 SELECT b.store_id,b.trigger FROM rt_store_followup_step_bindings b WHERE b.enabled=1
   AND NOT EXISTS(SELECT 1 FROM rt_store_followup_targets ft WHERE ft.store_id=b.store_id AND ft.trigger=b.trigger AND ft.engine IN('reminder','automation'))`;

/**
 * 来店フォローがその起点を「実際に送信中」か（送信中ならフォローだけ、
 * そうでなければ決まった最低限の文を送る。2通にも0通にもしない）。
 * シナリオの行：承認済み・送信中の型で、その行がオン。
 * 別の送り方（reminder・automation）の行：対応表の active だけでは決めず、送る直前の門（readFollowupEngineGate）と
 * 同じ条件＝実物が動いている・公開版と承認の指紋が一致・店とアカウントが動いている、を満たす時だけ送信中。
 * 返すのは SQL の条件と binds。同じ取引の中で選ぶ（例 CASE WHEN）呼び出し側は、このまま SQL に埋めて使う。
 */
export async function restaurantFollowupSendingGuard(db: D1Database, storeId: string, trigger: RestaurantFollowupTrigger): Promise<V6WriteGuard> {
  const target = await db.prepare(`SELECT ft.engine,ft.reminder_id,ft.automation_id,ft.approved_version_id,s.line_account_id
    FROM rt_store_followup_targets ft JOIN rt_stores s ON s.id=ft.store_id WHERE ft.store_id=? AND ft.trigger=? AND ft.engine!='scenario'`)
    .bind(storeId, trigger).first<{ engine: 'reminder' | 'automation'; reminder_id: string | null; automation_id: string | null; approved_version_id: string | null; line_account_id: string | null }>();
  if (target) {
    const targetId = target.engine === 'reminder' ? target.reminder_id : target.automation_id;
    if (!targetId || !target.approved_version_id || !target.line_account_id) return { sql: '0', binds: [] };
    const gate = await readRestaurantFollowupDeliveryGate(db, { engine: target.engine, targetId, lineAccountId: target.line_account_id, versionId: target.approved_version_id });
    return gate.managed && gate.allowed ? gate.guard : { sql: '0', binds: [] };
  }
  if (!/^[a-z0-9_]+$/.test(trigger)) throw new Error('invalid_followup_sending_trigger');
  return { sql: `EXISTS(SELECT 1 FROM rt_store_followup_templates t JOIN rt_stores s ON s.id=t.store_id
  JOIN scenarios sc ON sc.id=t.scenario_id AND sc.line_account_id=s.line_account_id AND sc.current_published_version_id=t.approved_version_id
  JOIN scenario_versions v ON v.id=t.approved_version_id AND v.status='published'
  JOIN rt_approval_requests a ON a.id=t.approval_id AND a.status='approved'
  WHERE t.store_id=? AND t.sending_status='active' AND s.status='active'
  AND json_extract(a.payload_json,'$.templateVersion')=t.template_version
  AND EXISTS(SELECT 1 FROM rt_store_followup_step_bindings b WHERE b.store_id=t.store_id AND b.trigger='${trigger}' AND b.enabled=1)
  AND NOT EXISTS(SELECT 1 FROM rt_store_followup_targets ft WHERE ft.store_id=t.store_id AND ft.trigger='${trigger}' AND ft.engine!='scenario'))`, binds: [storeId] };
}

export async function isRestaurantFollowupSending(db: D1Database, storeId: string, trigger: RestaurantFollowupTrigger): Promise<boolean> {
  const guard = await restaurantFollowupSendingGuard(db, storeId, trigger);
  return Boolean(await db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.binds).first());
}
