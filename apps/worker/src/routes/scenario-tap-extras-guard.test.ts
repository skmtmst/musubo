/* シナリオで、人ごとに違う値と追加処理を重ねた通を、保存と公開の前に理由つきで断ることを守る。下書きは保存できる。 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createScenario } from '@line-crm/db';
import { gapApp, gapCall, gapFixture } from '../test-utils/gap1.js';
import { scenarios } from './scenarios.js';

let d: ReturnType<typeof gapFixture>;
let id: string;
const card = (uri: string, extras: object | null = { tagIds: [], scoreChange: 5 }) => JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'button', action: { type: 'uri', label: '予約する', uri, ...(extras ? { tapExtras: extras } : {}) } }] } });
const MIXED = card('https://example.test/r?n={{name}}');
const step = (messageContent: string, more: object = {}) => ({ stepOrder: 1, delayMinutes: 0, messageType: 'flex', messageContent, ...more });
const call = (path: string, body: unknown, method = 'POST') => gapCall(gapApp(d, [scenarios]), `/api/scenarios/${id}${path}`, method, body);

beforeEach(async () => {
  d = gapFixture();
  id = (await createScenario(d.db, { name: '案内', triggerType: 'manual' })).id;
  d.raw.prepare("UPDATE scenarios SET line_account_id='a' WHERE id=?").run(id);
});
afterEach(() => d.raw.close());

async function refused(response: Response, place = '「予約する」のリンク（名前）') {
  const body = await response.json() as { success: boolean; error: string; fields: Record<string, string> };
  expect(response.status, JSON.stringify(body)).toBe(422);
  expect(body).toMatchObject({ success: false, code: 'TAP_EXTRAS_PER_RECIPIENT' });
  expect(body.error).toContain(place);
  expect(body.error).toContain('外してください');
  expect(body.error.length).toBeLessThanOrEqual(240);
}
const count = () => d.raw.prepare('SELECT COUNT(*) FROM scenario_steps').pluck().get();

it('通を足す時は断り、下書きの通なら保存する', async () => {
  await refused(await call('/steps', step(MIXED)));
  expect(count()).toBe(0);
  expect((await call('/steps', step(MIXED, { isDraft: true }))).status).toBe(201);
});

it.each([['全員同じ値', card('https://example.test/r?n={{account.name}}&p={{var.page}}')], ['追加処理なし', card('https://example.test/r?n={{name}}', null)]])('断るのは重なった時だけ：%s', async (_name, content) => {
  expect((await call('/steps', step(content))).status).toBe(201);
});

it.each([['友だちのID', '{{uid}}'], ['登録した項目', '{{metadata.pet}}'], ['予約の日時', '{{var.reservation_datetime}}'], ['条件で変わる', '{{#if_ref}}x{{/if_ref}}']])('シナリオだけで使える人ごとの値も見つける：%s', async (_name, token) => {
  await refused(await call('/steps', step(card(`https://example.test/r?n=${token}`))), '「予約する」のリンク');
});

it('直す時も断り、下書きを外す時にも断る。中身に触れない変更は通す', async () => {
  const saved = await (await call('/steps', step(MIXED, { isDraft: true }))).json() as { data: { id: string } };
  const path = `/steps/${saved.data.id}`;
  await refused(await call(path, { isDraft: false }, 'PUT'));
  await refused(await call(path, { isDraft: false, messageType: 'flex', messageContent: MIXED }, 'PUT'));
  expect((await call(path, { messageType: 'flex', messageContent: MIXED }, 'PUT')).status).toBe(200);
  d.raw.exec('UPDATE scenario_steps SET is_draft=0');
  await refused(await call(path, { messageType: 'flex', messageContent: MIXED }, 'PUT'));
  expect((await call(path, { delayMinutes: 5 }, 'PUT')).status).toBe(200);
});

it('公開の前にも断り、どの通かを伝える。下書きの通は見ない', async () => {
  await call('/steps', step(card('https://example.test/r')));
  await call('/steps', step(MIXED, { stepOrder: 2, isDraft: true }));
  expect((await call('/publish', {})).status).toBe(200);
  d.raw.exec('UPDATE scenario_steps SET is_draft=0');
  await refused(await call('/publish', {}), '2通目の「予約する」のリンク（名前）');
  expect(d.raw.prepare('SELECT COUNT(*) FROM scenario_versions').pluck().get()).toBe(1);
});
