import type { RestaurantFollowupTrigger } from '@line-crm/shared';
/** 1行の送り手は1つ。新しい実物へ切り替えた行では旧bindingを数えない。 */
export const restaurantFollowupEnabledRowsSql=`
 SELECT store_id,trigger FROM rt_store_followup_targets WHERE engine IN('reminder','automation') AND enabled=1
 UNION
 SELECT b.store_id,b.trigger FROM rt_store_followup_step_bindings b WHERE b.enabled=1
   AND NOT EXISTS(SELECT 1 FROM rt_store_followup_targets ft WHERE ft.store_id=b.store_id AND ft.trigger=b.trigger AND ft.engine IN('reminder','automation'))`;

/**
 * 来店フォローがその起点を「実際に送信中」か（2026-12-22 オーナー決定：送信中ならフォローだけ、
 * そうでなければ決まった最低限の文を送る。2通にしない）。
 * シナリオの行：承認済み・送信中の型で、その行がオン。別の送り方（reminder・automation）の行：オンで送信中。
 * storeColumn は呼ぶ側の店の列（例 `w.store_id`）。trigger は決まった起点の名前だけを受ける。
 */
export function restaurantFollowupSendingSql(storeColumn: string, trigger: RestaurantFollowupTrigger): string {
  if (!/^[a-z_]+(\.[a-z_]+)?$/.test(storeColumn) || !/^[a-z0-9_]+$/.test(trigger)) throw new Error('invalid_followup_sending_sql');
  return `(EXISTS(SELECT 1 FROM rt_store_followup_templates t JOIN rt_stores s ON s.id=t.store_id
  JOIN scenarios sc ON sc.id=t.scenario_id AND sc.line_account_id=s.line_account_id AND sc.current_published_version_id=t.approved_version_id
  JOIN scenario_versions v ON v.id=t.approved_version_id AND v.status='published'
  JOIN rt_approval_requests a ON a.id=t.approval_id AND a.status='approved'
  WHERE t.store_id=${storeColumn} AND t.sending_status='active' AND s.status='active'
  AND json_extract(a.payload_json,'$.templateVersion')=t.template_version
  AND EXISTS(SELECT 1 FROM rt_store_followup_step_bindings b WHERE b.store_id=t.store_id AND b.trigger='${trigger}' AND b.enabled=1
    AND NOT EXISTS(SELECT 1 FROM rt_store_followup_targets ft WHERE ft.store_id=b.store_id AND ft.trigger=b.trigger AND ft.engine!='scenario')))
 OR EXISTS(SELECT 1 FROM rt_store_followup_targets ft WHERE ft.store_id=${storeColumn} AND ft.trigger='${trigger}' AND ft.engine!='scenario' AND ft.enabled=1 AND ft.sending_status='active'))`;
}

export async function isRestaurantFollowupSending(db: D1Database, storeId: string, trigger: RestaurantFollowupTrigger): Promise<boolean> {
  return Boolean(await db.prepare(`SELECT 1 FROM rt_stores st WHERE st.id=? AND ${restaurantFollowupSendingSql('st.id', trigger)}`).bind(storeId).first());
}
