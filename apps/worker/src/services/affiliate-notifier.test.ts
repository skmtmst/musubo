import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';

// 外部通信なしで push 内容を検証するため、LINE SDK の全インスタンスで同じ観測関数を使う。
const pushMessage = vi.fn().mockResolvedValue({});
const LineClientMock = vi.fn().mockImplementation(function (token: string) { return ({
  __token: token,
  pushMessage,
}); });
vi.mock('@line-crm/line-sdk', () => ({ LineClient: LineClientMock }));


const dbMocks = {
  getAffiliateById: vi.fn(),
  getFriendById: vi.fn(),
  getLineAccountById: vi.fn(),
};
vi.mock('@line-crm/db', () => dbMocks);

const {
  notifyAffiliate,
  notifyAffiliateFriendAdd,
  notifyAffiliateApproval,
} = await import('./affiliate-notifier.js');

const DB = {} as D1Database;
const env = { LINE_CHANNEL_ACCESS_TOKEN: 'env-token' };

beforeEach(() => {
  vi.clearAllMocks();
  pushMessage.mockResolvedValue({});
});

describe('notifyAffiliate', () => {
  it('pushes to the affiliate friend via the account token', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1' });
    dbMocks.getFriendById.mockResolvedValue({
      id: 'fr-1',
      line_user_id: 'Uaaa',
      line_account_id: 'acct-1',
    });
    dbMocks.getLineAccountById.mockResolvedValue({ channel_access_token: 'acct-token', is_active: 1 });

    await notifyAffiliate(DB, env, 'aff-1', 'hello');

    expect(LineClientMock).toHaveBeenCalledWith('acct-token');
    expect(pushMessage).toHaveBeenCalledWith('Uaaa', [{ type: 'text', text: 'hello' }]);
  });

  it('falls back to env token when the account has no token', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1' });
    dbMocks.getFriendById.mockResolvedValue({
      id: 'fr-1',
      line_user_id: 'Uaaa',
      line_account_id: null,
    });

    await notifyAffiliate(DB, env, 'aff-1', 'hello');

    expect(dbMocks.getLineAccountById).not.toHaveBeenCalled();
    expect(LineClientMock).toHaveBeenCalledWith('env-token');
    expect(pushMessage).toHaveBeenCalledWith('Uaaa', [{ type: 'text', text: 'hello' }]);
  });

  it('skips silently when the affiliate has no bound friend', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: null });

    await notifyAffiliate(DB, env, 'aff-1', 'hello');

    expect(dbMocks.getFriendById).not.toHaveBeenCalled();
    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('skips silently when the affiliate does not exist', async () => {
    dbMocks.getAffiliateById.mockResolvedValue(null);

    await notifyAffiliate(DB, env, 'nope', 'hello');

    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('skips silently when the bound friend has no line_user_id', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1' });
    dbMocks.getFriendById.mockResolvedValue({ id: 'fr-1', line_user_id: '', line_account_id: null });

    await notifyAffiliate(DB, env, 'aff-1', 'hello');

    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('does not throw when pushMessage rejects (best-effort)', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1' });
    dbMocks.getFriendById.mockResolvedValue({
      id: 'fr-1',
      line_user_id: 'Uaaa',
      line_account_id: null,
    });
    pushMessage.mockRejectedValue(new Error('LINE 500'));

    await expect(notifyAffiliate(DB, env, 'aff-1', 'hello')).resolves.toBeUndefined();
  });

  it('does not throw when a db lookup rejects (best-effort)', async () => {
    dbMocks.getAffiliateById.mockRejectedValue(new Error('db down'));
    await expect(notifyAffiliate(DB, env, 'aff-1', 'hello')).resolves.toBeUndefined();
    expect(pushMessage).not.toHaveBeenCalled();
  });
});

describe('notifyAffiliateFriendAdd', () => {
  beforeEach(() => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1', tenant_id: DEFAULT_TENANT_ID });
    dbMocks.getFriendById.mockResolvedValue({
      id: 'fr-1',
      line_user_id: 'Uaaa',
      line_account_id: null,
    });
  });

  it('includes the offer name when present', async () => {
    await notifyAffiliateFriendAdd(DB, env, 'aff-1', 'キャンペーンA');
    const text = pushMessage.mock.calls[0][1][0].text as string;
    expect(text).toContain('🎉 あなたの紹介リンクから友だち追加がありました！');
    expect(text).toContain('案件: キャンペーンA');
    expect(text).toContain('『アフィリ』と送るとマイページで実績を確認できます');
  });

  it('uses 汎用リンク when offer name is null', async () => {
    await notifyAffiliateFriendAdd(DB, env, 'aff-1', null);
    const text = pushMessage.mock.calls[0][1][0].text as string;
    expect(text).toContain('案件: 汎用リンク');
  });
});

describe('notifyAffiliateApproval', () => {
  beforeEach(() => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1', tenant_id: DEFAULT_TENANT_ID });
    dbMocks.getFriendById.mockResolvedValue({
      id: 'fr-1',
      line_user_id: 'Uaaa',
      line_account_id: null,
    });
  });

  it('includes the offer + formatted reward when the offer is present', async () => {
    await notifyAffiliateApproval(DB, env, 'aff-1', '案件X', 12345);
    const text = pushMessage.mock.calls[0][1][0].text as string;
    expect(text).toContain('✅ 成果が承認されました！');
    expect(text).toContain('案件: 案件X');
    expect(text).toContain('確定報酬: ¥12,345');
    expect(text).toContain('『アフィリ』と送るとマイページで確認できます');
  });

  it('omits the reward line for an offer-less attribution', async () => {
    await notifyAffiliateApproval(DB, env, 'aff-1', null, 0);
    const text = pushMessage.mock.calls[0][1][0].text as string;
    expect(text).toContain('✅ 成果が承認されました！');
    expect(text).not.toContain('案件:');
    expect(text).not.toContain('確定報酬');
  });
});

it('承認通知のLINE失敗は呼出元へ伝え、同じ承認の再試行を可能にする', async () => {
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'friend', tenant_id: DEFAULT_TENANT_ID });
  dbMocks.getFriendById.mockResolvedValue({ line_user_id: 'Ufriend', line_account_id: null });
  pushMessage.mockRejectedValueOnce(new Error('push unavailable'));
  await expect(notifyAffiliateApproval(DB, env, 'aff-1', 'Offer', 100)).rejects.toThrow('push unavailable');
  await expect(notifyAffiliateApproval(DB, env, 'aff-1', 'Offer', 100)).resolves.toBeUndefined();
  expect(pushMessage).toHaveBeenCalledTimes(2);
});

it('送る前に止まった失敗と、送る相手がいない時を、LINEの失敗と分けて返す', async () => {
  dbMocks.getAffiliateById.mockRejectedValueOnce(new Error('D1 busy'));
  await expect(notifyAffiliateApproval(DB, env, 'aff-1', 'Offer', 100)).rejects.toMatchObject({ notStarted: true });
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: null });
  await expect(notifyAffiliateApproval(DB, env, 'aff-1', 'Offer', 100)).resolves.toBe('skipped');
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'friend', tenant_id: DEFAULT_TENANT_ID });
  dbMocks.getFriendById.mockResolvedValue({ line_user_id: 'Ufriend', line_account_id: null });
  pushMessage.mockRejectedValueOnce(new Error('push unavailable'));
  await expect(notifyAffiliateApproval(DB, env, 'aff-1', 'Offer', 100)).rejects.not.toHaveProperty('notStarted');
});


it('W21: 承認の再試行番号をLINEへそのまま渡す', async () => {
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend', tenant_id: DEFAULT_TENANT_ID });
  dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: null });
  const key = '00000000-0000-4000-8000-000000000001';
  await notifyAffiliateApproval(DB, env, 'aff', 'Offer', 100, key);
  expect(pushMessage).toHaveBeenCalledWith('Ufriend', expect.any(Array), key);
});

describe('承認の知らせを送る店（店×友だち×組織×トークン×保管）', () => {
  const DEF = DEFAULT_TENANT_ID;
  type Account = { id: string; tenant: string | null; isDefault?: boolean; active?: boolean; archived?: boolean; token?: string };
  /** 店の表だけを持つ DB。既定の店の問い合わせと、店の組織の問い合わせに答える。 */
  const accountsDb = (accounts: Account[]) => {
    const live = (a: Account) => a.active !== false && !a.archived;
    const prepare = vi.fn((sql: string) => {
      let args: unknown[] = [];
      const statement = {
        bind: (...values: unknown[]) => { args = values; return statement; },
        first: async () => {
          if (sql.includes('is_default = 1')) {
            const tenant = args[args.length - 1];
            const found = accounts.find((a) => a.isDefault && live(a) && (a.tenant ?? DEF) === tenant);
            return found ? { id: found.id } : null;
          }
          if (sql.includes('SELECT tenant_id FROM line_accounts')) {
            const found = accounts.find((a) => a.id === args[0]);
            return found ? { tenant_id: found.tenant } : null;
          }
          throw new Error(`想定していない問い合わせ: ${sql}`);
        },
      };
      return statement;
    });
    dbMocks.getLineAccountById.mockImplementation(async (_db: unknown, id: string) => {
      const found = accounts.find((a) => a.id === id);
      return found ? {
        id: found.id, tenant_id: found.tenant, is_default: found.isDefault ? 1 : 0, is_active: found.active === false ? 0 : 1,
        archived_at: found.archived ? '2026-09-01T00:00:00.000Z' : null, channel_access_token: found.token ?? `${found.id}-token`,
      } : null;
    });
    return { prepare } as unknown as D1Database;
  };
  const shop = (id: string, extra: Partial<Account> = {}): Account => ({ id, tenant: DEF, ...extra });

  type Case = [label: string, affiliate: { account: string | null; tenant: string | null }, friend: string | null, accounts: Account[], expected: string];
  const cases: Case[] = [
    ['同じ店で店のトークンがある', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a')], 'token:acc-a-token'],
    ['同じ店で店のトークンが空（既定でない店）', { account: 'acc-b', tenant: DEF }, 'acc-b', [shop('acc-a', { isDefault: true }), shop('acc-b', { token: '' })], 'not_started'],
    ['同じ店で店のトークンが空（既定の組織の既定の店）', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { isDefault: true, token: '' })], 'not_started'],
    ['同じ店が保管済み（動いている印のまま）', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { archived: true })], 'skipped'],
    ['同じ店が止まっている', { account: 'acc-a', tenant: DEF }, 'acc-a', [shop('acc-a', { active: false })], 'skipped'],
    ['店が違う', { account: 'acc-b', tenant: DEF }, 'acc-a', [shop('acc-a'), shop('acc-b')], 'recipient_unknown'],
    ['店が違い、友だちの前の店が止まっている', { account: 'acc-b', tenant: DEF }, 'acc-a', [shop('acc-a', { active: false, token: '' }), shop('acc-b')], 'recipient_unknown'],
    ['店の無い友だち・紹介者は既定の組織で、その既定の店が紹介者の店', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a', { isDefault: true })], 'token:env-token'],
    ['店の無い友だち・紹介者の組織が空でも、店の組織から既定の組織と分かる', { account: 'acc-a', tenant: null }, null, [shop('acc-a', { isDefault: true })], 'token:env-token'],
    ['店の無い友だち・既定の店が別の店', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a'), shop('acc-z', { isDefault: true })], 'recipient_unknown'],
    ['店の無い友だち・既定の店が保管済み', { account: 'acc-a', tenant: DEF }, null, [shop('acc-a', { isDefault: true, archived: true })], 'recipient_unknown'],
    ['店の無い友だち・紹介者がほかの組織の既定の店', { account: 'acc-t2', tenant: 'tenant-2' }, null, [shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'recipient_unknown'],
    ['店の無い友だち・紹介者の組織が決まらない', { account: 'acc-x', tenant: null }, null, [shop('acc-x', { tenant: null, isDefault: true })], 'recipient_unknown'],
    ['店の無い紹介者・友だちの店が紹介者の組織の既定の店', { account: null, tenant: 'tenant-2' }, 'acc-t2', [shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'token:acc-t2-token'],
    ['店の無い紹介者・友だちの店がほかの組織の既定の店', { account: null, tenant: 'tenant-2' }, 'acc-a', [shop('acc-a', { isDefault: true }), shop('acc-t2', { tenant: 'tenant-2', isDefault: true })], 'recipient_unknown'],
    ['店の無い紹介者・友だちの既定の店のトークンが空', { account: null, tenant: DEF }, 'acc-a', [shop('acc-a', { isDefault: true, token: '' })], 'not_started'],
    ['店の無い紹介者・組織が決まらない', { account: null, tenant: null }, 'acc-a', [shop('acc-a', { isDefault: true })], 'recipient_unknown'],
    ['両方店が無く、紹介者が既定の組織', { account: null, tenant: DEF }, null, [], 'token:env-token'],
    ['両方店が無く、紹介者がほかの組織', { account: null, tenant: 'tenant-2' }, null, [], 'recipient_unknown'],
    ['両方店が無く、紹介者の組織が決まらない', { account: null, tenant: null }, null, [], 'recipient_unknown'],
  ];

  it.each(cases)('%s', async (_label, affiliate, friend, accounts, expected) => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend', line_account_id: affiliate.account, tenant_id: affiliate.tenant });
    dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: friend });
    const outcome = await notifyAffiliateApproval(accountsDb(accounts), env, 'aff', 'Offer', 100).then(
      (result) => (result === undefined ? `token:${LineClientMock.mock.calls[0]?.[0]}` : result),
      (error: { notStarted?: boolean }) => (error?.notStarted ? 'not_started' : `error:${String(error)}`),
    );
    expect(outcome).toBe(expected);
    if (!expected.startsWith('token:')) expect(pushMessage).not.toHaveBeenCalled();
  });

  it('店が違う時は、友だちの前の店の状態やトークンを読む前に決める', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend', line_account_id: 'acc-b', tenant_id: DEF });
    dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: 'acc-a' });
    await expect(notifyAffiliateApproval(accountsDb([shop('acc-a'), shop('acc-b')]), env, 'aff', 'Offer', 100)).resolves.toBe('recipient_unknown');
    expect(dbMocks.getLineAccountById).not.toHaveBeenCalled();
  });
});
