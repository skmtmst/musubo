/*
 * 友だち追加のあと、だれに・何が・何通届くかの組み合わせ表。
 * 同じ表を管理画面の「届くもの」の試験も読むので、画面の表示と送る側の結果がずれると、どちらかが落ちる。
 * 外部LINEへは送らない（line-sdk だけ差し替える）。
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { publishScenarioVersion } from '@line-crm/db';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const line = vi.hoisted(() => ({
  getProfile: vi.fn(), replyMessage: vi.fn(), replyMessageWithRequestId: vi.fn(), pushMessage: vi.fn(),
}));
vi.mock('@line-crm/line-sdk', async () => ({
  ...(await vi.importActual<typeof import('@line-crm/line-sdk')>('@line-crm/line-sdk')),
  verifySignature: vi.fn().mockResolvedValue(true),
  LineClient: vi.fn().mockImplementation(function () { return line; }),
}));

import { webhook } from './webhook.js';

type Rule = {
  id: string; kind: string; status: string; priority: number; fallback: boolean; allRoutes: boolean; routeIds: string[];
  text: string | null; activeFrom: string | null; activeUntil: string | null;
};
type Case = {
  name: string; kind: string; entry: string | null; runsCommon: boolean; stopped: boolean;
  ownMessage: string | null; ownScenario: string | null; rules: Rule[]; expected: { rule: string | null; sent: string[] };
};
const cases = JSON.parse(readFileSync(new URL('../../../web/src/test-utils/entry-rule-cases.json', import.meta.url), 'utf8')) as Case[];

let testDb: SqliteD1;
beforeEach(() => {
  testDb = createTestD1();
  line.getProfile.mockReset().mockResolvedValue({ displayName: '見本' });
  for (const send of [line.replyMessage, line.replyMessageWithRequestId, line.pushMessage]) send.mockReset().mockResolvedValue(undefined);
});
afterEach(() => testDb.raw.close());

async function addScenario(id: string, trigger: string, text: string): Promise<void> {
  testDb.raw.prepare(`INSERT INTO scenarios (id, name, trigger_type, is_active, delivery_mode, allow_concurrent, line_account_id)
    VALUES (?, ?, ?, 1, 'relative', 1, 'account-1')`).run(id, id, trigger);
  testDb.raw.prepare(`INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content)
    VALUES (?, ?, 0, 0, 'text', ?)`).run(`${id}-step`, id, text);
  if (trigger === 'friend_add') testDb.raw.prepare(`INSERT OR IGNORE INTO scenario_triggers (id, scenario_id, kind) VALUES (?, ?, 'friend_add')`).run(`${id}-trigger`, id);
  await publishScenarioVersion(testDb.db, id, { staffId: null, idempotencyKey: `seed-${id}` });
}

async function seed(item: Case): Promise<void> {
  const { raw } = testDb;
  raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active)
    VALUES ('account-1', 'channel-1', '店舗1', 'token-1', 'secret-1', 1)`).run();
  await addScenario('friend-add-scenario', 'friend_add', '友だち追加のシナリオ1通目');
  if (item.ownScenario) await addScenario('own-scenario', 'manual', item.ownScenario);
  if (item.ownMessage) raw.prepare(`INSERT INTO message_templates (id, name, message_type, message_content)
    VALUES ('own-template', '入口', 'text', ?)`).run(item.ownMessage);
  for (const id of ['insta', 'poster']) {
    const own = id === item.entry;
    raw.prepare(`INSERT INTO entry_routes (id, name, ref_code, is_active, line_account_id, run_account_friend_add_scenarios, intro_template_id, scenario_id)
      VALUES (?, ?, ?, ?, 'account-1', ?, ?, ?)`).run(id, id, `ref-${id}`, own && item.stopped ? 0 : 1, own && !item.runsCommon ? 0 : 1,
      own && item.ownMessage ? 'own-template' : null, own && item.ownScenario ? 'own-scenario' : null);
  }
  for (const rule of item.rules) {
    raw.prepare(`INSERT INTO friend_add_rules (id, line_account_id, friend_kind, name, priority, is_unknown_route_fallback, status, current_version_id)
      VALUES (?, 'account-1', ?, ?, ?, ?, ?, ?)`).run(rule.id, rule.kind, rule.id, rule.priority, rule.fallback ? 1 : 0, rule.status, `${rule.id}-v1`);
    raw.prepare(`INSERT INTO friend_add_rule_versions (id, rule_id, version_number, definition_snapshot, status) VALUES (?, ?, 1, ?, 'published')`)
      .run(`${rule.id}-v1`, rule.id, JSON.stringify({
        routeIds: rule.routeIds, allRoutes: rule.allRoutes, scenarioId: null, messageType: rule.text ? 'text' : 'scenario', messageText: rule.text ?? '',
        timing: 'immediate', actions: [], friendCondition: '', activeFrom: rule.activeFrom, activeUntil: rule.activeUntil,
        weekdays: [], timeWindows: [], resendSuppressionHours: null, ...(rule.kind === 'returning' ? { returningMode: 'same' } : {}),
      }));
  }
  insertFriend(raw, 'friend-1', {
    line_user_id: 'U-1', line_account_id: 'account-1', unfollow_count: item.kind === 'returning' ? 1 : 0,
    ref_code: item.entry ? `ref-${item.entry}` : null,
  });
}

async function follow(returning: boolean): Promise<void> {
  const app = new Hono();
  app.route('/', webhook);
  const waitUntil = vi.fn();
  const response = await app.request('/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': 'x'.repeat(44) },
    body: JSON.stringify({ destination: 'bot', events: [{
      type: 'follow', webhookEventId: 'event-1', timestamp: Date.now(), replyToken: 'reply-1',
      source: { type: 'user', userId: 'U-1' }, follow: { isUnblocked: returning },
    }] }),
  }, { DB: testDb.db, LINE_CHANNEL_SECRET: 'secret-1', LINE_CHANNEL_ACCESS_TOKEN: 'token-1' },
  { waitUntil, passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext);
  expect(response.status).toBe(200);
  await Promise.all(waitUntil.mock.calls.map(([work]) => work));
}

/** LINEへ渡した本文を、送った順に並べる。 */
function sentTexts(): string[] {
  return [line.replyMessage, line.replyMessageWithRequestId, line.pushMessage]
    .flatMap((send) => send.mock.calls.map((args, index) => ({ order: send.mock.invocationCallOrder[index], messages: args[1] as Array<{ text?: string }> })))
    .sort((left, right) => left.order - right.order)
    .flatMap(({ messages }) => messages.map((message) => message.text ?? '（文字以外）'));
}

test.each(cases)('$name', async (item) => {
  await seed(item);
  await follow(item.kind === 'returning');
  expect(sentTexts()).toEqual(item.expected.sent);
});
