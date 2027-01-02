/* 計測リンクの本人資格に時刻が入っても、同じ送信予約の再試行は同じ中身で続き、1通だけ届くことを守る。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createScenario, createScenarioStep, enrollFriendInScenario, getTrackedLinkByIdOrShortCode, publishScenarioVersion, type TrackedLink } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { useSqliteClock } from '../test-utils/sqlite-clock.js';
import { decorateForFriendPush } from './auto-track.js';
import { buildMessage } from './line-message.js';
import { hashOutboundPayload } from './outbound-idempotency.js';
import { processStepDeliveries } from './step-delivery.js';
import { verifyTrackedLinkIdentity } from './tracked-link-identity.js';
import { CouponDeliveryBlockedError } from './coupon-delivery-error.js';

const line = vi.hoisted(() => ({ push: async (_to: string, _messages: unknown[], _key?: string): Promise<unknown> => ({}) }));
vi.mock('@line-crm/line-sdk', async original => ({ ...await original<typeof import('@line-crm/line-sdk')>(), LineClient: class {
  pushMessage(to: string, messages: unknown[], key?: string) { return line.push(to, messages, key); }
} }));

const WORKER = 'https://worker.test', START = Date.parse('2026-11-17T00:00:00.400Z'), MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const SHARED = 'https://example.test/r?p={{var.parking}}', FIXED = 'https://example.test/fixed';
const card = (uri: string) => JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: 'ご案内' }, { type: 'button', action: { type: 'uri', label: '開く', uri } }] } });
let sql: SqliteD1;
let attempts: Array<{ body: string; key?: string }>;
let failures: unknown[];
let delivered: string[];
/** 同じ鍵で受理した物は、もう一度届けない。 */
line.push = async (_to: string, messages: unknown[], key?: string) => {
  attempts.push({ body: JSON.stringify(messages), key });
  if (failures.length) throw failures.shift();
  if (attempts.filter((_, index) => index < attempts.length - 1).some((item) => item.key === key && delivered.includes(item.body + key))) return {};
  delivered.push(JSON.stringify(messages) + key);
  return {};
};
const busy = () => Object.assign(new Error('LINE API error: 429'), { status: 429 });

beforeEach(() => {
  attempts = []; failures = []; delivered = [];
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(START);
  sql = createTestD1(); useSqliteClock(sql.raw, () => new Date());
  sql.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_secret,channel_access_token,is_active) VALUES('a','ca','HONTEN','s','t',1);
    INSERT INTO friends(id,line_user_id,display_name,line_account_id,is_following) VALUES('f1','U1','Hanako','a',1);
    INSERT INTO common_vars(id,line_account_id,name,var_key,type,value,version) VALUES('v1','a','駐車場','parking','boolean','true',1);`);
});
afterEach(() => { vi.useRealTimers(); sql.raw.close(); });

async function start(content: string, type: 'flex' | 'text' = 'flex') {
  const scenario = await createScenario(sql.db, { name: '案内', triggerType: 'manual' });
  sql.raw.prepare("UPDATE scenarios SET line_account_id='a' WHERE id=?").run(scenario.id);
  await createScenarioStep(sql.db, { scenarioId: scenario.id, stepOrder: 0, messageType: type, messageContent: content });
  await publishScenarioVersion(sql.db, scenario.id, { staffId: null, idempotencyKey: 'publish' });
  await enrollFriendInScenario(sql.db, 'f1', scenario.id);
}
const run = (db = sql.db) => processStepDeliveries(db, {} as never, WORKER);
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const state = () => sql.raw.prepare('SELECT status, pause_reason FROM friend_scenarios').get();
const identity = (body: string) => decodeURIComponent(/identity=([^"\s]+)/.exec(body)![1]);
const times = (body: string) => JSON.parse(atob(identity(body).split('.')[0].replaceAll('-', '+').replaceAll('_', '/'))) as { iat: number; exp: number };
const usable = async (body: string) => {
  const link = await getTrackedLinkByIdOrShortCode(sql.db, /\/t\/([^?]+)\?/.exec(body)![1]) as TrackedLink;
  return verifyTrackedLinkIdentity(sql.db, link, identity(body));
};
/** 前の版が残した送信予約を再現する。 */
async function reservedByOldVersion(type: string, content: string) {
  sql.raw.prepare('UPDATE outbound_send_requests SET payload_hash=?').run(await hashOutboundPayload(JSON.stringify([buildMessage(type, content)])));
}

it.each([
  ['全員同じ値のリンク', card(SHARED), 'flex'], ['元からある固定のリンク', card(FIXED), 'flex'], ['文章の中の固定のリンク', `案内 ${FIXED}`, 'text'],
] as const)('429の後に時刻が進んでも、同じ中身と同じ鍵で送り直し、1通だけ届く：%s', async (_name, content, type) => {
  await start(content, type);
  failures = [busy(), busy()];
  await run(); later(6 * MINUTE); await run(); later(6 * MINUTE); await run();
  expect(attempts).toHaveLength(3);
  expect(new Set(attempts.map((item) => `${item.body} ${item.key}`)).size).toBe(1);
  expect(delivered).toHaveLength(1);
  expect(await usable(attempts[2].body)).toBe('f1');
  expect(state()).toEqual({ status: 'completed', pause_reason: null });
});

it('日付をまたいだ再試行でも、最初の本文の日付のまま届く', async () => {
  vi.setSystemTime(Date.parse('2026-11-17T14:58:00Z'));
  await start(`{{date}} ${FIXED}`, 'text');
  failures = [busy()];
  await run(); later(6 * MINUTE); await run();
  expect(attempts[1]).toEqual(attempts[0]);
  expect(state()).toEqual({ status: 'completed', pause_reason: null });
});

it('LINEが受理した後の中断では、記録を残せていなくても2通目を届けない', async () => {
  await start(card(SHARED));
  const lost = new Proxy(sql.db, { get: (target, key, receiver) => key === 'batch' && attempts.length ? async () => { throw new Error('lost'); } : Reflect.get(target, key, receiver) });
  await run(lost); later(6 * MINUTE); await run();
  expect(attempts).toHaveLength(2); expect(attempts[1]).toEqual(attempts[0]);
  expect(delivered).toHaveLength(1);
  expect(state()).toEqual({ status: 'completed', pause_reason: null });
});

it('前の版が元のURLのまま予約した通は、その中身で続きを届ける', async () => {
  await start(card(SHARED));
  failures = [busy()];
  await run();
  const old = card('https://example.test/r?p=true');
  await reservedByOldVersion('flex', old);
  later(6 * MINUTE); await run();
  expect(JSON.parse(attempts[1].body)).toEqual([buildMessage('flex', old)]);
  expect(attempts[1].key).toBe(attempts[0].key);
  expect(delivered).toHaveLength(1);
  expect(state()).toEqual({ status: 'completed', pause_reason: null });
});

it.each([0, 1, 3])('前の版が予約の%i秒前に作った資格の通も、その中身で続きを届ける', async (seconds) => {
  await start(card(FIXED));
  failures = [busy()];
  await run();
  const reserved = Date.now();
  vi.setSystemTime(reserved - seconds * 1000);
  const old = await decorateForFriendPush(sql.db, 'flex', card(FIXED), WORKER, { lineAccountId: 'a', friendId: 'f1', sourceContent: card(FIXED) });
  await reservedByOldVersion('flex', old.content);
  vi.setSystemTime(reserved + 6 * MINUTE); await run();
  expect(JSON.parse(attempts[1].body)).toEqual([buildMessage('flex', old.content)]);
  expect(delivered).toHaveLength(1);
  expect(state()).toEqual({ status: 'completed', pause_reason: null });
});

it('中身が本当に変わった時は、これまでどおり送らずに確かめへ回す', async () => {
  await start(card(SHARED));
  failures = [busy()];
  await run();
  sql.raw.exec("UPDATE common_vars SET value='false', version=2");
  later(6 * MINUTE); await run();
  expect(attempts).toHaveLength(1);
  expect(state()).toEqual({ status: 'paused', pause_reason: 'delivery_unconfirmed' });
});

it('まだ1通も送っていないと分かっている通を長く止めた後は、期限の切れた資格を送らず、その後の再試行も同じ中身で続く', async () => {
  await start(card(FIXED));
  failures = [new CouponDeliveryBlockedError()];
  await run();
  expect(state()).toEqual({ status: 'paused', pause_reason: 'coupon_not_deliverable' });
  later(40 * DAY);
  sql.raw.exec("UPDATE outbound_send_requests SET retryable=1, next_retry_at=NULL");
  sql.raw.prepare("UPDATE friend_scenarios SET status='active', pause_reason=NULL, next_delivery_at=?, updated_at=?").run('2026-12-27T00:00:00.000+09:00', '2026-12-27T00:00:00.000+09:00');
  failures = [busy()];
  await run();
  expect(attempts).toHaveLength(2);
  expect(times(attempts[1].body).exp * 1000).toBeGreaterThan(Date.now() + 29 * DAY);
  later(6 * MINUTE); await run();
  expect(attempts[2]).toEqual(attempts[1]);
  expect(await usable(attempts[2].body)).toBe('f1');
  expect(delivered).toHaveLength(1);
});
