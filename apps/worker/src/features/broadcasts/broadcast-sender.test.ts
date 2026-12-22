import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import { createBroadcast, getBroadcastById } from '@line-crm/db';
import { processBroadcastSend, processQueuedBroadcasts, processScheduledBroadcasts } from './broadcast.js';
import { createCorrection } from '../../services/broadcast-corrections.js';
import { effectiveBroadcastSender } from '../../services/broadcast-sender.js';
import { broadcastSendPreview } from '../../services/gap-send-preview.js';
import type { LineClient } from '@line-crm/line-sdk';
vi.mock('@line-crm/line-sdk', async (importOriginal) => ({ ...await importOriginal<typeof import('@line-crm/line-sdk')>(), LineClient: class {
        broadcast = broadcast;
        multicast = multicast;
        pushMessageWithRequestId = push;
    } }));
let d: SqliteD1;
const broadcast = vi.fn(), multicast = vi.fn(), push = vi.fn();
const client = { broadcast, multicast, pushMessageWithRequestId: push } as unknown as LineClient;
beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
    d = createTestD1();
    for (const fn of [broadcast, multicast, push])
        fn.mockReset().mockResolvedValue({ requestId: 'mock' });
    d.raw.exec(`INSERT INTO tenants(id,name) VALUES('t','店');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','ch','店','token','secret','t');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('o','担当','owner','key','t');
 INSERT INTO line_senders(id,account_id,name,visibility,created_by,updated_at,idempotency_key,request_json) VALUES('s','a','新しい名前','all','o','2026-12-21','sender','{}');
 INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('f','Uf','お客さま','a');
 INSERT INTO tags(id,name,line_account_id) VALUES('tag','対象','a');
 INSERT INTO friend_tags(friend_id,tag_id) VALUES('f','tag');`);
});
afterEach(() => { d.raw.close(); vi.unstubAllGlobals(); });
async function draft(id: string, target: 'all' | 'tag' | 'segment', personal = false) { return createBroadcast(d.db, { id, title: '配信', messageType: 'text', messageContent: personal ? 'こんにちは{{name}}' : '本文', targetType: target, targetTagId: target === 'tag' ? 'tag' : null, lineAccountId: 'a', segmentConditions: target === 'segment' ? JSON.stringify({ operator: 'AND', rules: [{ type: 'is_following', value: true }] }) : null, senderId: 's', senderSnapshotJson: '{"name":"予約時の名前"}' }); }
test.each(['all', 'tag', 'segment', 'personal'] as const)('送り手の控えを %s 経路へ渡し記録する', async (route) => {
    await draft('b', route === 'personal' ? 'segment' : route, route === 'personal');
    await processBroadcastSend(d.db, client, 'b');
    if (route === 'segment' || route === 'personal')
        await processQueuedBroadcasts(d.db, client);
    const calls = route === 'all' ? broadcast.mock.calls : route === 'personal' ? push.mock.calls : multicast.mock.calls;
    expect(calls).toHaveLength(1);
    const messages = route === 'all' ? calls[0][0] : calls[0][1];
    expect(messages[0].sender).toEqual({ name: '予約時の名前' });
    if (route !== 'all')
        expect(d.raw.prepare("SELECT sender_id,sender_snapshot_json FROM messages_log WHERE broadcast_id='b'").all()).toEqual([{ sender_id: 's', sender_snapshot_json: '{"name":"予約時の名前"}' }]);
    const b = (await getBroadcastById(d.db, 'b'))!;
    expect(b.sender_snapshot_json).toBe('{"name":"予約時の名前"}');
});
test('無効化は予約の控えを保ち、退職した本人用の送り手だけ店の名前へ戻す', async () => {
    const b = await draft('b', 'all');
    d.raw.exec("UPDATE line_senders SET status='inactive',name='変更後' WHERE id='s'");
    expect(await effectiveBroadcastSender(d.db, b)).toEqual({ name: '予約時の名前' });
    d.raw.exec("UPDATE line_senders SET visibility='owner_only',owner_staff_id='o' WHERE id='s';UPDATE staff_members SET is_active=0 WHERE id='o'");
    expect(await effectiveBroadcastSender(d.db, b)).toBeNull();
    await processBroadcastSend(d.db, client, 'b');
    expect(broadcast.mock.calls[0][0][0].sender).toBeUndefined();
    expect((await getBroadcastById(d.db,'b'))!.sender_snapshot_json).toBeNull();
});
test('訂正の固定宛先を後から増やさず、元の送信済み行を保持してキューから送る', async () => {
    await draft('old', 'tag');
    await processBroadcastSend(d.db, client, 'old');
    const original = (await getBroadcastById(d.db, 'old'))!;
    const { broadcastId } = await createCorrection(d.db, original, 'correction', 'o');
    d.raw.exec("INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('new','Unew','新規','a');INSERT INTO friend_tags(friend_id,tag_id) VALUES('new','tag')");
    expect((await broadcastSendPreview(d.db, (await getBroadcastById(d.db, broadcastId))!)).recipients).toBe(1);
    multicast.mockClear();
    await processBroadcastSend(d.db, client, broadcastId);
    await processQueuedBroadcasts(d.db, client);
    expect(multicast.mock.calls[0][0]).toEqual(['Uf']);
    expect((await getBroadcastById(d.db, 'old'))!.message_content).toBe('本文');
    expect((await getBroadcastById(d.db, broadcastId))!.status).toBe('sent');
    await processQueuedBroadcasts(d.db, client);
    expect(multicast).toHaveBeenCalledTimes(1);
});
test('予約は無効化後も予約時の名前で送り、再開は送達済みの相手へ二度送らない', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input) => { const url = String(input); if (url.endsWith('/consumption'))
        return new Response('{"totalUsage":0}'); if (url.endsWith('/quota'))
        return new Response('{"type":"limited","value":1000}'); throw new Error('Unexpected network request'); }));
    await draft('b', 'tag');
    d.raw.exec("UPDATE broadcasts SET status='scheduled',scheduled_at='2026-01-01T00:00:00Z' WHERE id='b';UPDATE line_senders SET status='inactive' WHERE id='s'");
    await processScheduledBroadcasts(d.db, client);
    await processQueuedBroadcasts(d.db, client);
    expect(multicast).toHaveBeenCalledTimes(1);
    expect(multicast.mock.calls[0][1][0].sender).toEqual({ name: '予約時の名前' });
    expect(d.raw.prepare("SELECT sender_snapshot_json FROM messages_log WHERE broadcast_id='b'").get()).toEqual({ sender_snapshot_json: '{"name":"予約時の名前"}' });
    await processScheduledBroadcasts(d.db, client);
    await processQueuedBroadcasts(d.db, client);
    expect(multicast).toHaveBeenCalledTimes(1);
});
