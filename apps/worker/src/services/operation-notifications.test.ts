import { beforeEach, describe, expect, it, vi } from 'vitest';

const pushMessage = vi.hoisted(() => vi.fn(async (_to:string,_messages:unknown[],_key?:string) => ({})));
const sendViaXServerRelay = vi.hoisted(() => vi.fn(async (_url:string,_secret:string,_input:{to:string;subject:string;body:string}):Promise<void> => {
  throw new Error('email provider unavailable');
}));

vi.mock('@line-crm/line-sdk', () => ({
  LineClient: class { pushMessage = pushMessage; },
}));
vi.mock('./support-relay.js', () => ({ sendViaXServerRelay }));

import { enqueueOperationNotifications, stopOperationCapabilities } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processOperationNotificationOutbox } from './operation-notifications.js';

/*
 * A1（12/12）：緊急停止・復旧の知らせはメールだけを積む。
 * ここでは A1 より前に積まれた LINE の行が残っていた場合の送り方（二重送信・宛先の範囲）を
 * 引き続き確かめるため、メールの行を写して LINE の行を足す。
 */
async function enqueueWithLegacyLine(
  db: Parameters<typeof enqueueOperationNotifications>[0],
  input: Parameters<typeof enqueueOperationNotifications>[1],
) {
  const queued = await enqueueOperationNotifications(db, input);
  await db.prepare(
    `INSERT INTO operation_notification_outbox
       (id, incident_id, event_kind, channel, status, payload_json, next_attempt_at, created_at, updated_at)
     SELECT 'legacy-line-' || id, incident_id, event_kind, 'line', status, payload_json, next_attempt_at, created_at, updated_at
       FROM operation_notification_outbox WHERE incident_id = ? AND event_kind = ? AND channel = 'email'`,
  ).bind(input.incidentId, input.eventKind).run();
  return queued;
}

describe('operation notification outbox', () => {
  beforeEach(() => {
    pushMessage.mockClear();
    sendViaXServerRelay.mockClear();
  });

  it('緊急停止・復旧の知らせはメールの行だけを積み、LINE の行は積まない（A1）', async () => {
    const testDb = createTestD1();
    testDb.raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
       VALUES ('account-1', 'channel-1', 'LINE 1', 'token', 'secret')`,
    ).run();
    testDb.raw.prepare(
      `INSERT INTO staff_members (id, name, email, role, api_key, line_user_id)
       VALUES ('owner-1', 'Owner', 'owner@example.test', 'owner', 'api-key', 'U-owner')`,
    ).run();
    const stopped = await stopOperationCapabilities(testDb.db, {
      lineAccountId: 'account-1', capabilities: ['broadcast_dispatch'], expectedVersion: 0,
      actorId: 'owner-1', reason: '障害対応',
    });
    if (stopped.status !== 'changed') throw new Error('stop failed');
    await expect(enqueueOperationNotifications(testDb.db, {
      incidentId: stopped.incident.id, eventKind: 'stopped', payload: { reason: '障害対応' },
    })).resolves.toEqual([{ channel: 'email', status: 'queued' }]);
    expect(testDb.raw.prepare('SELECT channel FROM operation_notification_outbox').all())
      .toEqual([{ channel: 'email' }]);
  });

  it('（A1前に積まれたLINEの行）メール障害でもLINE通知を完了し、メールだけ再試行へ残す', async () => {
    const testDb = createTestD1();
    testDb.raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
       VALUES ('account-1', 'channel-1', 'LINE 1', 'token', 'secret')`,
    ).run();
    testDb.raw.prepare(
      `INSERT INTO staff_members (id, name, email, role, api_key, line_user_id)
       VALUES ('owner-1', 'Owner', 'owner@example.test', 'owner', 'api-key', 'U-owner')`,
    ).run();
    const stopped = await stopOperationCapabilities(testDb.db, {
      lineAccountId: 'account-1', capabilities: ['broadcast_dispatch'], expectedVersion: 0,
      actorId: 'owner-1', reason: '障害対応',
    });
    if (stopped.status !== 'changed') throw new Error('stop failed');
    await enqueueWithLegacyLine(testDb.db, {
      incidentId: stopped.incident.id, eventKind: 'stopped', payload: { reason: '障害対応' },
    });

    const env = {
      DB: testDb.db,
      LINE_CHANNEL_ACCESS_TOKEN: 'token',
      XSERVER_RELAY_URL: 'https://relay.example.test',
      XSERVER_RELAY_SECRET: 'secret',
    } as Env['Bindings'];
    await expect(processOperationNotificationOutbox(env)).resolves.toEqual({ sent: 1, failed: 1 });
    expect(pushMessage).toHaveBeenCalledOnce();
    expect(sendViaXServerRelay).toHaveBeenCalledOnce();
    expect(testDb.raw.prepare(
      'SELECT channel, status FROM operation_notification_outbox ORDER BY channel',
    ).all()).toEqual([
      { channel: 'email', status: 'failed' },
      { channel: 'line', status: 'sent' },
    ]);
  });

  it('メール通知の「緊急停止・復旧」をオフにした人には送らず、未設定の人には送る', async () => {
    sendViaXServerRelay.mockImplementation(async () => undefined);
    const testDb = createTestD1();
    testDb.raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
       VALUES ('account-1', 'channel-1', 'LINE 1', 'token', 'secret')`,
    ).run();
    const add = testDb.raw.prepare(
      `INSERT INTO staff_members (id, name, email, role, api_key, notification_preferences)
       VALUES (?, ?, ?, 'owner', ?, ?)`,
    );
    add.run('on-1', 'On', 'on@example.test', 'key-on', '{}');
    add.run('off-1', 'Off', 'off@example.test', 'key-off', JSON.stringify({ emergency: { email: false, line: false } }));
    const stopped = await stopOperationCapabilities(testDb.db, {
      lineAccountId: 'account-1', capabilities: ['broadcast_dispatch'], expectedVersion: 0,
      actorId: 'on-1', reason: '障害対応',
    });
    if (stopped.status !== 'changed') throw new Error('stop failed');
    await enqueueOperationNotifications(testDb.db, {
      incidentId: stopped.incident.id, eventKind: 'stopped', payload: { reason: '障害対応' },
    });
    const env = {
      DB: testDb.db, LINE_CHANNEL_ACCESS_TOKEN: 'token',
      XSERVER_RELAY_URL: 'https://relay.example.test', XSERVER_RELAY_SECRET: 'secret',
    } as Env['Bindings'];
    await processOperationNotificationOutbox(env);
    const recipients = sendViaXServerRelay.mock.calls.map((call) => call[2].to);
    expect(recipients).toEqual(['on@example.test']);
    sendViaXServerRelay.mockImplementation(async () => { throw new Error('email provider unavailable'); });
  });
});

it.each(['line','email'] as const)('SEND-S05: %s の途中失敗後も成功済み宛先には二度送らない',async(channel)=>{
 const f=createTestD1();
 f.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','試験','fixture','fixture')");
 for(const id of ['a','b'])f.raw.prepare("INSERT INTO staff_members(id,name,email,role,api_key,line_user_id) VALUES(?,?,?,'owner',?,?)").run(id,id,id+'@fixture.test',id,'U-'+id);
 const stopped=await stopOperationCapabilities(f.db,{lineAccountId:'a',capabilities:['broadcast_dispatch'],expectedVersion:0,actorId:'a',reason:'fixture'});
 if(stopped.status!=='changed')throw new Error('fixture');
 await enqueueWithLegacyLine(f.db,{incidentId:stopped.incident.id,eventKind:'stopped',payload:{reason:'fixture'}});
 f.raw.prepare('DELETE FROM operation_notification_outbox WHERE channel<>?').run(channel);
 const delivered:string[]=[];let rejected=false;
 const fake=async(to:string)=>{delivered.push(to);if(to.endsWith('b')||to.startsWith('b@')){if(!rejected){rejected=true;throw Object.assign(new Error('fixture'),channel==='line'?{status:429,retryAfter:'0'}:{});}}};
 pushMessage.mockImplementation((to)=>fake(to) as never);sendViaXServerRelay.mockImplementation((_url,_secret,input)=>fake(input.to) as never);
 const env={DB:f.db,LINE_CHANNEL_ACCESS_TOKEN:'fixture',XSERVER_RELAY_URL:'https://fixture.invalid',XSERVER_RELAY_SECRET:'fixture'} as Env['Bindings'];
 await processOperationNotificationOutbox(env);
 f.raw.exec("INSERT INTO staff_members(id,name,email,role,api_key,line_user_id) VALUES('c','c','c@fixture.test','owner','c','U-c'); UPDATE staff_members SET email='changed@fixture.test',line_user_id='U-changed' WHERE id='b'");
 f.raw.exec("UPDATE operation_notification_outbox SET next_attempt_at='2000'; UPDATE outbound_send_requests SET next_retry_at='2000' WHERE status='failed'");
 await processOperationNotificationOutbox(env);
 expect(delivered.filter(to=>to==='U-a'||to==='a@fixture.test')).toHaveLength(1);
 expect(delivered).not.toContain('U-c');expect(delivered).not.toContain('c@fixture.test');expect(delivered).not.toContain('U-changed');
 expect(delivered.filter(to=>to==='U-b'||to==='b@fixture.test')).toHaveLength(channel==='line'?2:1);
 expect(f.raw.prepare('SELECT status,last_error FROM operation_notification_outbox').get()).toEqual({status:channel==='line'?'sent':'failed',last_error:channel==='line'?null:'notification_delivery_unknown'});
 f.raw.close();
});

it('/SEND-S05: 通知の完了保存が0件なら成功を返さず、補完でも二度送らない', async () => {
  const f = createTestD1();
  try {
    pushMessage.mockReset().mockResolvedValue({});
    f.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','人工','fixture','fixture'); INSERT INTO staff_members(id,name,role,api_key,line_user_id) VALUES('a','人工','owner','fixture','U-a')");
    const stopped = await stopOperationCapabilities(f.db, { lineAccountId: 'a', capabilities: ['broadcast_dispatch'], expectedVersion: 0, actorId: 'a', reason: 'fixture' });
    if (stopped.status !== 'changed') throw new Error('fixture');
    await enqueueWithLegacyLine(f.db, { incidentId: stopped.incident.id, eventKind: 'stopped', payload: { reason: 'fixture' } });
    f.raw.exec("DELETE FROM operation_notification_outbox WHERE channel='email'; CREATE TRIGGER ignore_completion BEFORE UPDATE ON operation_notification_outbox WHEN NEW.status='sent' BEGIN SELECT RAISE(IGNORE); END");
    const env = { DB: f.db, LINE_CHANNEL_ACCESS_TOKEN: 'fixture' } as Env['Bindings'];
    await expect(processOperationNotificationOutbox(env)).resolves.toEqual({ sent: 0, failed: 1 });
    expect(f.raw.prepare('SELECT status,last_error FROM operation_notification_outbox').get()).toEqual({ status: 'failed', last_error: 'notification_delivery_unknown' });
    f.raw.exec("DROP TRIGGER ignore_completion; UPDATE operation_notification_outbox SET next_attempt_at='2000'");
    await expect(processOperationNotificationOutbox(env)).resolves.toEqual({ sent: 1, failed: 0 });
    expect(pushMessage).toHaveBeenCalledTimes(1);
  } finally {
    f.raw.close();
  }
});

it('/SEND-S05: 宛先の固定を保存できなければ送信を始めない', async () => {
  const f = createTestD1();
  try {
    pushMessage.mockReset().mockResolvedValue({});
    f.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','c','人工','fixture','fixture'); INSERT INTO staff_members(id,name,role,api_key,line_user_id) VALUES('a','人工','owner','fixture','U-a')");
    const stopped = await stopOperationCapabilities(f.db, { lineAccountId: 'a', capabilities: ['broadcast_dispatch'], expectedVersion: 0, actorId: 'a', reason: 'fixture' });
    if (stopped.status !== 'changed') throw new Error('fixture');
    await enqueueWithLegacyLine(f.db, { incidentId: stopped.incident.id, eventKind: 'stopped', payload: { reason: 'fixture' } });
    f.raw.exec("DELETE FROM operation_notification_outbox WHERE channel='email'; CREATE TRIGGER ignore_recipients BEFORE UPDATE ON operation_notification_outbox WHEN NEW.payload_json<>OLD.payload_json BEGIN SELECT RAISE(IGNORE); END");
    const env = { DB: f.db, LINE_CHANNEL_ACCESS_TOKEN: 'fixture' } as Env['Bindings'];
    await expect(processOperationNotificationOutbox(env)).resolves.toEqual({ sent: 0, failed: 1 });
    expect(pushMessage).not.toHaveBeenCalled();
    expect(f.raw.prepare('SELECT status,last_error FROM operation_notification_outbox').get()).toEqual({ status: 'failed', last_error: 'notification_delivery_failed' });
    f.raw.exec("DROP TRIGGER ignore_recipients; UPDATE operation_notification_outbox SET next_attempt_at='2000'");
    await expect(processOperationNotificationOutbox(env)).resolves.toEqual({ sent: 1, failed: 0 });
    expect(pushMessage).toHaveBeenCalledTimes(1);
  } finally {
    f.raw.close();
  }
});


it.each(['line', 'email'].flatMap(channel=>[false,true].map(frozen=>({channel,frozen}))))('tenant boundary: $channel frozen=$frozen notifications stay within the incident account', async ({channel,frozen}) => {
  const f = createTestD1();
  try {
    pushMessage.mockReset().mockResolvedValue({});
    sendViaXServerRelay.mockReset().mockResolvedValue(undefined);
    f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','Other');
      INSERT INTO line_accounts(id,channel_id,name,tenant_id,channel_access_token,channel_secret) VALUES('local','local','Local',NULL,'fixture','fixture'),('other','other','Other','other','fixture','fixture');
      INSERT INTO staff_members(id,name,role,api_key,email,line_user_id,tenant_id,account_scope) VALUES
      ('local','Local','owner','local','local@test.invalid','U-local',NULL,'all'),
      ('foreign','Foreign','owner','foreign','foreign@test.invalid','U-foreign','other','all'),
      ('restricted','Restricted','admin','restricted','restricted@test.invalid','U-restricted',NULL,'accounts');`);
    const stopped = await stopOperationCapabilities(f.db, {lineAccountId:'local',capabilities:['broadcast_dispatch'],expectedVersion:0,actorId:'local',reason:'fixture'});
    if(stopped.status !== 'changed') throw new Error('fixture');
    await enqueueWithLegacyLine(f.db,{incidentId:stopped.incident.id,eventKind:'stopped',payload:frozen?{notificationRecipients:channel==='line'?['U-local','U-foreign','U-restricted']:['local@test.invalid','foreign@test.invalid','restricted@test.invalid']}:{}});
    f.raw.prepare('DELETE FROM operation_notification_outbox WHERE channel <> ?').run(channel);
    await processOperationNotificationOutbox({DB:f.db,LINE_CHANNEL_ACCESS_TOKEN:'fixture',XSERVER_RELAY_URL:'https://fixture.invalid',XSERVER_RELAY_SECRET:'fixture'} as Env['Bindings']);
    const targets = channel === 'line' ? pushMessage.mock.calls.map(c=>c[0]) : sendViaXServerRelay.mock.calls.map(c=>c[2].to);
    expect(targets).toEqual([channel === 'line' ? 'U-local' : 'local@test.invalid']);
  } finally {f.raw.close();}
});


it('tenant boundary: global operation notification stays with default tenant owners', async()=>{
 const f=createTestD1();try{
 pushMessage.mockReset().mockResolvedValue({});
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','Other');
 INSERT INTO staff_members(id,name,role,api_key,line_user_id,tenant_id) VALUES
 ('owner','Owner','owner','owner','U-owner',NULL),('admin','Admin','admin','admin','U-admin',NULL),('foreign','Foreign','owner','foreign','U-foreign','other');`);
 const stopped=await stopOperationCapabilities(f.db,{lineAccountId:null,capabilities:['broadcast_dispatch'],expectedVersion:0,actorId:'owner',reason:'fixture'});
 if(stopped.status!=='changed')throw new Error('fixture');
 await enqueueWithLegacyLine(f.db,{incidentId:stopped.incident.id,eventKind:'stopped',payload:{}});
 f.raw.exec("DELETE FROM operation_notification_outbox WHERE channel='email'");
 await processOperationNotificationOutbox({DB:f.db,LINE_CHANNEL_ACCESS_TOKEN:'fixture'} as Env['Bindings']);
 expect(pushMessage.mock.calls.map(c=>c[0])).toEqual(['U-owner']);
 }finally{f.raw.close()}
});
