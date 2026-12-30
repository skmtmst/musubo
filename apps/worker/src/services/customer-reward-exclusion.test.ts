import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildSegmentQuery,
  claimAnalyticsCrossRun,
  createAnalyticsCrossRun,
  createUidMigrationRun,
  deletedCustomerId,
  encryptCredential,
  getActionScoreBandOverview,
  getAffiliateReportV2,
  getAffiliates,
  getAnalyticsFriendsOverview,
  getAnalyticsRoutesOverview,
  getAnalyticsUsageOverview,
  getDashboardOverview,
  getFollowingLineUserIdsByTag,
  getFriendAddBreakdown,
  getFriendById,
  getFriendByLineUserId,
  getFriendByLineUserIdForAccount,
  getFriendFieldMap,
  getFriendJourney,
  getFriendStats,
  getFriendWithFirstTrackedLinkName,
  getFriends,
  getFriendsByTag,
  getLineAccountListStats,
  getMileageAdminHistory,
  getMileageAdminOverview,
  getMileageFriendsV6,
  getRichMenuAudienceStats,
  getRichMenuDeleteImpact,
  getSupportMarksWithUsage,
  matchesCondition,
  planExistingTenantMusuboSwitch,
  previewAffiliateAccountSettlement,
  processAnalyticsCrossRun,
  recordFriendSnapshot,
  setConversionApproval,
  type Broadcast,
  type SavedSearch,
} from '@line-crm/db';
import { jstCalendar, NORMAL_MUSUBO_CONDITION } from '@line-crm/shared';
import { conversionSummary, friendTrend } from '@line-crm/db/src/dashboard-snapshots.js';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { outputAuditMiddleware } from '../middleware/output-audit.js';
import { sha256Hex } from '../middleware/auth.js';
import { friends } from '../routes/friends.js';
import { conversations } from '../routes/conversations.js';
import { chats } from '../routes/chats.js';
import { chatMessages } from '../routes/chat-messages.js';
import { get__api_nen_members_friends_friendId_7 } from '../routes/nen-members-photo-review-handlers.js';
import { profileRefresh } from '../routes/profile-refresh.js';
import { siteTracking } from '../routes/site-tracking.js';
import { memberRanks } from '../routes/member-ranks.js';
import { bookingEntitlements } from '../routes/booking-entitlements.js';
import { bookingMonthly } from '../routes/booking-monthly.js';
import { bookingPlus } from '../routes/booking-plus.js';
import { registerMenusRead } from '../routes/booking/register-menus-read.js';
import { get__api_restaurant_test_stores_7 } from '../routes/restaurant-test-organization-handlers.js';
import { listStorePasses } from '../routes/restaurant-store-passes.js';
import { accountSettings } from '../routes/account-settings.js';
import { accountHandovers } from '../routes/account-handovers.js';
import { health } from '../routes/health.js';
import { friendMigrations } from '../routes/friend-migrations.js';
import { get__api_broadcasts_id_preview_count_12 } from '../routes/broadcasts-read.js';
import { post__api_broadcasts_id_send_2 } from '../routes/broadcasts-delivery.js';
import { abAudience } from '../features/broadcasts/broadcast-ab.js';
import { deliveryPurposePreview } from '../routes/delivery-purpose-preview.js';
import { get__api_rich_menu_groups_6 } from '../routes/rich-menu-groups-external.js';
import { post__api_rich_menu_groups_groupId_preview_targets_2 } from '../routes/rich-menu-groups-configuration.js';
import { get__api_rich_menu_groups_groupId_audience_summary_3 } from '../routes/rich-menu-groups-audience.js';
import { customerSegments } from '../routes/customer-segments.js';
import { get__api_analytics_ref_summary_4, get__api_analytics_ref_refCode_5 } from '../routes/liff-account-link-handlers.js';
import { lineAccounts } from '../routes/line-accounts.js';
import { ops } from '../routes/ops.js';
import { mcpRpc } from '../routes/mcp-rpc.js';
import { previewAutomationAudience, runAutomationTest } from '../features/automations/automation-definitions.js';
import { automationRevisionToken } from '../features/automations/automation-drafts.js';
import { getBookingCustomerContext } from '../features/booking/booking-admin-detail.js';
import { getBroadcastAudiencePreview } from '../features/broadcasts/broadcast-audience-preview.js';
import { countAudience, previewAudience } from '../features/broadcasts/broadcast-preflight.js';
import { countScheduledRecipients } from '../features/broadcasts/broadcast-recipient-count.js';
import { processBroadcastSend } from '../features/broadcasts/broadcast.js';
import { simulationPreview } from '../features/broadcasts/simulation-preview.js';
import { detectEcIdentityCandidates, recoverEcIdentityPending } from '../features/ec-commerce/ec-identity-recovery.js';
import { countHqAudience } from '../features/hq-broadcasts/hq-broadcast-audience.js';
import { hqTestRecipientPreview } from '../features/hq-broadcasts/hq-broadcast-details.js';
import { simulateScenario } from '../features/scenarios/scenario-contract.js';
import { moveHandoverFriend } from './account-handover-move.js';
import { getActivityDigest } from './activity-digest.js';
import { sendAudienceCounts } from './broadcast-audience-counts.js';
import { refreshCustomerSegments } from './customer-segments.js';
import { computeDedupBroadcastPreview } from './dedup-broadcast.js';
import { _resetCacheForTest, computeDuplicatesStats } from './duplicates-stats.js';
import { syncOneDataType, type GoogleSheetsIntegrationRow } from './google-sheets.js';
import { rankPreview } from './member-ranks.js';
import { getEcMileageFriends } from './mileage-ec-source.js';
import { opsTenantMetrics } from './ops-tenant-metrics.js';
import {
  countBookingEmptyAudience,
  countReminderAudience,
  countReminderAudienceByCondition,
  sampleReminderAudience,
} from './reminder-draft.js';
import { getSavedSearchMatchInsights, getSavedSearchMatchPreview } from './saved-search-insights.js';
import { processDueScheduledExports } from './scheduled-exports.js';
import { scopedFriendIds } from './segment-query-scope.js';
import { activityMetrics } from './style-activity-metrics.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const MCP_TOKEN = `mcp_${'a'.repeat(64)}`;
const STAFF = {
  id: 'staff-owner',
  name: '担当',
  role: 'owner' as const,
  tenantId: 't1',
  readOnly: false,
  accessLevel: 'full' as const,
};

async function ins(db: D1Database, table: string, row: Record<string, unknown>) {
  const info = await db
    .prepare(`PRAGMA table_info(${table})`)
    .all<{ name: string; notnull: number; pk: number; dflt_value: unknown; type: string }>();
  const value = { ...row };
  const fallbackTag = String(value.id ?? value.friend_id ?? crypto.randomUUID());
  for (const c of info.results) {
    if (value[c.name] === undefined && (c.notnull || c.pk) && c.dflt_value === null) {
      value[c.name] = /INT|REAL/i.test(c.type) ? 1 : `${table}-${c.name}-${fallbackTag}`;
    }
  }
  const keys = Object.keys(value);
  await db
    .prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .bind(...keys.map((k) => value[k]))
    .run();
}

function createApp(db: D1Database, onAudit?: (audit: unknown) => void) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.env = {
      ...(c.env as object),
      DB: db,
      LINE_CREDENTIAL_ENCRYPTION_KEY: KEY,
      GOOGLE_OAUTH_CLIENT_ID: 'gid',
      GOOGLE_OAUTH_CLIENT_SECRET: 'gsec',
    } as unknown as Env['Bindings'];
    c.set('staff', STAFF as never);
    await next();
    if (onAudit && c.get('outputAudit')) onAudit(c.get('outputAudit'));
  });
  app.use('/api/friends/exports/*', outputAuditMiddleware);
  registerMenusRead(app);
  app.get('/api/nen-members/friends/:friendId', get__api_nen_members_friends_friendId_7);
  app.get('/api/restaurant-test/stores', get__api_restaurant_test_stores_7);
  app.get('/api/restaurant-test/reservations/customer-passes', listStorePasses);
  app.get('/api/broadcasts/:id/preview-count', get__api_broadcasts_id_preview_count_12);
  app.post('/api/broadcasts/:id/send', post__api_broadcasts_id_send_2);
  app.get('/api/rich-menu-groups', get__api_rich_menu_groups_6);
  app.post('/api/rich-menu-groups/:groupId/preview-targets', post__api_rich_menu_groups_groupId_preview_targets_2);
  app.get('/api/rich-menu-groups/:groupId/audience-summary', get__api_rich_menu_groups_groupId_audience_summary_3);
  app.get('/api/analytics/ref-summary', get__api_analytics_ref_summary_4);
  app.get('/api/analytics/ref/:refCode', get__api_analytics_ref_refCode_5);
  for (const route of [
    friendMigrations,
    friends,
    conversations,
    chats,
    chatMessages,
    profileRefresh,
    siteTracking,
    memberRanks,
    bookingEntitlements,
    bookingMonthly,
    bookingPlus,
    accountSettings,
    accountHandovers,
    health,
    deliveryPurposePreview,
    customerSegments,
    lineAccounts,
    ops,
    mcpRpc,
  ]) {
    app.route('/', route);
  }
  return app;
}

describe('削除済みのお客さま（店ごとの内部行）の集計・一覧・番号表示からの除外と報酬保持', () => {
  let sqlite: SqliteD1;
  let db: D1Database;
  let nowIso: string;
  let thisMonthIso: string;
  let lastMonthIso: string;

  beforeAll(async () => {
    sqlite = createTestD1();
    sqlite.raw.pragma('foreign_keys = ON');
    const origBatch = sqlite.db.batch.bind(sqlite.db);
    db = new Proxy(sqlite.db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async <T = unknown>(stmts: D1PreparedStatement[]) => {
            const res = await origBatch<T>(stmts);
            return res.map((r) => ({ success: true, ...r }));
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const now = new Date();
    nowIso = now.toISOString();
    const cal = jstCalendar(now);
    const prevDate = new Date(Date.UTC(cal.getUTCFullYear(), cal.getUTCMonth() - 1, 15));
    const prevYm = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
    thisMonthIso = new Date(now.getTime() - 60_000).toISOString();
    lastMonthIso = `${prevYm}-15T01:00:00.000Z`;

    await ins(db, 'tenants', { id: 't1', name: '検証会社', status: 'active', plan_key: 'standard' });
    await ins(db, 'tenants', { id: 't_switch', name: '切替検証会社', status: 'active' });
    await ins(db, 'staff_members', {
      id: STAFF.id,
      tenant_id: 't1',
      name: STAFF.name,
      email: 'owner@example.com',
      role: 'owner',
      access_level: 'full',
      is_active: 1,
    });
    await ins(db, 'platform_admins', {
      staff_id: STAFF.id,
      is_active: 1,
      activation_state: 'active',
    });
    const encTok = await encryptCredential('tok', KEY);
    const encSec = await encryptCredential('sec', KEY);
    for (const acc of ['acc1', 'acc2', 'acc_clean']) {
      await ins(db, 'line_accounts', {
        id: acc,
        channel_id: `ch-${acc}`,
        name: `店舗-${acc}`,
        channel_access_token: encTok,
        channel_secret: encSec,
        tenant_id: 't1',
        is_active: 1,
        archived_at: null,
      });
    }
    await ins(db, 'line_accounts', {
      id: 'acc_switch',
      channel_id: 'ch-switch',
      name: '切替店舗',
      channel_access_token: 'tok',
      channel_secret: 'sec',
      tenant_id: 't_switch',
      is_active: 1,
      archived_at: null,
    });

    // Store A (acc1): 3 normal following friends + 1 buyer who will be deleted via deleteCustomerData
    for (const [index, id] of ['f1', 'f2', 'f3'].entries()) {
      await ins(db, 'friends', {
        id,
        line_user_id: `U-${id}`,
        display_name: `友だち${index + 1}`,
        line_account_id: 'acc1',
        is_following: 1,
        is_hidden: 0,
        ref_code: index < 2 ? 'route-alert' : 'route-a',
        score: 10 * (index + 1),
        created_at: thisMonthIso,
        updated_at: nowIso,
        first_followed_at: thisMonthIso,
        current_follow_started_at: thisMonthIso,
        last_followed_at: thisMonthIso,
        unfollow_count: 0,
        metadata: JSON.stringify({ email: `${id}@example.com`, email_verified: true }),
        picture_url: `https://sprofile.line-scdn.net/0h${id.padEnd(85, String(index + 1))}`,
      });
    }
    await ins(db, 'friends', {
      id: 'buyer',
      line_user_id: 'U-buyer-erase',
      display_name: '消去対象購入者',
      line_account_id: 'acc1',
      is_following: 1,
      is_hidden: 0,
      created_at: thisMonthIso,
      updated_at: nowIso,
    });

    // Store B (acc_clean): 3 normal friends and NO internal deleted-customer row
    for (const id of ['clean1', 'clean2', 'clean3']) {
      await ins(db, 'friends', {
        id,
        line_user_id: `U-${id}`,
        display_name: id,
        line_account_id: 'acc_clean',
        is_following: 1,
        is_hidden: 0,
        created_at: thisMonthIso,
        updated_at: nowIso,
      });
    }

    // Store A conversions & rewards on buyer before deleteCustomerData
    await ins(db, 'entry_routes', { id: 'er-a', name: '経路A', ref_code: 'route-a', line_account_id: 'acc1' });
    await ins(db, 'entry_routes', { id: 'er-alert', name: '経路Alert', ref_code: 'route-alert', line_account_id: 'acc1' });
    await ins(db, 'affiliates', {
      id: 'af1',
      name: '紹介者1',
      code: 'afcode1',
      commission_rate: 0,
      reward_mode: 'fixed',
      tenant_id: 't1',
      line_account_id: 'acc1',
      friend_id: 'f1',
    });
    if (!(await db.prepare("SELECT id FROM mileage_programs WHERE id = 'default'").first())) {
      await ins(db, 'mileage_programs', { id: 'default', name: '既定' });
    }
    await ins(db, 'affiliate_offers', {
      id: 'off1',
      name: '紹介案件1',
      line_account_id: 'acc1',
      reward_amount: 500,
      reward_miles: 0,
      is_active: 1,
    });
    await ins(db, 'affiliate_offer_versions', {
      id: 'ov1',
      offer_id: 'off1',
      version_number: 1,
      reward_amount: 500,
      reward_miles: 0,
      window_days: 90,
      cap_total: null,
      created_at: '2026-01-01T00:00:00.000Z',
    });
    await ins(db, 'affiliate_links', {
      id: 'lnk1',
      affiliate_id: 'af1',
      ref_code: 'route-a',
      offer_id: 'off1',
      line_account_id: 'acc1',
      is_active: 1,
    });
    await ins(db, 'conversion_points', {
      id: 'cp1',
      name: '購入完了',
      event_type: 'purchase',
      value: 2000,
      line_account_id: 'acc1',
      tenant_id: 't1',
    });
    for (const eid of ['cv_approved', 'cv_pending']) {
      await ins(db, 'conversion_events', {
        id: eid,
        conversion_point_id: 'cp1',
        friend_id: 'buyer',
        affiliate_id: 'af1',
        affiliate_code: 'afcode1',
        attributed_ref_code: 'route-a',
        value_snapshot: 2000,
        approval_status: 'pending',
        idempotency_key: `key-${eid}`,
        tenant_id: 't1',
        created_at: nowIso,
        metadata: '{"orderNumber":"ORD-999"}',
      });
      await ins(db, 'affiliate_attribution_decisions', {
        id: `dec-${eid}`,
        conversion_event_id: eid,
        friend_id: 'buyer',
        conversion_point_id: 'cp1',
        affiliate_id: 'af1',
        ref_code: 'route-a',
        offer_id: 'off1',
        offer_version_id: 'ov1',
        reason: 'matched_last_touch',
        window_days: 90,
        candidates_json: '[]',
      });
    }
    await setConversionApproval(db, 'cv_approved', 'approved');
    await ins(db, 'rt_organizations', { id: 'org1', account_id: 'acc1', tenant_id: 't1', name: '飲食組織', status: 'active' });
    await ins(db, 'rt_stores', { id: 'rs1', organization_id: 'org1', line_account_id: 'acc1', name: '飲食1号店', code: 'S1' });
  });

  afterAll(async () => {
    sqlite.raw.close();
  });

  it('実削除で内部用の1行が作られた店で、報酬の件数・金額を保ったまま除外対象の全口が3人・404になる', async () => {
    const beforeReport = await getAffiliateReportV2(db, 'af1', {
      lineAccountId: 'acc1',
      identityKeySql: 'friends.id',
    });
    const beforeStats = await getAffiliates(db, { tenantId: 't1', allowedLineAccountIds: ['acc1'] });
    expect(beforeReport?.conversions).toBe(2);

    const deletion = await deleteCustomerData(
      { DB: db },
      { kind: 'friend_data', id: 'buyer', friendId: 'buyer', accountId: 'acc1', lineUserId: 'U-buyer-erase' },
      STAFF.id,
    );
    expect(deletion.deleted).toBe(true);

    const internalId = deletedCustomerId('acc1');
    const rawTableCount = await db
      .prepare('SELECT COUNT(*) AS count FROM friends WHERE line_account_id = ?')
      .bind('acc1')
      .first<{ count: number }>();
    expect(rawTableCount?.count).toBe(4);

    // 報酬の件数・金額・後から承認は外さない
    const afterReport = await getAffiliateReportV2(db, 'af1', {
      lineAccountId: 'acc1',
      identityKeySql: 'friends.id',
    });
    const afterStats = await getAffiliates(db, { tenantId: 't1', allowedLineAccountIds: ['acc1'] });
    expect(afterReport?.conversions).toBe(beforeReport?.conversions);
    expect(afterReport?.revenue).toBe(beforeReport?.revenue);
    expect(afterReport?.confirmedReward).toBe(500);
    expect(afterStats).toHaveLength(beforeStats.length);

    const approvedAfterDelete = await setConversionApproval(db, 'cv_pending', 'approved');
    expect(approvedAfterDelete).not.toBeNull();
    const settlementPreview = await previewAffiliateAccountSettlement(db, {
      tenantId: 't1',
      lineAccountId: 'acc1',
      periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2030-01-01T00:00:00.000Z',
    });
    expect(settlementPreview.totalAmount).toBe(1000);
    expect(settlementPreview.conversionCount).toBe(2);

    const dashConversions = await conversionSummary(db, 'last30', {
      allowedAccountIds: ['acc1'],
      includeUnassigned: false,
    });
    expect(dashConversions.total).toBe(2);

    const routesOverview = await getAnalyticsRoutesOverview(db, {
      lineAccountId: 'acc1',
      from: '2026-01-01T00:00:00.000Z',
      toExclusive: '2030-01-01T00:00:00.000Z',
      fromDate: '2026-01-01',
      toDate: '2029-12-31',
      timeZone: 'Asia/Tokyo',
    });
    const routeA = routesOverview.data.routes.find((r) => r.refCode === 'route-a');
    expect(routeA?.conversions.approved.value).toBe(2);
    expect(routeA?.conversions.revenue.value).toBe(4000);

    const usageOverview = await getAnalyticsUsageOverview(db, {
      lineAccountId: 'acc1',
      from: '2026-01-01T00:00:00.000Z',
      toExclusive: '2030-01-01T00:00:00.000Z',
      fromDate: '2026-01-01',
      toDate: '2029-12-31',
      timeZone: 'Asia/Tokyo',
      dataCutoffAt: new Date(Date.parse(nowIso) + 60_000).toISOString(),
    });
    const affiliateUsage = usageOverview.data.features.find((f) => f.featureId === 'affiliates');
    expect(affiliateUsage?.activity.value).toBe(2);

    // タグ・対応マーク・情報欄などを準備して一覧・総数・検索・書き出し・配信・分析・引き継ぎ・番号表示を一括確認
    await ins(db, 'tags', { id: 'tag-acc1', name: '会員', line_account_id: 'acc1' });
    for (const fid of ['f1', 'f2', 'f3']) {
      await ins(db, 'friend_tags', { friend_id: fid, tag_id: 'tag-acc1' });
    }
    await ins(db, 'support_marks', { id: 'sm-acc1', name: '要確認', color: '#3B82F6' });
    await ins(db, 'support_mark_scopes', { mark_id: 'sm-acc1', tenant_id: 't1', line_account_id: 'acc1', created_at: nowIso });
    await db.prepare("UPDATE friends SET support_mark_id = 'sm-acc1' WHERE id IN ('f1','f2','f3')").run();
    await ins(db, 'friend_fields', {
      id: 'ff-acc1',
      field_key: 'rank_note',
      name: 'メモ',
      type: 'text',
      default_value: '既定メモ',
      is_personal: 0,
    });
    await ins(db, 'friend_field_scopes', { field_id: 'ff-acc1', tenant_id: 't1', line_account_id: 'acc1', created_at: nowIso });

    const audits: Array<{ count?: number }> = [];
    const app = createApp(db, (a) => audits.push(a as { count?: number }));

    // 1. 友だち一覧
    for (const qs of [
      'lineAccountId=acc1',
      'lineAccountId=acc1&visibility=blocked',
      `lineAccountId=acc1&search=${encodeURIComponent('削除済み')}`,
    ]) {
      const res = await app.request(`http://localhost/api/friends?${qs}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: { total: number; items: Array<{ id: string }> } };
      if (qs.includes('blocked') || qs.includes('search=')) {
        expect(body.data.total).toBe(0);
        expect(body.data.items).toHaveLength(0);
      } else {
        expect(body.data.total).toBe(3);
        expect(body.data.items).toHaveLength(3);
      }
      expect(body.data.items.some((item) => item.id === internalId)).toBe(false);
    }

    const ecFriends = await getEcMileageFriends(db, {
      lineAccountId: 'acc1',
      search: '',
      limit: 50,
      offset: 0,
    });
    expect(ecFriends.summary.totalMembers).toBe(3);
    expect(ecFriends.pagination.total).toBe(3);
    expect(ecFriends.items).toHaveLength(3);

    const mileageMembers = await getMileageFriendsV6(db, {
      lineAccountId: 'acc1',
      visibleAccountIds: ['acc1'],
      search: '',
      limit: 50,
      offset: 0,
    });
    expect(mileageMembers.summary.totalMembers).toBe(3);
    expect(mileageMembers.pagination.total).toBe(3);

    const mileageHistory = await getMileageAdminHistory(db, {
      accountId: 'acc1',
      visibleAccountIds: ['acc1'],
    });
    expect(mileageHistory.items.some((i) => i.friendId === internalId)).toBe(false);

    const mileageOverview = await getMileageAdminOverview(db, { accountId: 'acc1', visibleAccountIds: ['acc1'] });
    expect(mileageOverview.pagination.total).toBe(3);

    await ins(db, 'member_rank_programs', { account_id: 'acc1', metric: 'visits', window_months: 6, status: 'active', version: 1 });
    await ins(db, 'member_rank_tiers', { id: 'tier1', account_id: 'acc1', name: '標準', threshold: 0, mile_multiplier: 1, tag_id: 'tag-acc1', sort: 0, benefit_descriptions_json: '[]', upgrade_message_json: '[]', downgrade_message_json: '[]' });
    await ins(db, 'member_rank_tiers', { id: 'tier2', account_id: 'acc1', name: '上位', threshold: 5, mile_multiplier: 2, tag_id: 'tag-acc1', sort: 1, benefit_descriptions_json: '[]', upgrade_message_json: '[]', downgrade_message_json: '[]' });
    const ranks = await rankPreview(db, 'acc1');
    expect(ranks.decisions).toHaveLength(3);

    const digest = await getActivityDigest(db, {
      hours: 24,
      now: new Date(Date.parse(thisMonthIso) + 3600_000),
      allowedAccountIds: ['acc1'],
      canSeeUnassigned: false,
    });
    expect(digest.newActions.friends.items).toHaveLength(3);

    // 2. 総数
    const statsRes = await app.request('http://localhost/api/friends/stats?accountId=acc1');
    const statsJson = (await statsRes.json()) as { data: { total: number; active: number; blockedByThem: number; resolved: number; addedThisMonth: number } };
    expect(statsJson.data.total).toBe(3);
    expect(statsJson.data.active).toBe(3);
    expect(statsJson.data.blockedByThem).toBe(0);
    expect(statsJson.data.resolved).toBe(3);
    expect(statsJson.data.addedThisMonth).toBe(3);

    const countRes = await app.request('http://localhost/api/friends/count?lineAccountId=acc1');
    expect(((await countRes.json()) as { data: { count: number } }).data.count).toBe(3);

    const breakdown = await getFriendAddBreakdown(db, 30, { allowedAccountIds: ['acc1'], includeUnassigned: false });
    expect(breakdown.firstTime).toBe(3);

    const overview = await getDashboardOverview(db, 'last30', { allowedAccountIds: ['acc1'], includeUnassigned: false });
    expect(overview.friends.total).toBe(3);
    expect(overview.operations.funnelAlerts).toBe(0);
    const inflowSum = overview.operations.inflowTop.reduce((s, r) => s + r.count, 0);
    expect(inflowSum).toBe(3);

    const trendBeforeSnap = await friendTrend(db, { allowedAccountIds: ['acc1'], includeUnassigned: false });
    const addedInTrend = trendBeforeSnap.points.reduce((s, p) => s + p.added, 0);
    expect(addedInTrend).toBe(3);
    const sourcesInTrend = trendBeforeSnap.points.flatMap((p) => p.sources).reduce((s, x) => s + x.count, 0);
    expect(sourcesInTrend).toBe(3);

    await recordFriendSnapshot(db, 'acc1');
    const snap = await db
      .prepare('SELECT total, active, added FROM friend_daily_snapshots WHERE line_account_id = ?')
      .bind('acc1')
      .first<{ total: number; active: number; added: number }>();
    expect(snap?.total).toBe(3);
    expect(snap?.active).toBe(3);

    const liffStatsRes = await app.request('http://localhost/api/analytics/ref-summary?lineAccountId=acc1');
    const liffStatsJson = (await liffStatsRes.json()) as { data: { totalFriends: number } };
    expect(liffStatsJson.data.totalFriends).toBe(3);

    const opsRes = await app.request('http://localhost/api/ops/tenants/t1');
    const opsJson = (await opsRes.json()) as { data: { accounts: Array<{ id: string; friend_count: number }> } };
    expect(opsJson.data.accounts.find((a) => a.id === 'acc1')?.friend_count).toBe(3);

    const tenantMetrics = await opsTenantMetrics(db, 't1');
    expect(tenantMetrics.friendCount).toBe(6); // acc1 (3) + acc_clean (3) + acc2 (0)

    await ins(db, 'mcp_connections', {
      id: 'mcp1',
      organization_id: 't1',
      name: 'MCP',
      key_hash: await sha256Hex(MCP_TOKEN),
      key_prefix: MCP_TOKEN.slice(0, 12),
      account_ids_json: '["acc1","acc2"]',
      level: 'read',
      status: 'active',
      created_by: STAFF.id,
      expires_at: '2030-01-01T00:00:00.000Z',
      created_at: nowIso,
    });
    const mcpRes = await app.request('http://localhost/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${MCP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_account_summary', arguments: { accountId: 'acc1' } },
      }),
    });
    const mcpJson = (await mcpRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(mcpJson.result.content[0]!.text)).toEqual({ friends: 3, following: 3 });

    // 3. 検索
    const segQuery = buildSegmentQuery({ operator: 'AND', rules: [] });
    const segRows = await db.prepare(segQuery.sql).bind(...segQuery.bindings).all<{ id: string }>();
    expect(segRows.results.some((r) => r.id === internalId)).toBe(false);

    expect(await matchesCondition(db, internalId, null)).toBe(false);
    expect(await matchesCondition(db, internalId, { operator: 'AND', rules: [] })).toBe(false);
    expect(
      await matchesCondition(db, internalId, {
        operator: 'AND',
        rules: [{ type: 'is_following', value: false }],
      }),
    ).toBe(false);

    const scoped = scopedFriendIds({ allowedAccountIds: ['acc1'], canSeeUnassigned: false });
    const scopedRows = await db.prepare(scoped.sql).bind(...scoped.bindings).all<{ id: string }>();
    expect(scopedRows.results).toHaveLength(3);

    const savedCond = {
      all: [{ kind: 'tag' as const, op: 'not_has' as const, value: 'no-such-tag' }],
      any: [],
    };
    const savedPreview = await getSavedSearchMatchPreview(db, savedCond as never, 'acc1');
    expect(savedPreview.total).toBe(3);
    expect(savedPreview.byChannel.line).toBe(3);

    const savedRow = {
      id: 'ss1',
      name: '全員',
      scope: 'friends',
      condition_format: 'legacy',
      conditions_json: JSON.stringify(savedCond),
    } as unknown as SavedSearch;
    const savedInsights = await getSavedSearchMatchInsights(db, [savedRow], 'acc1');
    expect(savedInsights.get('ss1')?.matchCount).toBe(3);

    // 4. 書き出し
    const expCreate = await app.request('http://localhost/api/friends/exports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'acc1', columns: ['basic'] }),
    });
    expect(expCreate.status).toBe(201);
    const expData = ((await expCreate.json()) as { data: { id: string; rowCount: number } }).data;
    expect(expData.rowCount).toBe(3);

    audits.length = 0;
    const expDl = await app.request(`http://localhost/api/friends/exports/${expData.id}/download`);
    expect(expDl.status).toBe(200);
    const csvText = await expDl.text();
    expect(csvText).not.toContain('削除済みのお客さま');
    expect(csvText).not.toContain(internalId);
    expect(csvText.trim().split('\r\n')).toHaveLength(4); // header + 3 friends
    expect(audits.some((a) => a.count === 3)).toBe(true);

    await processDueScheduledExports({ DB: db } as never, { now: '2026-12-30T01:00:00.000Z' });
    const schedJob = await db
      .prepare("SELECT row_count FROM friend_export_jobs WHERE line_account_id = 'acc1' AND created_by = 'system'")
      .first<{ row_count: number }>();
    expect(schedJob?.row_count).toBe(3);

    const encRefresh = await encryptCredential('refresh-tok', KEY);
    const sheetRows: unknown[][] = [];
    const sheetIntegration: GoogleSheetsIntegrationRow = {
      id: 'gs1',
      line_account_id: 'acc1',
      tenant_id: 't1',
      google_account_email: 'owner@example.com',
      refresh_token_enc: encRefresh,
      status: 'connected',
      spreadsheet_id: 'sheet-12345678901234567890',
      spreadsheet_title: '友だち出力',
      sync_cursor_json: '{}',
      last_synced_at: null,
      last_sync_status: null,
      last_sync_error: null,
      consecutive_failures: 0,
      connected_by_staff_id: STAFF.id,
      connected_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    };
    await ins(db, 'google_sheets_integrations', sheetIntegration as unknown as Record<string, unknown>);
    const sheetResult = await syncOneDataType(
      {
        DB: db,
        LINE_CREDENTIAL_ENCRYPTION_KEY: KEY,
        GOOGLE_SHEETS_OAUTH_CLIENT_ID: 'gid',
        GOOGLE_SHEETS_OAUTH_CLIENT_SECRET: 'gsec',
      } as never,
      sheetIntegration,
      'friends',
      {
        kind: 'manual',
        now: nowIso,
        sleep: async () => {},
        fetch: async (url, init) => {
          const s = String(url);
          if (s.includes('oauth2.googleapis.com/token')) {
            return new Response(
              JSON.stringify({
                access_token: 'at',
                expires_in: 3600,
                scope: 'https://www.googleapis.com/auth/spreadsheets',
              }),
              { status: 200 },
            );
          }
          if (s.includes(':append')) {
            const parsed = JSON.parse(String(init?.body)) as { values: unknown[][] };
            sheetRows.push(...parsed.values);
            return new Response(JSON.stringify({ updates: { updatedRows: parsed.values.length } }), { status: 200 });
          }
          if (s.includes('A2%3AA')) {
            return new Response(JSON.stringify({ values: [] }), { status: 200 });
          }
          if (s.includes('/values/')) {
            return new Response(JSON.stringify({ values: [['LINEユーザーID']] }), { status: 200 });
          }
          return new Response(JSON.stringify({ sheets: [{ properties: { title: '友だち' } }] }), { status: 200 });
        },
      },
    );
    expect(sheetResult.rowsWritten).toBe(3);
    expect(sheetRows).toHaveLength(3);

    // 5. 配信の対象
    const sendCounts = await sendAudienceCounts(db, 'acc1');
    expect(sendCounts.recipients).toBe(3);
    expect(sendCounts.excluded.blocked).toBe(0);

    const preflightPreview = await previewAudience(db, { targetType: 'all', lineAccountId: 'acc1' });
    expect(preflightPreview.matched).toBe(3);
    expect(preflightPreview.sendable).toBe(3);
    expect(preflightPreview.exclusions.blocked).toBe(0);

    await ins(db, 'automation_definitions', {
      id: 'auto1',
      name: '自動処理1',
      line_account_id: 'acc1',
      status: 'draft',
      current_draft_version_id: null,
    });
    await ins(db, 'automation_versions', {
      id: 'autov1',
      automation_id: 'auto1',
      version_number: 1,
      status: 'draft',
      trigger_type: 'friend_added',
      trigger_config: '{}',
      condition_config: '{}',
      action_config: '[]',
    });
    await db.prepare("UPDATE automation_definitions SET current_draft_version_id = 'autov1' WHERE id = 'auto1'").run();
    const autoPreview = await previewAutomationAudience(db, {
      automationId: 'auto1',
      versionId: 'autov1',
      lineAccountId: 'acc1',
    });
    expect(autoPreview.matched).toBe(3);
    expect(autoPreview.total).toBe(3);
    const revToken = await automationRevisionToken('autov1', {
      trigger_type: 'friend_added',
      trigger_config: '{}',
      condition_config: '{}',
      action_config: '[]',
    });
    await expect(
      runAutomationTest(db, {
        automationId: 'auto1',
        versionId: revToken,
        friendId: internalId,
        lineAccountId: 'acc1',
      }),
    ).rejects.toThrow(/見つかりません/);

    await ins(db, 'scenarios', {
      id: 'sc1',
      name: 'シナリオ1',
      trigger_type: 'manual',
      line_account_id: 'acc1',
      delivery_mode: 'relative',
      is_active: 1,
      audience_condition_json: null,
    });
    await ins(db, 'scenario_steps', {
      id: 'scs1',
      scenario_id: 'sc1',
      step_order: 1,
      delay_minutes: 10,
      message_type: 'text',
      message_content: 'こんにちは',
    });
    const scPreview = await simulateScenario(db, { scenarioId: 'sc1', lineAccountId: 'acc1' });
    expect(scPreview.audience.accountTotal).toBe(3);
    expect(scPreview.audience.matched).toBe(3);

    const remCounts = await countReminderAudience(db, {
      lineAccountId: 'acc1',
      targetTagId: null,
      targetCondition: null,
    } as never);
    expect(remCounts.matched).toBe(3);
    expect(remCounts.excluded).toBe(0);

    await ins(db, 'account_settings', {
      line_account_id: 'acc1',
      key: 'test_recipients',
      value: JSON.stringify([internalId]),
    });
    await expect(hqTestRecipientPreview(db, 't1', 'acc1')).rejects.toThrow('店のテスト宛先を確認してください');

    // 6. 分析の人数
    const crossRun = await createAnalyticsCrossRun(db, {
      lineAccountId: 'acc1',
      timeZone: 'Asia/Tokyo',
      dataCutoffAt: '2030-01-01T00:00:00.000Z',
      query: {
        rowAxis: { kind: 'route' },
        columnAxis: { kind: 'score_band' },
        filters: [],
        measure: { kind: 'unique_friends' },
        periodFrom: '2026-01-01T00:00:00.000Z',
        periodTo: '2026-01-31T23:59:59.999Z',
      },
    });
    const crossResult = await processAnalyticsCrossRun(db, crossRun.id);
    expect(crossResult.totalFriends).toBe(3);

    const scoreBands = await getActionScoreBandOverview(db, 'acc1');
    const bandSum = scoreBands.bandSummaries.reduce((s, b) => s + b.friendCount, 0);
    expect(bandSum).toBe(3);

    await refreshCustomerSegments(db, 'acc1', new Date(nowIso));
    const segRes = await app.request('http://localhost/api/analytics/customer-segments?account_id=acc1');
    const segJson = (await segRes.json()) as { data: { total: number; outside: { count: number } } };
    expect(segJson.data.total).toBe(3);
    expect(segJson.data.outside.count).toBe(3);

    const styleAnalytics: Record<string, unknown> = {};
    await activityMetrics({
      db,
      account: 'acc1',
      query: {},
      now: Date.now(),
      window: { from: '2026-01-01T00:00:00.000Z', to: '2030-01-01T00:00:00.000Z' },
      from: Date.parse('2026-01-01T00:00:00.000Z'),
      to: Date.parse('2030-01-01T00:00:00.000Z'),
      timeZone: 'Asia/Tokyo',
      rows: [],
      raw: {},
      style: 'salon',
      staffId: null,
      settings: {},
      metrics: {},
      analytics: styleAnalytics,
      period: () => [
        {
          id: 'bk1',
          refCode: 'route-alert',
          status: 'confirmed',
          visited: true,
          outcome: 'won',
          personKey: 'p1',
          startsAt: nowIso,
          requestedAt: nowIso,
          partySize: 1,
          price: 1000,
          menuId: 'm1',
          kind: 'booking',
          friendId: 'f1',
          confirmedResponse: null,
        } as never,
        {
          id: 'bk2',
          refCode: null,
          status: 'confirmed',
          visited: true,
          outcome: 'won',
          personKey: 'p2',
          startsAt: nowIso,
          requestedAt: nowIso,
          partySize: 1,
          price: 1000,
          menuId: 'm1',
          kind: 'booking',
          friendId: 'f3',
          confirmedResponse: null,
        } as never,
      ],
    } as never);
    const styleFunnel = styleAnalytics.funnel as Array<{ route: string; friends: number }>;
    expect(styleFunnel.find((r) => r.route === 'route-alert')?.friends).toBe(2);
    expect(styleFunnel.find((r) => r.route === 'unknown')?.friends).toBe(0);

    // 7. 別の公式LINEへの引き継ぎ・移行・CSV取込
    await ins(db, 'account_handovers', {
      id: 'ho1',
      code: 'HO-CODE-1',
      from_account_id: 'acc1',
      to_account_id: 'acc2',
      status: 'linked',
      created_by: STAFF.id,
      code_expires_at: '2030-01-01T00:00:00.000Z',
    });
    const hoWrong = await app.request('http://localhost/api/account-handovers/ho1/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceFriendTotal: 4,
        counts: { auto: 4, review: 0, unmatched: 0, lookalike: 0 },
      }),
    });
    expect(hoWrong.status).toBe(422);

    const hoRight = await app.request('http://localhost/api/account-handovers/ho1/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceFriendTotal: 3,
        counts: { auto: 3, review: 0, unmatched: 0, lookalike: 0 },
      }),
    });
    expect(hoRight.status).toBe(200);

    const hoDecFrom = await app.request('http://localhost/api/account-handovers/ho1/decisions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decisions: [{ fromFriendId: internalId, decision: 'new', bucket: 'review' }],
      }),
    });
    expect(hoDecFrom.status).toBe(404);

    await ins(db, 'friends', {
      id: deletedCustomerId('acc2'),
      line_user_id: deletedCustomerId('acc2'),
      display_name: '削除済みのお客さま',
      line_account_id: 'acc2',
      is_following: 0,
      is_hidden: 1,
    });
    const hoDecTo = await app.request('http://localhost/api/account-handovers/ho1/decisions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decisions: [{ fromFriendId: 'f1', toFriendId: deletedCustomerId('acc2'), decision: 'link', bucket: 'review' }],
      }),
    });
    expect(hoDecTo.status).toBe(404);

    await db.prepare("UPDATE account_handovers SET status = 'executing' WHERE id = 'ho1'").run();
    await expect(
      moveHandoverFriend(db, {
        handoverId: 'ho1',
        friendId: internalId,
        fromAccountId: 'acc1',
        toAccountId: 'acc2',
        targetFriendId: null,
      }),
    ).rejects.toThrow();
    await expect(
      moveHandoverFriend(db, {
        handoverId: 'ho1',
        friendId: 'f1',
        fromAccountId: 'acc1',
        toAccountId: 'acc2',
        targetFriendId: deletedCustomerId('acc2'),
      }),
    ).rejects.toThrow();
    await db.prepare("UPDATE account_handovers SET status = 'completed' WHERE id = 'ho1'").run();

    const uidRun = await createUidMigrationRun(db, {
      fromAccountId: 'acc1',
      toAccountId: 'acc2',
      purpose: 'test',
      sourceKind: 'manual',
      createdBy: STAFF.id,
      mappings: [{ oldUid: internalId, newUid: deletedCustomerId('acc2'), evidenceType: 'operator_csv' }],
    });
    expect(uidRun.unmatched_count).toBe(1);
    expect(uidRun.review_count).toBe(0);
    const uidItem = await db
      .prepare('SELECT old_friend_id, new_friend_id FROM uid_migration_items WHERE run_id = ?')
      .bind(uidRun.id)
      .first<{ old_friend_id: string | null; new_friend_id: string | null }>();
    expect(uidItem?.old_friend_id).toBeNull();
    expect(uidItem?.new_friend_id).toBeNull();

    const impPreview = await app.request('http://localhost/api/friends/imports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 'acc1',
        sourceFilename: 'test.csv',
        sourceChecksum: 'chk-1',
        rows: [{ lineUid: internalId, displayName: '上書き試行' }],
      }),
    });
    expect(impPreview.status).toBe(201);
    const impPreviewData = (await impPreview.json()) as { data: { id: string; result: { rows: Array<{ kind: string }> } } };
    expect(impPreviewData.data.result.rows[0]?.kind).toBe('add');

    // 8. 番号での表示 (すべて null / [] / 404)
    expect(await getFriendById(db, internalId)).toBeNull();
    expect(await getFriendByLineUserId(db, internalId)).toBeNull();
    expect(await getFriendByLineUserIdForAccount(db, internalId, 'acc1')).toBeNull();
    expect(await getFriendWithFirstTrackedLinkName(db, internalId)).toBeNull();
    expect(await getFriendFieldMap(db, internalId)).toEqual({});
    expect(await getFriendJourney(db, internalId)).toEqual([]);
    expect(await getBookingCustomerContext(db, { lineAccountId: 'acc1', friendId: internalId })).toBeNull();

    for (const url of [
      `http://localhost/api/friends/${encodeURIComponent(internalId)}`,
      `http://localhost/api/friends/${encodeURIComponent(internalId)}/store`,
      `http://localhost/api/friends/${encodeURIComponent(internalId)}/site-events`,
      `http://localhost/api/friends/${encodeURIComponent(internalId)}/member-rank?account_id=acc1`,
      `http://localhost/api/conversations/${encodeURIComponent(internalId)}`,
      `http://localhost/api/chats/${encodeURIComponent(internalId)}`,
      `http://localhost/api/chats/${encodeURIComponent(internalId)}/messages`,
      `http://localhost/api/nen-members/friends/${encodeURIComponent(internalId)}`,
      `http://localhost/api/admin/friend-debug/${encodeURIComponent(internalId)}`,
      `http://localhost/api/booking/admin/entitlements?account_id=acc1&friend_id=${encodeURIComponent(internalId)}`,
      `http://localhost/api/booking/admin/monthly-contracts?account_id=acc1&friend_id=${encodeURIComponent(internalId)}`,
      `http://localhost/api/booking/admin/friends/${encodeURIComponent(internalId)}/noshow?account_id=acc1`,
      `http://localhost/api/booking/admin/menus/preview-as?account_id=acc1&friend_id=${encodeURIComponent(internalId)}`,
      `http://localhost/api/restaurant-test/reservations/customer-passes?account_id=acc1&storeId=rs1&friendId=${encodeURIComponent(internalId)}`,
    ]) {
      const res = await app.request(url);
      expect(res.status, url).toBe(404);
    }

    const testRecipGet = await app.request('http://localhost/api/account-settings/test-recipients?accountId=acc1');
    const testRecipJson = (await testRecipGet.json()) as { data: unknown[]; unreachable: unknown[] };
    expect(testRecipJson.data).toHaveLength(0);
    expect(testRecipJson.unreachable).toHaveLength(0);

    const testRecipPut = await app.request('http://localhost/api/account-settings/test-recipients', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'acc1', friendIds: [internalId] }),
    });
    expect(testRecipPut.status).toBe(400);
  });

  it('内部用の1行が無い店（acc_clean）では結果・問い合わせ回数・使う索引が変わらずEXPLAIN警告も出ない', async () => {
    const verifyCleanStore = async (targetDb: D1Database) => {
      let queryCount = 0;
      const countingDb = new Proxy(targetDb, {
        get(target, prop, receiver) {
          if (prop === 'prepare') {
            return (sql: string) => {
              queryCount += 1;
              return target.prepare(sql);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const stats = await getFriendStats(countingDb, {
        allowedAccountIds: ['acc_clean'],
        includeUnassigned: false,
      });
      expect(stats.total).toBe(3);
      expect(stats.active).toBe(3);
      expect(queryCount).toBe(5);

      const checkPlan = async (sql: string, ...binds: unknown[]) => {
        const rows = await targetDb.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>();
        const detail = rows.results.map((r) => r.detail).join(' | ');
        expect(detail).not.toMatch(/SCAN friends\b/);
        return detail;
      };

      const listWithCond = await checkPlan(
        "SELECT * FROM friends f WHERE f.line_account_id = ? AND substr(f.id,1,17) <> 'deleted-customer:' ORDER BY f.created_at DESC, f.id DESC LIMIT 50",
        'acc_clean',
      );
      const listWithoutCond = await checkPlan(
        'SELECT * FROM friends f WHERE f.line_account_id = ? ORDER BY f.created_at DESC, f.id DESC LIMIT 50',
        'acc_clean',
      );
      expect(listWithCond).toBe(listWithoutCond);

      const byIdWithCond = await checkPlan(
        "SELECT * FROM friends WHERE id = ? AND substr(friends.id,1,17) <> 'deleted-customer:'",
        'clean1',
      );
      const byIdWithoutCond = await checkPlan('SELECT * FROM friends WHERE id = ?', 'clean1');
      expect(byIdWithCond).toBe(byIdWithoutCond);

      const byUidWithCond = await checkPlan(
        "SELECT * FROM friends WHERE line_platform_user_id = ? AND line_account_id = ? AND substr(friends.id,1,17) <> 'deleted-customer:' LIMIT 1",
        'U-clean1',
        'acc_clean',
      );
      const byUidWithoutCond = await checkPlan(
        'SELECT * FROM friends WHERE line_platform_user_id = ? AND line_account_id = ? LIMIT 1',
        'U-clean1',
        'acc_clean',
      );
      expect(byUidWithCond).toBe(byUidWithoutCond);
    };

    await verifyCleanStore(db);

    if (!process.env.FAULT_INJECT_SKIP_MINIFLARE) {
      const mf = new Miniflare({
        modules: true,
        script: 'export default { fetch() { return new Response("ok"); } }',
        d1Databases: ['DB'],
      });
      try {
        const mfDb = (await mf.getD1Database('DB')) as unknown as D1Database;
        const lines = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8').split('\n');
        const statements = lines
          .filter((line) => !line.trimStart().startsWith('--'))
          .reduce<string[]>((acc, line) => {
            acc[acc.length - 1] += `\n${line}`;
            if (line.trimEnd().endsWith(';')) acc.push('');
            return acc;
          }, [''])
          .map((s) => s.trim())
          .filter(Boolean);
        for (let i = 0; i < statements.length; i += 50) {
          await mfDb.batch(statements.slice(i, i + 50).map((s) => mfDb.prepare(s)));
        }
        await ins(mfDb, 'tenants', { id: 't1', name: '検証会社', status: 'active', plan_key: 'standard' });
        await ins(mfDb, 'line_accounts', {
          id: 'acc_clean',
          channel_id: 'ch-acc_clean',
          name: '店舗-acc_clean',
          channel_access_token: 'tok',
          channel_secret: 'sec',
          tenant_id: 't1',
          is_active: 1,
          archived_at: null,
        });
        for (const id of ['clean1', 'clean2', 'clean3']) {
          await ins(mfDb, 'friends', {
            id,
            line_user_id: `U-${id}`,
            display_name: id,
            line_account_id: 'acc_clean',
            is_following: 1,
            is_hidden: 0,
            created_at: thisMonthIso,
            updated_at: nowIso,
          });
        }
        await verifyCleanStore(mfDb);
      } finally {
        await mf.dispose();
      }
    }
  }, 60_000);

  it('防御境界：内部IDの行がフォロー・タグ・未割当・各種属性を持っていても全除外口で必ず外れる', async () => {
    // Store C (acc2): 3 live friends + internal deleted-customer:acc2 row with matching flags/tags/attributes
    // so every single liveCustomerCondition across all 74 files is independently load-bearing.
    await db.prepare('DELETE FROM friends WHERE id = ?').bind(deletedCustomerId('acc2')).run();
    const sharedPic = `https://sprofile.line-scdn.net/0h${'dup-shared-token'.padEnd(85, 'z')}`;

    await ins(db, 'tags', { id: 'tag-acc2', name: 'VIP', line_account_id: 'acc2' });
    await ins(db, 'support_marks', { id: 'sm-acc2', name: '対応中', color: '#22C55E' });
    await ins(db, 'support_mark_scopes', { mark_id: 'sm-acc2', tenant_id: 't1', line_account_id: 'acc2', created_at: nowIso });
    await ins(db, 'entry_routes', { id: 'er-c', name: '経路C', ref_code: 'route-c', line_account_id: 'acc2' });
    await ins(db, 'friend_fields', { id: 'ff-acc2', field_key: 'memo2', name: 'メモ2', type: 'text', default_value: '', is_personal: 0 });
    await ins(db, 'friend_field_scopes', { field_id: 'ff-acc2', tenant_id: 't1', line_account_id: 'acc2', created_at: nowIso });

    for (const [idx, id] of ['c1', 'c2', 'c3'].entries()) {
      await ins(db, 'friends', {
        id,
        line_user_id: `U-${id}`,
        display_name: `二号店友だち${idx + 1}`,
        line_account_id: 'acc2',
        is_following: 1,
        is_hidden: 0,
        ref_code: 'route-c',
        score: 20,
        created_at: idx === 0 ? lastMonthIso : thisMonthIso,
        updated_at: nowIso,
        first_followed_at: lastMonthIso,
        current_follow_started_at: thisMonthIso,
        last_followed_at: nowIso,
        unfollow_count: 1,
        support_mark_id: 'sm-acc2',
        metadata: JSON.stringify({ email: `${id}@c.example`, email_verified: true }),
      });
    }

    const holder2 = deletedCustomerId('acc2');
    const holderLastMonth = `${deletedCustomerId('acc2')}:prev`;
    const holderUnassigned = `${deletedCustomerId('null')}`;
    const holderSwitch = deletedCustomerId('acc_switch');

    await ins(db, 'friends', {
      id: holder2,
      line_user_id: holder2,
      display_name: '削除済みのお客さま',
      line_account_id: 'acc2',
      is_following: 1,
      is_hidden: 0,
      ref_code: 'route-c',
      score: 20,
      created_at: thisMonthIso,
      updated_at: nowIso,
      first_followed_at: lastMonthIso,
      current_follow_started_at: thisMonthIso,
      last_followed_at: nowIso,
      unfollow_count: 1,
      support_mark_id: 'sm-acc2',
      picture_url: sharedPic,
      metadata: JSON.stringify({ email: 'dup@c.example', email_verified: true }),
    });
    // Shared picture on acc1 internal row to exercise cross-account duplicate stats queries
    await db.prepare('UPDATE friends SET is_following = 1, is_hidden = 0, picture_url = ? WHERE id = ?').bind(sharedPic, deletedCustomerId('acc1')).run();

    await ins(db, 'friends', {
      id: holderLastMonth,
      line_user_id: holderLastMonth,
      display_name: '削除済みのお客さま',
      line_account_id: 'acc2',
      is_following: 0,
      is_hidden: 1,
      created_at: lastMonthIso,
      updated_at: lastMonthIso,
    });
    await ins(db, 'friends', {
      id: holderUnassigned,
      line_user_id: holderUnassigned,
      display_name: '削除済みのお客さま',
      line_account_id: null,
      is_following: 1,
      is_hidden: 0,
      created_at: thisMonthIso,
      updated_at: nowIso,
    });
    for (const id of ['sw1', 'sw2', 'sw3']) {
      await ins(db, 'friends', { id, line_user_id: `U-${id}`, display_name: id, line_account_id: 'acc_switch', is_following: 1, is_hidden: 0 });
    }
    await ins(db, 'friends', { id: holderSwitch, line_user_id: holderSwitch, display_name: '削除済みのお客さま', line_account_id: 'acc_switch', is_following: 1, is_hidden: 0 });

    for (const fid of ['c1', 'c2', 'c3', holder2]) {
      await ins(db, 'friend_tags', { friend_id: fid, tag_id: 'tag-acc2' });
    }
    await ins(db, 'friend_add_events', {
      id: 'fae-h2',
      line_account_id: 'acc2',
      friend_id: holder2,
      entry_route_id: 'er-c',
      ref_code: 'route-c',
      friend_kind: 'first_time',
      occurred_at: nowIso,
    });
    for (const fid of ['c1', 'c2', 'c3']) {
      await ins(db, 'friend_add_events', {
        id: `fae-${fid}`,
        line_account_id: 'acc2',
        friend_id: fid,
        entry_route_id: 'er-c',
        ref_code: 'route-c',
        friend_kind: 'first_time',
        occurred_at: nowIso,
      });
    }

    const app = createApp(db);

    // packages/db/src/friends/index.ts & tags/friends.ts & friend-account-identity.ts
    const allFriends = await getFriends(db, { limit: 100 });
    expect(allFriends.some((f) => f.id.startsWith('deleted-customer:'))).toBe(false);
    const taggedFriends = await getFriends(db, { tagId: 'tag-acc2', limit: 100 });
    expect(taggedFriends).toHaveLength(3);
    expect(await getFriendsByTag(db, 'tag-acc2', 'acc2')).toHaveLength(3);
    expect(await getFollowingLineUserIdsByTag(db, 'acc2', 'tag-acc2')).toHaveLength(3);
    expect(await getFollowingLineUserIdsByTag(db, 'acc2', null)).toHaveLength(3);
    expect(await getFriendByLineUserIdForAccount(db, holderUnassigned, null)).toBeNull();
    const breakdown2 = await getFriendAddBreakdown(db, 60, { allowedAccountIds: ['acc2'], includeUnassigned: false });
    expect(breakdown2.returning).toBe(3);
    expect(breakdown2.unblocked).toBe(3);

    // dashboard-stats (addedLastMonth), analytics-overviews-friends/routes/usage, line-accounts-stats, musubo-existing-tenant, rich-menus, support-marks
    const fStats2 = await getFriendStats(db, { allowedAccountIds: ['acc2'], includeUnassigned: false });
    expect(fStats2.total).toBe(3);
    expect(fStats2.addedThisMonth).toBe(2);
    expect(fStats2.addedLastMonth).toBe(1);

    const ov2 = await getDashboardOverview(db, 'last30', { allowedAccountIds: ['acc2'], includeUnassigned: false });
    expect(ov2.friends.total).toBe(3);
    expect(ov2.operations.funnelAlerts).toBe(0);

    await ins(db, 'mileage_ledger', {
      id: 'ml-holder2',
      program_id: 'default',
      beneficiary_friend_id: holder2,
      beneficiary_user_id: null,
      entry_type: 'grant',
      status: 'available',
      amount: 10,
      reason: '内部保持行確認',
      source: 'system',
      metadata: '{}',
      occurred_at: nowIso,
      created_at: nowIso,
    });
    const mh2 = await getMileageAdminHistory(db, { accountId: 'acc2', visibleAccountIds: ['acc2'] });
    expect(mh2.items).toHaveLength(0);
    expect(mh2.pagination.total).toBe(0);

    const friendsOv2 = await getAnalyticsFriendsOverview(db, {
      lineAccountId: 'acc2',
      from: '2026-01-01T00:00:00.000Z',
      toExclusive: '2030-01-01T00:00:00.000Z',
      fromDate: '2026-01-01',
      toDate: '2029-12-31',
      timeZone: 'Asia/Tokyo',
    });
    expect(friendsOv2.data.metrics.currentFriends.value).toBe(3);

    const routesOv2 = await getAnalyticsRoutesOverview(db, {
      lineAccountId: 'acc2',
      from: '2026-01-01T00:00:00.000Z',
      toExclusive: '2030-01-01T00:00:00.000Z',
      fromDate: '2026-01-01',
      toDate: '2029-12-31',
      timeZone: 'Asia/Tokyo',
    });
    expect(routesOv2.data.routes.find((r) => r.refCode === 'route-c')?.currentFriends.value).toBe(3);

    const usageOv2 = await getAnalyticsUsageOverview(db, {
      lineAccountId: 'acc2',
      from: '2026-01-01T00:00:00.000Z',
      toExclusive: '2030-01-01T00:00:00.000Z',
      fromDate: '2026-01-01',
      toDate: '2029-12-31',
      timeZone: 'Asia/Tokyo',
      dataCutoffAt: new Date(Date.parse(nowIso) + 60_000).toISOString(),
    });
    expect(usageOv2.data.features.find((f) => f.featureId === 'support_marks')?.activity.value).toBe(3);

    const laStats = await getLineAccountListStats(db, ['acc2']);
    expect(laStats['acc2']?.friendCount).toBe(3);

    const switchPlan = await planExistingTenantMusuboSwitch(db, {
      tenantId: 't_switch',
      interval: 'month',
      snapshot: {
        sourceConditionId: 'normal',
        sourceVersion: 1,
        internalName: '通常条件',
        appliedAt: '2026-12-30',
        trialPeriod: NORMAL_MUSUBO_CONDITION.trialPeriod,
        lineBasicDiscountPercent: 0,
        discountEndsOn: null,
        schedule: NORMAL_MUSUBO_CONDITION.schedule,
      },
    });
    expect(switchPlan.ok && switchPlan.plan.lines[0]?.friendCountExcludingBlocked).toBe(3);

    await ins(db, 'rich_menu_groups', {
      id: 'rmg-high',
      account_id: 'acc2',
      name: '優先メニュー',
      chat_bar_text: 'メニュー',
      size: 'large',
      status: 'published',
      is_default_for_all: 0,
      targeting_enabled: 1,
      targeting_priority: 1,
      targeting_condition: JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-acc2' }] }),
    });
    await ins(db, 'rich_menu_groups', {
      id: 'rmg-def',
      account_id: 'acc2',
      name: '既定メニュー',
      chat_bar_text: 'メニュー',
      size: 'large',
      status: 'published',
      is_default_for_all: 1,
      targeting_enabled: 1,
      targeting_priority: 2,
      targeting_condition: JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-acc2' }] }),
    });
    const rmStats = await getRichMenuAudienceStats(db, 'acc2', '2026-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z');
    expect(rmStats.find((g) => g.groupId === 'rmg-def')?.currentAudience).toBe(3);

    const rmImpact = await getRichMenuDeleteImpact(db, 'rmg-def');
    expect(rmImpact?.currentAudience.value).toBe(3);

    const rmListRes = await app.request('http://localhost/api/rich-menu-groups?accountId=acc2');
    const rmListJson = (await rmListRes.json()) as {
      data: Array<{ id: string; audienceCount: number | null }> | { items: Array<{ id: string; audienceCount: number | null }> };
    };
    const rmListItems = Array.isArray(rmListJson.data) ? rmListJson.data : rmListJson.data.items;
    expect(rmListItems.find((g) => g.id === 'rmg-def')?.audienceCount).toBe(3);

    const rmTargetsRes = await app.request('http://localhost/api/rich-menu-groups/rmg-def/preview-targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const rmTargetsJson = (await rmTargetsRes.json()) as {
      data: { matched: { value: number }; overlap: { value: number } };
    };
    expect(rmTargetsJson.data.matched.value).toBe(3);
    expect(rmTargetsJson.data.overlap.value).toBe(3);

    const rmPreviewRes = await app.request('http://localhost/api/rich-menu-groups/rmg-def/audience-summary');
    const rmPreviewJson = (await rmPreviewRes.json()) as {
      data: { total: { value: number }; targeted: { value: number }; excluded: { value: number } };
    };
    expect(rmPreviewJson.data.total.value).toBe(3);
    expect(rmPreviewJson.data.targeted.value).toBe(3);
    expect(rmPreviewJson.data.excluded.value).toBe(3);

    const smUsage = await getSupportMarksWithUsage(db, { tenantId: 't1', lineAccountId: 'acc2' });
    expect(smUsage.find((m) => m.id === 'sm-acc2')?.friend_count).toBe(3);

    // Broadcast previews, preflight countAudience, scheduled count, personalized send, simulation, purpose, HQ, dedup
    await ins(db, 'broadcasts', {
      id: 'bc-all',
      title: '全員配信',
      message_type: 'text',
      message_content: '{{name}}さんへ',
      target_type: 'all',
      line_account_id: 'acc2',
      status: 'draft',
    });
    await ins(db, 'broadcasts', {
      id: 'bc-tag',
      title: 'タグ配信',
      message_type: 'text',
      message_content: '{{name}}さんへ',
      target_type: 'tag',
      target_tag_id: 'tag-acc2',
      line_account_id: 'acc2',
      status: 'draft',
    });
    await ins(db, 'broadcasts', {
      id: 'bc-send-api',
      title: 'API送信配信',
      message_type: 'text',
      message_content: '{{name}}さんへ',
      target_type: 'all',
      line_account_id: 'acc2',
      status: 'draft',
    });
    await ins(db, 'broadcasts', {
      id: 'bc-sim',
      title: '模擬配信',
      message_type: 'text',
      message_content: 'テスト',
      target_type: 'all',
      line_account_id: 'acc2',
      status: 'draft',
      lock_version: 1,
    });
    await ins(db, 'broadcast_execution_contexts', {
      broadcast_id: 'bc-sim',
      account_id: 'acc2',
      purpose: 'marketing',
      execution_mode: 'simulation',
      created_via: 'manual',
      created_by: STAFF.id,
      state: 'draft',
      request_key: 'rk1',
      request_fingerprint: 'rf1',
    });

    expect((await countAudience(db, { targetType: 'all', lineAccountId: 'acc2' })).total).toBe(3);
    expect((await getBroadcastAudiencePreview(db, { target_type: 'all', line_account_id: 'acc2' } as Broadcast)).count).toBe(3);
    expect(
      (await getBroadcastAudiencePreview(db, { target_type: 'tag', target_tag_id: 'tag-acc2', line_account_id: 'acc2' } as Broadcast)).count,
    ).toBe(3);
    expect(await countScheduledRecipients(db, { id: 'bc-all', target_type: 'all', line_account_id: 'acc2' } as Broadcast, 'acc2')).toBe(3);

    const bcReadAll = await app.request('http://localhost/api/broadcasts/bc-all/preview-count');
    expect(((await bcReadAll.json()) as { data: { count: number } }).data.count).toBe(3);
    const bcReadTag = await app.request('http://localhost/api/broadcasts/bc-tag/preview-count');
    expect(((await bcReadTag.json()) as { data: { count: number } }).data.count).toBe(3);
    expect((await abAudience(db, 'bc-tag')).ids).toHaveLength(3);

    const sentPersonalized = await processBroadcastSend(
      db,
      {
        pushMessage: async () => ({ requestId: 'r1' }),
        broadcastMessage: async () => ({ requestId: 'r1' }),
        multicastMessage: async () => ({ requestId: 'r1' }),
      } as never,
      'bc-all',
    );
    expect(sentPersonalized.total_count).toBe(3);

    const sendApiRes = await app.request('http://localhost/api/broadcasts/bc-send-api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(sendApiRes.status).toBe(202);
    expect(((await sendApiRes.json()) as { data: { totalCount: number } }).data.totalCount).toBe(3);

    const simPrev = await simulationPreview(db, 'bc-sim');
    expect(simPrev.matched).toBe(3);
    expect(simPrev.recipients).toBe(3);

    const purposeRes = await app.request('http://localhost/api/delivery-purposes/preview?account_id=acc2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purpose: 'marketing' }),
    });
    expect(((await purposeRes.json()) as { data: { recipients: number } }).data.recipients).toBe(3);

    const hqCount = await countHqAudience(db, 'acc2', { operator: 'AND', rules: [] });
    expect(hqCount.count).toBe(3);

    await ins(db, 'account_settings', {
      line_account_id: 'acc2',
      key: 'test_recipients',
      value: JSON.stringify(['c1', holder2]),
    });
    await expect(hqTestRecipientPreview(db, 't1', 'acc2')).rejects.toThrow();

    const dedup = await computeDedupBroadcastPreview(db, ['acc2'], ['acc2'], null);
    expect(dedup.totalSelected).toBe(3);
    expect(dedup.uniqueRecipients).toBe(3);

    // Scenario subscribed/steps & Reminder draft all 8 branches
    await ins(db, 'scenarios', { id: 'sc2', name: 'シナリオ2', trigger_type: 'manual', line_account_id: 'acc2', delivery_mode: 'relative', is_active: 1 });
    await ins(db, 'scenario_steps', { id: 'scs2', scenario_id: 'sc2', step_order: 1, delay_minutes: 5, message_type: 'text', message_content: 'step' });
    await ins(db, 'friend_scenarios', { id: 'fs-c1', friend_id: 'c1', scenario_id: 'sc2', status: 'active', current_step_order: 1 });
    await ins(db, 'friend_scenarios', { id: 'fs-h2', friend_id: holder2, scenario_id: 'sc2', status: 'active', current_step_order: 1 });
    const sc2Sim = await simulateScenario(db, { scenarioId: 'sc2', lineAccountId: 'acc2' });
    expect(sc2Sim.audience.accountTotal).toBe(3);
    expect(sc2Sim.audience.matched).toBe(3);
    expect(sc2Sim.audience.alreadySubscribed).toBe(1);
    expect(sc2Sim.steps[0]?.targetCount).toBe(3);

    const remCond = { operator: 'AND' as const, rules: [{ type: 'is_following' as const, value: true }] };
    expect((await countReminderAudience(db, { lineAccountId: 'acc2', targetTagId: 'tag-acc2', targetCondition: null } as never)).matched).toBe(3);
    expect((await countReminderAudience(db, { lineAccountId: 'acc2', targetTagId: null, targetCondition: null } as never)).matched).toBe(3);
    expect((await countReminderAudienceByCondition(db, 'acc2', remCond as never)).matched).toBe(3);
    expect(await sampleReminderAudience(db, { lineAccountId: 'acc2', targetTagId: null, targetCondition: remCond } as never)).toHaveLength(3);
    expect(await sampleReminderAudience(db, { lineAccountId: 'acc2', targetTagId: 'tag-acc2', targetCondition: null } as never)).toHaveLength(3);
    expect(await sampleReminderAudience(db, { lineAccountId: 'acc2', targetTagId: null, targetCondition: null } as never)).toHaveLength(3);
    const remEmpty = await countBookingEmptyAudience(db, {
      lineAccountId: 'acc2',
      targetTagId: null,
      targetCondition: null,
      steps: [{ templateId: null, messageContent: '{{reservation_datetime}}' }],
    } as never);
    expect(remEmpty.empty).toBe(3);

    // Friends count (scoped & unscoped), ref-stats, liff entry-routes, line-accounts summary, duplicates, health migration, restaurant stores
    const cntAcc2 = await app.request('http://localhost/api/friends/count?lineAccountId=acc2');
    expect(((await cntAcc2.json()) as { data: { count: number } }).data.count).toBe(3);
    const cntAll = await app.request('http://localhost/api/friends/count');
    expect(((await cntAll.json()) as { data: { count: number } }).data.count).toBe(9); // acc1(3) + acc2(3) + acc_clean(3)

    const refStatsRes = await app.request('http://localhost/api/friends/ref-stats?lineAccountId=acc2');
    const refStatsJson = (await refStatsRes.json()) as { data: { totalWithRef: number; routes: Array<{ friendCount: number }> } };
    expect(refStatsJson.data.totalWithRef).toBe(3);
    expect(refStatsJson.data.routes[0]?.friendCount).toBe(3);

    const liffStats2 = await app.request('http://localhost/api/analytics/ref-summary?lineAccountId=acc2');
    const liffStats2Json = (await liffStats2.json()) as {
      data: { totalFriends: number; friendsWithRef: number; routes: Array<{ refCode: string; friendCount: number }> };
    };
    expect(liffStats2Json.data.totalFriends).toBe(3);
    expect(liffStats2Json.data.friendsWithRef).toBe(3);
    expect(liffStats2Json.data.routes.find((r) => r.refCode === 'route-c')?.friendCount).toBe(3);

    const liffRefFriends = await app.request('http://localhost/api/analytics/ref/route-c?lineAccountId=acc2');
    expect(((await liffRefFriends.json()) as { data: { friends: unknown[] } }).data.friends).toHaveLength(3);

    const laSummary = await app.request('http://localhost/api/line-accounts/summary');
    expect(((await laSummary.json()) as { data: { uniqueFriendCount: number } }).data.uniqueFriendCount).toBe(9);

    _resetCacheForTest();
    const dupStats = await computeDuplicatesStats(db, { accountIds: ['acc1', 'acc2'], forceRefresh: true });
    expect(dupStats.total_following).toBe(6);
    expect(dupStats.duplicate_groups).toBe(0);
    expect(dupStats.per_account.find((a) => a.account_id === 'acc2')?.friends).toBe(3);
    expect(dupStats.pairwise_overlap).toHaveLength(0);

    const migRes = await app.request('http://localhost/api/accounts/acc2/migrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toAccountId: 'acc1' }),
    });
    expect(migRes.status).toBe(201);
    const migRows = await db
      .prepare("SELECT total_count FROM account_migrations WHERE from_account_id = 'acc2'")
      .first<{ total_count: number }>();
    expect(migRows?.total_count).toBe(3);

    await ins(db, 'rt_stores', { id: 'rs2', organization_id: 'org1', line_account_id: 'acc2', name: '飲食2号店', code: 'S2' });
    const rtStoresRes = await app.request('http://localhost/api/restaurant-test/stores?account_id=acc2');
    const rtStoresJson = (await rtStoresRes.json()) as { data: { stores: Array<{ id: string; friend_count: number }> } };
    expect(rtStoresJson.data.stores.find((s) => s.id === 'rs2')?.friend_count).toBe(3);

    // EC identity recovery (detect + recover both branches)
    await ins(db, 'ec_connectors', {
      id: 'ecc2',
      line_account_id: 'acc2',
      provider: 'shopify',
      shop_domain: 'shop2.example',
      identity_rules_json: '["verified_email"]',
      status: 'connected',
    });
    await ins(db, 'ec_events', {
      id: 'ece-detect',
      external_event_id: 'ext-detect',
      line_account_id: 'acc2',
      source: 'shopify',
      event_type: 'order.paid',
      customer_id: 'cust-1',
      line_user_id: holder2,
      status: 'identity_pending',
      payload: JSON.stringify({ occurred_at: nowIso }),
      received_at: nowIso,
    });
    const detected = await detectEcIdentityCandidates(
      db,
      'ece-detect',
      {
        customer_id: 'cust-1',
        customer_identity: { email: 'dup@c.example', email_verified: true },
      } as never,
      'acc2',
    );
    expect(detected).toBe(0);

    await ins(db, 'identity_candidates', {
      id: 'ic-h2',
      tenant_id: 't1',
      kind: 'ec_member',
      status: 'linked',
      version: 2,
      confidence_score: 90,
      detector_version: 'v1',
      left_subject_kind: 'ec_event',
      left_subject_id: 'ece-linked',
      left_line_account_id: 'acc2',
      left_shop_key: 'shop2.example',
      left_snapshot_json: '{}',
      right_subject_kind: 'friend',
      right_subject_id: holder2,
      right_line_account_id: 'acc2',
      right_snapshot_json: '{}',
      source_key: 'shopify',
      external_customer_id: 'cust-linked',
      evidence_fingerprint: 'fp1',
      evidence_json: '[]',
      impact_json: '{}',
      detected_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    });
    await ins(db, 'identity_candidate_decisions', {
      id: 'icd-h2',
      candidate_id: 'ic-h2',
      candidate_version: 2,
      from_status: 'pending',
      to_status: 'linked',
      actor_staff_id: STAFF.id,
      actor_name: STAFF.name,
      reason: 'test',
      evidence_fingerprint: 'fp1',
      impact_snapshot_json: '{}',
      reprocess_scope_json: '{"mode":"non_delivery_actions"}',
      decided_at: nowIso,
    });
    await ins(db, 'ec_identity_links', {
      id: 'ecil-h2',
      tenant_id: 't1',
      source_key: 'shopify',
      shop_key: 'shop2.example',
      line_account_id: 'acc2',
      external_customer_id: 'cust-linked',
      friend_id: holder2,
      candidate_id: 'ic-h2',
      linked_at: nowIso,
      unlinked_at: null,
    });
    await ins(db, 'ec_events', {
      id: 'ece-linked',
      external_event_id: 'ext-linked',
      line_account_id: 'acc2',
      source: 'shopify',
      event_type: 'order.paid',
      customer_id: 'cust-linked',
      line_user_id: null,
      status: 'identity_pending',
      payload: JSON.stringify({ occurred_at: nowIso }),
      received_at: nowIso,
    });
    const recovered = await recoverEcIdentityPending(db, nowIso);
    expect(recovered).toBe(0);

    // UID migration execute (source #39, selectTarget #40, pair #41) & CSV import execute (#46, #47, #48)
    await ins(db, 'uid_migration_runs', {
      id: 'umr-c',
      from_account_id: 'acc2',
      to_account_id: 'acc_clean',
      purpose: 'test',
      source_kind: 'manual',
      status: 'ready',
      total_count: 3,
      auto_count: 0,
      review_count: 3,
      unmatched_count: 0,
      conflict_count: 0,
      created_by: 'other-owner',
      created_at: nowIso,
    });
    // Item 1: decision='create', old_friend_id=holder2, new_uid='U-clean1' (existing in acc_clean) -> #39 prevents mutating new_friend_id
    await ins(db, 'uid_migration_items', {
      id: 'umi-source',
      run_id: 'umr-c',
      old_uid: holder2,
      new_uid: 'U-clean1',
      old_friend_id: holder2,
      new_friend_id: null,
      evidence_type: 'manual',
      evidence_json: '{}',
      classification: 'review',
      decision: 'create',
      result: 'pending',
      created_at: nowIso,
      updated_at: nowIso,
    });
    // Item 2: decision='create', old_friend_id='c1', new_uid=deletedCustomerId('acc_clean') -> #40 ignores internal target and creates a fresh friend instead
    await ins(db, 'friends', {
      id: deletedCustomerId('acc_clean'),
      line_user_id: deletedCustomerId('acc_clean'),
      display_name: '削除済みのお客さま',
      line_account_id: 'acc_clean',
      is_following: 0,
      is_hidden: 1,
    });
    await ins(db, 'uid_migration_items', {
      id: 'umi-target',
      run_id: 'umr-c',
      old_uid: 'U-c1',
      new_uid: deletedCustomerId('acc_clean'),
      old_friend_id: 'c1',
      new_friend_id: null,
      evidence_type: 'manual',
      evidence_json: '{}',
      classification: 'review',
      decision: 'create',
      result: 'pending',
      created_at: nowIso,
      updated_at: nowIso,
    });
    // Item 3: decision='link', old_friend_id=holder2, new_friend_id='clean2' -> #41 rejects linking internal row
    await ins(db, 'uid_migration_items', {
      id: 'umi-pair',
      run_id: 'umr-c',
      old_uid: holder2,
      new_uid: 'U-clean2',
      old_friend_id: holder2,
      new_friend_id: 'clean2',
      evidence_type: 'manual',
      evidence_json: '{}',
      classification: 'review',
      decision: 'link',
      result: 'pending',
      created_at: nowIso,
      updated_at: nowIso,
    });

    const umExec = await app.request('http://localhost/api/friends/migrations/umr-c/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(umExec.status).toBe(200);
    const umiSource = await db
      .prepare("SELECT result, new_friend_id FROM uid_migration_items WHERE id = 'umi-source'")
      .first<{ result: string; new_friend_id: string | null }>();
    expect(umiSource?.result).toBe('failed');
    expect(umiSource?.new_friend_id).toBeNull();

    const umiTarget = await db
      .prepare("SELECT result, new_friend_id FROM uid_migration_items WHERE id = 'umi-target'")
      .first<{ result: string; new_friend_id: string | null }>();
    expect(umiTarget?.result).toBe('failed');
    expect(umiTarget?.new_friend_id).toBeNull();

    const umiPair = await db
      .prepare("SELECT result FROM uid_migration_items WHERE id = 'umi-pair'")
      .first<{ result: string }>();
    expect(umiPair?.result).toBe('failed');

    // CSV import execute with pre-previewed 'update' job targeting holder2 (exercises #46 UPDATE friends, #47 DELETE field, #48 INSERT field)
    await ins(db, 'friend_fields', { id: 'ff-del2', field_key: 'del_memo', name: '消去欄', type: 'text', default_value: '', is_personal: 0 });
    await ins(db, 'friend_field_scopes', { field_id: 'ff-del2', tenant_id: 't1', line_account_id: 'acc2', created_at: nowIso });
    await ins(db, 'friend_field_values', { friend_id: holder2, field_id: 'ff-del2', value: 'keep-internal' });

    await ins(db, 'friend_import_jobs', {
      id: 'fij-c',
      line_account_id: 'acc2',
      source_filename: 'upd.csv',
      source_checksum: 'chk-upd',
      rows_json: '[]',
      result_json: JSON.stringify({
        summary: { add: 0, update: 1, unchanged: 0, conflict: 0, error: 0 },
        rows: [
          {
            lineUid: holder2,
            kind: 'update',
            reason: null,
            values: {
              displayName: '改ざん名',
              realName: '改ざん本名',
              systemDisplayName: null,
              friendFields: { del_memo: null, memo2: '挿入試行' },
            },
          },
        ],
      }),
      status: 'previewed',
      total_count: 1,
      add_count: 0,
      update_count: 1,
      unchanged_count: 0,
      conflict_count: 0,
      error_count: 0,
      created_by: STAFF.id,
      created_by_name: STAFF.name,
      created_at: nowIso,
    });
    const impExec = await app.request('http://localhost/api/friends/imports/fij-c/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(impExec.status).toBe(200);

    const holder2After = await db
      .prepare('SELECT display_name FROM friends WHERE id = ?')
      .bind(holder2)
      .first<{ display_name: string }>();
    expect(holder2After?.display_name).toBe('削除済みのお客さま');

    const delFieldStillThere = await db
      .prepare("SELECT value FROM friend_field_values WHERE friend_id = ? AND field_id = 'ff-del2'")
      .bind(holder2)
      .first<{ value: string }>();
    expect(delFieldStillThere?.value).toBe('keep-internal');

    const insFieldBlocked = await db
      .prepare("SELECT value FROM friend_field_values WHERE friend_id = ? AND field_id = 'ff-acc2'")
      .bind(holder2)
      .first<{ value: string }>();
    expect(insFieldBlocked).toBeNull();
  });
});
