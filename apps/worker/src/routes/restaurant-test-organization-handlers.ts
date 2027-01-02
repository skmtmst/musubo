import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import { restaurantBackground } from '../services/restaurant-background.js';
import { restaurantWriteFollowups } from '../services/restaurant-write-followups.js';
import { attachReservationFriendAllergies, reservationAllergyProjection } from '../services/restaurant-reservation-allergies.js';
import { restaurantAttendanceWarning } from '../services/restaurant-attendance-warning.js';
import { parseOffsetPaging, buildOffsetListResponse } from '../lib/list-paging.js';
import { logger } from '@line-crm/shared/server';
import { parseReservationFilter } from './restaurant-reservation-filter.js';
import { deriveStoreLineStatuses, isValidTimezone, uniqueStoreConflict } from './restaurant-store-status.js';
import type { RestaurantStoreRow, SelectedRestaurantStore } from './restaurant-context-types.js';
import { processScenarioSourceJobs } from '../features/scenarios/scenario-source-jobs/index.js';
import { processRestaurantEvents } from '../services/restaurant-events.js';
import { inputError } from '../lib/input-errors.js';
import { mediaStoreCode, saveMediaStoreCode, STORE_CODE_MEDIA, STORE_CODE_PATTERN } from '../services/restaurant-media-store-code.js';
import { processVisitStampQueue } from '../services/visit-stamps.js';
import { reconcileRestaurantInventory } from '../services/restaurant-inventory-rules.js';

import { CredentialEncryptionKeyError, createLineAccount, deleteUncommittedLineAccount } from '@line-crm/db';
import type { Env } from '../worker-env.js';

import { assignmentSettingsResponse } from './booking-assignment-settings.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { processBookingWaitlists } from '../services/waitlist-tick.js';
import { dbFor } from '../services/db-router.js';
import { issueRestaurantIntakeAddress, listRestaurantIntakeAddresses, RestaurantIntakeConfigurationError } from '../services/restaurant-email-intake.js';
import { loadStoreMediaEmailImportStates } from '../services/restaurant-media-email-import.js';
import { issueLineAccessToken, LineTokenIssueError } from '../services/token-refresh.js';
import { fetchBotProfile } from '../lib/bot-profile.js';
import { applyDueRestaurantMenuPrices, expireRestaurantHolds } from '../services/restaurant-booking.js';
import { restaurantChannelState, restaurantDayBounds } from '../services/restaurant-channels.js';
import { listMediaVerifications, startMediaVerification } from '../services/restaurant-media-verification.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { restaurantAccessMode, hasPastRestaurantAccess, isPastRestaurantReservationRoute } from '../services/tenant-features.js';
import { organizationFor, tenantId, accountId, hasOrganizationSelector, requiredAccount, storeBelongsTo, publicOrganization, selectedRestaurantStore, organizationByTenantId, authenticatedTenantId, RESTAURANT_TERMS_DOCUMENT_KEY, RESTAURANT_TERMS_DOCUMENT_VERSION, ensureOrganizationForAuthenticatedTenant, updateSelectedRestaurantStore, lineConnectionMessage, validateStoreLineAccount } from './restaurant-test-definition.js';
import { filterRowsByStoreIds, sanitizeRestaurantApprovalRows, sanitizeRestaurantMembershipRow, sanitizeRestaurantMenuItemRow, sanitizeRestaurantReservationRow, visibleRestaurantStoreIds } from './restaurant-privacy.js';
import type { Context, Next } from 'hono';

export const use__api_restaurant_test__1 = async (c: Context<Env, "/api/restaurant-test/*">, next: Next) => {
 await next();
 if(!['POST','PUT','PATCH','DELETE'].includes(c.req.method)||!c.res.ok||c.req.path.endsWith('/closures/preview'))return;
 const mutationStore=c.get('restaurantMutationStore');
 if(mutationStore){await restaurantWriteFollowups(c.env,mutationStore,c.get('restaurantInventoryInsert')?.reservationId,!c.get('restaurantPastAccess'),work=>restaurantBackground(c,work));return;}
 await restaurantBackground(c,async()=>{
 await processVisitStampQueue(c.env);
 try{await processRestaurantEvents(c.env);await processScenarioSourceJobs(c.env);}catch{logger.error("restaurant_test_organization.dispatch_events_failed");}
 const organization=await organizationFor(c);if(!organization)return;
 const dirty=await dbFor(c.env).prepare(`SELECT q.store_id FROM rt_inventory_rule_queue q JOIN rt_stores s ON s.id=q.store_id
 WHERE s.organization_id=? AND (? IS NULL OR s.id=?) LIMIT 100`).bind(organization.id,organization.scopedStoreId,organization.scopedStoreId).all<{store_id:string}>();
 for(const row of dirty.results)try {await reconcileRestaurantInventory(c.env,row.store_id,c.get('restaurantInventoryInsert')?.storeId===row.store_id?c.get('restaurantInventoryInsert')?.reservationId:undefined);}catch {logger.error("restaurant_test_organization.reconcile_inventory_failed");}
 });
};

export const onError_route_2 = (error: Error, c: Context<Env>) => {
  if(String(error).includes('restaurant_payment_operation_required')) return c.json({success:false,error:'予約金のお支払いから取消・無断の処理をしてください',code:'restaurant_payment_operation_required'},409);
  if (/followup_approval_version_conflict|edit_restaurant_followup_in_common_scenario/.test(String(error))) return c.json({success:false,error:'version_conflict',message:'共通シナリオの最新の版を読み直してください'},409);
  if (/departure_requires_visit|undo_departure_first/.test(String(error))) return c.json({success:false,error:'来店・退店の記録を確認してください'},409);
  if (String(error).includes('closure_conflict')) return c.json({ success: false, error: 'closure_conflict', code: 'closure_conflict', reason: '臨時休業・貸切の日時と卓に重なるため受付できません' }, 409);
  // 空きを読んだ後に受付の内容（予約・休業・営業時間など）が変わった。卓の重なりとは限らないので断定しない。
  if (/RESTAURANT_CAPACITY_CHANGED/.test(String(error))) return c.json({ success: false, code: 'availability_changed', error: 'お店の受付の内容が変わりました。もう一度お選びください' }, 409);
  if (/(restaurant|customer)_table_conflict/.test(String(error))) return c.json({ success: false, error: '同じ卓に重なる予約または仮押さえがあります' }, 409);
  throw error;
};

export const use___3 = async (c: Context<Env, "*">, next: Next) => {await next();if(!c.get('restaurantMutationStore')&&!c.get('restaurantPastAccess')&&!c.req.path.startsWith('/api/restaurant-test/google/')&&!['GET','HEAD','OPTIONS'].includes(c.req.method)&&!c.req.path.endsWith('/closures/preview')&&c.res.status<400&&!(c.req.path.endsWith('/seat-waitlist')&&c.req.method==='POST')){try{const org=await organizationFor(c);if(org){const stores=await dbFor(c.env).prepare('SELECT id,line_account_id FROM rt_stores WHERE organization_id=? AND (? IS NULL OR id=?)').bind(org.id,org.scopedStoreId,org.scopedStoreId).all<{id:string;line_account_id:string|null}>();for(const store of stores.results)await processBookingWaitlists(c.env,store.line_account_id??undefined,store.id);}}catch{logger.error("restaurant_test_organization.reconcile_seat_waitlist_failed");}}};

export const use__api_restaurant_test__4 = async (c: Context<Env, "/api/restaurant-test/*">, next: Next) => {
  // Google の各ルートは専用の旗・ログイン・統括・アカウントの guard で守る。
  if (c.req.path.startsWith('/api/restaurant-test/google/')) return next();
  const selectedAccount = accountId(c);
  const mode = await restaurantAccessMode(c, selectedAccount);
  const past = !mode && selectedAccount ? await hasPastRestaurantAccess(c, selectedAccount) : false;
  if ((!mode && !past) || (past && !isPastRestaurantReservationRoute(c.req.path, c.req.method, c.req.query('excludeReservationId')))) {
    return c.json({ success: false, error: 'Not found' }, 404);
  }

  const requestedTenant = tenantId(c);
  if (requestedTenant && requestedTenant !== authenticatedTenantId(c)) {
    return c.json({ success: false, error: 'この統括を操作する権限がありません' }, 403);
  }

  // 既存の account_id の可視範囲検査を維持する。
  if (!selectedAccount) return next();
  const scope = await getVisibleLineAccountScope(dbFor(c.env), c.get('staff'));
  if (!scope.ids.includes(selectedAccount)) {
    return c.json({ success: false, error: 'このLINEアカウントを操作する権限がありません' }, 403);
  }
  if (mode === 'account' || past) c.set('restaurantScopedAccountId', selectedAccount);
  if (past) c.set('restaurantPastAccess', true);
  return next();
};

export const get__api_restaurant_test_assignment_settings_5 = async (c: Context<Env, "/api/restaurant-test/assignment-settings">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c), id = c.req.query('storeId');
  if (!organization || !id || !await storeBelongsTo(c, organization.id, id)) return c.json({ success: false, error: 'store_not_found' }, 404);
  return assignmentSettingsResponse(c, dbFor(c.env, id), { kind: 'table', id });
};

export const put__api_restaurant_test_assignment_settings_6 = async (c: Context<Env, "/api/restaurant-test/assignment-settings">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c), id = c.req.query('storeId');
  if (!organization || !id || !await storeBelongsTo(c, organization.id, id)) return c.json({ success: false, error: 'store_not_found' }, 404);
  return assignmentSettingsResponse(c, dbFor(c.env, id), { kind: 'table', id });
};

export const get__api_restaurant_test_stores_7 = async (c: Context<Env, "/api/restaurant-test/stores">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const selectedAccount = accountId(c);
  const pastRestaurantReadable = selectedAccount
    ? c.get('restaurantPastAccess') === true || await hasPastRestaurantAccess(c, selectedAccount)
    : undefined;
  const organization = await organizationFor(c, { ignoreSession: true });
  if (!organization) {
    return c.json({
      success: true,
      data: {
        organization: null,
        stores: [],
        ...(pastRestaurantReadable !== undefined ? { pastRestaurantReadable: false } : {}),
      },
    });
  }
  const scopedAccountId = c.get('restaurantScopedAccountId') ?? null;
  const [stores, allowedStoreIds] = await Promise.all([
    dbFor(c.env).prepare(`SELECT
      s.*, la.name AS line_account_name,
      (SELECT token FROM rt_reservation_links WHERE store_id = s.id) AS reservation_token,
      CASE WHEN s.line_account_id IS NULL THEN NULL ELSE (
        SELECT COUNT(*) FROM friends f
        WHERE f.line_account_id = s.line_account_id AND f.is_following = 1 AND ${liveCustomerCondition('f')}
      ) END AS friend_count
    FROM rt_stores s
    LEFT JOIN line_accounts la ON la.id = s.line_account_id
    WHERE s.organization_id = ? AND (? IS NULL OR s.line_account_id = ?)
    ORDER BY s.name COLLATE NOCASE ASC, s.id ASC`).bind(organization.id, scopedAccountId, scopedAccountId)
      .all<RestaurantStoreRow>(),
    visibleRestaurantStoreIds(c, organization.id, organization.scopedStoreId),
  ]);
  const visibleStores = filterRowsByStoreIds(stores.results, allowedStoreIds, (row) => row.id);
  const withStatuses = await deriveStoreLineStatuses(c, visibleStores);
  return c.json({
    success: true,
    data: {
      organization: publicOrganization(organization),
      stores: withStatuses,
      ...(pastRestaurantReadable !== undefined ? { pastRestaurantReadable } : {}),
    },
  });
};

export const get__api_restaurant_test_store_context_8 = async (c: Context<Env, "/api/restaurant-test/store-context">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c, { ignoreSession: true });
  if (!organization) {
    return c.json({ success: true, data: { selectedStore: null } });
  }
  const selectedStore = await selectedRestaurantStore(c, organization.id);
  return c.json({
    success: true,
    data: { selectedStore: selectedStore ? { id: selectedStore.id, name: selectedStore.name } : null },
  });
};

export const get__api_restaurant_test_terms_agreement_9 = async (c: Context<Env, "/api/restaurant-test/terms-agreement">) => {
  const organization = hasOrganizationSelector(c) && !c.get('restaurantScopedAccountId')
    ? await organizationFor(c, { ignoreSession: true })
    : await organizationByTenantId(c, authenticatedTenantId(c));
  if (!organization) {
    return c.json({
      success: true,
      data: {
        documentKey: RESTAURANT_TERMS_DOCUMENT_KEY,
        agreedVersion: null,
        agreedAt: null,
      },
    });
  }
  const agreement = await dbFor(c.env).prepare(`SELECT document_version, agreed_at
    FROM rt_organization_agreements
    WHERE organization_id = ? AND document_key = ?
    ORDER BY (document_version = ?) DESC, agreed_at DESC
    LIMIT 1`).bind(
      organization.id,
      RESTAURANT_TERMS_DOCUMENT_KEY,
      RESTAURANT_TERMS_DOCUMENT_VERSION,
    ).first<{ document_version: string; agreed_at: string }>();
  return c.json({
    success: true,
    data: {
      documentKey: RESTAURANT_TERMS_DOCUMENT_KEY,
      agreedVersion: agreement?.document_version ?? null,
      agreedAt: agreement?.agreed_at ?? null,
    },
  });
};

export const post__api_restaurant_test_terms_agreement_10 = async (c: Context<Env, "/api/restaurant-test/terms-agreement">) => {
  const body: { documentKey?: unknown; version?: unknown } = (await c.req.json().catch(() => null)) || {};
  if (
    body.documentKey !== RESTAURANT_TERMS_DOCUMENT_KEY
    || body.version !== RESTAURANT_TERMS_DOCUMENT_VERSION
  ) {
    return inputError(c, { success: false, error: '現在の利用規約バージョンと一致しません' }, 400, ["documentKey","version"]);
  }
  const organization = await ensureOrganizationForAuthenticatedTenant(c);
  if (!organization) return c.json({ success: false, error: '統括情報を確認できません' }, 404);
  const staffId = c.get('staff')?.id ?? null;
  await dbFor(c.env).prepare(`INSERT OR IGNORE INTO rt_organization_agreements
    (id, organization_id, document_key, document_version, agreed_by_staff_id)
    VALUES (?, ?, ?, ?, ?)`).bind(
      crypto.randomUUID(),
      organization.id,
      RESTAURANT_TERMS_DOCUMENT_KEY,
      RESTAURANT_TERMS_DOCUMENT_VERSION,
      staffId,
    ).run();
  const agreement = await dbFor(c.env).prepare(`SELECT agreed_at
    FROM rt_organization_agreements
    WHERE organization_id = ? AND document_key = ? AND document_version = ?
    LIMIT 1`).bind(
      organization.id,
      RESTAURANT_TERMS_DOCUMENT_KEY,
      RESTAURANT_TERMS_DOCUMENT_VERSION,
    ).first<{ agreed_at: string }>();
  return c.json({
    success: true,
    data: {
      documentKey: RESTAURANT_TERMS_DOCUMENT_KEY,
      agreedVersion: RESTAURANT_TERMS_DOCUMENT_VERSION,
      agreedAt: agreement?.agreed_at ?? null,
    },
  });
};

export const post__api_restaurant_test_stores_id_select_11 = async (c: Context<Env, "/api/restaurant-test/stores/:id/select">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c, { ignoreSession: true });
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const storeId = c.req.param('id');
  const [store, scope] = await Promise.all([
    dbFor(c.env, storeId).prepare(
      'SELECT id, organization_id, name, status, line_account_id FROM rt_stores WHERE id = ? LIMIT 1',
    ).bind(storeId).first<SelectedRestaurantStore & { status: string; line_account_id: string | null }>(),
    getVisibleLineAccountScope(dbFor(c.env), c.get('staff')),
  ]);
  const canAccessStore = store
    ? (store.line_account_id ? scope.ids.includes(store.line_account_id) : !scope.isAccountScoped)
    : false;
  if (!store || store.organization_id !== organization.id || !canAccessStore || (c.get('restaurantScopedAccountId') && store.id !== organization.scopedStoreId)) {
    return c.json({ success: false, error: 'この店舗を表示することはできません' }, 403);
  }
  if (store.status === 'archived') {
    return c.json({ success: false, error: 'アーカイブ済みの店舗は表示できません' }, 409);
  }
  if (!await updateSelectedRestaurantStore(c, store.id)) {
    return c.json({ success: false, error: '店舗切り替えには管理画面への再ログインが必要です' }, 409);
  }
  return c.json({ success: true, data: { selectedStore: { id: store.id, name: store.name } } });
};

export const post__api_restaurant_test_stores_selection_clear_12 = async (c: Context<Env, "/api/restaurant-test/stores/selection/clear">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  if (!await updateSelectedRestaurantStore(c, null)) {
    return c.json({ success: false, error: '統括表示へ戻すには管理画面への再ログインが必要です' }, 409);
  }
  return c.json({ success: true, data: { selectedStore: null } });
};

export const get__api_restaurant_test_snapshot_13 = async (c: Context<Env, "/api/restaurant-test/snapshot">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) {
    return c.json({
      success: true,
      data: {
        environment: 'staging_test',
        integrationPolicy: 'inbound_only',
        organization: null,
        stores: [], memberships: [], approvals: [], reservations: [], reservationTotal: 0, tables: [],
        inventory: [], menuItems: [], connectors: [], reviews: [], posts: [], lineFlows: [],
      },
    });
  }

  await expireRestaurantHolds(dbFor(c.env), undefined, organization.scopedStoreId ?? undefined, organization.id);
  await applyDueRestaurantMenuPrices(dbFor(c.env), organization.id, organization.scopedStoreId ?? undefined);
  const orgId = organization.id;
  const scopedStoreId = organization.scopedStoreId;
  const scopedAccountId = c.get('restaurantScopedAccountId') ?? null;
  const allowedStoreIds = await visibleRestaurantStoreIds(c, orgId, scopedStoreId);
  // 予約台帳の絞り込み（期間・状態）とページ切替。既定は従来どおり先頭300件。
  const reservationFilter = parseReservationFilter(c, orgId, scopedStoreId, allowedStoreIds);
  if (!reservationFilter.ok) return c.json({ success: false, error: reservationFilter.error }, 400);
  const [stores, memberships, approvals, reservationTotal, reservations, tables, inventory, menuItems, connectors, reviews, posts, lineFlows] = await Promise.all([
    dbFor(c.env).prepare(`SELECT s.*, la.name AS line_account_name
      FROM rt_stores s
      LEFT JOIN line_accounts la ON la.id = s.line_account_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY s.code`).bind(orgId, scopedStoreId, scopedStoreId).all<RestaurantStoreRow>(),
    dbFor(c.env).prepare(`SELECT m.*, sm.name AS loginName, sm.role AS loginRole, sm.access_level AS loginAccessLevel,
      CASE WHEN sm.id IS NOT NULL AND sm.is_active<>1 THEN '停止中の人にはメールが届きません'
      WHEN sm.id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rt_stores ms JOIN line_accounts la ON la.id=ms.line_account_id WHERE ms.organization_id=m.organization_id AND (m.store_id IS NULL OR m.store_id=ms.id) AND COALESCE(sm.tenant_id,'default')=COALESCE(la.tenant_id,'default') AND (COALESCE(sm.account_scope,'all')='all' OR sm.assigned_line_account_id=la.id OR EXISTS(SELECT 1 FROM staff_account_scopes es WHERE es.staff_id=sm.id AND es.line_account_id=la.id))) THEN '担当する店の範囲外のためメールが届きません'
      WHEN sm.id IS NULL THEN 'ログインユーザーとつながっていないためメールが届きません'
      WHEN sm.email IS NULL OR trim(sm.email)='' THEN 'メールが無いため届きません'
      WHEN sm.email_verified_at IS NULL THEN 'メールが未確認のため届きません'
      WHEN json_extract(CASE WHEN json_valid(sm.notification_preferences) THEN sm.notification_preferences ELSE '{}' END,'$.operator.email')=0 THEN 'メールの受信を止めているため届きません'
      ELSE NULL END AS emailUnavailableReason,
      sm.is_active AS loginActive, sm.policy_version AS loginPolicyVersion, sm.account_scope AS loginAccountScope,
      (SELECT json_group_array(line_account_id) FROM staff_account_scopes
        WHERE staff_id=m.staff_id AND (? IS NULL OR line_account_id=?)) AS loginAccountIdsJson
      FROM rt_memberships m LEFT JOIN staff_members sm ON sm.id=m.staff_id
      WHERE m.organization_id = ? AND (? IS NULL OR m.store_id = ?)
      ORDER BY m.role, m.staff_name`).bind(scopedAccountId, scopedAccountId, orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT * FROM rt_approval_requests
      WHERE organization_id = ? AND (? IS NULL OR store_id = ?)
      ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'returned' THEN 1 ELSE 2 END,
        created_at DESC LIMIT 100`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT COUNT(*) AS total FROM rt_reservations r
      JOIN rt_stores s ON s.id = r.store_id
      WHERE ${reservationFilter.where}`).bind(...reservationFilter.params).first<{ total: number }>(),
    dbFor(c.env).prepare(`SELECT r.*, (SELECT checkout_amount FROM rt_reservation_departures WHERE reservation_id=r.id AND undone_at IS NULL ORDER BY occurred_at DESC LIMIT 1) AS checkout_amount, (SELECT marked_at FROM rt_seat_visit_marks WHERE reservation_id=r.id AND kind='visited' AND undone_at IS NULL ORDER BY marked_at DESC LIMIT 1) AS arrived_at, (SELECT json_group_array(table_id) FROM rt_reservation_table_links WHERE reservation_id=r.id) AS table_ids_json, s.name AS store_name, s.timezone AS store_timezone, t.label AS table_label, m.name AS course_name, m.allergens_json AS course_allergens_json
      FROM rt_reservations r
      JOIN rt_stores s ON s.id = r.store_id
      LEFT JOIN rt_tables t ON t.id = r.table_id
      LEFT JOIN rt_menu_items m ON m.id = r.course_id
      WHERE ${reservationFilter.where}
      ORDER BY julianday(r.starts_at) ASC, r.id LIMIT ? OFFSET ?`).bind(...reservationFilter.params, reservationFilter.limit, reservationFilter.offset).all(),
    dbFor(c.env).prepare(`SELECT t.*, (SELECT version FROM rt_floors f WHERE f.id=t.floor_id) floor_version FROM rt_tables t JOIN rt_stores s ON s.id = t.store_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY t.store_id, t.code`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT i.* FROM rt_inventory_slots i JOIN rt_stores s ON s.id = i.store_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY i.starts_at LIMIT 300`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT m.*, (SELECT after_price FROM rt_menu_change_requests r WHERE r.menu_id = m.id AND r.status IN ('pending','approved')) AS pendingPrice, (SELECT effective_at FROM rt_menu_change_requests r WHERE r.menu_id=m.id AND r.status IN ('pending','approved')) AS pendingEffectiveAt, (SELECT status FROM rt_menu_change_requests r WHERE r.menu_id=m.id AND r.status IN ('pending','approved')) AS priceChangeStatus FROM rt_menu_items m JOIN rt_stores s ON s.id = m.store_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY m.kind, m.name`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT x.* FROM rt_connector_status x JOIN rt_stores s ON s.id = x.store_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY x.store_id, x.provider`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT g.* FROM rt_gbp_reviews g JOIN rt_stores s ON s.id = g.store_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY g.reviewed_at DESC LIMIT 100`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT p.* FROM rt_gbp_posts p JOIN rt_stores s ON s.id = p.store_id
      WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
      ORDER BY p.created_at DESC LIMIT 100`).bind(orgId, scopedStoreId, scopedStoreId).all(),
    dbFor(c.env).prepare(`SELECT * FROM rt_line_flows
      WHERE organization_id = ? AND (? IS NULL OR store_id = ?)
      ORDER BY flow_type`).bind(orgId, scopedStoreId, scopedStoreId).all(),
  ]);
  const filteredStores = filterRowsByStoreIds(stores.results, allowedStoreIds, (row) => row.id);
  const filteredTables = filterRowsByStoreIds(tables.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => String(row.store_id ?? ''));
  const storesWithLineStatus = await deriveStoreLineStatuses(c, filteredStores);
  const now = new Date();
  const reservationsWithFriends = await attachReservationFriendAllergies(
    dbFor(c.env),
    organization.tenant_id ?? authenticatedTenantId(c),
    reservations.results as Array<Record<string, unknown>>,
  );
  const sanitizedReservations = reservationsWithFriends.map((row) => ({
    ...sanitizeRestaurantReservationRow(c, { ...row, ...reservationAllergyProjection(row) }),
    attendanceWarning: restaurantAttendanceWarning(row, now),
  }));
  const sanitizedMemberships = filterRowsByStoreIds(
    memberships.results as Array<Record<string, unknown>>,
    allowedStoreIds,
    (row) => (typeof row.store_id === 'string' ? row.store_id : null),
  ).map((row) => sanitizeRestaurantMembershipRow(c, row));

  return c.json({
    success: true,
    data: buildOffsetListResponse({
      environment: 'staging_test',
      integrationPolicy: 'inbound_only',
      organization: publicOrganization(organization),
      stores: storesWithLineStatus,
      memberships: sanitizedMemberships,
      approvals: sanitizeRestaurantApprovalRows(c, filterRowsByStoreIds(approvals.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => (typeof row.store_id === 'string' ? row.store_id : null))),
      reservations: sanitizedReservations,
      reservationTotal: reservationTotal?.total ?? 0,
      tables: filteredTables,
      inventory: filterRowsByStoreIds(inventory.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => String(row.store_id ?? '')).map((slot) => ({ ...slot, total_capacity: filteredTables
        .filter((table) => table.store_id === slot.store_id && table.is_active === 1)
        .reduce((total, table) => total + Number(table.max_capacity), 0) })),
      menuItems: filterRowsByStoreIds(menuItems.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => String(row.store_id ?? '')).map((row) => sanitizeRestaurantMenuItemRow(c, row)),
      connectors: filterRowsByStoreIds(connectors.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => String(row.store_id ?? '')),
      reviews: filterRowsByStoreIds(reviews.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => String(row.store_id ?? '')),
      posts: filterRowsByStoreIds(posts.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => String(row.store_id ?? '')),
      lineFlows: filterRowsByStoreIds(lineFlows.results as Array<Record<string, unknown>>, allowedStoreIds, (row) => (typeof row.store_id === 'string' ? row.store_id : null)),
      items: sanitizedReservations, total: reservationTotal?.total ?? 0, paging: reservationFilter, sort: [{ field: 'starts_at', direction: 'asc' }],
    }),
  });
};

/** 店舗共用端末の予約台帳が使う最小限の取得口。所属・申請・在庫・口コミ・LINE設定などの表は読まず返さない。 */
export const get__api_restaurant_test_reservations_ledger = async (
  c: Context<Env, '/api/restaurant-test/reservations/ledger'>,
) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) {
    return c.json({
      success: true,
      data: {
        environment: 'staging_test',
        integrationPolicy: 'inbound_only',
        organization: null,
        stores: [],
        memberships: [],
        approvals: [],
        reservations: [],
        reservationTotal: 0,
        tables: [],
        inventory: [],
        menuItems: [],
        connectors: [],
        reviews: [],
        posts: [],
        lineFlows: [],
      },
    });
  }

  await expireRestaurantHolds(dbFor(c.env), undefined, organization.scopedStoreId ?? undefined, organization.id);
  const orgId = organization.id;
  const scopedStoreId = organization.scopedStoreId;
  const allowedStoreIds = await visibleRestaurantStoreIds(c, orgId, scopedStoreId);
  const reservationFilter = parseReservationFilter(c, orgId, scopedStoreId, allowedStoreIds);
  if (!reservationFilter.ok) return c.json({ success: false, error: reservationFilter.error }, 400);

  const [stores, reservationTotal, reservations, tables, menuItems] = await Promise.all([
    dbFor(c.env)
      .prepare(
        `SELECT s.*, la.name AS line_account_name
         FROM rt_stores s
         LEFT JOIN line_accounts la ON la.id = s.line_account_id
         WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
         ORDER BY s.code`,
      )
      .bind(orgId, scopedStoreId, scopedStoreId)
      .all<RestaurantStoreRow>(),
    dbFor(c.env)
      .prepare(
        `SELECT COUNT(*) AS total FROM rt_reservations r
         JOIN rt_stores s ON s.id = r.store_id
         WHERE ${reservationFilter.where}`,
      )
      .bind(...reservationFilter.params)
      .first<{ total: number }>(),
    dbFor(c.env)
      .prepare(
        `SELECT r.*,
                (SELECT marked_at FROM rt_seat_visit_marks WHERE reservation_id=r.id AND kind='visited' AND undone_at IS NULL ORDER BY marked_at DESC LIMIT 1) AS arrived_at,
                (SELECT json_group_array(table_id) FROM rt_reservation_table_links WHERE reservation_id=r.id) AS table_ids_json,
                s.name AS store_name, s.timezone AS store_timezone, t.label AS table_label, m.name AS course_name, m.allergens_json AS course_allergens_json
         FROM rt_reservations r
         JOIN rt_stores s ON s.id = r.store_id
         LEFT JOIN rt_tables t ON t.id = r.table_id
         LEFT JOIN rt_menu_items m ON m.id = r.course_id
         WHERE ${reservationFilter.where}
         ORDER BY julianday(r.starts_at) ASC, r.id LIMIT ? OFFSET ?`,
      )
      .bind(...reservationFilter.params, reservationFilter.limit, reservationFilter.offset)
      .all(),
    dbFor(c.env)
      .prepare(
        `SELECT t.*, (SELECT version FROM rt_floors f WHERE f.id=t.floor_id) floor_version
         FROM rt_tables t JOIN rt_stores s ON s.id = t.store_id
         WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
         ORDER BY t.store_id, t.code`,
      )
      .bind(orgId, scopedStoreId, scopedStoreId)
      .all(),
    dbFor(c.env)
      .prepare(
        `SELECT m.id, m.store_id, m.kind, m.name, m.confirmation_revision, m.allergens_json, m.service_periods_json, m.duration_minutes, m.status
         FROM rt_menu_items m JOIN rt_stores s ON s.id = m.store_id
         WHERE s.organization_id = ? AND (? IS NULL OR s.id = ?)
         ORDER BY m.kind, m.name`,
      )
      .bind(orgId, scopedStoreId, scopedStoreId)
      .all(),
  ]);

  const filteredStores = filterRowsByStoreIds(stores.results, allowedStoreIds, (row) => row.id);
  const filteredTables = filterRowsByStoreIds(
    tables.results as Array<Record<string, unknown>>,
    allowedStoreIds,
    (row) => String(row.store_id ?? ''),
  );
  const storesWithLineStatus = await deriveStoreLineStatuses(c, filteredStores);
  const now = new Date();
  const reservationsWithFriends = await attachReservationFriendAllergies(
    dbFor(c.env),
    organization.tenant_id ?? authenticatedTenantId(c),
    reservations.results as Array<Record<string, unknown>>,
  );
  const sanitizedReservations = reservationsWithFriends.map((row) => ({
    ...sanitizeRestaurantReservationRow(c, { ...row, ...reservationAllergyProjection(row) }),
    attendanceWarning: restaurantAttendanceWarning(row, now),
  }));

  return c.json({
    success: true,
    data: buildOffsetListResponse({
      environment: 'staging_test',
      integrationPolicy: 'inbound_only',
      organization: publicOrganization(organization),
      stores: storesWithLineStatus,
      memberships: [],
      approvals: [],
      reservations: sanitizedReservations,
      reservationTotal: reservationTotal?.total ?? 0,
      tables: filteredTables,
      inventory: [],
      menuItems: filterRowsByStoreIds(
        menuItems.results as Array<Record<string, unknown>>,
        allowedStoreIds,
        (row) => String(row.store_id ?? ''),
      ).map((row) => sanitizeRestaurantMenuItemRow(c, row)),
      connectors: [],
      reviews: [],
      posts: [],
      lineFlows: [],
      items: sanitizedReservations,
      total: reservationTotal?.total ?? 0,
      paging: reservationFilter,
      sort: [{ field: 'starts_at', direction: 'asc' }],
    }),
  });
};

export const post__api_restaurant_test_stores_connect_14 = async (c: Context<Env, "/api/restaurant-test/stores/connect">) => {
  const body: {
    name?: unknown;
    alias?: unknown;
    channelId?: unknown;
    channelSecret?: unknown;
  } = (await c.req.json().catch(() => null)) || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const alias = typeof body.alias === 'string' ? body.alias.trim() : '';
  const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
  const channelSecret = typeof body.channelSecret === 'string' ? body.channelSecret.trim() : '';
  if (!name) return inputError(c, { success: false, error: '店舗名を入力してください' }, 400, ["name"]);
  if (!channelId) return inputError(c, { success: false, error: 'チャネルIDを入力してください' }, 400, ["channelId"]);
  if (!channelSecret) return inputError(c, { success: false, error: 'チャネルシークレットを入力してください' }, 400, ["channelSecret"]);

  const scopedAccountId = c.get('restaurantScopedAccountId');
  const selectedAccount = scopedAccountId ?? accountId(c);
  const registered = selectedAccount ? await dbFor(c.env).prepare(`SELECT a.id FROM line_accounts a
    JOIN account_styles p ON p.line_account_id=a.id
    WHERE a.id=? AND a.channel_id=? AND COALESCE(a.tenant_id,?)=? AND a.is_active=1 AND a.archived_at IS NULL
      AND p.style='restaurant' AND p.selection_mode='configured' AND p.selected_at IS NOT NULL`)
    .bind(selectedAccount, channelId, DEFAULT_TENANT_ID, authenticatedTenantId(c)).first<{ id: string }>() : null;
  if (scopedAccountId && !registered) {
    return inputError(c, { success: false, error: '選択中のLINEアカウントのチャネルIDを入力してください' }, 400, ['channelId']);
  }
  const existingOrganization = registered
    ? await organizationByTenantId(c, authenticatedTenantId(c))
    : await ensureOrganizationForAuthenticatedTenant(c);
  if (!existingOrganization && !registered) return c.json({ success: false, error: '統括情報を確認できません' }, 404);

  const code = alias || name;
  const [sameCode, existingLink] = await Promise.all([
    existingOrganization && dbFor(c.env).prepare(
      'SELECT 1 AS found FROM rt_stores WHERE organization_id = ? AND code = ? LIMIT 1',
    ).bind(existingOrganization.id, code).first(),
    registered
      ? dbFor(c.env).prepare('SELECT 1 FROM rt_stores WHERE line_account_id=?').bind(registered.id).first()
      : dbFor(c.env).prepare('SELECT 1 FROM line_accounts WHERE channel_id=?').bind(channelId).first(),
  ]);
  if (sameCode) return c.json({ success: false, error: '同じ店舗の略称が既に使用されています' }, 409);
  if (existingLink) return c.json({ success: false, error: registered
    ? 'このLINE公式アカウントは別の店舗で使用されています'
    : 'このLINE公式アカウントは既に登録されています' }, 409);

  let createdLineAccountId: string | null = null;
  try {
    const token = await issueLineAccessToken(channelId, channelSecret);
    const profile = await fetchBotProfile(token.access_token);
    if (!profile.displayName?.trim()) {
      return inputError(c, {
        success: false,
        error: 'LINE公式アカウントの情報を取得できませんでした。Messaging APIが有効になっているか確認してください。',
      }, 400, ["channelId","channelSecret"]);
    }

    const organization = existingOrganization ?? await ensureOrganizationForAuthenticatedTenant(c);
    if (!organization) return c.json({ success: false, error: '統括情報を確認できません' }, 404);
    const lineAccount = registered ?? await createLineAccount(dbFor(c.env), {
      channelId,
      name: profile.displayName.trim(),
      channelAccessToken: token.access_token,
      channelSecret,
      tenantId: organization.tenant_id ?? DEFAULT_TENANT_ID,
    }, c.env.LINE_CREDENTIAL_ENCRYPTION_KEY);
    if (!registered) createdLineAccountId = lineAccount.id;
    const storeId = crypto.randomUUID();
    const db = dbFor(c.env, storeId);
    const insertStore = `INSERT INTO rt_stores
      (id, organization_id, name, code, capacity, timezone, line_account_id)`;
    const result = registered ? await db.prepare(`${insertStore}
      SELECT ?, ?, ?, ?, 0, 'Asia/Tokyo', a.id FROM line_accounts a
      JOIN account_styles p ON p.line_account_id=a.id
      WHERE a.id=? AND a.channel_id=? AND COALESCE(a.tenant_id,?)=?
        AND a.is_active=1 AND a.archived_at IS NULL
        AND p.style='restaurant' AND p.selection_mode='configured' AND p.selected_at IS NOT NULL`)
      .bind(storeId, organization.id, name, code, registered.id, channelId, DEFAULT_TENANT_ID, authenticatedTenantId(c)).run()
      : await db.prepare(`${insertStore}
      VALUES (?, ?, ?, ?, 0, 'Asia/Tokyo', ?)`).bind(
        storeId,
        organization.id,
        name,
        code,
        lineAccount.id,
      ).run();
    if (!result.meta.changes) return c.json({ success: false, error: 'LINEアカウントの状態が変わりました。もう一度確認してください' }, 409);
    return c.json({
      success: true,
      data: { store: { id: storeId, name }, lineAccountName: profile.displayName.trim() },
    }, 201);
  } catch (error) {
    if (createdLineAccountId) {
      try {
        await deleteUncommittedLineAccount(dbFor(c.env), createdLineAccountId);
      } catch {
        logger.error("restaurant_test_organization.rollback_store_wizard_failed");
      }
    }
    if (error instanceof LineTokenIssueError) {
      return inputError(c, { success: false, error: lineConnectionMessage(error.reason) }, 400, []);
    }
    if (error instanceof CredentialEncryptionKeyError) {
      return c.json({ success: false, error: 'LINE資格情報の暗号鍵が未設定です' }, 503);
    }
    const conflict = uniqueStoreConflict(error);
    if (conflict === 'line_account') {
      return c.json({ success: false, error: 'このLINE公式アカウントは別の店舗で使用されています' }, 409);
    }
    if (conflict === 'code') {
      return c.json({ success: false, error: '同じ店舗の略称が既に使用されています' }, 409);
    }
    const message = error instanceof Error ? error.message : '';
    if (/UNIQUE constraint failed.*line_accounts\.channel_id/i.test(message)) {
      return c.json({ success: false, error: 'このLINE公式アカウントは既に登録されています' }, 409);
    }
    throw error;
  }
};

export const post__api_restaurant_test_stores_15 = async (c: Context<Env, "/api/restaurant-test/stores">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const scopedAccountId = c.get('restaurantScopedAccountId');
  const existingOrganization = await organizationFor(c);
  if (!existingOrganization && !scopedAccountId) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const body: {
    name?: unknown;
    code?: unknown;
    area?: unknown;
    capacity?: unknown;
    timezone?: unknown;
    lineAccountId?: unknown;
  } = (await c.req.json().catch(() => null)) || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const area = typeof body.area === 'string' ? body.area.trim() || null : null;
  const capacity = Number(body.capacity);
  const timezone = typeof body.timezone === 'string' && body.timezone.trim()
    ? body.timezone.trim()
    : 'Asia/Tokyo';
  const lineAccountId = typeof body.lineAccountId === 'string'
    ? body.lineAccountId.trim()
    : '';
  if (!name || !code || !Number.isInteger(capacity) || capacity < 0 || !isValidTimezone(timezone)) {
    return inputError(c, { success: false, error: '店舗の入力内容が正しくありません' }, 400, ["name","code","capacity","timezone"]);
  }
  if (!lineAccountId) {
    return inputError(c, { success: false, error: 'LINEアカウントを選択してください' }, 400, ["lineAccountId"]);
  }
  if (!await validateStoreLineAccount(c, lineAccountId)) {
    return inputError(c, { success: false, error: 'LINEアカウントが正しくありません' }, 400, ["lineAccountId"]);
  }
  const organization = existingOrganization ?? await ensureOrganizationForAuthenticatedTenant(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);

  const id = crypto.randomUUID();
  try {
    await dbFor(c.env, id).prepare(`INSERT INTO rt_stores
      (id, organization_id, name, code, area, capacity, timezone, line_account_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        id, organization.id, name, code, area, capacity, timezone, lineAccountId,
      ).run();
  } catch (error) {
    const conflict = uniqueStoreConflict(error);
    if (conflict === 'line_account') {
      return c.json({ success: false, error: 'このLINEアカウントは別の店舗で使用されています' }, 409);
    }
    if (conflict === 'code') {
      return c.json({ success: false, error: '同じ店舗コードが既に使用されています' }, 409);
    }
    throw error;
  }
  return c.json({ success: true, data: { id } }, 201);
};

export const patch__api_restaurant_test_stores_id_16 = async (c: Context<Env, "/api/restaurant-test/stores/:id">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const storeId = c.req.param('id');
  if (!await storeBelongsTo(c, organization.id, storeId)) {
    return inputError(c, { success: false, error: '店舗が正しくありません' }, 400, ["storeId"]);
  }
  const current = await dbFor(c.env, storeId).prepare(
    'SELECT line_account_id FROM rt_stores WHERE id = ? LIMIT 1',
  ).bind(storeId).first<{ line_account_id: string | null }>();
  const body: Record<string, unknown> = (await c.req.json().catch(() => null)) || {};
  const fields: string[] = [];
  const values: unknown[] = [];
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);

  if (has('name')) {
    const value = typeof body.name === 'string' ? body.name.trim() : '';
    if (!value) return inputError(c, { success: false, error: '店舗名が正しくありません' }, 400, ["name"]);
    fields.push('name = ?');
    values.push(value);
  }
  if (has('code')) {
    const value = typeof body.code === 'string' ? body.code.trim() : '';
    if (!value) return inputError(c, { success: false, error: '店舗コードが正しくありません' }, 400, ["code"]);
    fields.push('code = ?');
    values.push(value);
  }
  if (has('area')) {
    const value = typeof body.area === 'string' ? body.area.trim() || null : null;
    fields.push('area = ?');
    values.push(value);
  }
  if (has('capacity')) {
    const value = Number(body.capacity);
    if (!Number.isInteger(value) || value < 0) {
      return inputError(c, { success: false, error: '収容人数が正しくありません' }, 400, ["capacity"]);
    }
    fields.push('capacity = ?');
    values.push(value);
  }
  if (has('status')) {
    const value = typeof body.status === 'string' ? body.status : '';
    if (!['active', 'paused', 'archived'].includes(value)) {
      return inputError(c, { success: false, error: '店舗状態が正しくありません' }, 400, ["status"]);
    }
    fields.push('status = ?');
    values.push(value);
  }

  let nextLineAccountId = current?.line_account_id || '';
  if (has('lineAccountId')) {
    nextLineAccountId = typeof body.lineAccountId === 'string'
      ? body.lineAccountId.trim()
      : '';
    if (!nextLineAccountId) {
      return inputError(c, { success: false, error: 'LINEアカウントを選択してください' }, 400, ["lineAccountId"]);
    }
    if (!await validateStoreLineAccount(c, nextLineAccountId)) {
      return inputError(c, { success: false, error: 'LINEアカウントが正しくありません' }, 400, ["lineAccountId"]);
    }
    fields.push('line_account_id = ?');
    values.push(nextLineAccountId);
  }
  if (!nextLineAccountId) {
    return inputError(c, { success: false, error: 'LINEアカウントを選択してください' }, 400, ["lineAccountId"]);
  }
  if (fields.length === 0) {
    return inputError(c, { success: false, error: '変更内容がありません' }, 400, []);
  }

  fields.push("updated_at = datetime('now')");
  try {
    await dbFor(c.env, storeId).prepare(
      `UPDATE rt_stores SET ${fields.join(', ')} WHERE id = ? AND organization_id = ?`,
    ).bind(...values, storeId, organization.id).run();
  } catch (error) {
    const conflict = uniqueStoreConflict(error);
    if (conflict === 'line_account') {
      return c.json({ success: false, error: 'このLINEアカウントは別の店舗で使用されています' }, 409);
    }
    if (conflict === 'code') {
      return c.json({ success: false, error: '同じ店舗コードが既に使用されています' }, 409);
    }
    throw error;
  }
  return c.json({ success: true, data: { id: storeId } });
};

export const get__api_restaurant_test_intake_addresses_17 = async (c: Context<Env, "/api/restaurant-test/intake-addresses">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const storeId = c.req.query('storeId') || '';
  if (!storeId || !await storeBelongsTo(c, organization.id, storeId)) {
    return c.json({ success: false, error: '店舗が正しくありません' }, 400);
  }
  try {
    const addresses = await listRestaurantIntakeAddresses(c.env, storeId);
    return c.json({ success: true, data: addresses });
  } catch (error) {
    if (error instanceof RestaurantIntakeConfigurationError) {
      return c.json({ success: false, error: '予約メール取り込み用ドメインが設定されていません' }, 503);
    }
    throw error;
  }
};

export const post__api_restaurant_test_intake_addresses_18 = async (c: Context<Env, "/api/restaurant-test/intake-addresses">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const body: { storeId?: string } = await c.req.json<{ storeId?: string }>().catch(() => ({}));
  if (!body.storeId || !await storeBelongsTo(c, organization.id, body.storeId)) {
    return inputError(c, { success: false, error: '店舗が正しくありません' }, 400, ["storeId"]);
  }
  try {
    const issued = await issueRestaurantIntakeAddress(c.env, body.storeId);
    return c.json({ success: true, data: issued }, 201);
  } catch (error) {
    if (error instanceof RestaurantIntakeConfigurationError) {
      return c.json({ success: false, error: '予約メール取り込み用ドメインが設定されていません' }, 503);
    }
    throw error;
  }
};

export const get__api_restaurant_test_channels_19 = async (c: Context<Env, "/api/restaurant-test/channels">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const storeId = c.req.query('storeId') || organization.scopedStoreId;
  if (!storeId || (organization.scopedStoreId && organization.scopedStoreId !== storeId) || !await storeBelongsTo(c, organization.id, storeId)) return c.json({ success: false, code: 'restaurant_store_mismatch', error: '店舗が正しくありません' }, 400);
  const db = dbFor(c.env, storeId);
  const store = await db.prepare('SELECT timezone FROM rt_stores WHERE id = ?').bind(storeId).first<{ timezone: string }>();
  const [from, to] = restaurantDayBounds(store!.timezone);
  const media = await db.prepare(`SELECT m.id, m.code, m.name, m.is_active,
    (SELECT COUNT(*) FROM rt_inbound_emails e WHERE e.store_id = ? AND e.media_id = m.id AND e.is_verification = 0 AND datetime(e.received_at) >= datetime(?) AND datetime(e.received_at) < datetime(?)) AS todayCount,
    (SELECT MAX(received_at) FROM rt_inbound_emails e WHERE e.store_id = ? AND e.media_id = m.id AND e.is_verification = 0
      AND COALESCE(e.quarantine_reason, '') <> 'unprocessed:media_store_mismatch') AS lastReceivedAt,
    (SELECT COUNT(*) FROM rt_inbound_emails e WHERE e.store_id = ? AND e.media_id = m.id AND e.is_verification = 0 AND e.status = 'quarantined') AS unreadableCount
    FROM rt_media m WHERE (m.tenant_id IS NULL OR m.tenant_id=?) ORDER BY m.code`).bind(storeId, from, to, storeId, storeId, authenticatedTenantId(c))
    .all<{ id: string; code: string; name: string; is_active: number; todayCount: number; lastReceivedAt: string | null; unreadableCount: number }>();
  // 予約サイトの確認（暗証番号・確認リンク）。番号とリンクは管理者・オーナーだけに出す。
  const [importStates, verifications] = await Promise.all([
    loadStoreMediaEmailImportStates(db, storeId),
    listMediaVerifications(c.env, storeId),
  ]);
  const staff = c.get('staff');
  const canSeeSecrets = (staff?.role === 'owner' || staff?.role === 'admin') && !staff.readOnly;
  const unsupportedImportState = {
    emailImportSupported: false,
    emailImportEnabled: false,
    emailImportVersion: 0,
    heldCount: 0,
    expiringHeldCount: 0,
    nearestHeldExpiresAt: null as string | null,
    daysUntilNearestHeldExpiry: null as number | null,
    overdueCount: 0,
    upcomingExpiringCount: 0,
    daysUntilNearestUpcomingHeldExpiry: null as number | null,
  };
  const storeCodeMedia = media.results.find((row) => row.code === STORE_CODE_MEDIA);
  const storeCode = storeCodeMedia ? await mediaStoreCode(c.env, storeId, storeCodeMedia.id) : null;
  const data = media.results.map(({ is_active, ...row }) => {
    const found = verifications.get(row.id);
    const verification = found ? { ...found, pin: canSeeSecrets ? found.pin : null, url: canSeeSecrets ? found.url : null, requester: canSeeSecrets ? found.requester : null } : null;
    return {
      ...row,
      receiveMethod: 'email_forward',
      verification,
      ...(row.code === STORE_CODE_MEDIA ? { storeCode } : {}),
      ...restaurantChannelState(row.lastReceivedAt, is_active === 1),
      ...(importStates.get(row.id) ?? unsupportedImportState),
    };
  });
  for (const [code, name] of [['restaurant_board', 'レストランボード'], ['reszaiko', 'レス在庫']] as const) {
    const row = await db.prepare(`SELECT COUNT(CASE WHEN datetime(received_at) >= datetime(?) AND datetime(received_at) < datetime(?) THEN 1 END) AS todayCount,
      MAX(received_at) AS lastReceivedAt, COUNT(CASE WHEN status = 'failed' THEN 1 END) AS unreadableCount
      FROM rt_sync_events WHERE store_id = ? AND provider = ?`).bind(from, to, storeId, code)
      .first<{ todayCount: number; lastReceivedAt: string | null; unreadableCount: number }>();
    data.push({ id: code, code, name, ...row!, receiveMethod: 'direct', verification: null, ...restaurantChannelState(row!.lastReceivedAt, true), ...unsupportedImportState });
  }
  const manual = await db.prepare(`SELECT COUNT(CASE WHEN datetime(created_at) >= datetime(?) AND datetime(created_at) < datetime(?) THEN 1 END) AS todayCount,
    MAX(created_at) AS lastReceivedAt FROM rt_reservations WHERE store_id = ? AND source IN ('manual', 'phone', 'line') AND inbound_email_id IS NULL`)
    .bind(from, to, storeId).first<{ todayCount: number; lastReceivedAt: string | null }>();
  data.push({ id: 'manual', code: 'manual', name: '手入力・電話・LINE', ...manual!, unreadableCount: 0, receiveMethod: 'manual', verification: null, ...restaurantChannelState(manual!.lastReceivedAt, true), ...unsupportedImportState });
  return c.json({ success: true, data });
};

export const post__api_restaurant_test_media_verifications_id_start_21 = async (c: Context<Env, "/api/restaurant-test/media-verifications/:id/start">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const body: { storeId?: string } = await c.req.json<{ storeId?: string }>().catch(() => ({}));
  if (!body.storeId || !await storeBelongsTo(c, organization.id, body.storeId)) {
    return inputError(c, { success: false, error: '店舗が正しくありません' }, 400, ["storeId"]);
  }
  const started = await startMediaVerification(c.env, body.storeId, c.req.param('id'));
  if (!started) return c.json({ success: false, error: '確認の期限が切れたか、すでに終わっています。画面を読み直してください。' }, 409);
  return c.json({ success: true });
};

export const put__api_restaurant_test_media_links_code_store_code = async (c: Context<Env, "/api/restaurant-test/media-links/:code/store-code">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const body: { storeId?: string; storeCode?: string } = await c.req.json<{ storeId?: string; storeCode?: string }>().catch(() => ({}));
  if (!body.storeId || !await storeBelongsTo(c, organization.id, body.storeId)) {
    return inputError(c, { success: false, error: '店舗が正しくありません' }, 400, ["storeId"]);
  }
  const storeCode = typeof body.storeCode === 'string' ? body.storeCode.trim() : '';
  if (c.req.param('code') !== STORE_CODE_MEDIA || !STORE_CODE_PATTERN.test(storeCode)) {
    return inputError(c, { success: false, error: '店舗番号は数字だけで入れてください' }, 400, ["storeCode"]);
  }
  const media = await dbFor(c.env, body.storeId).prepare('SELECT id FROM rt_media WHERE code = ? AND tenant_id IS NULL AND is_active = 1')
    .bind(STORE_CODE_MEDIA).first<{ id: string }>();
  if (!media) return c.json({ success: false, error: 'この予約サイトはまだ使えません' }, 404);
  await saveMediaStoreCode(c.env, body.storeId, media.id, storeCode);
  return c.json({ success: true, data: { storeId: body.storeId, code: STORE_CODE_MEDIA, storeCode } });
};

export const get__api_restaurant_test_inbound_emails_20 = async (c: Context<Env, "/api/restaurant-test/inbound-emails">) => {
  if (!hasOrganizationSelector(c)) return requiredAccount(c);
  const organization = await organizationFor(c);
  if (!organization) return c.json({ success: false, error: '飲食店テスト組織がありません' }, 404);
  const storeId = c.req.query('storeId') || organization.scopedStoreId;
  if (!storeId || (organization.scopedStoreId && organization.scopedStoreId !== storeId) || !await storeBelongsTo(c, organization.id, storeId)) return c.json({ success: false, error: '店舗が正しくありません' }, 400);
  if ((c.req.query('status') || 'quarantined') !== 'quarantined') return c.json({ success: false, error: 'status は quarantined を指定してください' }, 400);
  const { limit, offset } = parseOffsetPaging({ limit: c.req.query('limit') || undefined, offset: c.req.query('offset') || undefined }, { defaultLimit: 100, limitPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 1, maximum: 200 }, offsetPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 0 } });
  const rows = await dbFor(c.env, storeId).prepare(`SELECT e.id, e.store_id AS storeId, e.received_at AS receivedAt,
    e.status, e.quarantine_reason AS reason, m.code AS mediaCode, m.name AS mediaName
    FROM rt_inbound_emails e LEFT JOIN rt_media m ON m.id = e.media_id AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001') FROM rt_stores ms JOIN rt_organizations o ON o.id=ms.organization_id WHERE ms.id=e.store_id))
    WHERE e.store_id = ? AND e.status = 'quarantined' AND e.is_verification = 0 ORDER BY e.received_at DESC, e.id LIMIT ? OFFSET ?`)
    .bind(storeId, limit, offset).all();
  const count = await dbFor(c.env, storeId).prepare("SELECT COUNT(*) AS total FROM rt_inbound_emails WHERE store_id = ? AND status = 'quarantined' AND is_verification = 0").bind(storeId).first<{ total: number }>();
  const responseItems = rows.results;
  return c.json(buildOffsetListResponse({ success: true, data: responseItems, total: count!.total, items: responseItems, paging: { limit, offset }, sort: [{ field: 'received_at', direction: 'desc' }, { field: 'id', direction: 'asc' }] }));
};
