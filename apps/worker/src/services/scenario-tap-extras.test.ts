/* シナリオのリンクに付けた追加処理が、差し込みのありなしで黙って外れないことを、実SQLiteと送る口で守る。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createScenario, createScenarioStep, enrollFriendInScenario, publishScenarioVersion } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { useSqliteClock } from '../test-utils/sqlite-clock.js';

const line = vi.hoisted(() => ({ sent: [] as Array<{ to: string; messages: any[] }> }));
vi.mock('@line-crm/line-sdk', async original => ({ ...await original<typeof import('@line-crm/line-sdk')>(), LineClient: class {
  async pushMessage(to: string, messages: any[]) { line.sent.push({ to, messages }); return {}; }
} }));
const { LineClient } = await import('@line-crm/line-sdk');
const { processStepDeliveries } = await import('./step-delivery.js');
const { pushImmediateFirstStep } = await import('./immediate-first-step.js');
const { extrasFromTrackedLink } = await import('./tap-extra-links.js');

const WORKER = 'https://worker.test';
const TRACKED = /^https:\/\/worker\.test\/t\/[A-Za-z0-9_-]+\?identity=/;
const extras = { tagIds: ['tag-1'], scoreChange: null };
const card = (uri: string, more: object = {}) => JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: '{{name}}さんへ' }, { type: 'button', action: { type: 'uri', label: '予約する', uri, tapExtras: extras, ...more } }] } });
let sql: SqliteD1;

beforeEach(() => {
  line.sent = [];
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-17T00:00:00Z'));
  sql = createTestD1(); useSqliteClock(sql.raw, () => new Date());
  sql.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token,is_active) VALUES('a','ca','HONTEN','s','t',1);
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','Hanako','a',1),('f2','U2','Taro','a',1);
    INSERT INTO tags(id,name,line_account_id) VALUES('tag-1','予約','a');
    INSERT INTO common_vars(id,line_account_id,name,var_key,type,value,version) VALUES('v1','a','駐車場','parking','boolean','true',1),('v2','a','予約','page','url','https://example.test/r',1),('v3','a','メモ','note','text','{{name}}',1)`);
});
afterEach(() => { vi.useRealTimers(); sql.raw.close(); });

const links = () => sql.raw.prepare('SELECT original_url, dedup_key FROM tracked_links ORDER BY original_url').all() as Array<{ original_url: string; dedup_key: string }>;
const notices = () => sql.raw.prepare(`SELECT title, body, channel, category, line_account_id FROM notifications WHERE event_type='scenario.tap_extras_skipped'`).all() as Array<Record<string, string>>;
const button = (index: number) => line.sent[index].messages[0].contents.body.contents[1].action;

async function start(content: string, type: 'flex' | 'text' = 'flex') {
  const scenario = await createScenario(sql.db, { name: '来店後の案内', triggerType: 'manual' });
  sql.raw.prepare("UPDATE scenarios SET line_account_id='a' WHERE id=?").run(scenario.id);
  await createScenarioStep(sql.db, { scenarioId: scenario.id, stepOrder: 0, messageType: type, messageContent: content });
  await publishScenarioVersion(sql.db, scenario.id, { staffId: null, idempotencyKey: `k-${scenario.id}` });
  for (const friend of ['f1', 'f2']) await enrollFriendInScenario(sql.db, friend, scenario.id);
  return scenario.id;
}
const deliver = () => processStepDeliveries(sql.db, new LineClient('t') as never, WORKER);

it.each([
  ['リンクの途中', 'https://example.test/r?p={{var.parking}}&n={{account.name}}', 'https://example.test/r?p=true&n=HONTEN'],
  ['リンクそのもの', '{{var.page}}', 'https://example.test/r'],
  ['値の中に札', 'https://example.test/r?m={{var.note}}', 'https://example.test/r?m=%7B%7Bname%7D%7D'],
])('全員同じ値のリンクは1本の計測リンクになり、追加処理も付く：%s', async (_name, uri, original) => {
  await start(card(uri));
  await deliver();
  expect(line.sent.map(x => x.to).sort()).toEqual(['U1', 'U2']);
  for (const index of [0, 1]) { expect(button(index).uri).toMatch(TRACKED); expect(button(index)).not.toHaveProperty('tapExtras'); }
  expect(links().map(row => row.original_url)).toEqual([original]);
  expect(extrasFromTrackedLink(links()[0])).toEqual(extras);
  expect(notices()).toEqual([]);
});

it('条件で出し分けるカードの中でも、全員同じ値のリンクに追加処理が付く', async () => {
  await start(card('https://example.test/r?p={{var.parking}}').replace('{"type":"button"', '{{#if_ref}}{"type":"text","text":"紹介"},{{/if_ref}}{"type":"button"'));
  await deliver();
  expect(button(0).uri).toMatch(TRACKED);
  expect(links().map(row => row.original_url)).toEqual(['https://example.test/r?p=true']);
});

it('文の中の全員同じ値のリンクも計測になり、お客さまの値のリンクは計測にしない', async () => {
  sql.raw.exec("UPDATE friends SET display_name='https://evil.test/x' WHERE id='f1'");
  await start('案内 {{var.page}}?p={{var.parking}} {{name}}', 'text');
  await deliver();
  expect(line.sent.find(x => x.to === 'U1')!.messages[0].text).toMatch(/^案内 https:\/\/worker\.test\/t\/\S+ https:\/\/evil\.test\/x$/);
  expect(links().map(row => row.original_url)).toEqual(['https://example.test/r?p=true']);
});

it('もう動いている人ごとのリンクは止めずに正しく届け、追加処理が動かないことを1回だけ知らせる', async () => {
  await start(card('https://example.test/r?n={{name}}'));
  await deliver();
  expect([button(0).uri, button(1).uri].sort()).toEqual(['https://example.test/r?n=Hanako', 'https://example.test/r?n=Taro']);
  expect(JSON.stringify(line.sent)).not.toContain('tapExtras');
  expect(links()).toEqual([]);
  expect(notices()).toEqual([{ title: '「来店後の案内」のボタンの追加処理が動いていません', body: expect.stringContaining('1通目'), channel: 'dashboard', category: 'error', line_account_id: 'a' }]);
});

it('すぐ届ける1通目も同じに扱う', async () => {
  const shared = await start(card('https://example.test/r?p={{var.parking}}'));
  const personal = await start(card('https://example.test/r?n={{name}}'));
  const ctx = { defaultAccessToken: 't', workerUrl: WORKER };
  for (const id of [shared, personal]) for (const friend of ['f1', 'f2']) expect(await pushImmediateFirstStep(sql.db, friend, id, ctx)).toBe(true);
  expect(button(0).uri).toMatch(TRACKED);
  expect(links().map(row => row.original_url)).toEqual(['https://example.test/r?p=true']);
  expect(button(2).uri).toBe('https://example.test/r?n=Hanako');
  expect(notices()).toHaveLength(1);
});
