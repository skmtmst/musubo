/*
 * 承認の知らせを送る店を、本物の表（better-sqlite3 + bootstrap.sql）で確かめる。偽物は LINE へ送る所だけ。
 * 店×友だち×組織×トークン×保管 の組み合わせごとに、送るトークンか、送らない理由が1つに決まる。
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const pushMessage = vi.fn().mockResolvedValue({});
const LineClientMock = vi.fn().mockImplementation(function (token: string) { return { token, pushMessage }; });
vi.mock('@line-crm/line-sdk', () => ({ LineClient: LineClientMock }));

const { notifyAffiliateApproval } = await import('./affiliate-notifier.js');

const DEF = DEFAULT_TENANT_ID;
type Account = { id: string; tenant: string | null; isDefault?: boolean; active?: boolean; archived?: boolean; token?: string };
type Case = [label: string, affiliate: { account: string | null; tenant: string | null }, friend: string | null, accounts: Account[], expected: string, envToken?: string];
const shop = (id: string, extra: Partial<Account> = {}): Account => ({ id, tenant: DEF, ...extra });

let sqlite: SqliteD1;
beforeEach(() => {
  vi.clearAllMocks();
  sqlite = createTestD1();
  sqlite.raw.exec(`INSERT OR IGNORE INTO tenants (id, name) VALUES ('${DEF}', '既定の組織'), ('tenant-2', 'ほかの組織')`);
});

/** 店・紹介者・紹介者の友だちを入れる。紹介者の組織の列が空の古い行も入れられるよう、入れた後で書き換える。 */
function seed(affiliate: Case[1], friend: string | null, accounts: Account[]) {
  for (const a of accounts) {
    sqlite.raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, is_default, archived_at, tenant_id)
       VALUES (?, ?, ?, ?, 'secret', ?, ?, ?, ?)`,
    ).run(a.id, `ch-${a.id}`, a.id, a.token ?? `${a.id}-token`, a.active === false ? 0 : 1, a.isDefault ? 1 : 0, a.archived ? '2026-09-01T00:00:00.000Z' : null, a.tenant);
  }
  insertFriend(sqlite.raw, 'fr-aff', { line_account_id: friend });
  sqlite.raw.prepare(
    `INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES ('aff', '紹介者', 'CODE', 'fr-aff', ?, ?, 1)`,
  ).run(affiliate.tenant ?? DEF, affiliate.account);
  if (affiliate.tenant === null) sqlite.raw.exec(`UPDATE affiliates SET tenant_id = NULL WHERE id = 'aff'`);
}

const cases: Case[] = [
  ['同じ店で店のトークンがある', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a')], 'token:acc-a-token'],
  ['同じ店で店のトークンが空（既定でない店）', { account: 'acc-b', tenant: DEF }, 'acc-b', [shop('acc-a', { isDefault: true }), shop('acc-b', { token: '' })], 'not_started'],
  ['同じ店で店のトークンが空（既定の組織の既定の店）', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { isDefault: true, token: '' })], 'not_started'],
  ['同じ店で店のトークンが空白だけ', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { token: '   ' })], 'not_started'],
  ['同じ店が保管済み（動いている印のまま）', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { archived: true })], 'skipped'],
  ['同じ店が止まっている', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { active: false })], 'skipped'],
  ['ほかの組織の紹介者が、その組織の店で送る', { account: 'acc-t2', tenant: 'tenant-2' }, 'acc-t2', [shop('acc-t2', { tenant: 'tenant-2' })], 'token:acc-t2-token'],
  ['同じ店でも、店が紹介者の組織の物でない', { account: 'acc-a', tenant: 'tenant-2' }, 'acc-a', [shop('acc-a')], 'recipient_unknown'],
  ['同じ店で、店の組織が空の古い行は既定の組織の物と読む', { account: 'acc-x', tenant: DEF }, 'acc-x', [shop('acc-x', { tenant: null })], 'token:acc-x-token'],
  ['店が違う', { account: 'acc-b', tenant: DEF }, 'acc-a', [shop('acc-a'), shop('acc-b')], 'recipient_unknown'],
  ['店が違い、友だちの前の店が止まっている', { account: 'acc-b', tenant: DEF }, 'acc-a', [shop('acc-a', { active: false, token: '' }), shop('acc-b')], 'recipient_unknown'],
  ['店の無い友だち・紹介者は既定の組織で、その既定の店が紹介者の店', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a', { isDefault: true })], 'token:env-token'],
  ['店の無い友だち・既定のトークンが空', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a', { isDefault: true })], 'not_started', ''],
  ['店の無い友だち・紹介者の組織が空でも、店の組織から既定の組織と分かる', { account: 'acc-a', tenant: null }, null, [shop('acc-a', { isDefault: true })], 'token:env-token'],
  ['店の無い友だち・既定の店が別の店', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a'), shop('acc-z', { isDefault: true })], 'recipient_unknown'],
  ['店の無い友だち・既定の店が保管済み', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a', { isDefault: true, archived: true })], 'recipient_unknown'],
  ['店の無い友だち・既定の店が止まっている', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a', { isDefault: true, active: false })], 'recipient_unknown'],
  ['店の無い友だち・紹介者がほかの組織の既定の店', { account: 'acc-t2', tenant: 'tenant-2' }, null, [shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'recipient_unknown'],
  ['店の無い友だち・紹介者の組織が決まらない', { account: 'acc-x', tenant: null }, null, [shop('acc-x', { tenant: null, isDefault: true })], 'recipient_unknown'],
  ['店の無い紹介者・友だちの店が紹介者の組織の既定の店', { account: null, tenant: 'tenant-2' }, 'acc-t2', [shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'token:acc-t2-token'],
  ['店の無い紹介者・ほかの組織にも既定の店があり、紹介者の組織の既定の店へ送る', { account: null, tenant: 'tenant-2' }, 'acc-t2', [shop('acc-a', { isDefault: true }), shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'token:acc-t2-token'],
  ['店の無い紹介者・友だちの店がほかの組織の既定の店', { account: null, tenant: 'tenant-2' }, 'acc-a', [shop('acc-a', { isDefault: true }), shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'recipient_unknown'],
  ['店の無い紹介者・友だちの店が組織の既定でない店', { account: null, tenant: DEF }, 'acc-b', [shop('acc-a', { isDefault: true }), shop('acc-b')], 'recipient_unknown'],
  ['店の無い紹介者・組織の空の既定の店は既定の組織の物と読む', { account: null, tenant: DEF }, 'acc-x', [shop('acc-x', { tenant: null, isDefault: true })], 'token:acc-x-token'],
  ['店の無い紹介者・友だちの既定の店のトークンが空', { account: null, tenant: DEF }, 'acc-a', [shop('acc-a', { isDefault: true, token: '' })], 'not_started'],
  ['店の無い紹介者・友だちの既定の店が保管済み', { account: null, tenant: DEF }, 'acc-a', [shop('acc-a', { isDefault: true, archived: true })], 'recipient_unknown'],
  ['店の無い紹介者・組織が決まらない', { account: null, tenant: null }, 'acc-a', [shop('acc-a', { isDefault: true })], 'recipient_unknown'],
  ['両方店が無く、紹介者が既定の組織', { account: null, tenant: DEF }, null, [], 'token:env-token'],
  ['両方店が無く、既定のトークンが空', { account: null, tenant: DEF }, null, [], 'not_started', ''],
  ['両方店が無く、紹介者がほかの組織', { account: null, tenant: 'tenant-2' }, null, [shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'recipient_unknown'],
  ['両方店が無く、紹介者の組織が決まらない', { account: null, tenant: null }, null, [], 'recipient_unknown'],
];

it.each(cases)('%s', async (_label, affiliate, friend, accounts, expected, envToken = 'env-token') => {
  seed(affiliate, friend, accounts);
  const outcome = await notifyAffiliateApproval(sqlite.db, { LINE_CHANNEL_ACCESS_TOKEN: envToken }, 'aff', 'Offer', 100).then(
    (result) => (result === undefined ? `token:${LineClientMock.mock.calls[0]?.[0]}` : result),
    (error: { notStarted?: boolean }) => (error?.notStarted ? 'not_started' : `error:${String(error)}`),
  );
  expect(outcome).toBe(expected);
  if (!expected.startsWith('token:')) expect(pushMessage).not.toHaveBeenCalled();
  else expect(pushMessage).toHaveBeenCalledTimes(1);
});
