import { beforeEach, afterEach, expect, test } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { broadcasts } from './broadcasts.js';
let d: SqliteD1;
function app(options: {
    readOnly?: boolean;
    tenantId?: string;
    impersonation?: boolean;
} = {}) {
    const a = new Hono<Env>();
    a.use('*', async (c, next) => {
        c.env = { DB: d.db } as Env['Bindings'];
        c.set('staff', { id: 'o', name: '管理者', role: 'owner', readOnly: !!options.readOnly, tenantId: options.tenantId ?? 't' });
        if (options.impersonation)
            c.set('impersonation', { id: 'im', tenantId: 't', mode: 'write', piiRevealed: true, startedAt: '2026-12-21' });
        await next();
    });
    a.route('/', broadcasts);
    return a;
}
function create(key = 'correction-1', options = {}) { return app(options).request('/api/broadcasts/original/correction', { method: 'POST', headers: { 'Idempotency-Key': key } }); }
beforeEach(() => {
    d = createTestD1();
    d.raw.exec(`
 INSERT INTO tenants(id,name) VALUES('t','店'),('other','他店');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','ch','店','token','secret','t');
 INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('o','管理者','owner','key','t');
 INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('sent','Usent','届いた人','a'),('failed','Ufailed','失敗した人','a');
 INSERT INTO broadcasts(id,title,message_type,message_content,target_type,line_account_id,status,total_count,success_count) VALUES('original','元配信','text','元の内容','tag','a','sent',2,1);
 INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,broadcast_id) VALUES('m','sent','outgoing','text','元の内容','broadcast','a','original');
 `);
});
afterEach(() => d.raw.close());
test('訂正は成功者と元内容を引き継ぎ、元配信・送信記録は不変、再試行も1件', async () => {
    const original = d.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get('original');
    const first = await create();
    expect(first.status).toBe(201);
    const result = await first.json() as any;
    const draft = d.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get(result.data.broadcastId) as any;
    expect(draft).toMatchObject({ status: 'draft', correction_of_broadcast_id: 'original' });
    expect(draft.message_content).toContain('元の内容');
    expect(draft.message_content).toContain('正しくは');
    expect(d.raw.prepare('SELECT friend_id FROM broadcast_correction_recipients').all()).toEqual([{ friend_id: 'sent' }]);
    expect(d.raw.prepare('SELECT * FROM broadcasts WHERE id=?').get('original')).toEqual(original);
    expect(d.raw.prepare('SELECT content FROM messages_log WHERE id=?').get('m')).toEqual({ content: '元の内容' });
    const second = await create();
    expect(second.status).toBe(200);
    expect((await second.json() as any).data.broadcastId).toBe(draft.id);
    expect(d.raw.prepare('SELECT count(*) n FROM broadcast_corrections').get()).toEqual({ n: 1 });
});
test('閲覧のみ・別店舗・代理ログインを拒否し下書きを作らない', async () => {
    for (const [options, status] of [[{ readOnly: true }, 403], [{ tenantId: 'other' }, 404], [{ impersonation: true }, 403]] as const)
        expect((await create('denied', options)).status).toBe(status);
    expect(d.raw.prepare('SELECT count(*) n FROM broadcasts').get()).toEqual({ n: 1 });
});
test('下書きの送り手は別アカウントを拒否し、正しいアカウントでは控えを保存する', async () => {
    d.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('b','ch2','他店','token','secret','other');
 INSERT INTO line_senders(id,account_id,name,visibility,created_by,updated_at,idempotency_key,request_json) VALUES('sender-a','a','予約係','all','o','2026-12-21','s-a','{}'),('sender-b','b','別店舗','all','o','2026-12-21','s-b','{}');`);
    const save = (senderId: string) => app().request('/api/broadcasts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ title: '下書き', targetType: 'all', messageType: 'text', messageContent: '本文', lineAccountId: 'a', senderId, saveAsDraft: true }) });
    expect((await save('sender-b')).status).toBe(404);
    const valid = await save('sender-a');
    expect(valid.status).toBe(201);
    expect((await valid.json() as any).data).toMatchObject({ senderId: 'sender-a', sender: { name: '予約係' } });
});
test('模擬配信を訂正経由で実送信の下書きへ変換しない',async()=>{
 d.raw.exec(`INSERT INTO broadcast_execution_contexts(broadcast_id,account_id,purpose,created_via,created_by,request_key,request_fingerprint) VALUES('original','a','notice','manual','o','simulation','simulation')`);
 expect((await create()).status).toBe(409);expect(d.raw.prepare('SELECT count(*) n FROM broadcast_corrections').get()).toEqual({n:0});
});
test('旧形式の画像URLを安全に引き継ぎ、テスト記録を訂正宛先へ追加しない',async()=>{
 d.raw.exec("UPDATE broadcasts SET message_type='image',message_content='https://example.test/image.png' WHERE id='original';INSERT INTO messages_log(id,friend_id,direction,message_type,content,source,line_account_id,broadcast_id,delivery_type) VALUES('test','failed','outgoing','text','試験','broadcast','a','original','test')");
 const res=await create();expect(res.status).toBe(201);const id=(await res.json() as any).data.broadcastId;const draft=d.raw.prepare('SELECT message_bubbles_json FROM broadcasts WHERE id=?').get(id) as {message_bubbles_json:string};expect(JSON.parse(draft.message_bubbles_json)[1].content).toEqual({originalContentUrl:'https://example.test/image.png',previewImageUrl:'https://example.test/image.png'});expect(d.raw.prepare('SELECT friend_id FROM broadcast_correction_recipients WHERE broadcast_id=?').all(id)).toEqual([{friend_id:'sent'}]);
});
