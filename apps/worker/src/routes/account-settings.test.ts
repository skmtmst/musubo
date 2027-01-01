import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';

const accessMocks = vi.hoisted(() => ({ canAccess: vi.fn(async () => true) }));
vi.mock('../services/account-access.js', () => ({
  canAccessAllLineAccounts: accessMocks.canAccess,
}));

const { accountSettings } = await import('./account-settings.js');

const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.set('staff', {
    id: 'owner', name: 'Owner', role: 'owner', readOnly: false, tenantId: 'tenant-a',
  });
  await next();
});
app.route('/', accountSettings);

function appForTenant(tenantId: string) {
  const tenantApp = new Hono<Env>();
  tenantApp.use('*', async (c, next) => {
    c.set('staff', {
      id: 'owner', name: 'Owner', role: 'owner', readOnly: false, tenantId,
    });
    await next();
  });
  tenantApp.route('/', accountSettings);
  return tenantApp;
}

function appForRole(role: 'owner' | 'admin' | 'staff' | null) {
  const roleApp = new Hono<Env>();
  roleApp.use('*', async (c, next) => {
    if (role) {
      c.set('staff', {
        id: role, name: role, role, readOnly: false, tenantId: 'tenant-a',
      });
    }
    await next();
  });
  roleApp.route('/', accountSettings);
  return roleApp;
}

describe('GET /api/account-settings/test-recipient-login-users', () => {
  test('accountIdがない場合はDBを読まない', async () => {
    const prepare = vi.fn();
    const response = await app.request('/api/account-settings/test-recipient-login-users', {}, {
      DB: { prepare },
    });
    expect(response.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  test('LINE連携済みの有効なログインユーザーをテスト送信候補へ変換する', async () => {
    const all = vi.fn(async () => ({
      results: [
        {
          id: 'friend-masato',
          display_name: 'LINE上の表示名',
          picture_url: 'https://example.com/masato.png',
          staff_name: 'Masato.S',
          same_account: 0,
        },
        {
          id: 'friend-owner',
          display_name: null,
          picture_url: null,
          staff_name: '管理者',
          same_account: 1,
        },
      ],
    }));
    const bind = vi.fn((..._accountIds: string[]) => ({ all }));
    const prepare = vi.fn((_sql: string) => ({ bind }));

    const response = await app.request(
      '/api/account-settings/test-recipient-login-users?accountId=line-account-1',
      {},
      { DB: { prepare } },
    );

    expect(response.status).toBe(200);
    expect(bind).toHaveBeenCalledWith('line-account-1', 'tenant-a', DEFAULT_TENANT_ID);
    expect(await response.json()).toEqual({
      success: true,
      data: [
        {
          id: 'friend-masato',
          displayName: 'LINE上の表示名',
          pictureUrl: 'https://example.com/masato.png',
          staffName: 'Masato.S',
          sameAccount: false,
        },
        {
          id: 'friend-owner',
          displayName: '管理者',
          pictureUrl: null,
          staffName: '管理者',
          sameAccount: true,
        },
      ],
    });
  });

  test('対象店舗を優先し、候補が別店舗に複数ある場合は同じ統括から1人だけ選ぶ', async () => {
    const testDb = createTestD1();
    try {
      testDb.raw.exec(`
        INSERT INTO line_accounts (id, channel_id, name, channel_secret, channel_access_token, tenant_id) VALUES
          ('account-0', '1000', '別の統括', 'secret', 'token', 'tenant-other'),
          ('account-1', '1001', '店舗1', 'secret', 'token', 'tenant-a'),
          ('account-2', '1002', '店舗2', 'secret', 'token', 'tenant-a'),
          ('account-3', '1003', '店舗3', 'secret', 'token', 'tenant-a');
        INSERT INTO staff_members (id, name, role, api_key, line_user_id, tenant_id) VALUES
          ('staff-1', 'スタッフ1', 'staff', 'key-1', 'U-shared', 'tenant-a'),
          ('staff-2', '別の統括のスタッフ', 'staff', 'key-2', 'U-other', 'tenant-other');
        INSERT INTO friends (id, line_account_id, line_user_id, is_following) VALUES
          ('friend-other', 'account-0', 'U-shared', 1),
          ('friend-3', 'account-3', 'musubo-scope:friend-3:U-shared', 1),
          ('friend-2', 'account-2', 'musubo-scope:friend-2:U-shared', 1),
          ('friend-staff-2', 'account-0', 'U-other', 1);
      `);
      const requestCandidates = async (accountId: string) => {
        const response = await app.request(
          '/api/account-settings/test-recipient-login-users?accountId=' + accountId,
          {}, { DB: testDb.db },
        );
        expect(response.status).toBe(200);
        return (await response.json() as { data: Array<{ id: string; sameAccount: boolean }> }).data;
      };
      expect(await requestCandidates('account-1')).toMatchObject([{ id: 'friend-2', sameAccount: false }]);
      expect(await requestCandidates('account-3')).toMatchObject([{ id: 'friend-3', sameAccount: true }]);
      expect(await requestCandidates('account-0')).toEqual([]);
    } finally {
      testDb.raw.close();
    }
  });

  test.each([
    { tenantId: DEFAULT_TENANT_ID, expectedIds: ['friend-unassigned'], label: '既定統括' },
    { tenantId: 'tenant-other', expectedIds: [], label: '既定統括でない統括' },
  ])('$labelでは未割当の友だちを統括の可視範囲どおりに扱う', async ({ tenantId, expectedIds }) => {
    const testDb = createTestD1();
    try {
      insertFriend(testDb.raw, 'friend-unassigned', {
        line_user_id: 'U-unassigned',
        line_account_id: null,
      });
      testDb.raw.prepare(`INSERT INTO staff_members
        (id, name, role, api_key, line_user_id, tenant_id)
        VALUES (?, ?, ?, ?, ?, ?)`).run(
          `staff-${tenantId}`, '未割当スタッフ', 'staff', `key-${tenantId}`,
          'U-unassigned', tenantId,
        );

      const response = await appForTenant(tenantId).request(
        '/api/account-settings/test-recipient-login-users?accountId=line-account-1',
        {}, { DB: testDb.db },
      );

      expect(response.status).toBe(200);
      const body = await response.json() as { data: Array<{ id: string }> };
      expect(body.data.map(({ id }) => id)).toEqual(expectedIds);
    } finally {
      testDb.raw.close();
    }
  });
});

describe('PUT /api/account-settings/test-recipients', () => {
  test('テスト送信先の保存を重ねると版が進み、読み出しにも含まれる', async () => {
    const d = createTestD1();
    try {
      const save = () => app.request('/api/account-settings/test-recipients', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: 'line-account-1', friendIds: [] }),
      }, { DB: d.db });
      expect((await save()).status).toBe(200);
      expect((await save()).status).toBe(200);
      const res = await app.request('/api/account-settings/test-recipients?accountId=line-account-1', {}, { DB: d.db });
      expect(await res.json()).toMatchObject({ success: true, confirmationRevision: 2 });
    } finally { d.raw.close(); }
  });

  test('だれのLINEかを一緒に登録すると、その人の「自分」になり、ほかの人の登録は残る', async () => {
    const d = createTestD1();
    try {
      for (const id of ['owner', 'other']) d.raw.prepare(`INSERT INTO staff_members (id, name, role, api_key, is_active, tenant_id) VALUES (?, ?, 'admin', ?, 1, 'tenant-a')`).run(id, id, `key-${id}`);
      for (const id of ['friend-1', 'friend-2', 'friend-3']) insertFriend(d.raw, id, { line_account_id: 'line-account-1' });
      const put = (body: Record<string, unknown>) => app.request('/api/account-settings/test-recipients', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId: 'line-account-1', ...body }),
      }, { DB: d.db });
      const read = async () => (await app.request('/api/account-settings/test-recipients?accountId=line-account-1', {}, { DB: d.db })).json() as Promise<{ self: { id: string } | null; operatorId: string; staffFriends: Record<string, string> }>;
      expect((await read()).self).toBeNull();
      expect((await put({ friendIds: ['friend-2'], staffFriend: { staffId: 'other', friendId: 'friend-2' } })).status).toBe(200);
      expect((await put({ friendIds: ['friend-2', 'friend-1'], staffFriend: { staffId: 'owner', friendId: 'friend-1' } })).status).toBe(200);
      const after = await read();
      expect(after).toMatchObject({ operatorId: 'owner', self: { id: 'friend-1' }, staffFriends: { other: 'friend-2', owner: 'friend-1' } });

      expect((await put({ friendIds: ['friend-1'], staffFriend: { staffId: 'owner', friendId: 'friend-3' } })).status).toBe(400);
      expect((await put({ friendIds: ['friend-3'], staffFriend: { staffId: 'no-such-user', friendId: 'friend-3' } })).status).toBe(400);
      expect((await read()).staffFriends).toEqual({ other: 'friend-2', owner: 'friend-1' });

      // ほかの人の LINE は、自分のものにできない。
      expect((await put({ friendIds: ['friend-1', 'friend-2'], staffFriend: { staffId: 'owner', friendId: 'friend-2' } })).status).toBe(400);
      d.raw.exec("UPDATE staff_members SET line_user_id = (SELECT line_platform_user_id FROM friends WHERE id = 'friend-3') WHERE id = 'other'");
      expect((await put({ friendIds: ['friend-1', 'friend-2', 'friend-3'], staffFriend: { staffId: 'owner', friendId: 'friend-3' } })).status).toBe(400);

      // 送信先に入っていない人の組は残らず、ほかの人の LINE として選べる。
      expect((await put({ friendIds: ['friend-2'] })).status).toBe(200);
      expect((await read()).staffFriends).toEqual({ other: 'friend-2' });
      expect((await read()).self).toBeNull();
      expect((await put({ friendIds: ['friend-2', 'friend-1'], expectedConfirmationRevision: 0 })).status).toBe(409);
      // 送信先に入っていない人の組が残っていても、じゃまをしない。同じLINEの組は1つだけになる。
      d.raw.exec(`UPDATE account_settings SET value = '{"other":"friend-2","old":"friend-1"}' WHERE key = 'test_recipient_staff'`);
      expect((await put({ friendIds: ['friend-2', 'friend-1'], staffFriend: { staffId: 'owner', friendId: 'friend-1' } })).status).toBe(200);
      expect((await read()).staffFriends).toEqual({ other: 'friend-2', owner: 'friend-1' });
      expect((await read()).self).toMatchObject({ id: 'friend-1' });

      // ブロックした人は黙って消さず、届かない人として返す。新しくは登録できず、外すことはできる。
      d.raw.prepare(`UPDATE friends SET is_following = 0 WHERE id IN ('friend-1', 'friend-3')`).run();
      expect(await read()).toMatchObject({ self: null, data: [{ id: 'friend-2' }], unreachable: [{ id: 'friend-1' }] });
      expect((await put({ friendIds: ['friend-1', 'friend-2', 'friend-3'] })).status).toBe(400);
      expect((await put({ friendIds: ['friend-1'] })).status).toBe(200);

      // 止めた人の LINE は、残っていると分かる。
      d.raw.prepare(`UPDATE staff_members SET is_active = 0 WHERE id = 'owner'`).run();
      expect(await read()).toMatchObject({ leftFriendIds: ['friend-1'] });

      // 在籍していても、この店の担当から外れた人の LINE は残っていると分かる。担当に戻せば消える。
      d.raw.prepare(`UPDATE staff_members SET is_active = 1, account_scope = 'accounts' WHERE id = 'owner'`).run();
      expect(await read()).toMatchObject({ leftFriendIds: ['friend-1'] });
      d.raw.prepare(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES ('owner', 'line-account-1', '2026-12-29')`).run();
      expect(await read()).toMatchObject({ leftFriendIds: [] });
    } finally { d.raw.close(); }
  });

  test.each(['owner', 'admin'] as const)('%sは同じアカウントの友だちを保存できる', async (role) => {
    const testDb = createTestD1();
    try {
      insertFriend(testDb.raw, 'friend-1', { line_account_id: 'line-account-1' });

      const response = await appForRole(role).request('/api/account-settings/test-recipients', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: 'line-account-1', friendIds: ['friend-1'] }),
      }, { DB: testDb.db });

      expect(response.status).toBe(200);
      expect(testDb.raw.prepare(
        `SELECT value FROM account_settings WHERE line_account_id = ? AND key = 'test_recipients'`,
      ).get('line-account-1')).toEqual({ value: JSON.stringify(['friend-1']) });
    } finally {
      testDb.raw.close();
    }
  });

  test.each([
    { role: 'staff' as const, label: 'staff' },
    { role: null, label: '未認証ユーザー' },
  ])('$labelは保存できない', async ({ role }) => {
    const prepare = vi.fn();

    const response = await appForRole(role).request('/api/account-settings/test-recipients', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'line-account-1', friendIds: ['friend-1'] }),
    }, { DB: { prepare } });

    expect(response.status).toBe(403);
    expect(prepare).not.toHaveBeenCalled();
  });

  test('adminでも別統括のアカウントは保存前に403にする', async () => {
    accessMocks.canAccess.mockResolvedValueOnce(false);
    const prepare = vi.fn();

    const response = await appForRole('admin').request('/api/account-settings/test-recipients', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'other-account', friendIds: ['friend-1'] }),
    }, { DB: { prepare } });

    expect(response.status).toBe(403);
    expect(prepare).not.toHaveBeenCalled();
  });

  test('adminでも別アカウントの友だちIDが混ざると保存前に400にする', async () => {
    const all = vi.fn(async () => ({ results: [{ id: 'friend-1' }] }));
    const bind = vi.fn(() => ({ all }));
    const prepare = vi.fn(() => ({ bind }));

    const response = await appForRole('admin').request('/api/account-settings/test-recipients', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'line-account-1', friendIds: ['friend-1', 'friend-other'] }),
    }, { DB: { prepare } });

    expect(response.status).toBe(400);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(bind).toHaveBeenCalledWith('line-account-1', JSON.stringify(['friend-1', 'friend-other']));
  });

  test('空配列は友だち照合をせず保存でき、だれのLINEかの組も空にする', async () => {
    const run = vi.fn(async () => ({ success: true }));
    const bind = vi.fn(() => ({ run }));
    const prepare = vi.fn(() => ({ bind }));

    const response = await app.request('/api/account-settings/test-recipients', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'line-account-1', friendIds: [] }),
    }, { DB: { prepare } });

    expect(response.status).toBe(200);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('上限を超える件数はDBを読まず400にする', async () => {
    const prepare = vi.fn();
    const response = await app.request('/api/account-settings/test-recipients', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: 'line-account-1',
        friendIds: Array.from({ length: 91 }, (_, index) => `friend-${index}`),
      }),
    }, { DB: { prepare } });

    expect(response.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  test('friendIdsが配列でなければDBを読まず400にする', async () => {
    const prepare = vi.fn();
    const response = await app.request('/api/account-settings/test-recipients', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'line-account-1', friendIds: 'friend-1' }),
    }, { DB: { prepare } });

    expect(response.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });
});
