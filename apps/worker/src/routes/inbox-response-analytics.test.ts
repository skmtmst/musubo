import { afterEach, beforeEach, expect, it } from 'vitest';
import { gapFixture, gapApp, gapCall, gapOwner } from '../test-utils/gap1.js';
import { refreshInboxSla } from '../services/inbox-sla.js';
import { inboxSla } from './inbox-sla.js';

let fixture: ReturnType<typeof gapFixture>;
beforeEach(() => {
  fixture = gapFixture();
  fixture.raw.exec(`
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('foreign','Uforeign','別店','b');
    INSERT INTO chats(id,friend_id,status,pending_since,sla_due_at,created_at,updated_at) VALUES
      ('c1','f','unread','2026-10-15T00:00:00.000Z','2026-10-15T00:30:00.000Z','now','now'),
      ('c2','f2','unread','2026-10-15T00:00:00.000Z','2026-10-15T00:10:00.000Z','now','now'),
      ('c3','foreign','unread','2026-10-15T00:00:00.000Z','2026-10-15T00:30:00.000Z','now','now');
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at) VALUES
      ('m1','f','outgoing','text','private','manual','a','s','2026-10-15T00:20:00.000Z'),
      ('m2','f2','outgoing','text','private','manual','a','o','2026-10-15T00:20:00.000Z'),
      ('m3','foreign','outgoing','text','private','manual','b','o','2026-10-15T00:20:00.000Z'),
      ('auto','f','outgoing','text','private','auto_reply','a',NULL,'2026-10-15T00:05:00.000Z');
    UPDATE chats SET first_response_at='2026-10-15T00:20:00.000Z',sla_due_at=NULL WHERE id IN ('c1','c2','c3');
  `);
});
afterEach(() => fixture.raw.close());

const path = '/api/analytics/inbox-response?account_id=a&from=2026-10-01&to=2026-10-31';

it('担当者と当時の期限を固定保持し、後から期限設定を変えても過去標本と期限内割合が変わらない', async () => {
  const app = gapApp(fixture, [inboxSla]);
  expect((await gapCall(app, '/api/inbox/routing-settings?account_id=a', 'PUT', {
    strategy: 'none', targets: [], enabled: true, firstResponseMinutes: 5, businessHoursOnly: false, expectedVersion: 0,
  })).status).toBe(200);
  const res = await gapCall(app, path);
  expect(res.status).toBe(200);
  const { data } = await res.json() as {
    data: {
      byStaff: Array<{ staffId: string; count: number; withinSlaRate: number }>;
      automatic: { count: number };
      weekly: unknown[];
    };
  };
  expect(data.byStaff).toEqual(expect.arrayContaining([
    expect.objectContaining({ staffId: 's', count: 1, withinSlaRate: 100 }),
    expect.objectContaining({ staffId: 'o', count: 1, withinSlaRate: 0 }),
  ]));
  expect(data.byStaff).toHaveLength(2);
  expect(data.automatic.count).toBe(1);
  expect(data.weekly).toHaveLength(1);
  expect(fixture.raw.prepare("SELECT due_at FROM inbox_response_samples WHERE chat_id='c1'").get())
    .toEqual({ due_at: '2026-10-15T00:30:00.000Z' });
});

it('スタッフと閲覧のみは本人分だけを返し、他店は見せない', async () => {
  for (const staff of [{ ...gapOwner, id: 's', role: 'staff' as const }, { ...gapOwner, id: 's', readOnly: true }]) {
    const res = await gapCall(gapApp(fixture, [inboxSla], staff), path);
    expect(res.status).toBe(200);
    const { data } = await res.json() as { data: { byStaff: Array<{ staffId: string }>; automatic: { count: number | null } } };
    expect(data.byStaff.map(x => x.staffId)).toEqual(['s']);
    expect(data.automatic.count).toBeNull();
  }
  expect((await gapCall(gapApp(fixture, [inboxSla]), path.replace('account_id=a', 'account_id=b'))).status).toBe(404);
});

it('担当を特定できない返信を誤って別の人に割り当てない', () => {
  fixture.raw.exec("UPDATE messages_log SET sent_by_staff_id=NULL WHERE id='m1'; DELETE FROM inbox_response_samples WHERE chat_id='c1'; UPDATE chats SET first_response_at=NULL,sla_due_at='2026-10-15T00:30:00.000Z' WHERE id='c1'; UPDATE chats SET first_response_at='2026-10-15T00:20:00.000Z',sla_due_at=NULL WHERE id='c1'");
  expect(fixture.raw.prepare("SELECT responder_staff_id FROM inbox_response_samples WHERE chat_id='c1'").get())
    .toEqual({ responder_staff_id: null });
});

it('同時刻に複数の担当者が返信した場合は担当者を特定しない', () => {
  fixture.raw.exec("DELETE FROM inbox_response_samples WHERE chat_id='c1'; UPDATE chats SET first_response_at=NULL,sla_due_at='2026-10-15T00:30:00.000Z' WHERE id='c1'; INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at) VALUES('m4','f','outgoing','text','private','manual','a','o','2026-10-15T00:20:00.000Z'); UPDATE chats SET first_response_at='2026-10-15T00:20:00.000Z',sla_due_at=NULL WHERE id='c1'");
  expect(fixture.raw.prepare("SELECT responder_staff_id FROM inbox_response_samples WHERE chat_id='c1'").get())
    .toEqual({ responder_staff_id: null });
});

it('実際の手動返信の更新で、期限を消す前に返信者と期限を記録する', () => {
  fixture.raw.exec("DELETE FROM inbox_response_samples WHERE chat_id='c1'; UPDATE chats SET first_response_at=NULL,sla_due_at='2026-10-15T00:30:00.000Z' WHERE id='c1'; UPDATE chats SET last_operator_message_at='2026-10-15T00:20:00.000Z' WHERE id='c1'");
  expect(fixture.raw.prepare("SELECT responder_staff_id,due_at FROM inbox_response_samples WHERE chat_id='c1'").get())
    .toEqual({ responder_staff_id: 's', due_at: '2026-10-15T00:30:00.000Z' });
});

it('集計の会話一覧は指定担当と店舗に限り、スタッフは他の担当を開けない', async () => {
  const url = '/api/analytics/inbox-response/conversations?account_id=a&from=2026-10-01&to=2026-10-31&staffId=s';
  const owner = gapApp(fixture, [inboxSla]);
  const res = await gapCall(owner, url);
  expect(res.status).toBe(200);
  const { data } = await res.json() as { data: { items: Array<{ chatId: string; friendId: string }> } };
  expect(data.items).toEqual([expect.objectContaining({ chatId: 'c1', friendId: 'f' })]);
  const staff = gapApp(fixture, [inboxSla], { ...gapOwner, id: 's', role: 'staff', permissionKeys: ['/chats'] });
  expect((await gapCall(staff, url.replace('staffId=s', 'staffId=o'))).status).toBe(403);
  expect((await gapCall(staff, url.replace('account_id=a', 'account_id=b'))).status).toBe(404);
  expect((await gapCall(gapApp(fixture, [inboxSla], { ...gapOwner, id: 's', role: 'staff', permissionKeys: [] }), url)).status).toBe(403);
  expect((await gapCall(gapApp(fixture, [inboxSla], { ...gapOwner, id: 's', role: 'staff', readOnly: true, permissionKeys: [], viewPermissionKeys: ['/chats'] }), url)).status).toBe(200);
});

it('同じ会話に2回返した場合、返信2件と会話1件を分けて数える', async () => {
  fixture.raw.exec("INSERT INTO inbox_response_samples(account_id,chat_id,pending_since,responded_at,due_at,responder_staff_id,minutes) VALUES('a','c1','2026-10-16T00:00:00.000Z','2026-10-16T00:20:00.000Z',NULL,'s',20)");
  const app = gapApp(fixture, [inboxSla]);
  const summary = await (await gapCall(app, path)).json() as { data: { byStaff: Array<{ staffId: string; count: number; conversationCount: number }> } };
  expect(summary.data.byStaff.find(x => x.staffId === 's')).toMatchObject({ count: 2, conversationCount: 1 });
  const detail = await (await gapCall(app, '/api/analytics/inbox-response/conversations?account_id=a&from=2026-10-01&to=2026-10-31&staffId=s')).json() as { data: { items: unknown[] } };
  expect(detail.data.items).toHaveLength(1);
});

it('1万件を超えても欠落させず集計する', async () => {
  fixture.raw.exec(`WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n<10001)
    INSERT INTO inbox_response_samples(account_id,chat_id,pending_since,responded_at,responder_staff_id,minutes)
    SELECT 'a','c1',datetime('2026-10-01',printf('+%d seconds',n)),datetime('2026-10-01',printf('+%d seconds',n+60)),'s',1 FROM numbers`);
  const response = await gapCall(gapApp(fixture, [inboxSla]), path);
  expect(response.status).toBe(200);
  const { data } = await response.json() as { data: { byStaff: Array<{ staffId: string; count: number; conversationCount: number }> } };
  expect(data.byStaff.find(x => x.staffId === 's')).toMatchObject({ count: 10002, conversationCount: 1 });
});

it('R1: 営業時間内だけ数える設定では営業時間外・休業日を除いた分数を記録し、全日計測および後の設定変更と区別する', async () => {
  fixture.raw.exec(`
    DELETE FROM inbox_response_samples;
    INSERT INTO inbox_routing_settings(account_id,sla_enabled,sla_business_hours_only,sla_first_response_minutes,version,updated_at)
      VALUES('a',1,1,30,1,'now');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES
      ('f-night','Unight','夜間問い合わせ','a'),
      ('f-holiday','Uhol','休業日跨ぎ','a'),
      ('f-allday','Uall','全日計測','a');
    INSERT INTO style_holidays(line_account_id,date,name)
      VALUES('a','2026-10-17','休業日');
    INSERT INTO chats(id,friend_id,status,last_customer_message_at,created_at,updated_at) VALUES
      ('c-night','f-night','unread','2026-10-15T11:00:00.000Z','now','now'),
      ('c-holiday','f-holiday','unread','2026-10-16T08:50:00.000Z','now','now');
  `);
  await refreshInboxSla(fixture.db, 'a');
  fixture.raw.exec(`
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at) VALUES
      ('m-night','f-night','outgoing','text','reply','manual','a','s','2026-10-16T00:10:00.000Z'),
      ('m-holiday','f-holiday','outgoing','text','reply','manual','a','s','2026-10-18T00:15:00.000Z');
    UPDATE chats SET last_operator_message_at='2026-10-16T00:10:00.000Z' WHERE id='c-night';
    UPDATE chats SET last_operator_message_at='2026-10-18T00:15:00.000Z' WHERE id='c-holiday';
  `);
  const nightSample = fixture.raw.prepare("SELECT minutes,due_at FROM inbox_response_samples WHERE chat_id='c-night'").get() as { minutes: number; due_at: string };
  expect(nightSample.minutes).toBeCloseTo(10, 3);
  expect(nightSample.due_at).toBe('2026-10-16T00:30:00.000Z');
  const holidaySample = fixture.raw.prepare("SELECT minutes,due_at FROM inbox_response_samples WHERE chat_id='c-holiday'").get() as { minutes: number; due_at: string };
  expect(holidaySample.minutes).toBeCloseTo(25, 3);
  expect(holidaySample.due_at).toBe('2026-10-18T00:20:00.000Z');

  // 全日計測（businessHoursOnly=false）に切り替えた後の新しい返信は790分で記録し、過去標本は10分・25分のまま保つ
  const app = gapApp(fixture, [inboxSla]);
  expect((await gapCall(app, '/api/inbox/routing-settings?account_id=a', 'PUT', {
    strategy: 'none', targets: [], enabled: true, firstResponseMinutes: 30, businessHoursOnly: false, expectedVersion: 1,
  })).status).toBe(200);
  fixture.raw.exec(`
    INSERT INTO chats(id,friend_id,status,last_customer_message_at,created_at,updated_at)
      VALUES('c-allday','f-allday','unread','2026-10-19T11:00:00.000Z','now','now');
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at)
      VALUES('m-allday','f-allday','outgoing','text','reply','manual','a','o','2026-10-20T00:10:00.000Z');
    UPDATE chats SET last_operator_message_at='2026-10-20T00:10:00.000Z' WHERE id='c-allday';
  `);
  const alldaySample = fixture.raw.prepare("SELECT minutes FROM inbox_response_samples WHERE chat_id='c-allday'").get() as { minutes: number };
  expect(alldaySample.minutes).toBeCloseTo(790, 3);

  const res = await gapCall(app, path);
  expect(res.status).toBe(200);
  const { data } = await res.json() as {
    data: {
      byStaff: Array<{ staffId: string; medianFirstResponseMinutes: number; withinSlaRate: number }>;
      weekly: Array<{ week: string; medianFirstResponseMinutes: number }>;
    };
  };
  const staffS = data.byStaff.find(x => x.staffId === 's')!;
  expect(staffS.medianFirstResponseMinutes).toBeCloseTo(17.5, 3);
  expect(staffS.withinSlaRate).toBe(100);
  const staffO = data.byStaff.find(x => x.staffId === 'o')!;
  expect(staffO.medianFirstResponseMinutes).toBeCloseTo(790, 3);
  expect(data.weekly.find(w => w.week === '2026-10-12')!.medianFirstResponseMinutes).toBeCloseTo(17.5, 3);
});

it('R2: 期限巡回より前に手動返信しても当時の期限を確定して期限内割合の分母・分子に入れ、期限オフや全休とは区別する', async () => {
  // beforeEach で c2 に担当者 o の期限超過標本（due 00:10, responded 00:20）が1件ある状態
  fixture.raw.exec(`
    INSERT INTO inbox_routing_settings(account_id,sla_enabled,sla_business_hours_only,sla_first_response_minutes,version,updated_at)
      VALUES('a',1,1,30,1,'now');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES
      ('f-fast','Ufast','即時返信','a'),
      ('f-off','Uoff','期限オフ返信','a');
    INSERT INTO chats(id,friend_id,status,last_customer_message_at,created_at,updated_at)
      VALUES('c-fast','f-fast','unread','2026-10-16T00:00:00.000Z','now','now');
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at)
      VALUES('m-fast','f-fast','outgoing','text','fast','manual','a','o','2026-10-16T00:00:10.000Z');
    UPDATE chats SET last_operator_message_at='2026-10-16T00:00:10.000Z' WHERE id='c-fast';
  `);
  await refreshInboxSla(fixture.db, 'a');

  expect(fixture.raw.prepare("SELECT due_at FROM inbox_response_samples WHERE chat_id='c-fast'").get())
    .toEqual({ due_at: '2026-10-16T00:30:00.000Z' });

  const app = gapApp(fixture, [inboxSla]);
  const res = await gapCall(app, path);
  expect(res.status).toBe(200);
  const { data } = await res.json() as {
    data: { byStaff: Array<{ staffId: string; count: number; withinSlaRate: number | null }> };
  };
  // 担当者 o は期限超過1件 + 期限巡回前の即時返信（期限内）1件 = 計2件で 50%（外れていると 0% になる）
  expect(data.byStaff.find(x => x.staffId === 'o')).toMatchObject({ count: 2, withinSlaRate: 50 });

  // 期限オフの時は巡回前の返信でも架空の期限を作らない
  expect((await gapCall(app, '/api/inbox/routing-settings?account_id=a', 'PUT', {
    strategy: 'none', targets: [], enabled: false, firstResponseMinutes: 30, businessHoursOnly: true, expectedVersion: 1,
  })).status).toBe(200);
  fixture.raw.exec(`
    INSERT INTO chats(id,friend_id,status,last_customer_message_at,created_at,updated_at)
      VALUES('c-off','f-off','unread','2026-10-16T01:00:00.000Z','now','now');
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at)
      VALUES('m-off','f-off','outgoing','text','off','manual','a','o','2026-10-16T01:00:10.000Z');
    UPDATE chats SET last_operator_message_at='2026-10-16T01:00:10.000Z' WHERE id='c-off';
  `);
  expect(fixture.raw.prepare("SELECT due_at FROM inbox_response_samples WHERE chat_id='c-off'").get())
    .toEqual({ due_at: null });
});

it('R1/R2 補足: Asia/Tokyo以外のタイムゾーン店舗でも返信時点の営業時間・期限設定で標本を確定する', async () => {
  fixture.raw.exec(`
    DELETE FROM inbox_response_samples;
    UPDATE booking_settings SET timezone='UTC' WHERE line_account_id='a';
    INSERT INTO inbox_routing_settings(account_id,sla_enabled,sla_business_hours_only,sla_first_response_minutes,version,updated_at)
      VALUES('a',1,1,30,1,'now');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('f-utc','Uutc','UTC顧客','a');
    INSERT INTO chats(id,friend_id,status,last_customer_message_at,created_at,updated_at)
      VALUES('c-utc','f-utc','unread','2026-10-15T20:00:00.000Z','now','now');
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,sent_by_staff_id,created_at)
      VALUES('m-utc','f-utc','outgoing','text','utc','manual','a','s','2026-10-16T09:10:00.000Z');
    UPDATE chats SET last_operator_message_at='2026-10-16T09:10:00.000Z' WHERE id='c-utc';
  `);
  // 確定前に設定をオフ・全日計測へ変えても、返信時点の設定（期限30分・営業時間09-18 UTC）で確定される
  const app = gapApp(fixture, [inboxSla]);
  expect((await gapCall(app, '/api/inbox/routing-settings?account_id=a', 'PUT', {
    strategy: 'none', targets: [], enabled: false, firstResponseMinutes: 5, businessHoursOnly: false, expectedVersion: 1,
  })).status).toBe(200);

  const res = await gapCall(app, path);
  expect(res.status).toBe(200);
  const { data } = await res.json() as {
    data: { byStaff: Array<{ staffId: string; medianFirstResponseMinutes: number; withinSlaRate: number }> };
  };
  expect(data.byStaff.find(x => x.staffId === 's')).toMatchObject({
    medianFirstResponseMinutes: 10,
    withinSlaRate: 100,
  });
  expect(fixture.raw.prepare("SELECT due_at,minutes,settled FROM inbox_response_samples WHERE chat_id='c-utc'").get())
    .toEqual({ due_at: '2026-10-16T09:30:00.000Z', minutes: 10, settled: 1 });
});
