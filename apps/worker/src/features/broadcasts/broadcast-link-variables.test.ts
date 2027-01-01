/* 一斉配信のリンクの中の差し込みが、計測のありなしに関わらず壊れずに届くことを、実SQLiteと送る口で守る。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../../test-utils/d1-sqlite.js';

const line = vi.hoisted(() => ({ sent: [] as Array<{ to: string | string[]; messages: any[] }> }));
vi.mock('@line-crm/line-sdk', async original => ({ ...await original<typeof import('@line-crm/line-sdk')>(), LineClient: class {
  async broadcast(messages: any[]) { line.sent.push({ to: 'all', messages }); return { requestId: 'r' }; }
  async multicast(to: string[], messages: any[]) { line.sent.push({ to, messages }); return { requestId: 'r' }; }
  async pushMessage(to: string, messages: any[]) { line.sent.push({ to, messages }); return { requestId: 'r' }; }
  async pushMessageWithRequestId(to: string, messages: any[]) { line.sent.push({ to, messages }); return { requestId: 'r' }; }
} }));
const { LineClient } = await import('@line-crm/line-sdk');
const { processQueuedBroadcasts, processScheduledBroadcasts } = await import('./broadcast.js');

const WORKER = 'https://worker.test';
const T = /https:\/\/worker\.test\/t\/[A-Za-z0-9_-]+/;
let sql: SqliteD1;
const P = '{{var.parking}}';

beforeEach(() => {
  line.sent = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => new Response(String(input).endsWith('/quota') ? '{"type":"limited","value":1000}' : '{"totalUsage":0}', { status: 200 })));
  sql = createTestD1();
  sql.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token,is_active,liff_id,line_basic_id) VALUES('a','ca','HONTEN','s','t',1,'111-aaa','@shopa'),('b','cb','SHITEN','s','t',1,'222-bbb','@shopb');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','Hanako','a',1),('f2','U2','Taro','a',1),('g1','V1','Jiro','b',1);
    INSERT INTO tags(id,name,line_account_id) VALUES('tag-1','予約','a');
    INSERT INTO common_vars(id,line_account_id,name,var_key,type,value,version) VALUES('v1','a','駐車場','parking','boolean','true',1),('v2','b','駐車場','parking','boolean','false',1),('v3','a','予約','page','url','https://example.test/r',1),('v4','b','予約','page','url','https://example.test/s',1)`);
});
afterEach(() => { vi.unstubAllGlobals(); sql.raw.close(); });

const text = (value: string) => ({ type: 'text', content: value });
const flex = (uri: string) => ({ type: 'flex', content: JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '案内' }] },
  footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', action: { type: 'uri', label: '開く', uri, altUri: { desktop: uri } } }] } }) });
const map = (tapAreas: object[]) => JSON.stringify([{ id: 'm', type: 'rich_message', content: { imageUrl: 'https://image.test/map/1040', baseUrl: 'https://image.test/map', baseSize: { width: 1040, height: 520 }, altText: '案内',
  tapAreas: tapAreas.map(area => ({ x: 0, y: 0, width: 100, height: 100, label: 'A', ...area })) } }]);
const sendMap = (...tapAreas: object[]) => send(text('画像'), 1, { message_bubbles_json: map(tapAreas) });
const extras = { tagIds: ['tag-1'], scoreChange: null };
const uriOf = (message: any) => message.contents.footer.contents[0].action;
const links = () => sql.raw.prepare('SELECT original_url, short_code FROM tracked_links ORDER BY original_url').all() as Array<{ original_url: string; short_code: string }>;
const originals = () => links().map(row => row.original_url);

function seed(message: { type: string; content: string }, track = 1, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { id: 'bc', title: '案内', message_type: message.type, message_content: message.content, target_type: 'all', status: 'sending', batch_offset: 0,
    segment_conditions: JSON.stringify({ operator: 'AND', rules: [{ type: 'is_following', value: true }] }), track_links: track, line_account_id: 'a', ...extra };
  sql.raw.prepare(`INSERT INTO broadcasts(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
}
async function send(message: { type: string; content: string }, track = 1, extra: Record<string, unknown> = {}) {
  seed(message, track, extra);
  await processQueuedBroadcasts(sql.db, new LineClient('t') as never, WORKER);
  return line.sent;
}

it('全員同じ値は、文の中のリンクへ差し込んでから計測にし、文の差し込みも残す', async () => {
  const [{ messages }] = await send(text(`案内 https://example.test/予約?p=${P}&n={{account.name}} 駐車場：${P}`));
  expect(line.sent).toHaveLength(1);
  expect(messages[0].text).toMatch(new RegExp(`^案内 ${T.source} 駐車場：はい$`));
  expect(originals()).toEqual(['https://example.test/予約?p=true&n=HONTEN']);
});

it('リンクそのものが共通情報でも計測し、後ろの文や句点は巻き込まない', async () => {
  const [{ messages }] = await send(text(`{{var.page}} と {{var.page}}?p=${P} と https://example.test/x。駐車場：${P}`));
  expect(messages[0].text).toMatch(new RegExp(`^${T.source} と ${T.source} と ${T.source}。駐車場：はい$`));
  expect(originals()).toEqual(['https://example.test/r', 'https://example.test/r?p=true', 'https://example.test/x']);
});

it('どこまでがリンクか迷う文は計測にせず、文を消さずに届ける', async () => {
  const [{ messages }] = await send(text(`{{var.page}}をご覧ください （https://example.test/x）駐車場：${P}`));
  expect(messages[0].text).toBe('https://example.test/rをご覧ください （https://example.test/x）駐車場：はい');
  expect(links()).toEqual([]);
});

it('カードのボタンも、差し込んだ行き先で計測にする', async () => {
  const [{ messages }] = await send(flex(`https://example.test/r?p=${P}`));
  expect(uriOf(messages[0]).uri).toMatch(new RegExp(`^${T.source}$`));
  expect(uriOf(messages[0]).altUri.desktop).toBe(uriOf(messages[0]).uri);
  expect(originals()).toEqual(['https://example.test/r?p=true']);
});

it.each([['店のLIFF', 'https://liff.line.me/{{liff_id}}?p=' + P, 'https://liff.line.me/111-aaa?p=true'], ['YouTube', 'https://youtube.com/watch?v=' + P, 'https://youtube.com/watch?v=true&openExternalBrowser=1']])(
  '計測にしないリンクも壊さない：%s', async (_name, url, sent) => {
    const [{ messages }] = await send(text(`見る ${url}`));
    expect(messages[0].text).toBe(`見る ${sent}`);
    expect(links()).toEqual([]);
  });

it('人ごとに違う値のリンクは計測を作らず、その人の値で届ける', async () => {
  sql.raw.exec(`INSERT INTO friend_fields(id,name,field_key,type) VALUES('fd','会員番号','member','text');
    INSERT INTO friend_field_scopes(field_id,line_account_id,tenant_id,created_at) SELECT 'fd','a',COALESCE(tenant_id,'00000000-0000-4000-8000-000000000001'),'2026-01-01' FROM line_accounts WHERE id='a'`);
  sql.raw.exec(`INSERT INTO friend_field_values(friend_id,field_id,value) VALUES('f1','fd','M1'),('f2','fd','M2')`);
  await send(text(`https://example.test/r?n={{name}}&m={{field.member}}&p=${P} 共通 https://example.test/all`));
  expect(line.sent.map(x => x.to)).toEqual(['U1', 'U2']);
  const shared = line.sent[0].messages[0].text.split(' ')[2];
  expect(shared).toMatch(new RegExp(`^${T.source}$`));
  expect(line.sent.map(x => x.messages[0].text)).toEqual([
    `https://example.test/r?n=Hanako&m=M1&p=true 共通 ${shared}`, `https://example.test/r?n=Taro&m=M2&p=true 共通 ${shared}`]);
  expect(originals()).toEqual(['https://example.test/all']);
});

it('カードのボタンの人ごとのリンクも、その人の値で届ける', async () => {
  await send(flex('https://example.test/r?n={{name}}'));
  expect(line.sent.map(x => uriOf(x.messages[0]).uri)).toEqual(['https://example.test/r?n=Hanako', 'https://example.test/r?n=Taro']);
  expect(links()).toEqual([]);
});

it('画像のタップ先と、タップで送る文章も差し込んだ値で計測にする', async () => {
  const [{ messages }] = await sendMap({ actionType: 'uri', uri: `https://example.test/r?p=${P}`, tapExtras: extras }, { actionType: 'message', text: `駐車場は${P}`, tapExtras: extras });
  for (const action of messages[0].actions) expect(action.linkUri).toMatch(new RegExp(`^${T.source}$`));
  expect(originals()).toEqual(['https://example.test/r?p=true', `https://line.me/R/oaMessage/%40shopa/?${encodeURIComponent('駐車場ははい')}`]);
});

it('画像のタップ先が人ごとに違う時は、計測せずその人の値で届ける', async () => {
  await sendMap({ actionType: 'uri', uri: 'https://example.test/r?n={{name}}', tapExtras: extras }, { actionType: 'message', text: '{{name}}です', tapExtras: extras });
  expect(line.sent.map(x => x.messages[0].actions[0].linkUri)).toEqual(['https://example.test/r?n=Hanako', 'https://example.test/r?n=Taro']);
  expect(line.sent.map(x => x.messages[0].actions[1])).toEqual([expect.objectContaining({ type: 'message', text: 'Hanakoです' }), expect.objectContaining({ type: 'message', text: 'Taroです' })]);
  expect(JSON.stringify(line.sent)).not.toContain('tapExtras');
  expect(links()).toEqual([]);
});

it('追加処理の無い画像のタップ先は、今までどおり元のリンクへ差し込んで届ける', async () => {
  const [{ messages }] = await sendMap({ actionType: 'uri', uri: `https://example.test/r?p=${P}` });
  expect(messages[0].actions[0].linkUri).toBe('https://example.test/r?p=true');
});

it.each([['文', text(`https://example.test/r?p=${P}`), (m: any) => m.text], ['ボタン', flex(`https://example.test/r?p=${P}`), (m: any) => uriOf(m).uri]])(
  '計測を切った配信は、差し込んだ元のリンクで届ける：%s', async (_name, message, read) => {
    const [{ messages }] = await send(message, 0);
    expect(read(messages[0])).toBe('https://example.test/r?p=true');
    expect(links()).toEqual([]);
  });

it('複数の店への配信は、店ごとの値でそれぞれ計測にする', async () => {
  await send(text(`https://example.test/r?p=${P} {{var.page}} https://example.test/all`), 1, { target_type: 'multi-account-dedup', account_ids: '["a","b"]', dedup_priority: '["a","b"]', line_account_id: null, segment_conditions: null });
  const code = (url: string) => `${WORKER}/t/${links().find(row => row.original_url === url)!.short_code}`;
  expect(originals()).toEqual(['https://example.test/all', 'https://example.test/r', 'https://example.test/r?p=false', 'https://example.test/r?p=true', 'https://example.test/s']);
  const textFor = (user: string) => line.sent.find(x => x.to.includes(user))!.messages[0].text;
  expect(textFor('U1')).toBe(`${code('https://example.test/r?p=true')} ${code('https://example.test/r')} ${code('https://example.test/all')}`);
  expect(textFor('V1')).toBe(`${code('https://example.test/r?p=false')} ${code('https://example.test/s')} ${code('https://example.test/all')}`);
});

it('固定した予約は、値を変えた後でも固定した値のリンクで届き、本文の下書きは書き換えない', async () => {
  const content = `https://example.test/r?p=${P}`;
  const { snapshot } = await (await import('../../services/common-var-snapshot.js')).resolveBroadcastCommonVarSnapshot(sql.db, { line_account_id: 'a', account_ids: null }, ['parking'], '2026-09-10T00:00:00.000Z');
  sql.raw.exec(`UPDATE common_vars SET value='false' WHERE id='v1'`);
  const [{ messages }] = await send(text(content), 1, { common_var_snapshot: JSON.stringify(snapshot), common_var_snapshot_at: snapshot.executionAt });
  expect(messages[0].text).toMatch(new RegExp(`^${T.source}$`));
  expect(originals()).toEqual(['https://example.test/r?p=true']);
  expect(sql.raw.prepare(`SELECT message_content FROM broadcasts WHERE id='bc'`).pluck().get()).toBe(content);
  await processQueuedBroadcasts(sql.db, new LineClient('t') as never, WORKER);
  expect(line.sent).toHaveLength(1);
  expect(links()).toHaveLength(1);
});

it('時刻になった予約配信も、差し込んだリンクで計測にする', async () => {
  seed(text(`https://example.test/r?p=${P}`), 1, { status: 'scheduled', scheduled_at: '2026-01-01T00:00:00.000Z', segment_conditions: null });
  await processScheduledBroadcasts(sql.db, new LineClient('t') as never, WORKER);
  expect(line.sent[0].messages[0].text).toMatch(new RegExp(`^${T.source}$`));
  expect(originals()).toEqual(['https://example.test/r?p=true']);
});
