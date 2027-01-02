import {markMailNotSent} from './mail-not-sent.js';
const refused=(error:Error)=>{markMailNotSent(error);return error;};
//  公開ルールの自動発火・冪等・回復・版固定・境界の契約試験。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createNotificationRule,
  updateNotificationRule,
} from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import {
  dispatchOperatorEvent,
  sweepOperatorNotifications,
  OperatorEventError,
} from './operator-notification-dispatch.js';
import { listOperatorEventTypes } from './operator-notification-registry.js';

const pushMessageWithRequestId = vi.hoisted(() => vi.fn());
const sendOperationEmail = vi.hoisted(() => vi.fn());
vi.mock('@line-crm/line-sdk', () => ({
  LineClient: class {
    pushMessageWithRequestId = pushMessageWithRequestId;
  },
}));
vi.mock('./operation-notifications.js', () => ({ sendOperationEmail }));

const env = {} as Parameters<typeof sendOperationEmail>[0];

function seedBase(db: SqliteD1) {
  const columns = db.raw.prepare(`PRAGMA table_info(notification_rules)`).all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === 'version')) {
    db.raw.prepare(`ALTER TABLE notification_rules ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)`).run();
  }
  db.raw.prepare(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_operator_notification_instance_source
      ON notification_instances(line_account_id, definition_id, source_event_type, source_event_id)
      WHERE audience_type = 'operator'
  `).run();
  db.raw.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1'), ('tenant-2', '統括2')`).run();
  db.raw.prepare(`
    INSERT INTO line_accounts
      (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-1', 'channel-1', '店舗1', 'token-1', 'secret-1', 1, 'tenant-1'),
           ('account-2', 'channel-2', '店舗2', 'token-2', 'secret-2', 1, 'tenant-2')
  `).run();
  db.raw.prepare(`
    INSERT INTO staff_members
      (id, name, email, role, api_key, line_user_id, email_verified_at,
       assigned_line_account_id, account_scope, tenant_id)
    VALUES ('owner-1', 'オーナー', 'owner@example.test', 'owner', 'key-owner',
            'U-owner', '2026-09-07T10:00:00+09:00', 'account-1', 'accounts', 'tenant-1'),
           ('staff-2', '担当', 'staff@example.test', 'staff', 'key-staff',
            'U-staff', '2026-09-07T10:00:00+09:00', 'account-1', 'accounts', 'tenant-1'),
           ('staff-9', '他統括', 'other@example.test', 'staff', 'key-other',
            'U-other', '2026-09-07T10:00:00+09:00', 'account-1', 'accounts', 'tenant-2')
  `).run();
}

async function publishRule(db: SqliteD1, overrides: Record<string, unknown> = {}) {
  const rule = await createNotificationRule(db.db, {
    lineAccountId: 'account-1',
    name: '新しい予約',
    eventType: 'booking_created',
    conditions: {
      recipientIds: ['owner-1', 'staff-2'],
      message: '新しい予約が入りました',
      ...(overrides.conditions as Record<string, unknown> ?? {}),
    },
    channels: (overrides.channels as string[] | undefined) ?? ['line', 'dashboard'],
  });
  await updateNotificationRule(db.db, rule.id, 'account-1', { isActive: true });
  return rule;
}

describe('運用者通知の自動発火と登録簿', () => {
  let testDb: SqliteD1;

  beforeEach(() => {
    sendOperationEmail.mockReset();
    sendOperationEmail.mockResolvedValue({ data: {}, requestId: 'line-request-1' });
    sendOperationEmail.mockReset();
    sendOperationEmail.mockResolvedValue(undefined);
    testDb = createTestD1();
    seedBase(testDb);
  });

  it('担当通知は未解決の共通情報を送らず、値があれば置き換える', async () => {
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2026-11-19T01:00:00Z'));
    try {
      await publishRule(testDb, {conditions:{recipientIds:['owner-1'],message:'営業時間: {{var.hours}}'},channels:['line']});
      const send = (sourceEventId: string) => dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'booking_created',sourceEventId,executionMode:'automatic'});
      await send('booking-1');
      expect(sendOperationEmail).not.toHaveBeenCalled();
      expect(testDb.raw.prepare('SELECT var_key,reason FROM common_var_resolution_failures').all()).toEqual([{var_key:'hours',reason:'missing'}]);
      testDb.raw.prepare("INSERT INTO common_vars(id,line_account_id,name,var_key,type,value) VALUES('var','account-1','営業時間','hours','text','10時')").run();
      await send('booking-2');
      expect(sendOperationEmail).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(sendOperationEmail.mock.calls)).toContain('営業時間: 10時');
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ['通知する時間', '2026-11-19T08:00:00+09:00', 'failed', 'push_unavailable'],
    ['通知を控える時間', '2026-11-19T22:00:00+09:00', 'suppressed_quiet', null],
  ])('G4-12: %s でも通知センターに残る', async (_label, now, status, errorCode) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    try {
      testDb.raw.exec(`
        INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('owner-1','account-1','2026');
        INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('push-f','U-push','account-1');
        INSERT INTO chats(id,friend_id,created_at,updated_at) VALUES ('push-c','push-f','2026','2026');
        INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('push-m','push-f','incoming','text','秘密','account-1');
        INSERT INTO operator_push_subscriptions(id,staff_id,endpoint,p256dh,auth,user_agent_label,created_at) VALUES ('push-sub','owner-1','https://fcm.googleapis.com/fcm/send/test','key','auth','端末','2026');
      `);
      const rule = await createNotificationRule(testDb.db, {lineAccountId:'account-1',name:'問い合わせ',eventType:'inbox_new_inquiry',conditions:{recipientIds:['owner-1'],message:'新しい問い合わせ'},channels:['push']});
      await updateNotificationRule(testDb.db, rule.id, 'account-1', {isActive:true});
      await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_new_inquiry',sourceEventId:'push-m',executionMode:'automatic'});
      expect(testDb.raw.prepare('SELECT status,error_code FROM operator_push_deliveries').get()).toEqual({ status, error_code: errorCode });
      expect(testDb.raw.prepare('SELECT COUNT(*) AS count FROM notifications').get()).toEqual({count:1});
    } finally { vi.useRealTimers(); }
  });

  it('G4-05: 登録簿の9件が見え、いずれも実producerへ接続済みと分かる', () => {
    const items = listOperatorEventTypes();
    expect(items.map((item) => item.eventType).sort()).toEqual([
      'booking_created', 'broadcast_completed', 'common_var_expiry', 'ec_order_received',
      'form_submitted', 'inbox_assigned_reply', 'inbox_new_inquiry', 'manual_link_broken', 'nen_birthday_coupon_failed',
    ]);
    // 代表はすべて実producerへつないだ。未接続のまま connected=true に
    // しても緑にならないよう、つなぎ目そのものは producer 側の実ルート試験
    // (booking- / broadcasts- / forms- / ec-integrations-operator-notification)
    // が見張っている。
    expect(items.filter((item) => item.connected).map((item) => item.eventType).sort())
      .toEqual(['booking_created', 'broadcast_completed', 'common_var_expiry', 'ec_order_received', 'form_submitted', 'inbox_assigned_reply', 'inbox_new_inquiry', 'manual_link_broken', 'nen_birthday_coupon_failed']);
    expect(items.filter((item) => !item.connected)).toEqual([]);
    expect(items.every((item) => item.producer.file.length > 0 && item.producer.route.length > 0)).toBe(true);
  });

  it('チームの変更後の発火は現在のメンバーだけへ送り、退避後は全員へ広げない', async () => {
    const { saveOperatorNotificationTeam, archiveOperatorNotificationTeam } = await import('@line-crm/db');
    const team = (await saveOperatorNotificationTeam(testDb.db, { lineAccountId: 'account-1', name: 'Team', staffIds: ['owner-1'] }))!;
    await publishRule(testDb, { conditions: { teamId: team.id }, channels: ['line'] });
    await saveOperatorNotificationTeam(testDb.db, { id: team.id, lineAccountId: 'account-1', name: 'Team', staffIds: ['staff-2'], expectedVersion: 1 });
    await dispatchOperatorEvent(testDb.db, env, { lineAccountId: 'account-1', eventType: 'booking_created', sourceEventId: 'team-booking-1', executionMode: 'automatic' });
    expect(sendOperationEmail).toHaveBeenCalledTimes(1);
    expect(testDb.raw.prepare("SELECT recipient_id FROM notification_deliveries WHERE channel='email'").all()).toEqual([{ recipient_id: 'staff-2' }]);
    await archiveOperatorNotificationTeam(testDb.db, team.id, 'account-1', 2);
    await dispatchOperatorEvent(testDb.db, env, { lineAccountId: 'account-1', eventType: 'booking_created', sourceEventId: 'team-booking-2', executionMode: 'automatic' });
    expect(sendOperationEmail).toHaveBeenCalledTimes(1);
  });

  it('旧担当の会話はルールに指定された宛先へメールと管理画面へ届ける', async () => {
    testDb.raw.exec(`
      UPDATE staff_members SET permission_keys='["/chats"]' WHERE id='staff-2';
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('owner-1','account-1','2026'),('staff-2','account-1','2026');
      INSERT INTO operators(id,name,email) VALUES ('old-operator','旧担当','old@example.test');
      INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES ('friend','line-friend','友だち','account-1');
      INSERT INTO chats(id,friend_id,operator_id,created_at,updated_at) VALUES ('chat','friend','old-operator','2026','2026');
      INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('msg','friend','incoming','text','本文','account-1');
    `);
    const rule = await createNotificationRule(testDb.db, { lineAccountId:'account-1', name:'担当への返事', eventType:'inbox_assigned_reply', conditions:{recipientIds:['owner-1','staff-2']}, channels:['line','email'] });
    await updateNotificationRule(testDb.db, rule.id, 'account-1', { isActive:true });
    await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_assigned_reply',sourceEventId:'msg',executionMode:'automatic'});
    expect(testDb.raw.prepare('SELECT recipient_id,channel,status FROM notification_deliveries ORDER BY recipient_id,channel').all()).toEqual([
      {recipient_id:'owner-1',channel:'email',status:'provider_accepted'}, {recipient_id:'owner-1',channel:'in_app',status:'provider_accepted'},
      {recipient_id:'staff-2',channel:'email',status:'provider_accepted'}, {recipient_id:'staff-2',channel:'in_app',status:'provider_accepted'},
    ]);
    expect(sendOperationEmail).toHaveBeenCalledTimes(2);
    expect(sendOperationEmail).toHaveBeenCalledTimes(2);
    expect(sendOperationEmail).toHaveBeenCalledWith(env, expect.objectContaining({to:'owner@example.test'}));
    expect(sendOperationEmail).toHaveBeenCalledWith(env, expect.objectContaining({to:'staff@example.test'}));
    expect(sendOperationEmail.mock.calls.map(call => call[1].to).sort()).toEqual(['owner@example.test','staff@example.test']);
  });

  it('宛先指定があれば担当本人以外にも送り、権限のない宛先は除く', async () => {
    testDb.raw.exec(`
      UPDATE staff_members SET permission_keys='["/chats"]' WHERE id='staff-2';
      INSERT INTO staff_members(id,name,email,role,api_key,line_user_id,email_verified_at,assigned_line_account_id,account_scope,tenant_id,permission_keys)
        VALUES ('no-right','権限なし','no-right@example.test','staff','key-none','U-none','2026','account-1','accounts','tenant-1','[]');
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('owner-1','account-1','2026'),('staff-2','account-1','2026'),('no-right','account-1','2026');
      INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES ('friend','line-friend','友だち','account-1');
      INSERT INTO chats(id,friend_id,assignee_staff_id,created_at,updated_at) VALUES ('chat','friend','staff-2','2026','2026');
      INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('msg','friend','incoming','text','本文','account-1');
    `);
    const rule = await createNotificationRule(testDb.db, { lineAccountId:'account-1', name:'担当への返事', eventType:'inbox_assigned_reply', conditions:{recipientIds:['owner-1','no-right','staff-9']}, channels:['line','email'] });
    await updateNotificationRule(testDb.db, rule.id, 'account-1', { isActive:true });
    await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_assigned_reply',sourceEventId:'msg',executionMode:'automatic'});
    expect(testDb.raw.prepare('SELECT recipient_id,channel,status FROM notification_deliveries ORDER BY recipient_id,channel').all()).toEqual([
      {recipient_id:'owner-1',channel:'email',status:'provider_accepted'}, {recipient_id:'owner-1',channel:'in_app',status:'provider_accepted'},
    ]);
    expect(sendOperationEmail).toHaveBeenCalledTimes(1);
    expect(sendOperationEmail).toHaveBeenCalledTimes(1);
    expect(sendOperationEmail).toHaveBeenCalledWith(env, expect.objectContaining({to:'owner@example.test'}));
    expect(sendOperationEmail.mock.calls[0]?.[1].to).toBe('owner@example.test');
  });

  it.each(['legacy', 'specified'] as const)('%s の指定宛先は再送時も届き、記録が更新される', async (kind) => {
    testDb.raw.exec(`
      UPDATE staff_members SET permission_keys='["/chats"]' WHERE id='staff-2';
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('owner-1','account-1','2026'),('staff-2','account-1','2026');
      INSERT INTO operators(id,name,email) VALUES ('old-operator','旧担当','old@example.test');
      INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES ('friend','line-friend','友だち','account-1');
      INSERT INTO chats(id,friend_id,operator_id,assignee_staff_id,created_at,updated_at)
        VALUES ('chat','friend',${kind === 'legacy' ? "'old-operator'" : 'NULL'},${kind === 'specified' ? "'staff-2'" : 'NULL'},'2026','2026');
      INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('msg','friend','incoming','text','本文','account-1');
    `);
    const rule = await createNotificationRule(testDb.db, { lineAccountId:'account-1', name:'担当への返事', eventType:'inbox_assigned_reply', conditions:{recipientIds:['owner-1']}, channels:['line'] });
    await updateNotificationRule(testDb.db, rule.id, 'account-1', { isActive:true });
    sendOperationEmail.mockRejectedValueOnce(refused(new Error('mail refused')));
    await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_assigned_reply',sourceEventId:'msg',executionMode:'automatic'});
    expect(testDb.raw.prepare("SELECT recipient_id,status FROM notification_deliveries WHERE channel='email'").get()).toEqual({recipient_id:'owner-1',status:'retry_wait'});
    testDb.raw.exec("UPDATE notification_deliveries SET next_retry_at='2000-01-01T00:00:00Z'");
    sendOperationEmail.mockResolvedValueOnce({data:{},requestId:'recovered'});
    expect(await sweepOperatorNotifications(testDb.db, env, {lineAccountId:'account-1'})).toMatchObject({accepted:1,excluded:0});
    expect(testDb.raw.prepare("SELECT recipient_id,status FROM notification_deliveries WHERE channel='email'").get()).toEqual({recipient_id:'owner-1',status:'provider_accepted'});
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM notification_delivery_attempts').get()).toEqual({n:3});
  });

  it('担当への返事は担当本人だけへ送り、権限を失ったら送らない', async () => {
    testDb.raw.exec(`
      INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('staff-2','account-1','2026');
      UPDATE staff_members SET permission_keys='["/chats"]' WHERE id='staff-2';
      INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES ('friend','line-friend','友だち','account-1');
      INSERT INTO chats(id,friend_id,assignee_staff_id,created_at,updated_at) VALUES ('chat','friend','staff-2','2026','2026');
      INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('msg','friend','incoming','text','本文','account-1');
    `);
    const rule = await createNotificationRule(testDb.db, { lineAccountId:'account-1', name:'担当への返事', eventType:'inbox_assigned_reply', conditions:{}, channels:['line','email'] });
    await updateNotificationRule(testDb.db, rule.id, 'account-1', { isActive:true });
    await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_assigned_reply',sourceEventId:'msg',executionMode:'automatic'});
    expect(testDb.raw.prepare('SELECT DISTINCT recipient_id FROM notification_deliveries').all()).toEqual([{recipient_id:'staff-2'}]);
    testDb.raw.exec("UPDATE staff_members SET access_level='read_only' WHERE id='staff-2'; INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('msg2','friend','incoming','text','本文','account-1')");
    await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_assigned_reply',sourceEventId:'msg2',executionMode:'automatic'});
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get()).toEqual({n:2});
    testDb.raw.exec("UPDATE staff_members SET access_level='full' WHERE id='staff-2'; INSERT INTO messages_log(id,friend_id,direction,message_type,content,line_account_id) VALUES ('msg3','friend','incoming','text','本文','account-1')");
    sendOperationEmail.mockRejectedValueOnce(refused(new Error('mail refused')));
    await dispatchOperatorEvent(testDb.db, env, {lineAccountId:'account-1',eventType:'inbox_assigned_reply',sourceEventId:'msg3',executionMode:'automatic'});
    testDb.raw.exec("UPDATE staff_members SET access_level='read_only' WHERE id='staff-2'; UPDATE notification_deliveries SET next_retry_at='2000-01-01T00:00:00Z' WHERE status='retry_wait'");
    sendOperationEmail.mockClear();
    const swept = await sweepOperatorNotifications(testDb.db, env, {lineAccountId:'account-1'});
    expect(swept.excluded).toBeGreaterThan(0);
    expect(sendOperationEmail).not.toHaveBeenCalled();
  });

  it('未登録のきっかけは発火しない', async () => {
    await expect(dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'not_registered',
      sourceEventId: 'x-1', executionMode: 'automatic',
    })).rejects.toMatchObject({ code: 'unknown_event_type' });
    expect(sendOperationEmail).not.toHaveBeenCalled();
  });

  it('公開済みだけが一致して発火し、下書き・別種別は送らない', async () => {
    const live = await publishRule(testDb);
    await createNotificationRule(testDb.db, {
      lineAccountId: 'account-1', name: '下書き', eventType: 'booking_created',
      conditions: { recipientIds: ['owner-1'] }, channels: ['dashboard'],
    });
    await createNotificationRule(testDb.db, {
      lineAccountId: 'account-1', name: '別種別', eventType: 'form_submitted',
      conditions: { recipientIds: ['owner-1'] }, channels: ['dashboard'],
    }).then(async (draft) => {
      await updateNotificationRule(testDb.db, draft.id, 'account-1', { isActive: true });
    });
    const results = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-1', executionMode: 'automatic',
    });
    expect(results.map((result) => result.ruleId)).toEqual([live.id]);
    // 受信者2人 × (LINE+管理画面) = 4件受理
    expect(results[0]).toMatchObject({ accepted: 4, failed: 0, pending: 0, duplicate: 0 });
  });

  it('同一業務イベントの再送・cron再実行でも台帳を重複作成しない', async () => {
    const live = await publishRule(testDb);
    const input = {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-9', executionMode: 'automatic' as const,
    };
    const first = await dispatchOperatorEvent(testDb.db, env, input);
    const second = await dispatchOperatorEvent(testDb.db, env, input);
    // 2接続目の競合: 同じ発生元は受理0・重複扱い
    expect(second[0]).toMatchObject({ accepted: 0, duplicate: 4 });
    expect(first[0]?.instanceId).toBe(second[0]?.instanceId);
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS count FROM notification_instances`).get())
      .toEqual({ count: 1 });
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS count FROM notification_deliveries`).get())
      .toEqual({ count: 4 });
    // 送達は受信者2人分だが、通知センターには同じ事象につき1行だけ出る
    // (instance id で畳む。受信者の人数分の行は画面には出さない)。
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS count FROM notifications`).get())
      .toEqual({ count: 1 });
    const ruleInstances = testDb.raw.prepare(
      `SELECT COUNT(DISTINCT definition_id) AS count FROM notification_instances WHERE definition_id = ?`,
    ).get(live.id);
    expect(ruleInstances).toEqual({ count: 1 });
  });

  it('重複防止時間の境目をまたいだ再送でも同じ業務イベントを二重作成しない', async () => {
    vi.useFakeTimers();
    try {
      const live = await publishRule(testDb, {
        channels: ['dashboard'],
        conditions: { dedupeMinutes: 10 },
      });
      vi.setSystemTime(new Date('2026-09-09T00:09:59.000Z'));
      const first = await dispatchOperatorEvent(testDb.db, env, {
        lineAccountId: 'account-1', eventType: 'booking_created',
        sourceEventId: 'booking-boundary', executionMode: 'automatic',
      });
      vi.setSystemTime(new Date('2026-09-09T00:10:01.000Z'));
      const second = await dispatchOperatorEvent(testDb.db, env, {
        lineAccountId: 'account-1', eventType: 'booking_created',
        sourceEventId: 'booking-boundary', executionMode: 'automatic',
      });

      expect(second[0]).toMatchObject({ instanceId: first[0]?.instanceId, duplicate: 2 });
      expect(testDb.raw.prepare(`
        SELECT COUNT(*) AS count FROM notification_instances WHERE definition_id = ?
      `).get(live.id)).toEqual({ count: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('部分失敗: 壊れた宛先があっても届く分は届き、全体は失敗で残る', async () => {
    await publishRule(testDb);
    sendOperationEmail.mockImplementation(async (_env:unknown,{to}:{to:string}) => {
      if (to === 'staff@example.test') throw refused(new Error('provider down'));
      return { data: {}, requestId: 'line-ok' };
    });
    const [result] = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-partial', executionMode: 'automatic',
    });
    expect(result).toMatchObject({ accepted: 3, pending: 1, failed: 0 });
    expect(testDb.raw.prepare(`SELECT status FROM notification_instances`).get())
      .toEqual({ status: 'pending' });
    const retry = testDb.raw.prepare(
      `SELECT status, retryable FROM notification_deliveries WHERE status = 'retry_wait'`,
    ).get();
    expect(retry).toMatchObject({ status: 'retry_wait', retryable: 1 });
  });

  it('メールの応答消失は管理画面に残して自動再送しない', async()=>{
    await publishRule(testDb,{channels:['line']});sendOperationEmail.mockRejectedValue(new Error('timeout'));
    const [result]=await dispatchOperatorEvent(testDb.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'lost',executionMode:'automatic'});
    expect(result).toMatchObject({accepted:2,failed:2,pending:0});
    await sweepOperatorNotifications(testDb.db,env,{now:new Date(Date.now()+3600000)});
    expect(sendOperationEmail).toHaveBeenCalledTimes(2);
    expect(testDb.raw.prepare('SELECT COUNT(*) n FROM notifications').get()).toEqual({n:1});
  });

  it('メールの明確な拒否は安全な理由だけを記録して待つ', async()=>{
    await publishRule(testDb,{channels:['line'],conditions:{recipientIds:['owner-1']}});
    sendOperationEmail.mockRejectedValue(refused(new Error('private provider details')));
    await dispatchOperatorEvent(testDb.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'refused',executionMode:'automatic'});
    expect(testDb.raw.prepare("SELECT status,retryable,error_code FROM notification_deliveries WHERE channel='email'").get()).toEqual({status:'retry_wait',retryable:1,error_code:'email_provider_error'});
    expect(JSON.stringify(testDb.raw.prepare('SELECT error_message_safe FROM notification_deliveries').all())).not.toContain('private');
  });

  it('メールの429はRetry-Afterを優先する', async()=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-09-09T09:00:00Z'));
    try{
      await publishRule(testDb,{channels:['line'],conditions:{recipientIds:['owner-1']}});
      sendOperationEmail.mockRejectedValue(refused(Object.assign(new Error('rate limit'),{status:429,retryAfter:'120'})));
      await dispatchOperatorEvent(testDb.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'rate',executionMode:'automatic'});
      expect(testDb.raw.prepare("SELECT next_retry_at FROM notification_deliveries WHERE channel='email'").get()).toEqual({next_retry_at:'2026-09-09T09:02:00.000Z'});
    }finally{vi.useRealTimers();}
  });

  it('試行上限を超えたら恒久失敗で閉じる', async () => {
    await publishRule(testDb, { channels: ['line'] });
    sendOperationEmail.mockRejectedValue(refused(new Error('provider down')));
    await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-doomed', executionMode: 'automatic',
    });
    testDb.raw.prepare(
      `UPDATE notification_deliveries SET attempts = 3, next_retry_at = '2000-01-01T00:00:00+09:00'`,
    ).run();
    const swept = await sweepOperatorNotifications(testDb.db, env, { lineAccountId: 'account-1' });
    expect(swept).toMatchObject({ failed: 2 });
    expect(testDb.raw.prepare(`SELECT DISTINCT status FROM notification_deliveries WHERE channel='email'`).all())
      .toEqual([{ status: 'failed' }]);
    expect(testDb.raw.prepare(`SELECT status FROM notification_instances`).get())
      .toEqual({ status: 'failed' });
  });

  it('Worker中断の置き土産(pendingのまま)も回収する', async () => {
    const live = await publishRule(testDb, { channels: ['dashboard'] });
    const instanceId = 'instance-stuck';
    testDb.raw.prepare(`
      INSERT INTO notification_instances
        (id, line_account_id, audience_type, definition_id, definition_version_id,
         source_event_type, source_event_id, source_metadata_json,
         dedupe_key, status, created_at, updated_at)
      VALUES (?, 'account-1', 'operator', ?, '1', 'booking_created', 'booking-stuck',
              ?, ?, 'pending', '2000-01-01T00:00:00+09:00', '2000-01-01T00:00:00+09:00')
    `).run(instanceId, live.id, JSON.stringify({ ruleVersion: 1, ruleName: '新しい予約', message: 'ためし' }), `${live.id}:booking-stuck`);
    testDb.raw.prepare(`
      INSERT INTO notification_deliveries
        (id, line_account_id, instance_id, audience_type, recipient_type, recipient_id,
         channel, idempotency_key, status, retryable, attempts, queued_at,
         execution_mode, version, updated_at)
      VALUES ('delivery-stuck', 'account-1', ?, 'operator', 'staff', 'owner-1',
              'in_app', 'retry-stuck', 'pending', 0, 0, '2000-01-01T00:00:00+09:00',
              'automatic', 1, '2000-01-01T00:00:00+09:00')
    `).run(instanceId);
    // 画面通知のINSERT直後、送達行の確定前にWorkerが止まった状態。
    // 通知センター行の主キーは送達idではなくinstance idで畳む。
    testDb.raw.prepare(`
      INSERT INTO notifications
        (id, rule_id, event_type, title, body, channel, status, metadata,
         line_account_id, category, created_at)
      VALUES (?, ?, 'booking_created', '新しい予約', 'ためし',
              'dashboard', 'sent', '{}', 'account-1', 'info', '2000-01-01T00:00:00+09:00')
    `).run(instanceId, live.id);
    const swept = await sweepOperatorNotifications(testDb.db, env, { lineAccountId: 'account-1' });
    expect(swept).toMatchObject({ swept: 1, accepted: 1 });
    // 管理画面の通知一覧にも残る
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS count FROM notifications`).get())
      .toEqual({ count: 1 });
  });

  it('送れない宛先は除外として残し、外部送信の試行回数へ数えない', async () => {
    await publishRule(testDb, {
      channels: ['email'],
      conditions: { recipientIds: ['staff-2'] },
    });
    testDb.raw.prepare(`UPDATE staff_members SET email_verified_at = NULL WHERE id = 'staff-2'`).run();

    const [result] = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-email-unavailable', executionMode: 'automatic',
    });

    expect(result).toMatchObject({ excluded: 1, accepted: 1, pending: 0 });
    expect(testDb.raw.prepare(`SELECT status, attempts FROM notification_deliveries WHERE channel='email'`).get())
      .toEqual({ status: 'excluded', attempts: 0 });
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS count FROM notification_delivery_attempts`).get())
      .toEqual({ count: 1 });
  });

  it('ルール更新中の版固定: 発火済みは旧版のまま、新規は新版で送る', async () => {
    const live = await publishRule(testDb, { channels: ['dashboard'] });
    const [first] = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-v1', executionMode: 'automatic',
    });
    expect(first?.ruleVersion).toBe(1);
    await updateNotificationRule(testDb.db, live.id, 'account-1', {
      conditions: { recipientIds: ['owner-1'], message: '文面を変えました' },
    });
    const [second] = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-v2', executionMode: 'automatic',
    });
    expect(second?.ruleVersion).toBe(2);
    const pinned = testDb.raw.prepare(
      `SELECT definition_version_id FROM notification_instances ORDER BY source_event_id`,
    ).all();
    expect(pinned).toEqual([
      { definition_version_id: '1' },
      { definition_version_id: '2' },
    ]);
    const deliveryVersions = testDb.raw.prepare(
      `SELECT DISTINCT version FROM notification_deliveries ORDER BY version`,
    ).all();
    expect(deliveryVersions).toEqual([{ version: 1 }, { version: 2 }]);
  });

  it('再試行はルール更新後も発火時点の文面とチャネルを使う', async () => {
    const live = await publishRule(testDb, {
      channels: ['line'],
      conditions: { recipientIds: ['owner-1'], message: '公開時の文面' },
    });
    sendOperationEmail.mockRejectedValueOnce(refused(new Error('temporary')));
    await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-version-retry', executionMode: 'automatic',
    });
    await updateNotificationRule(testDb.db, live.id, 'account-1', {
      channels: ['dashboard'],
      conditions: { recipientIds: ['owner-1'], message: '更新後の文面' },
    });
    testDb.raw.prepare(`
      UPDATE notification_deliveries SET next_retry_at = '2000-01-01T00:00:00.000Z'
    `).run();
    sendOperationEmail.mockReset();
    sendOperationEmail.mockResolvedValue({ data: {}, requestId: 'line-retry-ok' });

    const swept = await sweepOperatorNotifications(testDb.db, env, { lineAccountId: 'account-1' });

    expect(swept).toMatchObject({ swept: 1, accepted: 1 });
    expect(sendOperationEmail).toHaveBeenCalledOnce();
    expect(sendOperationEmail.mock.calls[0]?.[1]).toMatchObject({body:'公開時の文面'});
  });

  it('2つの回収処理が同時に走っても同じ送達を1回だけ送る', async () => {
    await publishRule(testDb, {
      channels: ['line'],
      conditions: { recipientIds: ['owner-1'] },
    });
    sendOperationEmail.mockRejectedValueOnce(refused(new Error('temporary')));
    await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-concurrent-sweep', executionMode: 'automatic',
    });
    testDb.raw.prepare(`
      UPDATE notification_deliveries SET next_retry_at = '2000-01-01T00:00:00.000Z'
    `).run();
    sendOperationEmail.mockReset();
    let release!: (value: { data: Record<string, never>; requestId: string }) => void;
    sendOperationEmail.mockImplementation(() => new Promise((resolve) => { release = resolve; }));

    const firstSweep = sweepOperatorNotifications(testDb.db, env, { lineAccountId: 'account-1' });
    await vi.waitFor(() => expect(sendOperationEmail).toHaveBeenCalledOnce());
    const secondSweep = sweepOperatorNotifications(testDb.db, env, { lineAccountId: 'account-1' });
    release({ data: {}, requestId: 'line-once' });
    const [first, second] = await Promise.all([firstSweep, secondSweep]);

    expect(first.swept + second.swept).toBe(1);
    expect(sendOperationEmail).toHaveBeenCalledOnce();
    expect(testDb.raw.prepare(`SELECT attempts FROM notification_deliveries WHERE channel='email'`).get())
      .toEqual({ attempts: 2 });
  });

  it('境界fail-close: 別アカウントの出来事は別店のルール・受信者・鍵を使わない', async () => {
    await publishRule(testDb);
    const results = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-2', eventType: 'booking_created',
      sourceEventId: 'booking-other', executionMode: 'automatic',
    });
    expect(results).toEqual([]);
    expect(sendOperationEmail).not.toHaveBeenCalled();
    expect(testDb.raw.prepare(`SELECT COUNT(*) AS count FROM notification_instances`).get())
      .toEqual({ count: 0 });
  });

  it('他統括のスタッフは受信者に混ぜない', async () => {
    await publishRule(testDb, {
      conditions: { recipientIds: ['owner-1', 'staff-9'] },
      channels: ['dashboard'],
    });
    const [result] = await dispatchOperatorEvent(testDb.db, env, {
      lineAccountId: 'account-1', eventType: 'booking_created',
      sourceEventId: 'booking-scope', executionMode: 'automatic',
    });
    expect(result).toMatchObject({ accepted: 1, duplicate: 0 });
    expect(testDb.raw.prepare(
      `SELECT recipient_id FROM notification_deliveries`,
    ).all()).toEqual([{ recipient_id: 'owner-1' }]);
  });

  it('unknown_event_type は OperatorEventError の約束を守る', () => {
    expect(new OperatorEventError('x', 'y')).toMatchObject({ code: 'x' });
  });
});

describe('運用者通知の送る条件',()=>{
  it('3件になるまで台帳で待ち、再送を数えず、3件後の回収で送る',async()=>{
    const t=createTestD1();seedBase(t);
    try {
      await publishRule(t,{conditions:{threshold:'three'}});
      const input={lineAccountId:'account-1',eventType:'booking_created',executionMode:'automatic' as const};
      sendOperationEmail.mockClear();sendOperationEmail.mockResolvedValue({requestId:'ok'});
      await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'e1'});
      await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'e1'});
      expect(sendOperationEmail).not.toHaveBeenCalled();
      expect(t.raw.prepare('SELECT occurrence_count FROM notification_instances').get()).toEqual({occurrence_count:1});
      await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'e2'});
      expect(sendOperationEmail).not.toHaveBeenCalled();
      await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'e3'});
      const result=await sweepOperatorNotifications(t.db,env,{now:new Date(Date.now()+120_000)});
      expect(result.accepted).toBeGreaterThan(0);expect(sendOperationEmail).toHaveBeenCalledTimes(2);
      // まとめた元イベントは、最初のバッチ完了後も重複登録しない。
      t.raw.prepare("UPDATE notification_instances SET created_at='2000-01-01T00:00:00.000Z'").run();
      await dispatchOperatorEvent(t.db,env,{...input,sourceEventId:'e2'});
      expect(t.raw.prepare('SELECT COUNT(*) count FROM notification_instances').get()).toEqual({count:1});
      expect(sendOperationEmail).toHaveBeenCalledTimes(2);
    } finally {t.raw.close();}
  });
  it('翌朝のまとめは初期9時まで待ち、回収で届く',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-16T11:00:00+09:00'));
    const t=createTestD1();seedBase(t);
    try {
      await publishRule(t,{conditions:{schedule:'morning_digest'}});
      sendOperationEmail.mockClear();sendOperationEmail.mockResolvedValue({requestId:'ok'});
      await dispatchOperatorEvent(t.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'digest1',executionMode:'automatic'});
      expect(sendOperationEmail).not.toHaveBeenCalled();
      expect(t.raw.prepare('SELECT DISTINCT next_retry_at FROM notification_deliveries').all()).toEqual([{next_retry_at:'2026-10-17T00:00:00.000Z'}]);
      await sweepOperatorNotifications(t.db,env,{now:new Date('2026-10-17T00:00:01Z')});
      expect(sendOperationEmail).toHaveBeenCalledTimes(2);
    } finally {t.raw.close();vi.useRealTimers();}
  });
  it('営業時間外の翌朝まとめは設定時刻まで待ってから送る',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-16T20:00:00+09:00'));
    const t=createTestD1();seedBase(t);
    try {
      await publishRule(t,{conditions:{schedule:'morning_digest'}});
      sendOperationEmail.mockClear();sendOperationEmail.mockResolvedValue({requestId:'ok'});
      await dispatchOperatorEvent(t.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'digest-night',executionMode:'automatic'});
      expect(sendOperationEmail).not.toHaveBeenCalled();
      await sweepOperatorNotifications(t.db,env,{now:new Date('2026-10-17T08:59:00+09:00')});
      expect(sendOperationEmail).not.toHaveBeenCalled();
      await sweepOperatorNotifications(t.db,env,{now:new Date('2026-10-17T09:00:01+09:00')});
      expect(sendOperationEmail).toHaveBeenCalledTimes(2);
    } finally {t.raw.close();vi.useRealTimers();}
  });
  it('勤務中だけの条件では勤務表にない人へ送らない',async()=>{
    const t=createTestD1();seedBase(t);
    try {
      await publishRule(t,{conditions:{onlyAvailable:true}});sendOperationEmail.mockClear();
      const result=await dispatchOperatorEvent(t.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'shift1',executionMode:'automatic'});
      expect(result[0].excluded).toBe(2);expect(result[0].accepted).toBe(2);expect(sendOperationEmail).not.toHaveBeenCalled();
      expect(t.raw.prepare("SELECT DISTINCT error_code FROM notification_deliveries WHERE channel='email'").all()).toEqual([{error_code:'staff_off_shift'}]);
    } finally {t.raw.close();}
  });
});

it('営業時間は予約の受付枠とその時刻帯で決める',async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-16T01:00:00Z'));
  const t=createTestD1();seedBase(t);
  try {
    t.raw.prepare("INSERT INTO booking_settings(id,line_account_id,timezone,business_hours_configured) VALUES('hours','account-1','UTC',1)").run();
    t.raw.prepare("INSERT INTO booking_business_hours(id,booking_settings_id,weekday,start_time,end_time) VALUES('h','hours',5,'10:00','18:00')").run();
    await publishRule(t,{conditions:{schedule:'business_hours'}});sendOperationEmail.mockClear();sendOperationEmail.mockResolvedValue({requestId:'ok'});
    await dispatchOperatorEvent(t.db,env,{lineAccountId:'account-1',eventType:'booking_created',sourceEventId:'hours1',executionMode:'automatic'});
    expect(sendOperationEmail).not.toHaveBeenCalled(); // JSTは10時でも、受付枠のUTCは1時。
    await sweepOperatorNotifications(t.db,env,{now:new Date('2026-10-16T10:05:00Z')});
    expect(sendOperationEmail).toHaveBeenCalledTimes(2);
  } finally {t.raw.close();vi.useRealTimers();}
});
