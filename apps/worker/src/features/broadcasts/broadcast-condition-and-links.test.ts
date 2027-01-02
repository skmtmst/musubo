/* 消えた条件で止める守りと、リンクの差し込み・押されたときの追加処理の守りが、同じ配信で重なっても両方効くことを守る。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';

const line = vi.hoisted(() => ({ sent: [] as Array<{ to: string | string[]; messages: any[] }>, afterSend: undefined as (() => void) | undefined }));
vi.mock('@line-crm/line-sdk', async original => {
  const send = (to: string | string[], messages: any[]) => { line.sent.push({ to, messages }); line.afterSend?.(); return { requestId: 'r' }; };
  return { ...await original<typeof import('@line-crm/line-sdk')>(), LineClient: class {
    async broadcast(messages: any[]) { return send('all', messages); }
    async multicast(to: string[], messages: any[]) { return send(to, messages); }
    async pushMessage(to: string, messages: any[]) { return send(to, messages); }
    async pushMessageWithRequestId(to: string, messages: any[]) { return send(to, messages); }
  } };
});
const { LineClient } = await import('@line-crm/line-sdk');
const { broadcastConditionNotice } = await import('./broadcast-condition-notice.js');
const { processQueuedBroadcasts, processScheduledBroadcasts } = await import('./broadcast.js');

const WORKER = 'https://worker.test';
const LINK = 'https://example.test/r?p={{var.parking}}';
const TRACKED = /^https:\/\/worker\.test\/t\/[A-Za-z0-9_-]+$/;
const conflict = JSON.stringify([{ id: 'm', type: 'rich_message', content: { imageUrl: 'https://image.test/map/1040', baseUrl: 'https://image.test/map', baseSize: { width: 1040, height: 520 }, altText: '案内',
  tapAreas: [{ x: 0, y: 0, width: 100, height: 100, actionType: 'uri', label: '予約する', uri: 'https://example.test/r?n={{name}}', tapExtras: { tagIds: ['keep'], scoreChange: null } }] } }]);
const excluding = (tag: string) => JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_not_exists', value: tag }] });
let sql: SqliteD1;

beforeEach(() => {
  line.sent = []; line.afterSend = undefined;
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => new Response(String(input).endsWith('/quota') ? '{"type":"limited","value":1000}' : '{"totalUsage":0}', { status: 200 })));
  sql = createTestD1();
  sql.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token,is_active) VALUES('a','ca','HONTEN','s','t',1),('b','cb','SHITEN','s','t',1);
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','Hanako','a',1),('f2','U2','Taro','a',1),('g1','V1','Jiro','b',1);
    INSERT INTO tags(id,name,line_account_id) VALUES('keep','予約','a'),('going','購入済み','a');
    INSERT INTO friend_tags(friend_id,tag_id) VALUES('f1','keep'),('f2','keep');
    INSERT INTO common_vars(id,line_account_id,name,var_key,type,value,version) VALUES('v1','a','駐車場','parking','boolean','true',1),('v2','b','駐車場','parking','boolean','false',1)`);
});
afterEach(() => { vi.unstubAllGlobals(); sql.raw.close(); });

function seed(extra: Record<string, unknown>) {
  const row: Record<string, unknown> = { id: 'bc', title: '案内', message_type: 'text', message_content: LINK, target_type: 'segment', segment_conditions: excluding('going'), track_links: 1, line_account_id: 'a', ...extra };
  sql.raw.prepare(`INSERT INTO broadcasts(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
}
const dedup = { target_type: 'multi-account-dedup', account_ids: '["a","b"]', dedup_priority: '["a","b"]', line_account_id: null, segment_conditions: null };
const due = { status: 'scheduled', scheduled_at: '2026-01-01T00:00:00.000Z' };
const queued = { status: 'sending', batch_offset: 0 };
const tick = async () => { for (let i = 0; i < 2; i++) { await processScheduledBroadcasts(sql.db, new LineClient('t') as never, WORKER); await processQueuedBroadcasts(sql.db, new LineClient('t') as never, WORKER); } };
const state = () => sql.raw.prepare('SELECT status,scheduled_at,stopped_at,batch_offset,batch_lock_at FROM broadcasts').get();
const events = () => sql.raw.prepare('SELECT event_type FROM notifications').pluck().all();
const count = (table: string) => sql.raw.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
const stoppedDraft = { status: 'draft', scheduled_at: null, stopped_at: null, batch_offset: 0, batch_lock_at: null };

it.each([
  ['細かい条件', {}], ['タグ', { target_type: 'tag', target_tag_id: 'keep', segment_conditions: null }],
  ['全員', { target_type: 'all', segment_conditions: null }], ['複数の店', dedup],
])('予約の送信権を取った後に追加処理で止めても、権利を残さず下書きへ戻す：%s', async (_name, extra) => {
  seed({ ...due, message_bubbles_json: conflict, ...extra });
  await tick();
  expect(line.sent).toEqual([]);
  expect(state()).toEqual(stoppedDraft);
  expect(new Set(events())).toEqual(new Set(['broadcast.stopped_before_send']));
});

it.each([['予約', due], ['分割', queued]])('消えた条件と追加処理の両方がある配信は、条件を先に確かめて1回だけ知らせる：%s', async (_name, start) => {
  seed({ ...start, message_bubbles_json: conflict, segment_conditions: excluding('gone') });
  await tick();
  expect(line.sent).toEqual([]);
  expect(state()).toEqual(stoppedDraft);
  expect(events()).toEqual(['broadcast.condition_missing']);
  expect(count('tracked_links')).toBe(0);
});

it('宛先を固定した直後に条件が消えたら、計測リンクを作った後でも送らず、差し込みのある本文を保ち、直せば届く', async () => {
  sql.raw.exec(`CREATE TRIGGER vanish AFTER INSERT ON broadcast_send_claims BEGIN DELETE FROM tags WHERE id='going'; END`);
  seed(due);
  await tick();
  expect(line.sent).toEqual([]);
  expect(state()).toEqual(stoppedDraft);
  expect(events()).toEqual(['broadcast.condition_missing']);
  expect(count('broadcast_send_claims')).toBe(0);
  expect(sql.raw.prepare('SELECT message_content FROM broadcasts').pluck().get()).toBe(LINK);

  sql.raw.exec('DROP TRIGGER vanish');
  sql.raw.prepare("UPDATE broadcasts SET status='scheduled',scheduled_at=?,segment_conditions=?").run(due.scheduled_at, JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'keep' }] }));
  await tick();
  expect(line.sent.map(x => x.to)).toEqual([['U1', 'U2']]);
  expect(line.sent[0].messages[0].text).toMatch(TRACKED);
  expect(count('tracked_links')).toBe(1);
  expect(state()).toMatchObject({ status: 'sent' });
});

const bodies = () => sql.raw.prepare("SELECT body FROM notifications WHERE event_type='broadcast.condition_missing'").pluck().all();
const MISSING = '条件に使っているタグが見つからないので';
const PARTIAL = `${MISSING}残りの配信を止めました。すでに送った分があります。同じ配信を作り直すと、届いた人へ二重に届きます`;
const UNSURE = '配信を止めました。届いたかどうか確かめられない分があります。同じ配信を作り直すと、二重に届くことがあります';
const seedShared = () => {
  sql.raw.exec(`INSERT INTO tags(id,name) VALUES('shared','共通'); INSERT INTO friend_tags(friend_id,tag_id) VALUES('f1','shared'),('g1','shared')`);
  seed({ ...dedup, ...queued, target_tag_id: 'shared' });
};

it('複数の店への配信で、1件も送る前に条件が消えたら「送っていません」と知らせる', async () => {
  seedShared();
  sql.raw.exec("DELETE FROM tags WHERE id='shared'");
  await tick();
  expect(line.sent).toEqual([]);
  expect(bodies()).toEqual([`${MISSING}送っていません。条件を選び直してください`]);
});

it('届いたか分からない分がある配信が、消えた条件で止まったら「送っていません」と言い切らない', async () => {
  seedShared();
  line.afterSend = () => { sql.raw.exec("DELETE FROM tags WHERE id='shared'"); throw new Error('応答が届く前に切れた'); };
  await tick();
  expect(line.sent).toHaveLength(1);
  expect(sql.raw.prepare("SELECT COUNT(*) FROM broadcast_send_claims WHERE state='sent'").pluck().get()).toBe(0);
  expect(bodies()).toEqual([MISSING + UNSURE]);
});

it('送達の記録を読めない時も「送っていません」と言い切らない', async () => {
  const broken = { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('読めない'); } }) }) };
  expect(await broadcastConditionNotice(broken as never, 'bc', MISSING)).toBe(MISSING + UNSURE);
});

it('複数の店への配信は、店ごとの計測リンクを保ったまま、途中で条件が消えたら次の店へ送らない', async () => {
  seedShared();
  line.afterSend = () => { sql.raw.exec("DELETE FROM tags WHERE id='shared'"); };
  await tick();
  expect(line.sent).toHaveLength(1);
  expect(line.sent[0].to).toEqual(['U1']);
  expect(line.sent[0].messages[0].text).toMatch(TRACKED);
  expect(state()).toMatchObject({ status: 'sending', stopped_at: expect.any(String), batch_offset: 0, batch_lock_at: null });
  expect(events()).toEqual(['broadcast.condition_missing']);
  expect(bodies()).toEqual([PARTIAL]);
});

it('一部の人に届いた配信の続きは、条件が消え追加処理が重なっていても、固定した残りの人へ内部の設定を出さずに届ける', async () => {
  seed({ ...queued, message_bubbles_json: conflict, segment_conditions: excluding('gone'), total_count: 2, success_count: 1 });
  sql.raw.exec(`INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state,dispatched_at) VALUES('bc','f1','a',1,'sent','2026-01-01T00:00:00.000Z'),('bc','f2','a',1,'claimed',NULL)`);
  await tick();
  expect(line.sent.map(x => x.to)).toEqual(['U2']);
  expect(line.sent[0].messages[0].actions[0].linkUri).toBe('https://example.test/r?n=Taro');
  expect(JSON.stringify(line.sent)).not.toContain('tapExtras');
  expect(events()).toEqual([]);
});
