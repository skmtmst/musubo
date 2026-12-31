import { describe, it, expect, vi, beforeEach } from 'vitest';

// 管理画面から誰も入れなくなる操作を、サーバー側で断れているか。
// 一度これが通ると画面からは復旧できない（無効化された人を有効に戻せる人が
// いなくなる）ので、db層はモックにして経路だけを厳密に見る。
const dbMocks = {
  getActiveImpersonation: vi.fn(async () => null),
  getPlatformAdminByStaffId: vi.fn(async () => null),
  getPlatformAdminRecord: vi.fn(async () => null),
  getLineAccounts: vi.fn().mockResolvedValue([]),
  getLineAccountScopeEntries: vi.fn(async (...args: unknown[]) => dbMocks.getLineAccounts(...args)),
  getPlatformSetting: async () => 'false', // Explicit Off fixture for route authorization.
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),
  getStaffMembers: vi.fn(),
  getStaffById: vi.fn(),
  getStaffByInviteTokenHash: vi.fn(),
  createStaffMemberWithScopes: vi.fn(),
  updateStaffMember: vi.fn(),
  deleteStaffMember: vi.fn(),
  countLoginAudit: vi.fn(),
  getStaffAccountScopeIds: vi.fn(),
  getStaffAccountScopeMap: vi.fn(async () => new Map()),
  replaceStaffAccountScopes: vi.fn(),
  revokeStaffAuthentication: vi.fn(),
  consumeStepUpGrant: vi.fn(async () => true),
};
vi.mock('@line-crm/db', async (importOriginal) => {
  const { isDeletedCustomerId } = await importOriginal<typeof import('@line-crm/db')>();
  return { ...dbMocks, isDeletedCustomerId };
});

const inviteMocks = {
  sendStaffInviteEmail: vi.fn(),
  sendStaffLineLinkEmail: vi.fn(),
  sendStaffEmailChangeConfirmEmail: vi.fn(),
  sendStaffEmailChangeNoticeEmail: vi.fn(),
  sendStaffEmailChangeCompletedEmail: vi.fn(),
};
vi.mock('../services/staff-invite.js', () => inviteMocks);

const worker = (await import('../index.js')).default;

const API_KEY = 'test-owner-key';
const env = {
  DB: {} as D1Database,
  API_KEY,
} as unknown as import('../index.js').Env['Bindings'];

type Row = {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'staff';
  access_level: 'full' | 'read_only';
  is_active: number;
  line_user_id: string | null;
  email?: string | null;
  permission_keys?: string | null;
  tenant_id?: string | null;
  assigned_line_account_id?: string | null;
  can_access_descendant_accounts?: number;
  account_scope?: 'all' | 'accounts';
};

function row(over: Partial<Row> & { id: string }): Row {
  return {
    name: over.id, email: `${over.id}@example.test`, role: 'admin', access_level: 'full',
    is_active: 1, line_user_id: null, permission_keys: '[]', account_scope: 'all',
    ...over,
  };
}

function send(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown, apiKey = API_KEY) {
  return worker.fetch(
    new Request(`https://worker.example.com${path}`, {
      method,
      headers: new Headers({ Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'X-Step-Up-Token': 'test-step-up' }),
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getStaffById.mockImplementation(async (_db: unknown, id: string) => row({ id, tenant_id: 'tenant-a' }));
  dbMocks.updateStaffMember.mockImplementation(async (_db: unknown, id: string) => row({ id }));
  dbMocks.deleteStaffMember.mockResolvedValue(undefined);
  dbMocks.countLoginAudit.mockResolvedValue(0);
  dbMocks.getStaffAccountScopeIds.mockResolvedValue([]);
  dbMocks.replaceStaffAccountScopes.mockResolvedValue(undefined);
  dbMocks.revokeStaffAuthentication.mockResolvedValue(undefined);
  dbMocks.getStaffByApiKey.mockResolvedValue(null);
  dbMocks.getLineAccounts.mockResolvedValue([]);
  inviteMocks.sendStaffInviteEmail.mockResolvedValue(undefined);
  inviteMocks.sendStaffLineLinkEmail.mockResolvedValue(undefined);
  inviteMocks.sendStaffEmailChangeConfirmEmail.mockResolvedValue(undefined);
  inviteMocks.sendStaffEmailChangeNoticeEmail.mockResolvedValue(undefined);
  inviteMocks.sendStaffEmailChangeCompletedEmail.mockResolvedValue(undefined);
});

describe('スタッフの店舗権限範囲', () => {
  const accounts = [
    { id: 'line-1', tenant_id: 'tenant-a', parent_line_account_id: null, is_active: 1 },
    { id: 'line-2', tenant_id: 'tenant-a', parent_line_account_id: null, is_active: 1 },
    { id: 'line-other', tenant_id: 'tenant-b', parent_line_account_id: null, is_active: 1 },
  ];

  beforeEach(() => {
    dbMocks.getStaffByApiKey.mockResolvedValue(row({ id: 'owner-a', role: 'owner', tenant_id: 'tenant-a' }));
    dbMocks.getLineAccounts.mockResolvedValue(accounts);
    dbMocks.getStaffMembers.mockResolvedValue([]);
    dbMocks.createStaffMemberWithScopes.mockResolvedValue(row({ id: 'new-staff', role: 'staff', is_active: 0, tenant_id: 'tenant-a', account_scope: 'all' }));
  });

  const invitation = (scope: 'all' | 'accounts', ids: string[]) => ({
    name: '新しい担当者', email: 'scope@example.test', role: 'staff', assignedLineAccountId: 'line-1',
    accountScope: scope, scopedLineAccountIds: ids,
  });

  it('担当範囲を省略すると400で拒否する', async () => {
    const res = await send('/api/staff', 'POST', { name: '新しい担当者', email: 'scope@example.test', role: 'staff', assignedLineAccountId: 'line-1' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { message: '担当範囲を選んでください' } });
  });

  it('統括からの招待は全店舗の紐付けを空にして保存する', async () => {
    const res = await send('/api/staff', 'POST', { ...invitation('all', ['line-1']), assignedLineAccountId: null, managementContext: 'hq' });
    expect(res.status).toBe(201);
    // 本人と担当範囲は同じ取引で書く。範囲は作成の第2引数で渡す。
    expect(dbMocks.createStaffMemberWithScopes).toHaveBeenCalledWith(
      env.DB, expect.objectContaining({ account_scope: 'all' }), [],
    );
  });

  it('統括の権限者は初期表示アカウントなしで招待できる', async () => {
    const res = await send('/api/staff', 'POST', {
      ...invitation('all', []), assignedLineAccountId: null, managementContext: 'hq',
    });
    expect(res.status).toBe(201);
    expect(dbMocks.createStaffMemberWithScopes).toHaveBeenCalledWith(
      env.DB, expect.objectContaining({ account_scope: 'all', assigned_line_account_id: null }), [],
    );
  });

  it('店舗の権限者は担当アカウントなしで招待できない', async () => {
    const res = await send('/api/staff', 'POST', {
      ...invitation('accounts', ['line-1']), assignedLineAccountId: null,
    });
    expect(res.status).toBe(400);
    expect(dbMocks.createStaffMemberWithScopes).not.toHaveBeenCalled();
  });

  it('統括の権限者から既定アカウントを外しても全体権限を保つ', async () => {
    const res = await send('/api/staff/target', 'PATCH', {
      assignedLineAccountId: null, accountScope: 'all', scopedLineAccountIds: [], managementContext: 'hq',
    });
    expect(res.status).toBe(200);
    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(
      env.DB, 'target', expect.objectContaining({ assigned_line_account_id: null, account_scope: 'all' }),
    );
  });

  it('店舗の担当範囲で既定アカウントを空にする変更を拒否する', async () => {
    const res = await send('/api/staff/target', 'PATCH', {
      assignedLineAccountId: null, accountScope: 'accounts', scopedLineAccountIds: ['line-1'],
    });
    expect(res.status).toBe(400);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });

  it('店舗からの招待で別の店舗を追加できない', async () => {
    const res = await send('/api/staff', 'POST', invitation('accounts', ['line-1', 'line-2']));
    expect(res.status).toBe(400);
    expect(dbMocks.createStaffMemberWithScopes).not.toHaveBeenCalled();
  });

  it('店舗からの招待で配下の店舗まで許可できない', async () => {
    const res = await send('/api/staff', 'POST', { ...invitation('accounts', ['line-1']), canAccessDescendantAccounts: true });
    expect(res.status).toBe(400);
    expect(dbMocks.createStaffMemberWithScopes).not.toHaveBeenCalled();
  });

  it('店舗からの招待は担当店舗1件だけを保存する', async () => {
    const res = await send('/api/staff', 'POST', invitation('accounts', ['line-1']));
    expect(res.status).toBe(201);
    expect(dbMocks.createStaffMemberWithScopes).toHaveBeenCalledWith(
      env.DB, expect.objectContaining({ account_scope: 'accounts', assigned_line_account_id: 'line-1', can_access_descendant_accounts: false }), ['line-1'],
    );
  });

  it('呼び出した人の範囲外の店舗を拒否する', async () => {
    const res = await send('/api/staff', 'POST', invitation('accounts', ['line-other']));
    expect(res.status).toBe(403);
    expect(dbMocks.createStaffMemberWithScopes).not.toHaveBeenCalled();
  });

  it('指定店舗が空なら拒否する', async () => {
    const res = await send('/api/staff', 'POST', invitation('accounts', []));
    expect(res.status).toBe(400);
  });

  it('限定された管理者は自分の範囲内だけ付与できる', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'owner-a', role: 'owner', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    dbMocks.getStaffAccountScopeIds.mockResolvedValue(['line-1']);
    const res = await send('/api/staff', 'POST', invitation('accounts', ['line-2']));
    expect(res.status).toBe(403);
  });

  it('限定された管理者は統括側の追加を実行できない', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'owner-a', role: 'owner', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    const res = await send('/api/staff', 'POST', { ...invitation('accounts', ['line-1']), managementContext: 'hq' });
    expect(res.status).toBe(403);
  });

  it('限定された管理者は統括側の担当範囲変更を実行できない', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'owner-a', role: 'owner', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    const res = await send('/api/staff/target', 'PATCH', { accountScope: 'accounts', scopedLineAccountIds: ['line-1'], managementContext: 'hq' });
    expect(res.status).toBe(403);
  });

  it('限定された管理者は新規スタッフに全店舗の範囲を付与できない', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'owner-a', role: 'owner', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    const res = await send('/api/staff', 'POST', invitation('all', []));
    expect(res.status).toBe(403);
    expect(dbMocks.createStaffMemberWithScopes).not.toHaveBeenCalled();
  });

  it('限定された管理者は自分自身を全店舗の範囲に変更できない', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'owner-a', role: 'owner', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    const res = await send('/api/staff/owner-a', 'PATCH', { accountScope: 'all' });
    expect(res.status).toBe(403);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });

  it('PATCHで全店舗に戻すと紐付けを消す', async () => {
    dbMocks.getStaffById.mockImplementation(async (_db: unknown, id: string) => row({
      id,
      role: id === 'owner-a' ? 'owner' : 'staff',
      tenant_id: 'tenant-a',
      account_scope: id === 'owner-a' ? 'all' : 'accounts',
    }));
    dbMocks.updateStaffMember.mockResolvedValue(row({ id: 'target', role: 'staff', tenant_id: 'tenant-a', account_scope: 'all' }));
    const res = await send('/api/staff/target', 'PATCH', { accountScope: 'all', scopedLineAccountIds: ['line-1'] });
    expect(res.status).toBe(200);
    expect(dbMocks.replaceStaffAccountScopes).toHaveBeenCalledWith(env.DB, 'target', []);
  });

  it('PATCHで指定店舗の組み合わせを置き換える', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'target', role: 'staff', tenant_id: 'tenant-a', account_scope: 'all' }));
    dbMocks.updateStaffMember.mockResolvedValue(row({ id: 'target', role: 'staff', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    dbMocks.getStaffAccountScopeIds.mockResolvedValue(['line-1', 'line-2']);
    const res = await send('/api/staff/target', 'PATCH', { accountScope: 'accounts', scopedLineAccountIds: ['line-2', 'line-1'] });
    expect(res.status).toBe(200);
    expect(dbMocks.replaceStaffAccountScopes).toHaveBeenCalledWith(env.DB, 'target', ['line-2', 'line-1']);
  });

  it('一般スタッフは自分自身の範囲も変更できない', async () => {
    dbMocks.getStaffByApiKey.mockResolvedValue(row({ id: 'staff-a', role: 'staff', tenant_id: 'tenant-a' }));
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'staff-a', role: 'staff', tenant_id: 'tenant-a' }));
    const res = await send('/api/staff/staff-a', 'PATCH', { accountScope: 'all' });
    expect(res.status).toBe(403);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });
});

describe('アカウント限定管理者の統括境界', () => {
  it('統括APIとLINEアカウントの新規接続を拒否する', async () => {
    dbMocks.getStaffByApiKey.mockResolvedValue(row({ id: 'account-admin', role: 'admin', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'account-admin', role: 'admin', tenant_id: 'tenant-a', account_scope: 'accounts' }));
    expect((await send('/api/hq/billing/metrics', 'GET')).status).toBe(403);
    expect((await send('/api/line-accounts/connect/check', 'POST', {})).status).toBe(403);
  });
});

describe('スタッフ招待の統括', () => {
  it('招待者と同じtenant_idを新規スタッフへ渡す', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'inviter', role: 'owner', tenant_id: 'tenant-inviter' }));
    dbMocks.getStaffByApiKey.mockResolvedValue(row({
      id: 'inviter',
      role: 'owner',
      tenant_id: 'tenant-inviter',
    }));
    dbMocks.getLineAccounts.mockResolvedValue([{
      id: 'line-1',
      parent_line_account_id: null,
      is_active: 1,
      tenant_id: 'tenant-inviter',
    }]);
    dbMocks.getStaffMembers.mockResolvedValue([]);
    dbMocks.createStaffMemberWithScopes.mockResolvedValue(row({
      id: 'invited',
      role: 'staff',
      is_active: 0,
      tenant_id: 'tenant-inviter',
    }));

    const res = await send('/api/staff', 'POST', {
      name: '招待する担当者',
      email: 'invitee@example.test',
      role: 'staff',
      assignedLineAccountId: 'line-1', accountScope: 'accounts', scopedLineAccountIds: ['line-1'],
    }, 'inviter-key');

    expect(res.status).toBe(201);
    expect(dbMocks.createStaffMemberWithScopes).toHaveBeenCalledWith(
      env.DB,
      expect.objectContaining({ tenant_id: 'tenant-inviter' }),
      ['line-1'],
    );
  });

  it('別統括と同じメールアドレスでも招待できる', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'tenant-b-owner', role: 'owner', tenant_id: 'tenant-b' }));
    dbMocks.getStaffByApiKey.mockResolvedValue(row({ id: 'tenant-b-owner', role: 'owner', tenant_id: 'tenant-b' }));
    dbMocks.getLineAccounts.mockResolvedValue([{
      id: 'line-b', parent_line_account_id: null, is_active: 1, tenant_id: 'tenant-b',
    }]);
    dbMocks.getStaffMembers.mockResolvedValue([]);
    dbMocks.createStaffMemberWithScopes.mockResolvedValue(row({ id: 'new-b', role: 'staff', is_active: 0, tenant_id: 'tenant-b' }));

    const res = await send('/api/staff', 'POST', {
      name: '統括Bの担当者', email: 'shared@example.test', role: 'staff', assignedLineAccountId: 'line-b', accountScope: 'accounts', scopedLineAccountIds: ['line-b'],
    }, 'tenant-b-key');

    expect(res.status).toBe(201);
    expect(dbMocks.getStaffMembers).toHaveBeenCalledWith(env.DB, 'tenant-b');
  });
});

describe('スタッフ経路の統括分離', () => {
  const tenantAStaff = row({ id: 'tenant-a-staff', role: 'staff', tenant_id: 'tenant-a' });

  beforeEach(() => {
    dbMocks.getStaffByApiKey.mockResolvedValue(row({ id: 'tenant-b-owner', role: 'owner', tenant_id: 'tenant-b' }));
    dbMocks.getStaffById.mockResolvedValue(tenantAStaff);
    dbMocks.getStaffMembers.mockResolvedValue([row({ id: 'tenant-b-owner', role: 'owner', tenant_id: 'tenant-b' })]);
  });

  it('一覧をログイン中の統括だけで取得する', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'tenant-b-owner', role: 'owner', tenant_id: 'tenant-b' }));
    const res = await send('/api/staff', 'GET', undefined, 'tenant-b-key');

    expect(res.status).toBe(200);
    expect(dbMocks.getStaffMembers).toHaveBeenCalledWith(env.DB, 'tenant-b');
    expect((await res.json() as { data: Array<{ id: string }> }).data).toEqual([expect.objectContaining({
      id: 'tenant-b-owner', accountScope: 'all', scopedLineAccountIds: [],
    })]);
  });

  it.each([
    ['GET', '/api/staff/tenant-a-staff'],
    ['GET', '/api/staff/tenant-a-staff/login-summary'],
    ['PATCH', '/api/staff/tenant-a-staff'],
    ['DELETE', '/api/staff/tenant-a-staff'],
    ['POST', '/api/staff/tenant-a-staff/two-factor/setup'],
    ['POST', '/api/staff/tenant-a-staff/two-factor/confirm'],
    ['DELETE', '/api/staff/tenant-a-staff/two-factor'],
  ] as const)('%s %s は別統括の職員を404にする', async (method, path) => {
    const body = method === 'PATCH' ? { name: '書き換え後' } : method === 'POST' && path.endsWith('/confirm') ? { code: '123456' } : undefined;
    const res = await send(path, method, body, 'tenant-b-key');

    expect(res.status).toBe(404);
    expect(await res.json()).not.toHaveProperty('data.manualKey');
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
    expect(dbMocks.deleteStaffMember).not.toHaveBeenCalled();
    expect(dbMocks.countLoginAudit).not.toHaveBeenCalled();
  });

  it('自分自身の設定変更はこれまでどおり許可する', async () => {
    const self = row({ id: 'tenant-b-staff', role: 'staff', tenant_id: 'tenant-b' });
    dbMocks.getStaffByApiKey.mockResolvedValue(self);
    dbMocks.getStaffById.mockResolvedValue(self);

    const res = await send('/api/staff/tenant-b-staff', 'PATCH', {
      email: 'self@example.test', notificationPreferences: { security: { email: true, line: false } },
    }, 'tenant-b-staff-key');

    expect(res.status).toBe(200);
    /*
     * メール以外の本人設定(通知の好みなど)はこれまでどおり即時に書き込む。
     * 本人のメール変更だけは  の確認フローへ載る。email 列はこの場では
     * 変えず、保留分(email_change_*)を書いて新アドレスへ確認メールを送る。
     */
    const { data } = await res.json() as { data: { emailChangePending?: boolean; pendingEmail?: string } };
    expect(data.emailChangePending).toBe(true);
    expect(data.pendingEmail).toBe('self@example.test');
    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(
      env.DB,
      'tenant-b-staff',
      expect.objectContaining({ notification_preferences: { security: { email: true, line: false } } }),
    );
    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(
      env.DB,
      'tenant-b-staff',
      expect.objectContaining({ email_change_new: 'self@example.test' }),
    );
    // email 列そのものは確定前に書き換えない。
    for (const call of dbMocks.updateStaffMember.mock.calls) {
      expect((call[2] as { email?: string }).email).not.toBe('self@example.test');
    }
    expect(inviteMocks.sendStaffEmailChangeConfirmEmail).toHaveBeenCalledOnce();
    expect(inviteMocks.sendStaffEmailChangeNoticeEmail).toHaveBeenCalledOnce();
  });
});

describe('最後の管理者を締め出さない', () => {
  it('他に有効な管理者がいなければ無効化を断る', async () => {
    const only = row({ id: 'only-admin' });
    dbMocks.getStaffById.mockResolvedValue(only);
    dbMocks.getStaffMembers.mockResolvedValue([
      only,
      row({ id: 'viewer', access_level: 'read_only' }),
      row({ id: 'staff', role: 'staff' }),
      row({ id: 'disabled', is_active: 0 }),
    ]);

    const res = await send('/api/staff/only-admin', 'PATCH', { isActive: false });

    expect(res.status).toBe(400);
    expect((await res.json() as { error: { message: string } }).error.message).toContain('管理者が一人もいなくなります');
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });

  it('他に有効な管理者がいれば無効化できる', async () => {
    const target = row({ id: 'admin-a' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.getStaffMembers.mockResolvedValue([target, row({ id: 'admin-b' })]);

    const res = await send('/api/staff/admin-a', 'PATCH', { isActive: false });

    expect(res.status).toBe(200);
    // 管理者を外す書き込みは「ほかに有効な管理者が残る」を同じ条件にする。
    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(
      env.DB, 'admin-a', expect.objectContaining({ is_active: 0 }),
      expect.objectContaining({ requireRemainingAdmin: expect.objectContaining({ tenantId: expect.any(String) }) }),
    );
  });

  it('役割の格下げでも最後の管理者は守る', async () => {
    const only = row({ id: 'only-admin' });
    dbMocks.getStaffById.mockResolvedValue(only);
    dbMocks.getStaffMembers.mockResolvedValue([only]);

    const res = await send('/api/staff/only-admin', 'PATCH', { role: 'viewer' });

    expect(res.status).toBe(400);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
    expect(dbMocks.getStaffMembers).toHaveBeenCalledWith(env.DB, '00000000-0000-4000-8000-000000000001');
  });

  it('最後の管理者は利用停止もできない', async () => {
    const only = row({ id: 'only-admin' });
    dbMocks.getStaffById.mockResolvedValue(only);
    dbMocks.getStaffMembers.mockResolvedValue([only]);

    const res = await send('/api/staff/only-admin', 'DELETE');

    expect(res.status).toBe(400);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
    expect(dbMocks.revokeStaffAuthentication).not.toHaveBeenCalled();
  });

  it('自分自身は利用停止できない', async () => {
    const res = await send('/api/staff/env-owner', 'DELETE');

    expect(res.status).toBe(400);
    expect((await res.json() as { error: { message: string } }).error.message).toContain('自分自身は利用停止できません');
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });

  it('閲覧のみの利用者は利用停止できない', async () => {
    dbMocks.getStaffByApiKey.mockResolvedValue(row({ id: 'viewer', role: 'staff', access_level: 'read_only' }));

    const res = await send('/api/staff/staff-a', 'DELETE', undefined, 'viewer-key');

    expect(res.status).toBe(403);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });

  it('DELETE互換口は物理削除せず利用停止し、全認証を失効する', async () => {
    const target = row({ id: 'staff-a', role: 'staff' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.updateStaffMember.mockResolvedValue(row({ id: 'staff-a', role: 'staff', is_active: 0 }));

    const res = await send('/api/staff/staff-a', 'DELETE');

    expect(res.status).toBe(200);
    expect(dbMocks.deleteStaffMember).not.toHaveBeenCalled();
    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(env.DB, 'staff-a', { is_active: 0 });
    expect(dbMocks.revokeStaffAuthentication).toHaveBeenCalledWith(env.DB, 'staff-a');
  });

  it('管理者でない人の無効化は素通しする', async () => {
    const target = row({ id: 'staff-a', role: 'staff' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.getStaffMembers.mockResolvedValue([target]);

    const res = await send('/api/staff/staff-a', 'PATCH', { isActive: false });

    expect(res.status).toBe(200);
    expect(dbMocks.getStaffMembers).not.toHaveBeenCalled();
    expect(dbMocks.revokeStaffAuthentication).toHaveBeenCalledWith(env.DB, 'staff-a');
  });
});

describe('LINE連携の解除', () => {
  it('lineLinked:false で連携だけ外す', async () => {
    const target = row({ id: 'admin-a', line_user_id: 'U1' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.getStaffMembers.mockResolvedValue([target, row({ id: 'admin-b' })]);

    const res = await send('/api/staff/admin-a', 'PATCH', { lineLinked: false });

    expect(res.status).toBe(200);
    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(
      env.DB, 'admin-a', expect.objectContaining({ line_user_id: null, line_linked_at: null }),
    );
    expect(dbMocks.revokeStaffAuthentication).toHaveBeenCalledWith(env.DB, 'admin-a');
  });

  it('連携に触れない更新では line_user_id を送らない', async () => {
    const target = row({ id: 'admin-a', line_user_id: 'U1' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.getStaffMembers.mockResolvedValue([target, row({ id: 'admin-b' })]);

    await send('/api/staff/admin-a', 'PATCH', { name: '新しい名前' });

    expect(dbMocks.updateStaffMember).toHaveBeenCalledWith(
      env.DB, 'admin-a', expect.objectContaining({ line_user_id: undefined }),
    );
    expect(dbMocks.revokeStaffAuthentication).not.toHaveBeenCalled();
  });
});

describe('権限変更後の認証失効', () => {
  it.each([
    [{ role: 'staff' }],
    [{ permissionKeys: ['/friends'] }],
    [{ assignedLineAccountId: 'line-1' }],
    [{ canAccessDescendantAccounts: false }],
    [{ accountScope: 'all' }],
  ])('認証に関わる変更 %o は既存sessionとchallengeを失効する', async (change) => {
    const target = row({ id: 'admin-a' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.getStaffMembers.mockResolvedValue([target, row({ id: 'admin-b' })]);
    dbMocks.getLineAccounts.mockResolvedValue([{ id: 'line-1', tenant_id: '00000000-0000-4000-8000-000000000001', parent_line_account_id: null, is_active: 1 }]);

    const res = await send('/api/staff/admin-a', 'PATCH', change);

    expect(res.status).toBe(200);
    expect(dbMocks.revokeStaffAuthentication).toHaveBeenCalledWith(env.DB, 'admin-a');
  });

  it('通知設定だけの変更では現在のsessionを失効しない', async () => {
    const target = row({ id: 'admin-a' });
    dbMocks.getStaffById.mockResolvedValue(target);
    dbMocks.getStaffMembers.mockResolvedValue([target, row({ id: 'admin-b' })]);

    const res = await send('/api/staff/admin-a', 'PATCH', {
      notificationPreferences: { security: { email: true, line: false } },
    });

    expect(res.status).toBe(200);
    expect(dbMocks.revokeStaffAuthentication).not.toHaveBeenCalled();
  });
});

describe('存在しない相手', () => {
  it('404を返し、更新はしない', async () => {
    dbMocks.getStaffById.mockResolvedValue(null);

    const res = await send('/api/staff/missing', 'PATCH', { isActive: true });

    expect(res.status).toBe(404);
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });
});

describe('ログイン履歴件数', () => {
  it('対象ユーザーのログインだけを正確に数える', async () => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'staff-a', role: 'staff' }));
    dbMocks.countLoginAudit.mockResolvedValue(37);

    const res = await send('/api/staff/staff-a/login-summary', 'GET');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, data: { loginCount: 37 } });
    expect(dbMocks.countLoginAudit).toHaveBeenCalledWith(
      env.DB,
      { adminUserId: 'staff-a', action: 'login' },
    );
  });
});

describe('個人情報と二段階認証の本人境界', () => {
  it.each([
    ['setup', undefined],
    ['confirm', { code: '123456' }],
  ])('ownerでも他人の二段階認証%sは実行できない', async (action, body) => {
    dbMocks.getStaffById.mockResolvedValue(row({ id: 'staff-a', role: 'staff' }));

    const response = await send(`/api/staff/staff-a/two-factor/${action}`, 'POST', body);

    expect(response.status).toBe(403);
    expect(await response.json()).not.toHaveProperty('data.manualKey');
    expect(dbMocks.updateStaffMember).not.toHaveBeenCalled();
  });

  it('本人の二段階認証setupは本人検査を通過する', async () => {
    const self = row({ id: 'staff-self', role: 'staff', tenant_id: 'tenant-a' });
    dbMocks.getStaffByApiKey.mockResolvedValue(self);
    dbMocks.getStaffById.mockResolvedValue(self);

    const response = await send(
      '/api/staff/staff-self/two-factor/setup', 'POST', undefined, 'staff-self-key',
    );

    expect(response.status).toBe(503);
    expect((await response.json() as { error: { message: string } }).error.message).toContain('暗号鍵');
  });

  it('一般スタッフは他人の個別情報を取得できない', async () => {
    const current = row({ id: 'staff-current', role: 'staff', tenant_id: 'tenant-a' });
    dbMocks.getStaffByApiKey.mockResolvedValue(current);
    dbMocks.getStaffById.mockResolvedValue(row({
      id: 'staff-other', role: 'staff', tenant_id: 'tenant-a', email: 'other@example.test',
    }));

    const response = await send('/api/staff/staff-other', 'GET', undefined, 'staff-current-key');

    expect(response.status).toBe(403);
    expect(await response.json()).not.toHaveProperty('data.email');
  });

  it('旧一覧でも一般スタッフには他人のメールを伏せる', async () => {
    const current = row({ id: 'staff-current', role: 'staff', tenant_id: 'tenant-a' });
    dbMocks.getStaffByApiKey.mockResolvedValue(current);
    dbMocks.getStaffMembers.mockResolvedValue([
      current,
      row({ id: 'staff-other', role: 'staff', tenant_id: 'tenant-a', email: 'other@example.test' }),
    ]);

    const response = await send('/api/staff', 'GET', undefined, 'staff-current-key');
    const body = await response.json() as { data: Array<{ id: string; email: string }> };

    expect(response.status).toBe(200);
    expect(body.data.find((item) => item.id === 'staff-current')?.email).toBe('staff-current@example.test');
    expect(body.data.find((item) => item.id === 'staff-other')?.email).toBe('o***@example.test');
  });
});
