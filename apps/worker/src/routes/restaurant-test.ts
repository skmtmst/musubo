import { listStorePasses,useStorePass } from './restaurant-store-passes.js';
import { listUpcomingRestaurantCustomers } from './restaurant-upcoming-customers.js';
import { getRestaurantReservationForm,putRestaurantReservationForm } from './restaurant-reservation-form.js';
import { restaurantTableAutomationResponse } from './restaurant-table-automation.js';
import { stopRestaurantTable } from './restaurant-table-stop.js';
import { registerRestaurantSetupProgressRoutes } from './restaurant-setup-progress.js';
import { getRestaurantFollowupEngines,initializeRestaurantFollowupEngines,saveRestaurantFollowupEngine,testRestaurantFollowupEngineHandler,startRestaurantFollowupEngineHandler } from './restaurant-followup-engine.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { validateClosure, publicClosure, closurePreview, restaurantClosureSnapshotQuery, type ClosureRow } from '../services/restaurant-closures.js';

import { readCloseNotificationSettings, saveCloseNotificationSettings } from '../services/restaurant-close-settings.js';
import { restaurantResponsibleMembers } from '../services/restaurant-inventory-rules.js';
import { StampError } from '../services/visit-stamps.js';
import { updateRestaurantFollowupBinding } from './restaurant-followup-binding.js';
import { putRestaurantFollowupSetup, putRestaurantFollowupRow, get__api_restaurant_test_followups_storeId_15 } from './restaurant-followup-row.js';
import { retryOnceOnRestaurantChange } from '../services/restaurant-change-retry.js';
import { Hono } from 'hono';

import type { Env } from '../worker-env.js';

import { requireRole, requirePermission } from '../middleware/role-guard.js';
import { BOOKING_SETTINGS_KEY } from '@line-crm/shared';
import { sanitizeClosurePreview } from './restaurant-privacy.js';

import { dbFor } from '../services/db-router.js';
import { paymentSettingResponse } from './booking-payment-settings.js';

import { use__api_restaurant_test__1, onError_route_2, use___3, use__api_restaurant_test__4, get__api_restaurant_test_assignment_settings_5, put__api_restaurant_test_assignment_settings_6, get__api_restaurant_test_stores_7, get__api_restaurant_test_store_context_8, get__api_restaurant_test_terms_agreement_9, post__api_restaurant_test_terms_agreement_10, post__api_restaurant_test_stores_id_select_11, post__api_restaurant_test_stores_selection_clear_12, get__api_restaurant_test_snapshot_13, get__api_restaurant_test_reservations_ledger, post__api_restaurant_test_stores_connect_14, post__api_restaurant_test_stores_15, patch__api_restaurant_test_stores_id_16, get__api_restaurant_test_intake_addresses_17, post__api_restaurant_test_intake_addresses_18, get__api_restaurant_test_channels_19, get__api_restaurant_test_inbound_emails_20, post__api_restaurant_test_media_verifications_id_start_21, put__api_restaurant_test_media_links_code_store_code } from './restaurant-test-organization-handlers.js';
import { organizationFor, accountId, hasOrganizationSelector, requiredAccount, storeBelongsTo } from './restaurant-test-definition.js';
import { post__api_restaurant_test_inbound_emails_id_manual_import_1, patch__api_restaurant_test_approvals_id_2, post__api_restaurant_test_reservations_manual_3, post__api_restaurant_test_reservations_walk_in_4, patch__api_restaurant_test_reservations_id_5, post__api_restaurant_test_seat_waitlist_6, get__api_restaurant_test_seat_waitlist_7, delete__api_restaurant_test_seat_waitlist_id_8, post__api_restaurant_test_seat_waitlist_id_convert_9, post__api_restaurant_test_reservations_id_attendance_10, post__api_restaurant_test_reservations_id_visit_11, delete__api_restaurant_test_reservations_id_visit_12, post__api_restaurant_test_inbound_reservations_13 } from './restaurant-test-reservation-intake-handlers.js';
import { acquireLock, releaseLock, insertSeatWaitlistEntry } from './restaurant-test-definition.js';
import { put__api_restaurant_test_tables_layout_1, post__api_restaurant_test_tables_2, post__api_restaurant_test_memberships_3, patch__api_restaurant_test_tables_id_4, delete__api_restaurant_test_tables_id, patch__api_restaurant_test_memberships_id_5, put__api_restaurant_test_inventory_allocation_6, put__api_restaurant_test_inventory_id_7, get__api_restaurant_test_opening_hours_8, put__api_restaurant_test_opening_hours_9, post__api_restaurant_test_menu_10, get__api_restaurant_test_menus_11, delete__api_restaurant_test_menus_id_12, post__api_restaurant_test_gbp_posts_13, put__api_restaurant_test_gbp_reviews_id_draft_14, put__api_restaurant_test_followups_storeId_steps_stepId_messages_16, delete__api_restaurant_test_followups_storeId_bindings_stepId_17, post__api_restaurant_test_followups_storeId_request_start_18, post__api_restaurant_test_followups_storeId_stop_19, get__api_restaurant_test_reservations_id_confirmations_20, get__api_restaurant_test_followups_storeId_review_history_21, put__api_restaurant_test_line_flows_id_22, post__api_restaurant_test_reservations_holds_23, get__api_restaurant_test_reservations_day_24, get__api_restaurant_test_customers_history_25, get__api_restaurant_test_customers_search_26, get__api_restaurant_test_inventory_day_27, get__api_restaurant_test_service_period_boundary, put__api_restaurant_test_service_period_boundary } from './restaurant-test-store-resources-handlers.js';
import { updateRestaurantMenu } from './restaurant-test-definition.js';
import {
  get__api_restaurant_test_reservations_checkout_customers,
  get__api_restaurant_test_reservations_customer_coupons,
  get__api_restaurant_test_reservations_operator_verify,
  post__api_restaurant_test_reservations_customer_coupons_id_use,
  post__api_restaurant_test_reservations_id_reveal_phone,
} from './restaurant-test-store-device-handlers.js';
import { post__api_restaurant_test_inventory_generate_1, get__api_restaurant_test_login_members_2, put__api_restaurant_test_memberships_id_login_3, get__api_restaurant_test_inventory_rules_4, put__api_restaurant_test_inventory_rules_5, get__api_restaurant_test_channel_close_tasks_6, post__api_restaurant_test_channel_close_tasks_id_opened_7, post__api_restaurant_test_channel_close_tasks_id_done_8, get__api_restaurant_test_media_9, post__api_restaurant_test_media_10, get__api_restaurant_test_media_links_11, put__api_restaurant_test_media_email_import_code_12b, put__api_restaurant_test_media_links_code_12, post__api_restaurant_test_reservation_link_13, get__api_restaurant_test_closures_14, delete__api_restaurant_test_closures_id_15, get__api_restaurant_test_availability_16, get__api_restaurant_test_closures_id_contact_status_17, get__api_restaurant_test_board_18, post__api_restaurant_test_floors_19, get__api_restaurant_test_floors_20, put__api_restaurant_test_floors_order, put__api_restaurant_test_floors_id_21, delete__api_restaurant_test_floors_id, get__api_restaurant_test_rotation_22, get__api_restaurant_test_reservations_id_23, get__api_restaurant_test_store_groups_24, post__api_restaurant_test_store_groups_25, patch__api_restaurant_test_store_groups_id_members_storeId_26, put__api_restaurant_test_stores_id_referral_location_27 } from './restaurant-test-inventory-handlers.js';

/**
 * 飲食店向け（テスト）の専用API。
 *
 * 媒体連携は管理者が投入した受信データを検証する一方向である。
 * 手動予約の確認通知は、明示的に選んだときだけ既存のHarness経路で送る。
 */
export const restaurantTest = new Hono<Env>();
export { insertSeatWaitlistEntry } from './restaurant-test-definition.js';

restaurantTest.use('/api/restaurant-test/*', use__api_restaurant_test__1);

restaurantTest.onError(onError_route_2);

restaurantTest.use('*',use___3);

restaurantTest.use('/api/restaurant-test/*', use__api_restaurant_test__4);

/** 統括全体の店舗一覧なので、セッションの店舗絞込を適用しない。 */
restaurantTest.get('/api/restaurant-test/assignment-settings', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_assignment_settings_5);

restaurantTest.put('/api/restaurant-test/assignment-settings', requireRole('owner', 'admin', 'staff'), requirePermission(BOOKING_SETTINGS_KEY), inputJsonBoundary(), put__api_restaurant_test_assignment_settings_6);

restaurantTest.get('/api/restaurant-test/table-auto-assignment-settings', requireRole('owner', 'admin', 'staff'), restaurantTableAutomationResponse);
restaurantTest.put('/api/restaurant-test/table-auto-assignment-settings', requireRole('owner', 'admin', 'staff'), requirePermission(BOOKING_SETTINGS_KEY), inputJsonBoundary(), restaurantTableAutomationResponse);

registerRestaurantSetupProgressRoutes(restaurantTest);

restaurantTest.get('/api/restaurant-test/stores', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_stores_7);

/** 固定の店舗表示は読み取り専用のコンテキストを使う。 */
restaurantTest.get('/api/restaurant-test/store-context', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_store_context_8);

/** 組織の最新同意だけを取得し、関係しない資格情報を選択しない。 */
restaurantTest.get('/api/restaurant-test/terms-agreement', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_terms_agreement_9);

/** 同じ組織・版の同意を冪等に記録し、IP などの個人情報を残さない。 */
restaurantTest.post('/api/restaurant-test/terms-agreement', requireRole('owner', 'admin'), inputJsonBoundary(), post__api_restaurant_test_terms_agreement_10);

/** 同じ組織の店舗だけを、既存の不透明な管理セッションへ保存する。 */
restaurantTest.post('/api/restaurant-test/stores/:id/select', requireRole('owner', 'admin', 'staff'), inputJsonBoundary(), post__api_restaurant_test_stores_id_select_11);

/** 店舗の絞込を解除し、組織全体の統括画面へ戻す。 */
restaurantTest.post('/api/restaurant-test/stores/selection/clear', requireRole('owner', 'admin', 'staff'), inputJsonBoundary(), post__api_restaurant_test_stores_selection_clear_12);

restaurantTest.get('/api/restaurant-test/snapshot', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_snapshot_13);

restaurantTest.get('/api/restaurant-test/reservations/ledger', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_reservations_ledger);

/** 店舗作成の4段階をサーバーで一括確定し、接続失敗時に店舗や LINE アカウントだけを残さない。送信前の入力はブラウザに保持する。 */
restaurantTest.post('/api/restaurant-test/stores/connect', requireRole('owner', 'admin'), inputJsonBoundary(), post__api_restaurant_test_stores_connect_14);

/** LINE公式アカウントを必ず1つ割り当てて店舗を作成する。 */
restaurantTest.post('/api/restaurant-test/stores', requireRole('owner', 'admin'), inputJsonBoundary(), post__api_restaurant_test_stores_15);

/** 店舗は削除せず、不要になった場合はarchivedへ変更する。 */
restaurantTest.patch('/api/restaurant-test/stores/:id', requireRole('owner', 'admin'), inputJsonBoundary(), patch__api_restaurant_test_stores_id_16);

/** 店舗で現在受信できる予約メール取り込みアドレスを確認する。 */
restaurantTest.get('/api/restaurant-test/intake-addresses', requireRole('owner', 'admin'), get__api_restaurant_test_intake_addresses_17);

/** 店舗の予約メール取り込みアドレスを発行・再発行する。 */
restaurantTest.post('/api/restaurant-test/intake-addresses', requireRole('owner', 'admin'), inputJsonBoundary({"storeId":["string"]}), post__api_restaurant_test_intake_addresses_18);

restaurantTest.get('/api/restaurant-test/channels', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_channels_19);

restaurantTest.get('/api/restaurant-test/inbound-emails', requireRole('owner', 'admin'), get__api_restaurant_test_inbound_emails_20);

/** 予約サイトの確認を店が始めた印（確認中）を付ける。 */
restaurantTest.post('/api/restaurant-test/media-verifications/:id/start', requireRole('owner', 'admin'), inputJsonBoundary({"storeId":["string"]}), post__api_restaurant_test_media_verifications_id_start_21);

restaurantTest.post('/api/restaurant-test/inbound-emails/:id/manual-import', requireRole('owner', 'admin'), inputJsonBoundary(), post__api_restaurant_test_inbound_emails_id_manual_import_1);

restaurantTest.patch('/api/restaurant-test/approvals/:id', requireRole('owner', 'admin'), inputJsonBoundary({"action":["string"],"comment":["string"]}), patch__api_restaurant_test_approvals_id_2);

restaurantTest.post('/api/restaurant-test/reservations/manual', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), inputJsonBoundary(), retryOnceOnRestaurantChange(post__api_restaurant_test_reservations_manual_3));

restaurantTest.post('/api/restaurant-test/reservations/walk-in', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), inputJsonBoundary(), retryOnceOnRestaurantChange(post__api_restaurant_test_reservations_walk_in_4));

/**
 * 登録後の予約を変更・取消・再配席する。日時・人数・卓の変更は
 * 重なり検査と在庫連動を通し、取消は在庫を戻す（物理削除はしない）。
 */
restaurantTest.patch('/api/restaurant-test/reservations/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), inputJsonBoundary(), retryOnceOnRestaurantChange(patch__api_restaurant_test_reservations_id_5));

restaurantTest.post('/api/restaurant-test/seat-waitlist', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), inputJsonBoundary(), post__api_restaurant_test_seat_waitlist_6);

restaurantTest.get('/api/restaurant-test/seat-waitlist', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_seat_waitlist_7);

restaurantTest.delete('/api/restaurant-test/seat-waitlist/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), delete__api_restaurant_test_seat_waitlist_id_8);

/**
 * 招待ずみの組が予約を取ったとき、待ちを「予約になった」へ進める。
 * 同じ店・同じ開始時刻・同じ組の予約だけ受け付ける。
 */
restaurantTest.post('/api/restaurant-test/seat-waitlist/:id/convert', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), inputJsonBoundary(), post__api_restaurant_test_seat_waitlist_id_convert_9);

restaurantTest.post('/api/restaurant-test/reservations/:id/attendance',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),inputJsonBoundary(),post__api_restaurant_test_reservations_id_attendance_10);

restaurantTest.post('/api/restaurant-test/reservations/:id/visit',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),inputJsonBoundary(),post__api_restaurant_test_reservations_id_visit_11);

restaurantTest.delete('/api/restaurant-test/reservations/:id/visit',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),delete__api_restaurant_test_reservations_id_visit_12);

/**
 * 予約媒体の受信検証口。管理画面セッションでのみ投入でき、外部媒体へ返す処理は無い。
 * 本接続時は媒体ごとの署名アダプターをこの前段に置く。
 */
restaurantTest.post('/api/restaurant-test/inbound/reservations', requireRole('owner', 'admin'), inputJsonBoundary({"storeId":["string"],"eventId":["string"]}), post__api_restaurant_test_inbound_reservations_13);

restaurantTest.put('/api/restaurant-test/tables/layout', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'), inputJsonBoundary({"storeId":["string"],"tables":["array"]}), put__api_restaurant_test_tables_layout_1);

restaurantTest.post('/api/restaurant-test/tables', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'), inputJsonBoundary({"storeId":["string"],"code":["string"],"label":["string"],"seatType":["string"],"minCapacity":["number"],"maxCapacity":["number"],"floorX":["number"],"floorY":["number"],"joinGroup":["null","string"]}), post__api_restaurant_test_tables_2);

restaurantTest.post('/api/restaurant-test/memberships', requireRole('owner', 'admin'), inputJsonBoundary({"storeId":["null","string"],"staffName":["string"],"email":["string"],"role":["string"],"lineUid":["string"],"googleEmail":["string"]}), post__api_restaurant_test_memberships_3);

restaurantTest.delete('/api/restaurant-test/tables/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'), delete__api_restaurant_test_tables_id);

restaurantTest.patch('/api/restaurant-test/tables/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'), inputJsonBoundary({"code":["string"],"label":["string"],"seatType":["string"],"minCapacity":["number"],"maxCapacity":["number"],"isActive":["boolean"],"floorX":["number"],"floorY":["number"],"joinGroup":["null","string"]}), patch__api_restaurant_test_tables_id_4);
restaurantTest.post('/api/restaurant-test/tables/:id/stop', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'), inputJsonBoundary(), stopRestaurantTable);

restaurantTest.patch('/api/restaurant-test/memberships/:id', requireRole('owner', 'admin'), inputJsonBoundary({"storeId":["null","string"],"staffName":["string"],"email":["null","string"],"role":["string"],"lineUid":["null","string"],"googleEmail":["null","string"],"status":["string"],"expectedPolicyVersion":["number"],"idempotencyKey":["string"]}), patch__api_restaurant_test_memberships_id_5);

restaurantTest.patch('/api/restaurant-test/menu/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/menu'), inputJsonBoundary({"kind":["string"],"name":["string"],"price":["number"],"allergens":["array"],"servicePeriods":["array"],"status":["string"],"effectiveAt":["null","string"],"description":["null","string"],"imageMediaId":["null","string"],"photos":["array"]}), updateRestaurantMenu);

restaurantTest.patch('/api/restaurant-test/menus/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/menu'), inputJsonBoundary({"kind":["string"],"name":["string"],"price":["number"],"allergens":["array"],"servicePeriods":["array"],"status":["string"],"effectiveAt":["null","string"],"description":["null","string"],"imageMediaId":["null","string"],"photos":["array"]}), updateRestaurantMenu);

// 飲食の既存の統括/店/機能の境界を先に通す。
for (const method of ['get','put'] as const) {
  restaurantTest[method]('/api/restaurant-test/menus/:id/payment',requireRole('owner','admin','staff'),async c => {
    c.header('Cache-Control','no-store');
    if (method==='put' && (c.get('staff').readOnly || c.get('staff').role==='staff')) return c.json({success:false,error:'forbidden'},403);
    if (!accountId(c)) return requiredAccount(c);
    const organization=await organizationFor(c);
    if (!organization) return c.json({success:false,error:'not_found'},404);
    const menu=await dbFor(c.env).prepare(`SELECT m.id,m.store_id FROM rt_menu_items m JOIN rt_stores s ON s.id=m.store_id
      WHERE m.id=? AND m.kind='course' AND s.organization_id=? AND s.line_account_id=?
      AND (? IS NULL OR s.id=?)`)
      .bind(c.req.param('id'),organization.id,accountId(c),organization.scopedStoreId,organization.scopedStoreId).first<{id:string;store_id:string}>();
    if (!menu) return c.json({success:false,error:'not_found'},404);
    return paymentSettingResponse(c,dbFor(c.env,menu.store_id),{kind:'course',id:menu.id,account:accountId(c)!,storeId:menu.store_id},'mode');
  });
}

/** 全枠を一括保存し、どれか一つの版が古ければ一件も変更しない。 */
restaurantTest.put('/api/restaurant-test/inventory/allocation', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'), inputJsonBoundary({"storeId":["string"],"slots":["array"],"otaCapacity":["number"],"lineCapacity":["number"],"walkInCapacity":["number"],"sameDayCapacity":["number"]}), put__api_restaurant_test_inventory_allocation_6);

restaurantTest.put('/api/restaurant-test/inventory/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'), inputJsonBoundary(), put__api_restaurant_test_inventory_id_7);

restaurantTest.get('/api/restaurant-test/opening-hours', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_opening_hours_8);

restaurantTest.put('/api/restaurant-test/opening-hours', requireRole('owner', 'admin'), inputJsonBoundary(), put__api_restaurant_test_opening_hours_9);

restaurantTest.get('/api/restaurant-test/service-period-boundary', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'), get__api_restaurant_test_service_period_boundary);

restaurantTest.put('/api/restaurant-test/service-period-boundary', requireRole('owner', 'admin'), requirePermission('/restaurant-test/inventory'), inputJsonBoundary({"storeId":["string"],"dinnerFromMinute":["number","null"],"expectedRevision":["number"]}), put__api_restaurant_test_service_period_boundary);

restaurantTest.post('/api/restaurant-test/menu', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/menu'), inputJsonBoundary({"storeId":["string"],"kind":["string"],"name":["string"],"price":["number"],"allergens":["array"],"servicePeriods":["array"],"status":["string"],"description":["null","string"],"imageMediaId":["null","string"],"photos":["array"]}), post__api_restaurant_test_menu_10);

restaurantTest.get('/api/restaurant-test/menus', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/menu'), get__api_restaurant_test_menus_11);

restaurantTest.delete('/api/restaurant-test/menus/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/menu'), delete__api_restaurant_test_menus_id_12);

restaurantTest.post('/api/restaurant-test/gbp/posts', requireRole('owner', 'admin'), requirePermission('/restaurant-test/google'), inputJsonBoundary({"storeId":["string"],"postType":["string"],"title":["string"],"body":["string"],"ctaType":["string"],"ctaUrl":["string"]}), post__api_restaurant_test_gbp_posts_13);

restaurantTest.put('/api/restaurant-test/gbp/reviews/:id/draft', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/google'), inputJsonBoundary({"replyDraft":["string"]}), put__api_restaurant_test_gbp_reviews_id_draft_14);

restaurantTest.get('/api/restaurant-test/followups/:storeId',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),get__api_restaurant_test_followups_storeId_15);

restaurantTest.get('/api/restaurant-test/followups/:storeId/reservation-form',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),getRestaurantReservationForm);
restaurantTest.put('/api/restaurant-test/followups/:storeId/reservation-form',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),putRestaurantReservationForm);
restaurantTest.get('/api/restaurant-test/followups/:storeId/engines',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),getRestaurantFollowupEngines);
restaurantTest.post('/api/restaurant-test/followups/:storeId/engines/initialize',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),initializeRestaurantFollowupEngines);
restaurantTest.post('/api/restaurant-test/followups/:storeId/engines/:trigger/draft',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),saveRestaurantFollowupEngine);
restaurantTest.post('/api/restaurant-test/followups/:storeId/engines/:trigger/test-send',requireRole('owner', 'admin'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),testRestaurantFollowupEngineHandler);
restaurantTest.post('/api/restaurant-test/followups/:storeId/engines/:trigger/start',requireRole('owner', 'admin'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),startRestaurantFollowupEngineHandler);

restaurantTest.put('/api/restaurant-test/followups/:storeId/setup',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),putRestaurantFollowupSetup);
restaurantTest.put('/api/restaurant-test/followups/:storeId/rows/:trigger',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),putRestaurantFollowupRow);

// 同じ共通シナリオの行へ保存し、既存トリガーで旧承認を失効させる。
restaurantTest.put('/api/restaurant-test/followups/:storeId/steps/:stepId/messages',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),put__api_restaurant_test_followups_storeId_steps_stepId_messages_16);

restaurantTest.post('/api/restaurant-test/followups/:storeId/bindings/:stepId',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),updateRestaurantFollowupBinding);

restaurantTest.patch('/api/restaurant-test/followups/:storeId/bindings/:stepId',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),updateRestaurantFollowupBinding);

restaurantTest.delete('/api/restaurant-test/followups/:storeId/bindings/:stepId',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),delete__api_restaurant_test_followups_storeId_bindings_stepId_17);

restaurantTest.post('/api/restaurant-test/followups/:storeId/request-start',requireRole('owner', 'admin'), requirePermission('/restaurant-test/line-followup'),inputJsonBoundary(),post__api_restaurant_test_followups_storeId_request_start_18);

restaurantTest.post('/api/restaurant-test/followups/:storeId/stop',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),post__api_restaurant_test_followups_storeId_stop_19);

restaurantTest.get('/api/restaurant-test/reservations/:id/confirmations',requireRole('owner','admin','staff'),get__api_restaurant_test_reservations_id_confirmations_20);

restaurantTest.get('/api/restaurant-test/followups/:storeId/review-history',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'),get__api_restaurant_test_followups_storeId_review_history_21);

restaurantTest.put('/api/restaurant-test/line-flows/:id', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/line-followup'), inputJsonBoundary({"title":["string"],"body":["string"],"timingMinutes":["null","number"],"isEnabled":["boolean"]}), put__api_restaurant_test_line_flows_id_22);

restaurantTest.post('/api/restaurant-test/reservations/holds', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), inputJsonBoundary(), retryOnceOnRestaurantChange(post__api_restaurant_test_reservations_holds_23));

/** 500件の一覧ページ上限を使わず、店舗の暦日に重なる予約をすべて取得する。 */
restaurantTest.get('/api/restaurant-test/reservations/day', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_reservations_day_24);

restaurantTest.get('/api/restaurant-test/customers/history', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_customers_history_25);

restaurantTest.get('/api/restaurant-test/customers/upcoming', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/reservations'), listUpcomingRestaurantCustomers);

restaurantTest.get('/api/restaurant-test/customers/search', requireRole('owner', 'admin', 'staff'), get__api_restaurant_test_customers_search_26);

restaurantTest.get('/api/restaurant-test/inventory/day', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'), get__api_restaurant_test_inventory_day_27);

restaurantTest.post('/api/restaurant-test/inventory/generate', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'), inputJsonBoundary({"storeId":["string"],"date":["string"],"expectedHoursVersion":["number"],"otaCapacity":["number"],"lineCapacity":["number"],"walkInCapacity":["number"],"sameDayCapacity":["number"]}), post__api_restaurant_test_inventory_generate_1);

restaurantTest.get('/api/restaurant-test/login-members', requireRole('owner','admin'), get__api_restaurant_test_login_members_2);

restaurantTest.put('/api/restaurant-test/memberships/:id/login', requireRole('owner','admin'), inputJsonBoundary({"staffId":["null","string"]}), put__api_restaurant_test_memberships_id_login_3);

restaurantTest.get('/api/restaurant-test/inventory-rules',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'),get__api_restaurant_test_inventory_rules_4);

restaurantTest.put('/api/restaurant-test/inventory-rules',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'),inputJsonBoundary(), put__api_restaurant_test_inventory_rules_5);

restaurantTest.get('/api/restaurant-test/channel-close-tasks',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory', '/restaurant-test/reservations'),get__api_restaurant_test_channel_close_tasks_6);

restaurantTest.post('/api/restaurant-test/channel-close-tasks/:id/opened',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory', '/restaurant-test/reservations'),inputJsonBoundary(),post__api_restaurant_test_channel_close_tasks_id_opened_7);

restaurantTest.post('/api/restaurant-test/channel-close-tasks/:id/done',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory', '/restaurant-test/reservations'),inputJsonBoundary(), post__api_restaurant_test_channel_close_tasks_id_done_8);

restaurantTest.get('/api/restaurant-test/media', requireRole('owner','admin','staff'), get__api_restaurant_test_media_9);

restaurantTest.post('/api/restaurant-test/media', requireRole('owner','admin'), inputJsonBoundary(), post__api_restaurant_test_media_10);

restaurantTest.get('/api/restaurant-test/media-links', requireRole('owner','admin','staff'),get__api_restaurant_test_media_links_11);

restaurantTest.put('/api/restaurant-test/media-links/:code', requireRole('owner','admin'),inputJsonBoundary({"storeId":["string"],"closeOnBooking":["boolean"],"expectedVersion":["number"]}), put__api_restaurant_test_media_links_code_12);

restaurantTest.put('/api/restaurant-test/media-links/:code/store-code', requireRole('owner','admin'),inputJsonBoundary({"storeId":["string"],"storeCode":["string"]}), put__api_restaurant_test_media_links_code_store_code);

restaurantTest.put('/api/restaurant-test/media-email-import/:code', requireRole('owner','admin'), inputJsonBoundary({"storeId":["string"],"enabled":["boolean"],"expectedVersion":["number"],"heldAction":["string"]}), put__api_restaurant_test_media_email_import_code_12b);

restaurantTest.post('/api/restaurant-test/reservation-link', requireRole('owner','admin'),inputJsonBoundary({"storeId":["string"]}), post__api_restaurant_test_reservation_link_13);

restaurantTest.get('/api/restaurant-test/closures', requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'), get__api_restaurant_test_closures_14);

/** previewと保存でメモ以外の入力（店舗・日付・時間帯・種類・対象卓・他サイト通知）が一致しているかを検査する。 */
function sameClosureConfirmedInput(expectedInput: unknown, currentInput: import('@line-crm/shared').RestaurantClosureInput): boolean {
  if (!expectedInput || typeof expectedInput !== 'object') return false;
  const left = expectedInput as Partial<import('@line-crm/shared').RestaurantClosureInput>;
  const leftTables = Array.isArray(left.tableIds) ? left.tableIds : [];
  const rightTables = currentInput.tableIds ?? [];
  return left.storeId === currentInput.storeId
    && left.startDate === currentInput.startDate
    && left.endDate === currentInput.endDate
    && left.allDay === currentInput.allDay
    && (currentInput.allDay ? !left.startTime && !left.endTime : left.startTime === currentInput.startTime && left.endTime === currentInput.endTime)
    && left.kind === currentInput.kind
    && left.notifyMedia === currentInput.notifyMedia
    && leftTables.length === rightTables.length
    && leftTables.every((id, index) => id === rightTables[index]);
}

/** 休業保存時に作成・再開され得る他サイト通知タスクと通知先スタッフ設定の証跡を作る。 */
async function closureNotificationTargets(
  db: D1Database,
  input: import('@line-crm/shared').RestaurantClosureInput,
  existingClosureId: string | null,
): Promise<string> {
  const openTasks = existingClosureId
    ? (await db.prepare(`SELECT channel, start_date AS startDate FROM rt_closure_close_tasks WHERE closure_id=? AND status<>'reopen' ORDER BY start_date, channel`).bind(existingClosureId).all<{ channel: string; startDate: string }>()).results
    : [];
  if (!input.notifyMedia && openTasks.length === 0) {
    return JSON.stringify({ notifyMedia: false, channels: [], reopenTargets: [] });
  }
  const channels = input.notifyMedia
    ? (await db.prepare(`SELECT m.code AS code FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.id=l.store_id)) WHERE l.store_id=? AND l.close_on_booking=1 AND m.accepts_reservations=1 ORDER BY m.code`).bind(input.storeId).all<{ code: string }>()).results.map((r) => r.code)
    : [];
  const storeFlag = await db.prepare(`SELECT s.line_account_id AS lineAccountId, COALESCE((SELECT notify FROM rt_inventory_rules r WHERE r.store_id=s.id), 1) AS ruleNotify FROM rt_stores s WHERE s.id=?`).bind(input.storeId).first<{ lineAccountId: string | null; ruleNotify: number }>();
  const closeSettings = await readCloseNotificationSettings(db, input.storeId);
  const recipients = input.notifyMedia
    ? (await restaurantResponsibleMembers(db, input.storeId, input.startDate)).map((m) => ({ id: m.id, lineUid: m.line_uid }))
    : [];
  const reopenDates = [...new Set(openTasks.map((t) => t.startDate))];
  const reopenTargets = await Promise.all(reopenDates.map(async (startDate) => ({
    startDate,
    channels: openTasks.filter((t) => t.startDate === startDate).map((t) => t.channel),
    recipients: (await restaurantResponsibleMembers(db, input.storeId, startDate)).map((m) => ({ id: m.id, lineUid: m.line_uid })),
  })));
  return JSON.stringify({
    notifyMedia: Boolean(input.notifyMedia),
    channels,
    lineAccountId: storeFlag?.lineAccountId ?? null,
    ruleNotify: Boolean(storeFlag?.ruleNotify ?? 1),
    settings: {
      notifyReopen: closeSettings.notifyReopen,
      recipientMode: closeSettings.recipientMode,
      membershipIds: closeSettings.membershipIds,
      version: closeSettings.version,
    },
    recipients,
    reopenTargets,
  });
}

function responsibleMembersSqlFragment() {
  const sql = `(SELECT json_group_array(json_object('id', id, 'lineUid', line_uid)) FROM (
    SELECT m.id AS id, m.line_uid AS line_uid
    FROM rt_memberships m
    JOIN rt_stores st ON st.organization_id = m.organization_id
    WHERE st.id = ?
      AND m.status = 'active'
      AND (m.store_id IS NULL OR m.store_id = st.id)
      AND (
        CASE COALESCE((SELECT n.recipient_mode FROM rt_close_notification_settings n WHERE n.store_id = st.id), 'responsible')
          WHEN 'manager' THEN m.role = 'store_manager'
          WHEN 'selected' THEN m.id IN (
            SELECT value FROM json_each(COALESCE((SELECT n.membership_ids_json FROM rt_close_notification_settings n WHERE n.store_id = st.id), '[]'))
          )
          ELSE (
            EXISTS(
              SELECT 1 FROM staff s JOIN staff_shifts sh ON sh.staff_id = s.id
              WHERE s.staff_member_id = m.staff_id
                AND s.line_account_id = st.line_account_id
                AND s.is_active = 1
                AND s.deleted_at IS NULL
                AND sh.work_date = ?
                AND sh.is_responsible = 1
            )
            OR (
              m.role = 'store_manager'
              AND NOT EXISTS(
                SELECT 1 FROM rt_memberships dm
                JOIN staff ds ON ds.staff_member_id = dm.staff_id
                JOIN staff_shifts dsh ON dsh.staff_id = ds.id
                WHERE dm.organization_id = st.organization_id
                  AND (dm.store_id IS NULL OR dm.store_id = st.id)
                  AND dm.status = 'active'
                  AND ds.line_account_id = st.line_account_id
                  AND ds.is_active = 1
                  AND ds.deleted_at IS NULL
                  AND dsh.work_date = ?
                  AND dsh.is_responsible = 1
              )
            )
          )
        END
      )
    ORDER BY m.id
  ))`;
  return { sql, bindsFor: (storeId: string, date: string) => [storeId, date, date] };
}

function closureNotifyBatchGuardSql(
  input: import('@line-crm/shared').RestaurantClosureInput,
  existingClosureId: string | null,
  existingClosureStartDate: string | null,
) {
  const resp = responsibleMembersSqlFragment();
  const nm = Number(Boolean(input.notifyMedia));
  const sid = input.storeId;
  const rdate = existingClosureStartDate;
  const sql = `SELECT CASE
    WHEN ? = 0 AND NOT EXISTS(SELECT 1 FROM rt_closure_close_tasks WHERE ? IS NOT NULL AND closure_id = ? AND status <> 'reopen')
    THEN '{"notifyMedia":0}'
    ELSE json_object(
      'notifyMedia', ?,
      'channels', CASE WHEN ? = 1 THEN (SELECT json_group_array(code) FROM (SELECT m.code AS code FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.id=l.store_id)) WHERE l.store_id=? AND l.close_on_booking=1 AND m.accepts_reservations=1 ORDER BY m.code)) ELSE json('[]') END,
      'acct', (SELECT line_account_id FROM rt_stores WHERE id=?),
      'rule', COALESCE((SELECT notify FROM rt_inventory_rules WHERE store_id=?), 1),
      'notifyReopen', COALESCE((SELECT notify_reopen FROM rt_close_notification_settings WHERE store_id=?), 1),
      'recipientMode', COALESCE((SELECT recipient_mode FROM rt_close_notification_settings WHERE store_id=?), 'responsible'),
      'membershipIds', COALESCE((SELECT membership_ids_json FROM rt_close_notification_settings WHERE store_id=?), '[]'),
      'cfgVer', COALESCE((SELECT version FROM rt_close_notification_settings WHERE store_id=?), 0),
      'recipients', CASE WHEN ? = 1 THEN ${resp.sql} ELSE json('[]') END,
      'openTasks', (SELECT json_group_array(json_object('channel', channel, 'startDate', start_date, 'generation', generation)) FROM (SELECT channel, start_date, generation FROM rt_closure_close_tasks WHERE ? IS NOT NULL AND closure_id=? AND status<>'reopen' ORDER BY start_date, channel, id)),
      'reopenRecipients', CASE WHEN ? IS NOT NULL THEN ${resp.sql} ELSE json('[]') END
    )
  END`;
  const binds: unknown[] = [
    nm, existingClosureId, existingClosureId,
    nm,
    nm, sid,
    sid,
    sid,
    sid,
    sid,
    sid,
    sid,
    nm, ...resp.bindsFor(sid, input.startDate),
    existingClosureId, existingClosureId,
    rdate, ...resp.bindsFor(sid, rdate ?? input.startDate),
  ];
  return { sql, binds };
}

/** previewも保存も同じ検査・影響計算。版はPATCH/DELETEで必須。 */
for(const action of ['preview','create','patch'] as const) {
 const path=action==='preview'?'/api/restaurant-test/closures/preview':action==='create'?'/api/restaurant-test/closures':'/api/restaurant-test/closures/:id';
 restaurantTest.on(action==='patch'?'PATCH':'POST',path,requireRole('owner','admin','staff'),requirePermission('/restaurant-test/inventory'),async c=>{
  if(!hasOrganizationSelector(c))return requiredAccount(c);
  const org=await organizationFor(c),b=await c.req.json().catch(()=>null);
  if(!org||!b||typeof b.storeId!=='string'||!await storeBelongsTo(c,org.id,b.storeId))return inputError(c, {success:false,error:'店舗が正しくありません'}, 400, ["storeId"]);
  const db=dbFor(c.env,b.storeId),store=await db.prepare('SELECT timezone FROM rt_stores WHERE id=?').bind(b.storeId).first<{timezone:string}>();
  const checked=validateClosure(b,store!.timezone);
  if(!checked)return inputError(c, {success:false,error:'日付・時間帯・種類・卓を確認してください（過去日は登録不可、期間は366日以内）'}, 400, ["storeId"]);
  const {input,periods}=checked;
  if(input.tableIds!.length){const tables=await db.prepare('SELECT id FROM rt_tables WHERE store_id=? AND is_active=1').bind(input.storeId).all<{id:string}>();
   if(input.tableIds!.some(id=>!tables.results.some(t=>t.id===id)))return inputError(c, {success:false,error:'ほかの店舗・停止中の卓は指定できません'}, 400, ["storeId","tableIds"]);}
  const id=action==='patch'?c.req.param('id'):crypto.randomUUID();
  const excluded=action==='preview'?b.excludeId:undefined;
  if(excluded!==undefined&&(typeof excluded!=='string'||!excluded||excluded.length>160))return inputError(c, {success:false,error:'除外する記録を確認してください'}, 400, ["excludeId"]);
  const excludedRow=excluded?await db.prepare('SELECT id,start_date FROM rt_closures WHERE id=? AND store_id=? AND archived_at IS NULL').bind(excluded,input.storeId).first<{id:string;start_date:string}>():null;
  if(excluded&&!excludedRow)return c.json({success:false,error:'除外する休業・貸切がありません'},404);
  const current=action==='patch'?await db.prepare('SELECT * FROM rt_closures WHERE id=? AND store_id=? AND archived_at IS NULL').bind(id,input.storeId).first<ClosureRow>():null;
  if(action==='patch'&&!current)return c.json({success:false,error:'休業・貸切がありません'},404);
  if(action==='patch'&&(!Number.isSafeInteger(b.expectedVersion)||b.expectedVersion<1))return inputError(c, {success:false,error:'読み込んだ版を指定してください'}, 400, ["expectedVersion"]);
  if(current&&current.version!==b.expectedVersion)return c.json({success:false,error:'version_conflict',currentVersion:current.version},409);
  const key=`reservation:${input.storeId}`,owner=crypto.randomUUID();
  if(action!=='preview'&&!await acquireLock(db,key,owner))return c.json({success:false,error:'同じ店舗を更新中です'},409);
  try {
   // The table could have been deleted after the initial validation and before this lock.
   if(action!=='preview' && input.tableIds!.length){
    const tables=await db.prepare('SELECT id FROM rt_tables WHERE store_id=? AND is_active=1').bind(input.storeId).all<{id:string}>();
    if(input.tableIds!.some(id=>!tables.results.some(t=>t.id===id)))return inputError(c,{success:false,error:'ほかの店舗・停止中の卓は指定できません'},400,['storeId','tableIds']);
   }
   const preview=await closurePreview(db,input,periods,current?.id??excluded??null);
   if(preview.conflicts.length)return c.json({success:false,error:'休業・貸切が重なっています',code:'closure_overlap',data:sanitizeClosurePreview(c,preview)},409);
   if(action==='preview') {
    const targetClosureId=current?.id??excludedRow?.id??null;
    const targetClosureStartDate=current?.start_date??excludedRow?.start_date??null;
    const rows=JSON.stringify(preview.reservations.map(r=>({id:r.id,revision:r.confirmationRevision})).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0));
    const notify=await closureNotificationTargets(db,input,targetClosureId);
    const guardQuery=closureNotifyBatchGuardSql(input,targetClosureId,targetClosureStartDate);
    const notifyGuard=(await db.prepare(`${guardQuery.sql} AS guard`).bind(...guardQuery.binds).first<{guard:string}>())?.guard??'';
    return c.json({success:true,data:{...sanitizeClosurePreview(c,preview),confirmationSnapshot:JSON.stringify({input,periods,rows,notify,notifyGuard})}});
   }
   let expectedRows: string | undefined;
   let expectedNotifyGuard: string | undefined;
   if(b.expectedSnapshot===undefined){
    if(preview.reservations.length>0)
      return c.json({success:false,error:'confirmation_required',code:'confirmation_required',data:{count:preview.reservations.length}},409);
   }else{
    if(typeof b.expectedSnapshot!=='string'||b.expectedSnapshot.length>90000)return inputError(c,{success:false,error:'invalid_confirmation'},400,['expectedSnapshot']);
    let expected: { input: unknown; periods: unknown; rows: unknown; notify?: unknown; notifyGuard?: unknown };
    try{expected=JSON.parse(b.expectedSnapshot);}catch{return inputError(c,{success:false,error:'invalid_confirmation'},400,['expectedSnapshot']);}
    const currentNotify=await closureNotificationTargets(db,input,current?.id??null);
    if(!expected||typeof expected.rows!=='string'||typeof expected.notify!=='string'||typeof expected.notifyGuard!=='string'||!sameClosureConfirmedInput(expected.input,input)||JSON.stringify(expected.periods)!==JSON.stringify(periods)||expected.notify!==currentNotify)
      return c.json({success:false,error:'confirmation_changed',code:'confirmation_changed',data:{count:preview.reservations.length}},409);
    expectedRows=expected.rows;
    expectedNotifyGuard=expected.notifyGuard;
   }
   const values=[input.startDate,input.endDate,Number(input.allDay),input.startTime,input.endTime,input.kind,input.memo,JSON.stringify(input.tableIds),JSON.stringify(periods),Number(input.notifyMedia)];
   try {
    const snapshot=restaurantClosureSnapshotQuery(input,periods);
    const buildGuardStmt=(existingId:string|null,existingStartDate:string|null)=>{
     if(expectedRows===undefined){
      return db.prepare(`SELECT json(CASE WHEN (${snapshot.sql})='[]' THEN '{}' ELSE 'CLOSURE_CONFIRMATION_REQUIRED' END)`).bind(...snapshot.binds);
     }
     const notifyCheck=closureNotifyBatchGuardSql(input,existingId,existingStartDate);
     return db.prepare(`SELECT json(CASE WHEN (${snapshot.sql})=? AND (${notifyCheck.sql})=? THEN '{}' ELSE 'CLOSURE_CONFIRMATION_CHANGED' END)`).bind(...snapshot.binds,expectedRows,...notifyCheck.binds,expectedNotifyGuard);
    };
    if(action==='patch'){
     const write=db.prepare(`UPDATE rt_closures SET start_date=?,end_date=?,all_day=?,start_time=?,end_time=?,kind=?,memo=?,table_ids_json=?,periods_json=?,notify_media=?,version=version+1,updated_at=datetime('now')
     WHERE id=? AND store_id=? AND version=? AND archived_at IS NULL`).bind(...values,id,input.storeId,b.expectedVersion);
     const results=await db.batch([buildGuardStmt(current?.id??null,current?.start_date??null),write]);
     const saved=results[1];
     if(!saved.meta.changes)return c.json({success:false,error:'version_conflict'},409);
    }else {
     const write=db.prepare(`INSERT INTO rt_closures(start_date,end_date,all_day,start_time,end_time,kind,memo,table_ids_json,periods_json,notify_media,id,store_id,created_by,created_by_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(...values,id,input.storeId,c.get('staff')?.id??null,c.get('staff')?.name??null);
     await db.batch([buildGuardStmt(null,null),write]);
    }
   }catch(error){if(String(error).includes('closure_overlap'))return c.json({success:false,error:'休業・貸切が重なっています',code:'closure_overlap',data:sanitizeClosurePreview(c,await closurePreview(db,input,periods,current?.id??excluded??null))},409);
    if(String(error).includes('malformed JSON')){
     const failureCode=expectedRows===undefined?'confirmation_required':'confirmation_changed';
     return c.json({success:false,error:failureCode,code:failureCode,data:{count:(await closurePreview(db,input,periods,current?.id??excluded??null)).reservations.length}},409);
    }
    throw error;}
   const row=(await db.prepare('SELECT * FROM rt_closures WHERE id=?').bind(id).first<ClosureRow>())!;
   return c.json({success:true,data:{closure:publicClosure(row),...sanitizeClosurePreview(c,await closurePreview(db,input,periods,id))}},action==='create'?201:200);
  }finally {if(action!=='preview')await releaseLock(db,key,owner);}
 });
}

restaurantTest.delete('/api/restaurant-test/closures/:id',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'),delete__api_restaurant_test_closures_id_15);

restaurantTest.get('/api/restaurant-test/availability',requireRole('owner','admin','staff'),get__api_restaurant_test_availability_16);

for(const method of ['GET','PUT'] as const)restaurantTest.on(method,'/api/restaurant-test/close-notification-settings',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/inventory'),async c=>{
 if(!hasOrganizationSelector(c))return requiredAccount(c);
 const org=await organizationFor(c),b=method==='PUT'?await c.req.json().catch(()=>null):null,storeId=method==='PUT'?b?.storeId:c.req.query('storeId');
 if(!org||typeof storeId!=='string'||!await storeBelongsTo(c,org.id,storeId))return c.json({success:false,code:'restaurant_store_mismatch',error:'店舗が正しくありません'},404);
 try{return c.json({success:true,data:method==='GET'?await readCloseNotificationSettings(dbFor(c.env,storeId),storeId):await saveCloseNotificationSettings(dbFor(c.env,storeId),storeId,b)});}
 catch(e){if(e instanceof StampError)return inputError(c, {success:false,error:e.message}, e.status, []);throw e;}
});

restaurantTest.get('/api/restaurant-test/closures/:id/contact-status',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/inventory'),get__api_restaurant_test_closures_id_contact_status_17);

restaurantTest.get('/api/restaurant-test/board',requireRole('owner','admin','staff'),get__api_restaurant_test_board_18);

restaurantTest.post('/api/restaurant-test/floors',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'),inputJsonBoundary(),post__api_restaurant_test_floors_19);

restaurantTest.get('/api/restaurant-test/floors',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'),get__api_restaurant_test_floors_20);

restaurantTest.put('/api/restaurant-test/floors/order',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'),inputJsonBoundary(),put__api_restaurant_test_floors_order);

restaurantTest.put('/api/restaurant-test/floors/:id',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'),inputJsonBoundary(),put__api_restaurant_test_floors_id_21);
restaurantTest.delete('/api/restaurant-test/floors/:id',requireRole('owner', 'admin', 'staff'), requirePermission('/restaurant-test/tables'),inputJsonBoundary(),delete__api_restaurant_test_floors_id);

restaurantTest.get('/api/restaurant-test/rotation',requireRole('owner','admin','staff'),get__api_restaurant_test_rotation_22);

restaurantTest.get('/api/restaurant-test/reservations/operator-verify',requireRole('owner','admin','staff'),get__api_restaurant_test_reservations_operator_verify);

restaurantTest.get('/api/restaurant-test/reservations/checkout-customers',requireRole('owner','admin','staff'),get__api_restaurant_test_reservations_checkout_customers);

restaurantTest.get('/api/restaurant-test/reservations/customer-coupons',requireRole('owner','admin','staff'),get__api_restaurant_test_reservations_customer_coupons);

restaurantTest.post('/api/restaurant-test/reservations/customer-coupons/:couponId/use',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),inputJsonBoundary(),post__api_restaurant_test_reservations_customer_coupons_id_use);

restaurantTest.get('/api/restaurant-test/reservations/customer-passes',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),listStorePasses);
restaurantTest.post('/api/restaurant-test/reservations/customer-passes/:id/use',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),inputJsonBoundary(),useStorePass);
restaurantTest.post('/api/restaurant-test/reservations/customer-passes/:id/operations/:operationId/reverse',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),inputJsonBoundary(),useStorePass);

restaurantTest.get('/api/restaurant-test/reservations/:id',requireRole('owner','admin','staff'),get__api_restaurant_test_reservations_id_23);

restaurantTest.post('/api/restaurant-test/reservations/:id/reveal-phone',requireRole('owner','admin','staff'),requirePermission('/restaurant-test/reservations'),inputJsonBoundary(),post__api_restaurant_test_reservations_id_reveal_phone);

// 系列への案内を許可する操作。店舗やアカウントの閲覧権限は広げない。
restaurantTest.get('/api/restaurant-test/store-groups',requireRole('owner','admin','staff'),get__api_restaurant_test_store_groups_24);

restaurantTest.post('/api/restaurant-test/store-groups',requireRole('owner','admin'),inputJsonBoundary(),post__api_restaurant_test_store_groups_25);

restaurantTest.patch('/api/restaurant-test/store-groups/:id/members/:storeId',requireRole('owner','admin'),inputJsonBoundary(),patch__api_restaurant_test_store_groups_id_members_storeId_26);

restaurantTest.put('/api/restaurant-test/stores/:id/referral-location',requireRole('owner','admin'),inputJsonBoundary(),put__api_restaurant_test_stores_id_referral_location_27);
