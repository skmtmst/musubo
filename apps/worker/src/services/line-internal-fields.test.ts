/* 画面の設定のためだけの項目を、どの送信もLINEへ渡さないこと。全部の送信が通るLINEへの出口で守る。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LineClient, type Message } from '@line-crm/line-sdk';
import { createAutomationActionExecutors } from '../features/automations/automation-action-executors.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { buildMessage } from './line-message.js';
import { hashOutboundPayload, reserveOutboundSend } from './outbound-idempotency.js';

const extras = { tagIds: ['tag-1'], scoreChange: 5 };
const bubble = (more: object) => ({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [
  { type: 'button', action: { type: 'uri', label: '開く', uri: 'https://example.test/', ...more } },
  // クーポンは、押した後に受け取る側がこの値を読む。
  { type: 'button', action: { type: 'postback', label: '使う', data: 'coupon_use:c1', displayText: '"tapExtras" と書いた文', ...more } },
] } });
const card = () => buildMessage('flex', JSON.stringify(bubble({ tapExtras: extras })), '案内');
const carousel = () => buildMessage('carousel', JSON.stringify([{ text: '案内', actions: [{ type: 'message', label: '予約', text: '予約', tapExtras: extras }] }]));
const clean = [
  { type: 'flex', altText: '案内', contents: bubble({}) },
  { type: 'template', altText: '案内', template: { type: 'carousel', columns: [{ text: '案内', actions: [{ type: 'message', label: '予約', text: '予約' }] }] } },
];
let posted: Array<{ url: string; body: any }>;
let sql: SqliteD1;
beforeEach(() => {
  posted = []; sql = createTestD1();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { posted.push({ url, body: JSON.parse(String(init.body)) }); return Response.json({}); }));
});
afterEach(() => { sql.raw.close(); vi.unstubAllGlobals(); });

it.each<[string, (client: LineClient, messages: Message[]) => Promise<unknown>]>([
  ['push', (client, messages) => client.pushMessage('U1', messages)],
  ['push（要求IDつき）', (client, messages) => client.pushMessageWithRequestId('U1', messages)],
  ['reply', (client, messages) => client.replyMessage('token', messages)],
  ['multicast', (client, messages) => client.multicast(['U1'], messages)],
  ['broadcast', (client, messages) => client.broadcast(messages)],
])('追加処理の設定だけを除き、ほかの中身は変えない：%s', async (_name, send) => {
  const messages = [card(), carousel()], before = structuredClone(messages);
  await send(new LineClient('t'), messages);
  expect(posted[0].body.messages).toEqual(clean);
  // 呼んだ側が持つ中身は、控えや履歴に使うので変えない。
  expect(messages).toEqual(before);
});

it('前の版が残した送信予約の続きも、控えと一致したまま届き、LINEへは設定を渡さない', async () => {
  sql.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active) VALUES('a','c','店','t','s',1);
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f','U1','友だち','a',1);`);
  const key = 'aaaaaaaa-2222-4333-8444-555555555555', content = JSON.stringify(bubble({ tapExtras: extras }));
  await reserveOutboundSend(sql.db, { key, channel: 'line', resourceId: 'send_message:a:f', retryInProgress: true, now: new Date().toISOString(),
    payloadHash: await hashOutboundPayload(JSON.stringify({ to: 'U1', messages: [card()] })) });
  const send = createAutomationActionExecutors({ resolveLineAccessToken: async () => 't' }).send_message;
  await send({ db: sql.db, runId: 'run', lineAccountId: 'a', automationId: 'a', automationVersionId: 'v', friendId: 'f', sourceEventId: 'event', inputEvent: {},
    action: { id: 'send', type: 'send_message', onFailure: 'stop', params: { messageType: 'flex', content, altText: '案内' } },
    stepExecutionId: key, idempotencyKey: key, attemptNumber: 2, commonActionVersionId: null, isTest: false });
  expect(posted).toHaveLength(1);
  expect(posted[0].body.messages).toEqual([clean[0]]);
  expect(sql.raw.prepare('SELECT status FROM outbound_send_requests').get()).toEqual({ status: 'succeeded' });
});
