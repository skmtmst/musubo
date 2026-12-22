import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { asD1 } from './d1-test-helper.js';
import { createTemplate, saveTemplateDraft, publishTemplate, getTemplateById } from '../src/templates.js';
test('818 は送信済みの本文・宛先・日時を変更せず、既存行の送り手は空のまま', () => {
    const raw = new Database(':memory:');
    try {
        raw.exec(`CREATE TABLE broadcasts(id TEXT PRIMARY KEY,message_content TEXT,status TEXT,sent_at TEXT);
 CREATE TABLE templates(id TEXT PRIMARY KEY,message_content TEXT);CREATE TABLE template_versions(id TEXT PRIMARY KEY);
 CREATE TABLE line_accounts(id TEXT PRIMARY KEY);CREATE TABLE line_senders(id TEXT PRIMARY KEY);CREATE TABLE friends(id TEXT PRIMARY KEY);
 INSERT INTO broadcasts VALUES('old','元の内容','sent','2026-12-20');INSERT INTO templates VALUES('t','本文');`);
        raw.exec(readFileSync(new URL('../migrations/818_broadcast_correction_senders.sql', import.meta.url), 'utf8'));
        expect(raw.prepare('SELECT * FROM broadcasts').get()).toEqual({ id: 'old', message_content: '元の内容', status: 'sent', sent_at: '2026-12-20', correction_of_broadcast_id: null, sender_id: null, sender_snapshot_json: null });
        expect(raw.prepare('SELECT message_content,sender_id FROM templates').get()).toEqual({ message_content: '本文', sender_id: null });
    }
    finally {
        raw.close();
    }
});
test('テンプレートの送り手は下書きだけを更新し、公開時に控えと版履歴へ保存する', async () => {
    const raw = new Database(':memory:');
    raw.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8'));
    const db = asD1(raw);
    try {
        raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','ch','店','token','secret');
 INSERT INTO line_senders(id,account_id,name,visibility,created_by,updated_at,idempotency_key,request_json) VALUES('s','a','担当','all','o','2026-12-21','s','{}');`);
        const draft = await createTemplate(db, { name: '案内', messageType: 'text', messageContent: '本文', lineAccountId: 'a', senderId: 's', senderSnapshotJson: '{"name":"予約係"}' });
        expect(draft.sender_id).toBeNull();
        expect(draft.draft_sender_id).toBe('s');
        await publishTemplate(db, draft.id, { expectedVersion: 0, expectedDraftRevision: 1, idempotencyKey: 'publish-1' });
        expect((await getTemplateById(db, draft.id))!.sender_snapshot_json).toBe('{"name":"予約係"}');
        await saveTemplateDraft(db, draft.id, { expectedVersion: 1, expectedDraftRevision: 0, senderId: null, senderSnapshotJson: null });
        expect((await getTemplateById(db, draft.id))!.sender_id).toBe('s');
        await publishTemplate(db, draft.id, { expectedVersion: 1, expectedDraftRevision: 1, idempotencyKey: 'publish-2' });
        expect((await getTemplateById(db, draft.id))!.sender_id).toBeNull();
        expect(raw.prepare('SELECT sender_id,sender_snapshot_json FROM template_versions WHERE template_id=? ORDER BY version_number').all(draft.id)).toEqual([{ sender_id: 's', sender_snapshot_json: '{"name":"予約係"}' }, { sender_id: null, sender_snapshot_json: null }]);
    }
    finally {
        raw.close();
    }
});

test('訂正宛先を友だちで探すときは単独索引を使い、全件走査しない', () => {
    const raw = new Database(':memory:');
    try {
        raw.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8'));
        const plan = raw.prepare('EXPLAIN QUERY PLAN SELECT broadcast_id FROM broadcast_correction_recipients WHERE friend_id=?').all('friend') as { detail: string }[];
        expect(plan.some(row => row.detail.includes('SEARCH broadcast_correction_recipients USING INDEX idx_broadcast_correction_recipients_friend (friend_id=?)'))).toBe(true);
        const columns = raw.prepare('PRAGMA index_info(idx_broadcast_correction_recipients_friend)').all() as { name: string }[];
        expect(columns.map(column => column.name)).toEqual(['friend_id']);
    } finally {
        raw.close();
    }
});
