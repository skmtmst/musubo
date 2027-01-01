/* 人ごとに違う値と追加処理を重ねた配信を、保存・予約・承認の依頼・送信・テスト送信の前に理由つきで断ることを守る。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gapApp, gapFixture } from '../test-utils/gap1.js';
import { broadcastApprovals } from './broadcast-approvals.js';
import { broadcasts } from './broadcasts.js';
import { parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set.js';
import { tapExtrasProblem } from '../features/broadcasts/broadcast-tap-extras-guard.js';

const sent = vi.hoisted(() => ({ count: 0 }));
vi.mock('@line-crm/line-sdk', () => ({ LineClient: class {
  async broadcast() { sent.count++; return { requestId: 'r' }; }
  async multicast() { sent.count++; return { requestId: 'r' }; }
  async pushMessage() { sent.count++; return {}; }
  async pushMessageWithRequestId() { sent.count++; return { data: {}, requestId: 'r' }; }
} }));
const FUTURE = '2026-11-30T03:00:00.000Z';
let d: ReturnType<typeof gapFixture>;

const bubbles = (uri: string, tapExtras: object | undefined = { tagIds: [], scoreChange: 5 }) => [{ id: 't', type: 'text', content: { text: 'お知らせ' } }, { id: 'm', type: 'rich_message', content: {
  imageUrl: 'https://image.test/map/1040', baseUrl: 'https://image.test/map', baseSize: { width: 1040, height: 520 }, altText: '案内',
  tapAreas: [{ x: 0, y: 0, width: 100, height: 100, label: '予約する', actionType: 'uri', uri, ...(tapExtras ? { tapExtras } : {}) }] } }];
const MIXED = 'https://example.test/r?n={{name}}';
const base = { title: '案内', messageType: 'text', messageContent: 'お知らせ', targetType: 'all', lineAccountId: 'a' };

function call(path: string, body: unknown, method = 'POST') {
  return gapApp(d, [broadcastApprovals, broadcasts], undefined, false, { WORKER_URL: 'https://worker.test', LINE_CHANNEL_ACCESS_TOKEN: 'unused' })
    .request(path, { method, headers: { 'Content-Type': 'application/json', 'X-Confirm-Irreversible': 'broadcast-send', Authorization: 'Bearer lh_session:quota-session' }, body: JSON.stringify(body) });
}
function seed(uri = MIXED, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { id: 'bc', title: '案内', message_type: 'text', message_content: 'お知らせ', message_bubbles_json: JSON.stringify(bubbles(uri)), target_type: 'all', status: 'draft', line_account_id: 'a', ...extra };
  d.raw.prepare(`INSERT INTO broadcasts(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row) as never[]);
}
async function refused(response: Response) {
  const body = await response.json() as { success: boolean; error: string; code?: string };
  expect(response.status, JSON.stringify(body)).toBe(400);
  expect(body).toMatchObject({ success: false, code: 'TAP_EXTRAS_PER_RECIPIENT' });
  expect(body.error).toContain('吹き出し2の「予約する」のリンク（名前）');
  expect(body.error).toContain('外してください');
  expect(sent.count).toBe(0);
}
const row = () => d.raw.prepare('SELECT status, scheduled_at, approval_status FROM broadcasts').get();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-31T03:00:00Z'));
  d = gapFixture(); sent.count = 0;
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('quota-session'))).toString('hex');
  const now = new Date().toISOString();
  d.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,created_at,step_up_at) VALUES(?,?,?,?,?)').run(hash, 'o', new Date(Date.now() + 3600000).toISOString(), now, now);
  vi.stubGlobal('fetch', vi.fn(async input => new Response(JSON.stringify(String(input).endsWith('/consumption') ? { totalUsage: 0 } : { type: 'limited', value: 1000 }))));
});
afterEach(() => { d.raw.close(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('作る時は、予約も送る準備の保存も断り、下書きだけ保存する', async () => {
  await refused(await call('/api/broadcasts', { ...base, messageBubbles: bubbles(MIXED), scheduledAt: FUTURE }));
  await refused(await call('/api/broadcasts', { ...base, messageBubbles: bubbles(MIXED) }));
  expect(d.raw.prepare('SELECT COUNT(*) FROM broadcasts').pluck().get()).toBe(0);
  expect((await call('/api/broadcasts', { ...base, messageBubbles: bubbles(MIXED), saveAsDraft: true })).status).toBe(201);
});

it.each([['全員同じ値', 'https://example.test/r?n={{account.name}}', undefined as object | undefined], ['追加処理なし', MIXED, null as never]])('断るのは重なった時だけ：%s', async (_name, uri, extras) => {
  expect((await call('/api/broadcasts', { ...base, messageBubbles: bubbles(uri, extras), scheduledAt: FUTURE })).status).toBe(201);
});

it('直す時も、中身の保存と予約は断り、下書きの保存と予約の取りやめはできる', async () => {
  seed();
  await refused(await call('/api/broadcasts/bc', { expectedVersion: 1, messageBubbles: bubbles(MIXED) }, 'PUT'));
  await refused(await call('/api/broadcasts/bc', { expectedVersion: 1, scheduledAt: FUTURE }, 'PUT'));
  expect(row()).toMatchObject({ status: 'draft', scheduled_at: null });
  expect((await call('/api/broadcasts/bc', { expectedVersion: 1, messageBubbles: bubbles(MIXED), saveAsDraft: true }, 'PUT')).status).toBe(200);
  d.raw.exec(`UPDATE broadcasts SET status='scheduled', scheduled_at='${FUTURE}', lock_version=1`);
  expect((await call('/api/broadcasts/bc', { expectedVersion: 1, scheduledAt: null }, 'PUT')).status).toBe(200);
  expect(row()).toMatchObject({ status: 'draft' });
});

it('すぐ送る・時刻を決めて送る・絞り込んで送るは、送る前に断って下書きのまま残す', async () => {
  seed();
  await refused(await call('/api/broadcasts/bc/send', {}));
  await refused(await call('/api/broadcasts/bc/send', { expectedVersion: 1, confirmedRecipientCount: d.raw.prepare(`SELECT COUNT(*) FROM friends WHERE line_account_id='a'`).pluck().get(), scheduledAt: FUTURE }));
  await refused(await call('/api/broadcasts/bc/send-segment', { conditions: { operator: 'AND', rules: [{ type: 'is_following', value: true }] } }));
  expect(row()).toMatchObject({ status: 'draft', scheduled_at: null });
});

it('テスト送信も断る', async () => {
  seed();
  const friend = d.raw.prepare(`SELECT id FROM friends WHERE line_account_id='a'`).pluck().get();
  d.raw.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES('tr','a','test_recipients',?)`).run(JSON.stringify([friend]));
  await refused(await call('/api/broadcasts/bc/test-send', { recipientIds: [friend] }));
});

it('承認の依頼も断り、依頼中にしない', async () => {
  seed();
  await refused(await call('/api/broadcasts/bc/approval-request', { approverStaffId: 'x' }));
  expect(row()).toMatchObject({ approval_status: 'none' });
});

it('重なる場所が多くても、画面に出せる長さで数を伝える', () => {
  const label = 'とても長い名前のボタンを付けた時でも省略して出す場所';
  const contents = Array.from({ length: 12 }, () => ({ type: 'button', action: { type: 'postback', label, data: '{{name}}{{field.member}}{{answer:form:item}}', tapExtras: { tagIds: [], scoreChange: 1 } } }));
  const reason = tapExtrasProblem([{ id: 'x', messageType: 'flex', messageContent: JSON.stringify({ contents }) }], true)!;
  expect(reason).toContain('ほか10か所');
  expect(reason.length).toBeLessThanOrEqual(240);
  const handled = contents.map(item => ({ action: { ...item.action, data: 'sq:{{name}}' } }));
  expect(tapExtrasProblem([{ id: 'x', messageType: 'flex', messageContent: JSON.stringify(handled) }], true)).toBeNull();
});

it('長い文章が自動で分かれても、画面の吹き出しの番号で伝える', () => {
  const [, map] = bubbles(MIXED);
  const parts = parseBroadcastMessageParts({ messageType: 'text', messageContent: '', messageBubbles: [{ id: 't', type: 'text', content: { text: 'あ'.repeat(6000) } }, map] });
  expect(parts).toHaveLength(3);
  expect(tapExtrasProblem(parts, true)).toContain('吹き出し2の「予約する」');
});

it('クリックの計測を切ったまま追加処理を付けた時も、計測が要ることを伝えて断る', async () => {
  const PLAIN = 'https://example.test/r';
  const off = async (response: Response) => {
    const body = await response.json() as { error: string; code: string };
    expect(response.status, JSON.stringify(body)).toBe(400);
    expect(body.code).toBe('TAP_EXTRAS_NEED_TRACKING');
    expect(body.error).toContain('吹き出し2の「予約する」');
    expect(body.error).toContain('計測をオン');
    expect(body.error.length).toBeLessThanOrEqual(240);
    expect(sent.count).toBe(0);
  };
  await off(await call('/api/broadcasts', { ...base, messageBubbles: bubbles(PLAIN), trackLinks: false, scheduledAt: FUTURE }));
  expect((await call('/api/broadcasts', { ...base, messageBubbles: bubbles(PLAIN), trackLinks: false, saveAsDraft: true })).status).toBe(201);
  expect((await call('/api/broadcasts', { ...base, messageBubbles: bubbles(PLAIN, null as never), trackLinks: false, scheduledAt: FUTURE })).status).toBe(201);
  d.raw.exec('DELETE FROM broadcasts');
  seed(PLAIN, { track_links: 0 });
  await off(await call('/api/broadcasts/bc', { expectedVersion: 1, scheduledAt: FUTURE }, 'PUT'));
  await off(await call('/api/broadcasts/bc/send', {}));
  await off(await call('/api/broadcasts/bc/approval-request', { expectedVersion: 1 }));
  d.raw.exec('UPDATE broadcasts SET track_links=1');
  await off(await call('/api/broadcasts/bc', { expectedVersion: 1, trackLinks: false }, 'PUT'));
  d.raw.exec('UPDATE broadcasts SET track_links=0');
  expect((await call('/api/broadcasts/bc', { expectedVersion: 1, trackLinks: true, scheduledAt: FUTURE }, 'PUT')).status).toBe(200);
});
