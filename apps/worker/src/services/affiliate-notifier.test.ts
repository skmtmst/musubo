import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1' });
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
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'fr-1' });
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
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'friend' });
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
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-1', friend_id: 'friend' });
  dbMocks.getFriendById.mockResolvedValue({ line_user_id: 'Ufriend', line_account_id: null });
  pushMessage.mockRejectedValueOnce(new Error('push unavailable'));
  await expect(notifyAffiliateApproval(DB, env, 'aff-1', 'Offer', 100)).rejects.not.toHaveProperty('notStarted');
});


it('W21: 承認の再試行番号をLINEへそのまま渡す', async () => {
  dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend' });
  dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: null });
  const key = '00000000-0000-4000-8000-000000000001';
  await notifyAffiliateApproval(DB, env, 'aff', 'Offer', 100, key);
  expect(pushMessage).toHaveBeenCalledWith('Ufriend', expect.any(Array), key);
});

describe('承認の知らせを送る店', () => {
  it('紹介者の今の店と友だちの店が同じなら、その店から送る', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend', line_account_id: 'acct-2' });
    dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: 'acct-2' });
    dbMocks.getLineAccountById.mockResolvedValue({ id: 'acct-2', channel_access_token: 'acct-2-token', is_active: 1 });
    await expect(notifyAffiliateApproval(DB, env, 'aff', 'Offer', 100)).resolves.toBeUndefined();
    expect(LineClientMock).toHaveBeenCalledWith('acct-2-token');
    expect(pushMessage).toHaveBeenCalledTimes(1);
  });

  it('友だちが紹介者の今の店にいなければ、前の店からは送らず、送り先が分からないと返す', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend', line_account_id: 'acct-2' });
    dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: 'acct-1' });
    dbMocks.getLineAccountById.mockResolvedValue({ id: 'acct-1', channel_access_token: 'acct-1-token', is_active: 1 });
    await expect(notifyAffiliateApproval(DB, env, 'aff', 'Offer', 100)).resolves.toBe('recipient_unknown');
    expect(LineClientMock).not.toHaveBeenCalled();
    expect(pushMessage).not.toHaveBeenCalled();
  });
  /** 店の無い古い友だちを、どの店の友だちと読むか。既定の店の番号だけを返す DB。 */
  const legacyDb = (defaultAccountId: string | null) => {
    const first = vi.fn(async () => (defaultAccountId ? { id: defaultAccountId } : null));
    const statement = { first, bind: () => statement };
    return { prepare: vi.fn(() => statement) } as unknown as D1Database;
  };
  const recipient = (affiliateAccount: string | null, friendAccount: string | null) => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff', friend_id: 'friend', line_account_id: affiliateAccount });
    dbMocks.getFriendById.mockResolvedValue({ id: 'friend', line_user_id: 'Ufriend', line_account_id: friendAccount });
  };

  it('友だちの前の店が止まっていても、店が違えば黙って送らないのではなく、送り先が分からないと返す', async () => {
    recipient('acct-2', 'acct-1');
    dbMocks.getLineAccountById.mockResolvedValue({ id: 'acct-1', channel_access_token: null, is_active: 0 });
    await expect(notifyAffiliateApproval(DB, env, 'aff', 'Offer', 100)).resolves.toBe('recipient_unknown');
    expect(dbMocks.getLineAccountById).not.toHaveBeenCalled();
    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('店の無い古い友だちは、既定の店が紹介者の今の店だと確かめられた時だけ、今まで通り既定のトークンで送る', async () => {
    recipient('acct-1', null);
    await expect(notifyAffiliateApproval(legacyDb('acct-1'), env, 'aff', 'Offer', 100)).resolves.toBeUndefined();
    expect(LineClientMock).toHaveBeenCalledWith('env-token');
    expect(pushMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['既定の店が別の店の', 'acct-9'],
    ['既定の店が無い', null],
  ])('店の無い古い友だちは、%s時、既定のトークンで送らず、送り先が分からないと返す', async (_label, defaultAccount) => {
    recipient('acct-1', null);
    await expect(notifyAffiliateApproval(legacyDb(defaultAccount), env, 'aff', 'Offer', 100)).resolves.toBe('recipient_unknown');
    expect(LineClientMock).not.toHaveBeenCalled();
  });

  it('店の無い古い紹介者は、友だちの店が既定の店の時だけ、その店から送る', async () => {
    recipient(null, 'acct-1');
    dbMocks.getLineAccountById.mockResolvedValue({ id: 'acct-1', channel_access_token: 'acct-1-token', is_active: 1 });
    await expect(notifyAffiliateApproval(legacyDb('acct-1'), env, 'aff', 'Offer', 100)).resolves.toBeUndefined();
    expect(LineClientMock).toHaveBeenCalledWith('acct-1-token');
    vi.clearAllMocks();
    recipient(null, 'acct-1');
    await expect(notifyAffiliateApproval(legacyDb('acct-9'), env, 'aff', 'Offer', 100)).resolves.toBe('recipient_unknown');
    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('紹介者も友だちも店の無い古い組み合わせは、今まで通り既定のトークンで送る', async () => {
    recipient(null, null);
    await expect(notifyAffiliateApproval(legacyDb(null), env, 'aff', 'Offer', 100)).resolves.toBeUndefined();
    expect(LineClientMock).toHaveBeenCalledWith('env-token');
  });
});
