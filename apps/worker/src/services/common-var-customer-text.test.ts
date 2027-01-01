/* 共通情報が、お客さまの読む所では言葉で、リンクや機械が読む所では保存した値で届くことを実SQLiteで守る。 */
import { beforeEach, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { commonVarValuesForAccount, parseBroadcastCommonVarSnapshot, resolveBroadcastCommonVarSnapshot } from './common-var-snapshot.js';
import { expandSendCommonVars, resolveSendCommonVars } from './interpolation-context.js';
import { renderChatMessageContent } from './manual-send-interpolation.js';
import { expandVariables } from './message-interpolation.js';
import { renderBroadcastMessageContent } from './render-message.js';

let sqlite: SqliteD1;
const source = { kind: 'scenario' as const, id: 'source-1' };
const friend = { id: 'fr-1', display_name: '利用者', user_id: 'U-1' };
beforeEach(() => {
  sqlite = createTestD1();
  sqlite.raw.exec(`INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES ('acc-1', 'ch-1', '本店', 't', 's', 1, 'tenant-1');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('fr-1', 'U-1', '利用者', 'acc-1')`);
  const insert = sqlite.raw.prepare(`INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version) VALUES (?, 'acc-1', ?, ?, ?, ?, 1)`);
  insert.run('v1', '駐車場', 'parking', 'boolean', 'true');
  insert.run('v2', '締切', 'deadline', 'datetime', '2026-09-16T10:00');
  insert.run('v3', '予約', 'page', 'url', 'https://example.com/r');
});

const TEXT = '駐車場は{{var.parking}}、締切は{{ var.deadline }}です。';
const SHOWN = '駐車場ははい、締切は2026年9月16日 10:00です。';
const LINK = 'https://example.com/r?p={{var.parking}}&d={{var.deadline}} 駐車場は{{var.parking}}\n{{var.page}}?p={{var.parking}}';
const LINK_SENT = 'https://example.com/r?p=true&d=2026-09-16T10:00 駐車場ははい\nhttps://example.com/r?p=true';
const FLEX = JSON.stringify({ type: 'bubble', body: { type: 'box', contents: [
  { type: 'text', text: TEXT },
  { type: 'button', action: { type: 'uri', label: '{{var.parking}}', uri: 'https://example.com/{{var.parking}}' } },
  { type: 'button', action: { type: 'postback', label: '送る', data: 'open={{var.parking}}', displayText: '{{var.parking}}' } },
  { type: 'button', action: { type: 'datetimepicker', label: '選ぶ', data: 'x', mode: 'datetime', initial: '{{var.deadline}}' } },
] } });
const checkFlex = (content: string) => {
  const [text, uri, postback, picker] = JSON.parse(content).body.contents;
  expect(text.text).toBe(SHOWN);
  expect(uri.action).toMatchObject({ label: 'はい', uri: 'https://example.com/true' });
  expect(postback.action).toMatchObject({ data: 'open=true', displayText: 'はい' });
  expect(picker.action.initial).toBe('2026-09-16T10:00');
};

it('本文では言葉で、本文の中のリンクでは保存した値で届く', async () => {
  const vars = (await resolveSendCommonVars(sqlite.db, 'acc-1', TEXT + LINK, source))!;
  for (const [content, sent] of [[TEXT, SHOWN], [LINK, LINK_SENT]]) {
    expect(await expandSendCommonVars(sqlite.db, content, source, { lineAccountId: 'acc-1' })).toBe(sent);
    expect(expandVariables(content, friend, undefined, 'text', { vars })).toBe(sent);
    expect(renderBroadcastMessageContent('text', content, { vars })).toBe(sent);
    expect((await renderChatMessageContent(sqlite.db, { id: 'fr-1', display_name: '利用者', line_account_id: 'acc-1' }, 'text', content)).content).toBe(sent);
  }
});

it('カードの文字は言葉で、リンク先・ボタンの値・日時の初期値は保存した値で届く', async () => {
  const vars = (await resolveSendCommonVars(sqlite.db, 'acc-1', FLEX, source))!;
  checkFlex(await expandSendCommonVars(sqlite.db, FLEX, source, { lineAccountId: 'acc-1', messageType: 'flex' }));
  checkFlex(await expandSendCommonVars(sqlite.db, FLEX.replace('送る', '{{name}}'), source, { friendId: 'fr-1', messageType: 'flex' }));
  checkFlex(expandVariables(FLEX, friend, undefined, 'flex', { vars }));
  checkFlex(renderBroadcastMessageContent('flex', FLEX, { vars }));
});

it('年月日も、本文では言葉で、リンクでは保存した値で届く', async () => {
  sqlite.raw.exec(`INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version) VALUES ('v4', 'acc-1', '休業日', 'holiday', 'date', '2026-09-16', 1)`);
  expect(await expandSendCommonVars(sqlite.db, '休業日は{{var.holiday}} https://example.com/?d={{var.holiday}}', source, { lineAccountId: 'acc-1' }))
    .toBe('休業日は2026年9月16日 https://example.com/?d=2026-09-16');
});

const P = '{{var.parking}}';
it.each([
  ['日本語のパス', `https://example.test/予約?p=${P}`, 'https://example.test/予約?p=true'],
  ['日本語のクエリ', `https://example.test/?店=本店&p=${P}`, 'https://example.test/?店=本店&p=true'],
  ['日本語の#の後', `https://example.test/a#席の案内-${P}`, 'https://example.test/a#席の案内-true'],
  ['日本語のドメイン', `https://予約.example.test/${P}`, 'https://予約.example.test/true'],
  ['リンクの中の差し込みが続く', `https://example.test/予約?p=${P}&d={{var.deadline}}&q=${P}`, 'https://example.test/予約?p=true&d=2026-09-16T10:00&q=true'],
  ['リンクが差し込み', `{{var.jpage}}?p=${P}`, 'https://example.test/予約?p=true'],
  ['情報欄のリンク', `{{field.site}}?p=${P}`, 'https://example.test/予約?p=true'],
  ['https の無いリンク', `www.example.test/予約?p=${P}`, 'www.example.test/予約?p=true'],
  ['括弧を含むパス', `https://example.test/席（個室）/${P}`, 'https://example.test/席（個室）/true'],
  ['読点の後は迷うので保存した値', `https://example.test/肉、魚/${P}`, 'https://example.test/肉、魚/true'],
  ['空白の後', `営業は https://example.test/予約 です。駐車場：${P}`, '営業は https://example.test/予約 です。駐車場：はい'],
  ['全角の空白の後', `https://example.test/予約　駐車場：${P}`, 'https://example.test/予約　駐車場：はい'],
  ['改行の後', `https://example.test/予約\n駐車場：${P}`, 'https://example.test/予約\n駐車場：はい'],
  ['句点の後', `https://example.test/予約。駐車場：${P}`, 'https://example.test/予約。駐車場：はい'],
  ['かぎ括弧の後', `「https://example.test/予約」駐車場：${P}`, '「https://example.test/予約」駐車場：はい'],
  ['リンクを囲む括弧の後', `（https://example.test/予約）駐車場：${P}`, '（https://example.test/予約）駐車場：はい'],
  ['電話番号の後', `tel:0312345678駐車場：${P}`, 'tel:0312345678駐車場：はい'],
  ['リンクではない言葉', `hotel:${P}`, 'hotel:はい'],
])('リンクの範囲：%s', async (_name, content, sent) => {
  sqlite.raw.exec(`INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version) VALUES ('v5', 'acc-1', '予約ページ', 'jpage', 'url', 'https://example.test/予約', 1)`);
  const vars = (await resolveSendCommonVars(sqlite.db, 'acc-1', content, source))!;
  const fields = { site: 'https://example.test/予約' };
  expect(expandVariables(content, friend, undefined, 'text', { vars, fields })).toBe(sent);
  expect(renderBroadcastMessageContent('text', content, { vars, fields })).toBe(sent);
  if (!content.includes('{{field.')) expect(await expandSendCommonVars(sqlite.db, content, source, { lineAccountId: 'acc-1' })).toBe(sent);
  const card = JSON.stringify({ type: 'text', text: content }).replaceAll('/', '\\/');
  expect(JSON.parse(expandVariables(card, friend, undefined, 'flex', { vars, fields })).text).toBe(sent);
});

it('画像のURLと、パソコン用のリンクも、日本語を含んでいても保存した値で届く', async () => {
  const content = JSON.stringify({ hero: { type: 'image', url: `https://example.test/写真。${P}.png`, action: { type: 'uri', label: P, uri: `https://example.test/「予約」${P}`, altUri: { desktop: `https://example.test/予約 ${P}` } } } });
  const vars = (await resolveSendCommonVars(sqlite.db, 'acc-1', content, source))!;
  for (const sent of [expandVariables(content, friend, undefined, 'flex', { vars }), renderBroadcastMessageContent('flex', content, { vars })]) {
    expect(JSON.parse(sent).hero).toEqual({ type: 'image', url: 'https://example.test/写真。true.png', action: { type: 'uri', label: 'はい', uri: 'https://example.test/「予約」true', altUri: { desktop: 'https://example.test/予約 true' } } });
  }
});

it('予約などの同じ名前の値で上書きした時は、上書きした値だけを使う', async () => {
  const vars = { ...(await resolveSendCommonVars(sqlite.db, 'acc-1', TEXT, source)), parking: '予約の値' };
  expect(renderBroadcastMessageContent('text', 'https://example.com/?p={{var.parking}}', { vars })).toBe('https://example.com/?p=予約の値');
});

it('新しく固定する予約は新しい見せ方で、既に固定した予約は固定した文字のまま送る', async () => {
  const { snapshot } = await resolveBroadcastCommonVarSnapshot(
    sqlite.db, { line_account_id: 'acc-1', account_ids: null }, ['parking', 'deadline'], '2026-09-10T00:00:00.000Z',
  );
  const fresh = commonVarValuesForAccount(parseBroadcastCommonVarSnapshot(JSON.stringify(snapshot)), 'acc-1');
  expect(renderBroadcastMessageContent('text', TEXT, { vars: fresh })).toBe(SHOWN);
  const old = commonVarValuesForAccount(parseBroadcastCommonVarSnapshot(JSON.stringify({
    executionAt: '2026-09-10T00:00:00.000Z', fixedAt: 'reservation',
    accounts: { 'acc-1': { values: { parking: 'true', deadline: '2026-09-16T10:00' }, entries: [] } },
  })), 'acc-1');
  expect(renderBroadcastMessageContent('text', TEXT, { vars: old })).toBe('駐車場はtrue、締切は2026-09-16T10:00です。');
});
