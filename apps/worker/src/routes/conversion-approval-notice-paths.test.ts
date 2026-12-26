/*
 * 承認の知らせを送る道を全部、本物の表と本物のルートで通し、同じ組み合わせなら同じ答えになるかを確かめる。偽物は LINE へ送る所だけ。
 *
 * 道：初回の承認（単体・まとめて）／同じ承認の送り直し／［残りの処理をやり直す］（知らせだけ）／設定を入れた後のやり直し／却下からの再承認／
 *     支払いの画面の一覧とやり直し／支払いの画面の、判断と報酬の記録の食い違いを直す入口。どれも最後は同じ送り先の決め方を通る。
 * 答え：送った・やり直せる（まだ送れていない）・分からない（送り先を確かめられない）・送らない（店が止まっている）。
 * 店の無い古い紹介者は、支払いの画面（一覧・食い違いを直す入口）に出ない（前からある抜けで、後回しの一覧に書いた）ので、支払いの画面は店のある紹介者だけで確かめる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const pushMessage = vi.fn().mockResolvedValue({});
const LineClientMock = vi.fn().mockImplementation(function (token: string) { return { token, pushMessage }; });
vi.mock('@line-crm/line-sdk', () => ({ LineClient: LineClientMock }));
vi.mock('../lib/audit-log.js', async (original) => ({ ...await original<object>(), auditLog: () => undefined }));

const { conversions } = await import('./conversions.js');
const { affiliateUnsyncedRewards } = await import('./affiliate-unsynced-rewards.js');

const DEF = DEFAULT_TENANT_ID;
type Answer = 'sent' | 'retryable' | 'unknown' | 'not_sent';
type Shop = { id: string; tenant: string; isDefault?: boolean; archived?: boolean; token?: string };
type Combo = {
  name: string;
  /** 承認する人の組織。成果の地点の店もこの組織に置く。 */
  org: string;
  affiliate: { account: string | null; tenant: string };
  friend: string | null;
  shops: Shop[];
  envToken: string;
  answer: Answer;
  /** やり直せる物で、設定を直す所。 */
  fix?: { shop: string } | 'env';
};

const COMBOS: Combo[] = [
  { name: '紹介者と友だちが同じ店', org: DEF, affiliate: { account: 'acc-a', tenant: DEF }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF }], envToken: 'env', answer: 'sent' },
  { name: '同じ店で店のトークンが空', org: DEF, affiliate: { account: 'acc-a', tenant: DEF }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF, token: '' }], envToken: 'env', answer: 'retryable', fix: { shop: 'acc-a' } },
  { name: '同じ店が保管済み', org: DEF, affiliate: { account: 'acc-a', tenant: DEF }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF, archived: true }], envToken: 'env', answer: 'not_sent' },
  { name: '同じ店でも店が紹介者の組織の物でない', org: 'tenant-2', affiliate: { account: 'acc-a', tenant: 'tenant-2' }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF }], envToken: 'env', answer: 'unknown' },
  { name: '紹介者と友だちの店が違う', org: DEF, affiliate: { account: 'acc-b', tenant: DEF }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF }, { id: 'acc-b', tenant: DEF }], envToken: 'env', answer: 'unknown' },
  { name: '店の無い友だち・紹介者の店が既定の店', org: DEF, affiliate: { account: 'acc-a', tenant: DEF }, friend: null, shops: [{ id: 'acc-a', tenant: DEF, isDefault: true }], envToken: 'env', answer: 'sent' },
  { name: '店の無い友だち・既定のトークンが空', org: DEF, affiliate: { account: 'acc-a', tenant: DEF }, friend: null, shops: [{ id: 'acc-a', tenant: DEF, isDefault: true }], envToken: '', answer: 'retryable', fix: 'env' },
  { name: '店の無い紹介者・友だちの店が既定の店', org: DEF, affiliate: { account: null, tenant: DEF }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF, isDefault: true }], envToken: 'env', answer: 'sent' },
  { name: '店の無い紹介者・既定の店のトークンが空', org: DEF, affiliate: { account: null, tenant: DEF }, friend: 'acc-a', shops: [{ id: 'acc-a', tenant: DEF, isDefault: true, token: '' }], envToken: 'env', answer: 'retryable', fix: { shop: 'acc-a' } },
  { name: '両方店が無い・既定のトークンが空', org: DEF, affiliate: { account: null, tenant: DEF }, friend: null, shops: [], envToken: '', answer: 'retryable', fix: 'env' },
  { name: '両方店が無い・ほかの組織の紹介者', org: 'tenant-2', affiliate: { account: null, tenant: 'tenant-2' }, friend: null, shops: [], envToken: 'env', answer: 'unknown' },
];

let sqlite: SqliteD1;
let envToken = 'env';
let staffTenant = DEF;
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.env = { DB: sqlite.db, LINE_CHANNEL_ACCESS_TOKEN: envToken } as Env['Bindings'];
  c.set('staff', { id: 'owner', name: 'オーナー', role: 'owner', readOnly: false, tenantId: staffTenant });
  await next();
});
app.route('/', conversions);
app.route('/', affiliateUnsyncedRewards);

type Reply = { status: number; body: { code?: string; data?: { approvedAt?: string; notice?: string; notices?: { count: number; items: { kind: string }[] } } } };
const call = async (path: string, method: string, body?: unknown): Promise<Reply> => {
  const response = await app.request(path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as Reply['body'] };
};
const decide = (status: 'approved' | 'rejected', from: string, extra: Record<string, unknown> = {}) =>
  call('/api/conversions/events/ev/approval', 'PATCH', { status, expectedStatus: from, ...extra });
const approvedAt = () => (sqlite.raw.prepare(`SELECT approved_at AS at FROM conversion_events WHERE id = 'ev'`).get() as { at: string }).at;
const noticeOnly = () => decide('approved', 'approved', { only: 'notice', approvedAt: approvedAt() });

/** 返事と、その間に送った数から、答えを1つに決める。 */
function answerOf(reply: Reply, pushed: number): Answer | string {
  if (reply.status === 200 && reply.body.data?.notice) return pushed === 0 ? 'unknown' : `unknown+${pushed}`;
  if (reply.status === 200) return pushed === 1 ? 'sent' : pushed === 0 ? 'not_sent_or_done' : `sent×${pushed}`;
  if (reply.body.code === 'approval_notice_incomplete') return pushed === 0 ? 'retryable' : `retryable+${pushed}`;
  if (reply.body.code === 'approval_notice_none') return pushed === 0 ? 'not_sent' : `not_sent+${pushed}`;
  return `${reply.status}:${reply.body.code}`;
}
async function step(run: () => Promise<Reply>): Promise<Answer | string> {
  const before = pushMessage.mock.calls.length;
  const reply = await run();
  return answerOf(reply, pushMessage.mock.calls.length - before);
}
/** 初回の答え。送らない（店が止まっている）は、知らせの案内を出さない 200。 */
const first = (answer: Answer) => (answer === 'not_sent' ? 'not_sent_or_done' : answer);
/** 知らせだけのやり直しの答え。送った物は「済んでいる」で何も送らない。 */
const again = (answer: Answer) => (answer === 'sent' ? 'not_sent_or_done' : answer);

function seed(combo: Combo): void {
  envToken = combo.envToken;
  staffTenant = combo.org;
  const raw = sqlite.raw;
  raw.exec(`INSERT OR IGNORE INTO tenants (id, name) VALUES ('${DEF}', '既定の組織'), ('tenant-2', 'ほかの組織')`);
  for (const s of [...combo.shops, { id: 'acc-cp', tenant: combo.org }]) {
    raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, is_default, archived_at, tenant_id)
       VALUES (?, ?, ?, ?, 'secret', 1, ?, ?, ?)`,
    ).run(s.id, `ch-${s.id}`, s.id, (s as Shop).token ?? `${s.id}-token`, (s as Shop).isDefault ? 1 : 0, (s as Shop).archived ? '2026-09-01T00:00:00.000Z' : null, s.tenant);
  }
  raw.prepare(`INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys) VALUES ('owner', 'オーナー', 'owner', 'key', ?, 'all', '[]')`).run(combo.org);
  insertFriend(raw, 'fr-1', { line_account_id: 'acc-cp' });
  insertFriend(raw, 'fr-aff', { line_account_id: combo.friend });
  raw.prepare(`INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff', '紹介者', 'CODE', 'fr-aff', ?, ?, 1)`)
    .run(combo.affiliate.tenant, combo.affiliate.account);
  raw.exec(`
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('cp', '購入', 'purchase', 10000, 'acc-cp');
    INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, line_account_id, created_at) VALUES ('offer', '案件', 300, 0, 'acc-cp', '2026-08-01');
    INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at) VALUES ('link', 'aff', 'ref', 'acc-cp', 'offer', '2026-08-01');
    INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at) VALUES ('ev', 'cp', 'fr-1', 'aff', 'ref', '2026-09-01T00:00:00.000Z');
  `);
}
function fix(combo: Combo): void {
  if (combo.fix === 'env') envToken = 'env-fixed';
  else if (combo.fix) sqlite.raw.prepare(`UPDATE line_accounts SET channel_access_token = 'fixed-token' WHERE id = ?`).run(combo.fix.shop);
}

beforeEach(() => {
  vi.clearAllMocks();
  pushMessage.mockResolvedValue({});
  sqlite = createTestD1();
});

/** 支払いの画面は店ごとで、紹介者の店で探す。承認する人の組織の店だけが見える。 */
const ownStore = (combo: Combo) => combo.shops.find((shop) => shop.id === combo.affiliate.account)?.tenant === combo.org;

describe('承認の知らせの道ごとの答え', () => {
  it.each(COMBOS)('$name：初回・やり直し・設定を入れた後・再承認で同じ答え', async (combo) => {
    seed(combo);
    expect(await step(() => decide('approved', 'pending'))).toBe(first(combo.answer));
    expect(await step(noticeOnly)).toBe(again(combo.answer));
    if (combo.fix) {
      fix(combo);
      expect(await step(noticeOnly)).toBe('sent');
      // 2回目は送らない。
      expect(await step(noticeOnly)).toBe('not_sent_or_done');
    }
  });

  it.each(COMBOS)('$name：却下からもう一度承認しても、初回と同じ答え', async (combo) => {
    seed(combo);
    await decide('approved', 'pending');
    expect((await decide('rejected', 'approved')).status).toBe(200);
    expect(await step(() => decide('approved', 'rejected'))).toBe(first(combo.answer));
  });

  it.each(COMBOS)('$name：まとめての承認も、初回と同じ答え', async (combo) => {
    seed(combo);
    const before = pushMessage.mock.calls.length;
    const reply = await call('/api/conversions/approvals/bulk', 'POST', { items: [{ id: 'ev', status: 'approved', expectedStatus: 'pending' }] });
    const data = (reply.body as { data?: { succeeded: string[]; noticeUnknown?: string[]; failed: { left?: string; error?: string }[] } }).data!;
    const pushed = pushMessage.mock.calls.length - before;
    const answer = data.noticeUnknown?.length ? 'unknown'
      : data.succeeded.length ? (pushed === 1 ? 'sent' : 'not_sent_or_done')
      : data.failed[0]?.left === 'notice' ? 'retryable' : `failed:${data.failed[0]?.error}`;
    expect(answer).toBe(first(combo.answer));
  });

  it.each(COMBOS)('$name：同じ承認をそのまま送り直しても、答えは変わらず、2通目は送らない', async (combo) => {
    seed(combo);
    await decide('approved', 'pending');
    const resent = await step(() => decide('approved', 'approved'));
    expect(resent).toBe(combo.answer === 'sent' || combo.answer === 'not_sent' ? 'not_sent_or_done' : combo.answer);
  });

  it.each(COMBOS.filter((combo) => ownStore(combo)))('$name：支払いの画面の、報酬の記録の食い違いを直す入口も、初回と同じ答え', async (combo) => {
    seed(combo);
    // 承認済みで、報酬の確定が取り消されたまま。締めを止めている成果にする。
    sqlite.raw.prepare(`UPDATE conversion_events SET approval_status = 'approved', approved_at = '2026-09-02T00:00:00.000Z' WHERE id = 'ev'`).run();
    sqlite.raw.prepare(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key)
      VALUES ('c', ?, ?, 'aff', 'ev', 'credit', 300, 'reversed', 'c'), ('d', ?, ?, 'aff', 'ev', 'debit', 300, 'reversed', 'd')`).run(combo.org, combo.affiliate.account, combo.org, combo.affiliate.account);
    const before = pushMessage.mock.calls.length;
    const reply = await call('/api/affiliate-settlements/unsynced-rewards/ev/retry', 'POST', { lineAccountId: combo.affiliate.account });
    const pushed = pushMessage.mock.calls.length - before;
    const answer = reply.status === 200 ? (pushed === 1 ? 'sent' : 'not_sent_or_done')
      : reply.body.code === 'REWARD_NOTICE_REFUSED' ? 'retryable'
      : reply.body.code === 'REWARD_NOTICE_UNKNOWN' ? 'unknown' : `${reply.status}:${reply.body.code}`;
    expect(answer).toBe(first(combo.answer));
  });

  it('紹介者の店がほかの組織の物なら、支払いの画面の一覧からは見えない', async () => {
    const combo = COMBOS.find((item) => item.affiliate.account && !ownStore(item))!;
    seed(combo);
    await decide('approved', 'pending');
    expect((await call(`/api/affiliate-settlements/unsynced-rewards?lineAccountId=${combo.affiliate.account}`, 'GET')).status).toBe(404);
  });

  it.each(COMBOS.filter(ownStore))('$name：支払いの画面の一覧も同じ答え', async (combo) => {
    seed(combo);
    await decide('approved', 'pending');
    const store = combo.affiliate.account!;
    const listed = await call(`/api/affiliate-settlements/unsynced-rewards?lineAccountId=${store}`, 'GET');
    const kinds = listed.body.data?.notices?.items.map((item) => item.kind) ?? [];
    const expected = { sent: [], not_sent: [], retryable: ['refused'], unknown: ['unknown'] }[combo.answer];
    expect(kinds).toEqual(expected);
    if (combo.fix) {
      fix(combo);
      const before = pushMessage.mock.calls.length;
      expect((await call('/api/affiliate-settlements/unsynced-rewards/ev/retry', 'POST', { lineAccountId: store })).status).toBe(200);
      expect(pushMessage.mock.calls.length - before).toBe(1);
      expect(await step(noticeOnly)).toBe('not_sent_or_done');
    }
  });
});
