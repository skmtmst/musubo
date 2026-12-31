import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import { canonicalAllergyOptions } from '@line-crm/shared';
import { jstCalendar as japanCalendar } from '@line-crm/shared';
import { personalDataRetention } from './personal-data-retention.js';
import { sqlIdSet } from '@line-crm/db/id-queries';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono } from 'hono';
import {
  getLinkBaseUrl,
  setLinkBaseUrl,
  getTrackedLinkBaseUrl,
  setTrackedLinkBaseUrl,
} from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { TEST_STAFF_FRIENDS_KEY, testFriendsOffDuty, testFriendTakenByOther, testRecipientIds, testSelfFriend, testStaffFriends } from '../services/operator-friend.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { getVersionedAccountSetting, saveVersionedAccountSetting } from '@line-crm/db';
import {accountCustomerLook, CUSTOMER_LOOK_KEY} from '../services/customer-look.js';
import {customerLookError, resolveCustomerLook} from '@line-crm/shared';
import { validateAllergyValues } from '@line-crm/shared';
import { ALLERGY_OPTIONS_KEY, accountAllergyOptions } from '../services/allergy-options.js';
import { fail } from '../lib/fail.js';
import { readSetupPrecheck, readHotelStayTimes } from '@line-crm/shared';
import { isHotelAccount } from '../services/hotel-account.js';
import { SETUP_PRECHECK_SETTING_KEY, accountSetupPrecheck, hotelStayTimes, saveHotelStayTimes } from '../services/setup-precheck.js';
const accountSettings = new Hono<Env>();
accountSettings.route('/', personalDataRetention);
accountSettings.put('/api/account-settings/customer-look',requireRole('owner','admin'),inputJsonBoundary(),async c=>{
 const body=await c.req.json<{accountId?:unknown;expectedVersion?:unknown;look?:unknown}>();
 if (typeof body.accountId !== 'string' || !body.accountId || typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion) || body.expectedVersion < 0) return c.json({success:false,error:'店と確認した版を指定してください'},422);
 if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[body.accountId])) return c.json({success:false,error:'権限がありません'},403);
 const error=customerLookError(body.look);if(error)return c.json({success:false,error},422);
 const result=await saveVersionedAccountSetting(c.env.DB,{accountId:body.accountId,key:CUSTOMER_LOOK_KEY,expectedVersion:body.expectedVersion,data:resolveCustomerLook(body.look)});
 if(result.status==='conflict')return c.json({success:false,code:'SAVE_CONFLICT',error:'ほかの人が保存しました。最新の設定を読み直してください。'},409);
 return c.json({success:true,data:{version:result.setting.version,look:result.setting.data}});
});
accountSettings.get('/api/account-settings/customer-look',requireRole('owner','admin','staff'),async c=>{
 const accountId=c.req.query('accountId');
 if (!accountId) return c.json({success:false,error:'店を選んでください'},400);
 if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[accountId])) return c.json({success:false,error:'権限がありません'},403);
 return c.json({success:true,data:await accountCustomerLook(c.env.DB,accountId)});
});
const MAX_TEST_RECIPIENTS = 90;

// はじめにやることの「事前確認」（使うものを4つ）。読むのは担当者も、保存はオーナー・管理者。
accountSettings.get('/api/account-settings/setup-precheck', requireRole('owner','admin','staff'), async c => {
  const accountId=c.req.query('accountId');
  if (!accountId) return inputError(c,{success:false,error:'お店を選んでください'},400,['accountId']);
  if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[accountId])) return c.json({success:false,error:'このお店の設定は読めません'},403);
  return c.json({success:true,data:await accountSetupPrecheck(c.env.DB,accountId)});
});
accountSettings.put('/api/account-settings/setup-precheck', requireRole('owner','admin'), inputJsonBoundary(), async c => {
  const body=await c.req.json<{accountId?:unknown;expectedVersion?:unknown;answers?:unknown}>();
  if (typeof body.accountId !== 'string' || !body.accountId || typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion) || body.expectedVersion < 0) return inputError(c,{success:false,error:'お店と保存した版を確認してください'},400,['accountId','expectedVersion']);
  if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[body.accountId])) return c.json({success:false,error:'このお店の設定は変えられません'},403);
  const answers=readSetupPrecheck(body.answers);
  if (!answers) return inputError(c,{success:false,error:'4つの質問すべてに答えてください'},422,['answers']);
  const result=await saveVersionedAccountSetting(c.env.DB,{accountId:body.accountId,key:SETUP_PRECHECK_SETTING_KEY,expectedVersion:body.expectedVersion,data:answers});
  if (result.status==='conflict') return c.json({success:false,code:'SAVE_CONFLICT',error:'ほかの人が先に保存しました。最新の答えを読み直してください。'},409);
  return c.json({success:true,data:{version:result.setting.version,answers:result.setting.data}});
});

// ホテルのチェックイン・チェックアウトの時刻。はじめの設定の答えと同じ1か所を読み書きする。
accountSettings.get('/api/account-settings/hotel-stay-times', requireRole('owner','admin','staff'), async c => {
  const accountId=c.req.query('accountId');
  if (!accountId) return inputError(c,{success:false,error:'お店を選んでください'},400,['accountId']);
  if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[accountId]) || !await isHotelAccount(c.env.DB,accountId)) return c.json({success:false,error:'not_found'},404);
  return c.json({success:true,data:await hotelStayTimes(c.env.DB,accountId)});
});
accountSettings.put('/api/account-settings/hotel-stay-times', requireRole('owner','admin'), inputJsonBoundary(), async c => {
  const body=await c.req.json<{accountId?:unknown;checkIn?:unknown;checkOut?:unknown}>();
  if (typeof body.accountId !== 'string' || !body.accountId) return inputError(c,{success:false,error:'お店を選んでください'},400,['accountId']);
  if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[body.accountId]) || !await isHotelAccount(c.env.DB,body.accountId)) return c.json({success:false,error:'not_found'},404);
  const times=readHotelStayTimes(body);
  if (!times) return inputError(c,{success:false,error:'チェックインとチェックアウトの時刻を、15分きざみで入れてください'},422,['checkIn','checkOut']);
  return c.json({success:true,data:await saveHotelStayTimes(c.env.DB,body.accountId,times)});
});

accountSettings.get('/api/account-settings/allergy-options', requireRole('owner','admin','staff'), async c => {
  const accountId=c.req.query('accountId');
  if (!accountId) return inputError(c,{success:false,error:'お店を選んでください'},400,['accountId']);
  if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[accountId])) return c.json({success:false,error:'このお店の設定は読めません'},403);
  return c.json({success:true,data:await accountAllergyOptions(c.env.DB,accountId)});
});
accountSettings.put('/api/account-settings/allergy-options', requireRole('owner','admin'), inputJsonBoundary(), async c => {
  const body=await c.req.json<{accountId?:string;expectedVersion?:number;options?:unknown}>();
  if (!body.accountId || !Number.isInteger(body.expectedVersion) || Number(body.expectedVersion)<0) return inputError(c,{success:false,error:'お店と保存した版を確認してください'},400,['accountId','expectedVersion']);
  if (!await canAccessAllLineAccounts(c.env.DB,c.get('staff'),[body.accountId])) return c.json({success:false,error:'このお店の設定は変えられません'},403);
  if (!Array.isArray(body.options)) return inputError(c,{success:false,error:'選択肢を確認してください'},422,['options']);
  // 今の候補は、前の決まりで保存できた長い物も断らない（変えていない候補で保存できなくしない）。
  const current=await getVersionedAccountSetting<string[]>(c.env.DB,body.accountId,ALLERGY_OPTIONS_KEY);
  const checked=validateAllergyValues(body.options,{keep:current?.data});
  if (!checked.ok) return inputError(c,{success:false,error:checked.error},422,['options']);
  const result=await saveVersionedAccountSetting(c.env.DB,{accountId:body.accountId,key:ALLERGY_OPTIONS_KEY,expectedVersion:body.expectedVersion!,data:canonicalAllergyOptions(checked.values)});
  return result.status==='conflict' ? c.json({success:false,code:'SAVE_CONFLICT',error:'ほかの人が先に保存しました',data:result.current},409) : c.json({success:true,data:{version:result.setting.version,options:result.setting.data}});
});

// GET /api/account-settings/test-recipients?accountId=xxx
accountSettings.get('/api/account-settings/test-recipients', async (c) => {
  const accountId = c.req.query('accountId');
  if (!accountId) return fail(c, 400, 'ACCOUNT_ID_REQUIRED');
  if (!(await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [accountId]))) {
    return fail(c, 403, 'FORBIDDEN');
  }

  const row = await c.env.DB.prepare(
    `SELECT value, confirmation_revision FROM account_settings WHERE line_account_id = ? AND key = 'test_recipients'`
  ).bind(accountId).first<{ value: string; confirmation_revision: number }>();

  const friendIds: string[] = row ? JSON.parse(row.value) : [];
  // 操作している本人の LINE。分からない時は null にし、画面は本人と言い切らない。
  const staffId = c.get('staff')?.id;
  const self = staffId ? await testSelfFriend(c.env.DB, staffId, accountId) : null;

  // だれがどの友だちかの組は、登録を変えられる人にだけ返す。
  const role = c.get('staff')?.role;
  const staffFriends = role === 'owner' || role === 'admin' ? await testStaffFriends(c.env.DB, accountId) : undefined;

  // 止めた・削除した人と、この店の担当から外れた人の LINE が残っていたら、画面で気づいて外せるようにする。
  const leftFriendIds = staffFriends ? await testFriendsOffDuty(c.env.DB, accountId, c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID, friendIds) : [];

  if (friendIds.length === 0) {
    return c.json({ success: true, data: [], self, staffFriends, operatorId: staffId ?? null, confirmationRevision: row?.confirmation_revision ?? 0 });
  }
  const placeholders = sqlIdSet(friendIds).sql;
  const friends = await c.env.DB.prepare(
    `SELECT id, display_name, picture_url, is_following FROM friends WHERE line_account_id = ? AND id IN (${placeholders}) AND ${liveCustomerCondition('friends')}`
  ).bind(accountId, ...sqlIdSet(friendIds).binds).all<{ id: string; display_name: string; picture_url: string | null; is_following: number }>();
  const inOrder = friends.results.sort((a, b) => friendIds.indexOf(a.id) - friendIds.indexOf(b.id));

  return c.json({
    success: true,
    confirmationRevision: row?.confirmation_revision ?? 0,
    self,
    staffFriends,
    leftFriendIds,
    operatorId: staffId ?? null,
    // 保存した順のまま返す。読んで書き戻しても、先頭の人が入れ替わらないようにする。
    data: inOrder.filter((f) => f.is_following).map(f => ({
      id: f.id,
      displayName: f.display_name,
      pictureUrl: f.picture_url,
    })),
    // 登録したあとでブロックした人。黙って消さず、届かないことを画面で伝えて外せるようにする。
    unreachable: inOrder.filter((f) => !f.is_following).map((f) => ({ id: f.id, displayName: f.display_name })),
  });
});

// GET /api/account-settings/test-recipient-login-users?accountId=xxx
//
// LINE連携済みのログインユーザーを、テスト送信先の候補として返す。
// staff_membersはログイン権限、friendsは実際のLINE送信先なので、
// line_user_idで両方が一致する有効な行だけを候補にする。
accountSettings.get('/api/account-settings/test-recipient-login-users', async (c) => {
  const accountId = c.req.query('accountId');
  if (!accountId) return fail(c, 400, 'ACCOUNT_ID_REQUIRED');
  if (!(await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [accountId]))) {
    return fail(c, 403, 'FORBIDDEN');
  }
  const tenantId = c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID;

  const result = await c.env.DB.prepare(
    `WITH scope(account_id, tenant_id, default_tenant_id) AS (VALUES (?, ?, ?)),
     candidates AS (
       SELECT f.id, sm.id AS staff_id, COALESCE(NULLIF(f.display_name, ''), sm.name) AS display_name,
              f.picture_url, sm.name AS staff_name, sm.created_at AS staff_created_at,
              CASE WHEN f.line_account_id = scope.account_id THEN 1 ELSE 0 END AS same_account,
              ROW_NUMBER() OVER (PARTITION BY sm.id ORDER BY f.line_account_id IS NULL, f.line_account_id, f.id) AS candidate_rank
         FROM scope
         JOIN staff_members sm ON COALESCE(sm.tenant_id, scope.default_tenant_id) = scope.tenant_id
         JOIN friends f ON f.line_platform_user_id = sm.line_user_id
         LEFT JOIN line_accounts friend_owner ON friend_owner.id = f.line_account_id
        WHERE sm.is_active = 1 AND f.is_following = 1
          AND (COALESCE(sm.account_scope, 'all') = 'all'
               OR sm.assigned_line_account_id = scope.account_id
               OR EXISTS (
                 SELECT 1 FROM staff_account_scopes sas
                  WHERE sas.staff_id = sm.id
                    AND sas.line_account_id = scope.account_id
               ))
          AND (f.line_account_id IS NULL OR friend_owner.id IS NOT NULL)
          AND COALESCE(friend_owner.tenant_id, scope.default_tenant_id) = scope.tenant_id
          AND (f.line_account_id = scope.account_id OR NOT EXISTS (
            SELECT 1 FROM friends scoped
             WHERE scoped.line_platform_user_id = sm.line_user_id
               AND scoped.line_account_id = scope.account_id
          ))
     )
     SELECT id, staff_id, display_name, picture_url, staff_name, same_account
       FROM candidates WHERE candidate_rank = 1 ORDER BY same_account DESC, staff_created_at ASC, id ASC`
  ).bind(accountId, tenantId, DEFAULT_TENANT_ID).all<{
    id: string;
    display_name: string | null;
    picture_url: string | null;
    staff_id: string;
    staff_name: string;
    same_account: number;
  }>();

  return c.json({
    success: true,
    data: result.results.map((row) => ({
      id: row.id,
      displayName: row.display_name || row.staff_name,
      pictureUrl: row.picture_url,
      staffId: row.staff_id,
      staffName: row.staff_name,
      sameAccount: row.same_account === 1,
    })),
  });
});

// PUT /api/account-settings/test-recipients
accountSettings.put('/api/account-settings/test-recipients', requireRole('owner', 'admin'), inputJsonBoundary({"accountId":["string"],"friendIds":["array"]}), async (c) => {
  const body = await c.req.json<{ accountId: string; friendIds: string[]; staffFriend?: { staffId: string; friendId: string }; expectedConfirmationRevision?: number }>();
  if (!body.accountId) return fail(c, 400, 'ACCOUNT_ID_REQUIRED', {}, ["accountId"]);
  if (!Array.isArray(body.friendIds)) {
    return inputError(c, { success: false, error: 'friendIds must be an array' }, 400, ["friendIds"]);
  }
  if (body.friendIds.length > MAX_TEST_RECIPIENTS) {
    return inputError(c, { success: false, error: `friendIds must contain at most ${MAX_TEST_RECIPIENTS} items` }, 400, ["friendIds"]);
  }
  if (body.friendIds.some((friendId) => typeof friendId !== 'string' || friendId.length === 0)) {
    return inputError(c, { success: false, error: 'friendIds must contain non-empty strings' }, 400, ["friendIds"]);
  }
  if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [body.accountId])) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }

  const uniqueFriendIds = [...new Set(body.friendIds)];
  if (uniqueFriendIds.length > 0) {
    const placeholders = sqlIdSet(uniqueFriendIds).sql;
    const matchingFriends = await c.env.DB.prepare(
      `SELECT id, is_following FROM friends WHERE line_account_id = ? AND id IN (${placeholders}) AND ${liveCustomerCondition('friends')}`
    ).bind(body.accountId, ...(uniqueFriendIds.length ? sqlIdSet(uniqueFriendIds).binds : [])).all<{ id: string; is_following: number }>();
    if (matchingFriends.results.length !== uniqueFriendIds.length) {
      return inputError(c, { success: false, error: 'One or more friendIds are invalid for this account' }, 400, ["accountId","friendIds"]);
    }
    // 前から入っている人は、外す操作のじゃまをしないようにそのまま通す。
    const registered = new Set(await testRecipientIds(c.env.DB, body.accountId));
    if (matchingFriends.results.some((friend) => !friend.is_following && !registered.has(friend.id))) {
      return inputError(c, { success: false, error: 'この友だちはLINEをブロックしているため、テストが届きません。ほかの友だちを選んでください' }, 400, ["friendIds"]);
    }
  }

  const expected = body.expectedConfirmationRevision ?? null;
  if (expected !== null && !Number.isInteger(expected)) return inputError(c, { success: false, error: 'expectedConfirmationRevision must be an integer' }, 400, ["expectedConfirmationRevision"]);
  const staffFriend = body.staffFriend;
  if (staffFriend !== undefined) {
    if (typeof staffFriend?.staffId !== 'string' || !uniqueFriendIds.includes(staffFriend.friendId)) {
      return inputError(c, { success: false, error: 'だれの LINE かを確かめられませんでした。選び直してください' }, 400, ["staffFriend"]);
    }
    const owner = await c.env.DB.prepare(`SELECT 1 FROM staff_members WHERE id = ? AND is_active = 1 AND COALESCE(tenant_id, ?) = ?`)
      .bind(staffFriend.staffId, DEFAULT_TENANT_ID, c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID).first();
    if (!owner) return inputError(c, { success: false, error: 'ユーザーが見つかりません。一覧を読み直してください' }, 400, ["staffFriend"]);
    if (await testFriendTakenByOther(c.env.DB, body.accountId, await testRecipientIds(c.env.DB, body.accountId), staffFriend, c.get('staff')?.tenantId ?? DEFAULT_TENANT_ID)) {
      return inputError(c, { success: false, error: 'このLINEは、ほかの人のものとして登録されています。本人のLINEを選んでください' }, 400, ["staffFriend"]);
    }
  }

  const id = crypto.randomUUID();
  const now = japanCalendar().toISOString().replace('Z', '+09:00');

  const saved = await c.env.DB.prepare(
    `INSERT INTO account_settings (id, line_account_id, key, value, created_at, updated_at)
     VALUES (?, ?, 'test_recipients', ?, ?, ?)
     ON CONFLICT (line_account_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, confirmation_revision = confirmation_revision + 1
      WHERE ? IS NULL OR confirmation_revision = ?`
  ).bind(id, body.accountId, JSON.stringify(uniqueFriendIds), now, now, expected, expected).run();
  if (expected !== null && saved.meta?.changes === 0) {
    return c.json({ success: false, error: 'ほかの人がテスト送信先を変えました。読み直してから、もう一度お試しください', code: 'VERSION_CONFLICT' }, 409);
  }

  // だれの LINE かの組は、テスト送信先に入っている人の分だけを残す。
  const pairs = uniqueFriendIds.length === 0 ? {} : Object.fromEntries(Object.entries(await testStaffFriends(c.env.DB, body.accountId)).filter(([, friendId]) => uniqueFriendIds.includes(friendId) && friendId !== staffFriend?.friendId));
  if (staffFriend) pairs[staffFriend.staffId] = staffFriend.friendId;
  await c.env.DB.prepare(
    `INSERT INTO account_settings (id, line_account_id, key, value, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (line_account_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(crypto.randomUUID(), body.accountId, TEST_STAFF_FRIENDS_KEY, JSON.stringify(pairs), now, now).run();

  return c.json({ success: true });
});

// ── link_base_url (global setting, stored under sentinel '__global__') ─────────


accountSettings.get('/api/account-settings/link-base-url', async (c) => {
  const value = await getLinkBaseUrl(c.env.DB, '__global__');
  return c.json({ success: true, data: value });
});

/**
 * PUT /api/account-settings/link-base-url
 * Body: { value: string }
 * - Empty string clears the setting.
 * - Must start with https:// (if non-empty).
 * - Trailing slash is stripped before saving.
 */
accountSettings.put('/api/account-settings/link-base-url', requireRole('owner'), inputJsonBoundary(), async (c) => {
  const body = await c.req
    .json<{ value?: string }>()
    .catch((): { value?: string } => ({}));
  const value = typeof body.value === 'string' ? body.value : '';

  try {
    await setLinkBaseUrl(c.env.DB, '__global__', value);
    return c.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Validation error';
    return inputError(c, { success: false, error: message }, 400, ["value"]);
  }
});

// 計測リンクの独自ドメインは /t/* を Worker へ向ける必要がある。未設定なら WORKER_URL を使う。

accountSettings.get('/api/account-settings/tracked-link-base-url', async (c) => {
  const value = await getTrackedLinkBaseUrl(c.env.DB, '__global__');
  return c.json({ success: true, data: value });
});

accountSettings.put('/api/account-settings/tracked-link-base-url', requireRole('owner'), inputJsonBoundary(), async (c) => {
  const body = await c.req
    .json<{ value?: string }>()
    .catch((): { value?: string } => ({}));
  const value = typeof body.value === 'string' ? body.value : '';

  try {
    await setTrackedLinkBaseUrl(c.env.DB, '__global__', value);
    return c.json({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Validation error';
    return inputError(c, { success: false, error: message }, 400, ["value"]);
  }
});

export { accountSettings };
