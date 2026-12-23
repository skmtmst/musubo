/*
 * 一斉配信の staff 個別権限キー（-06 §6 の6キー）を効かせる。
 *
 * 要件の表：下書き作成・編集=definition.edit／テスト送信=test.send／
 * 予約・即時送信=definition.publish／緊急停止=job.stop／失敗再送=job.retry／
 * CSV=result.export。owner/admin は従来どおり通す。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';

const mocks = vi.hoisted(() => ({
  getBroadcastById: vi.fn(),
  deleteBroadcast: vi.fn(),
  createBroadcast: vi.fn(),
  updateBroadcast: vi.fn(),
  countBroadcastLedger: vi.fn(),
  previewAudience: vi.fn(),
  hasRecentSimilar: vi.fn(),
  resolveBoundaries: vi.fn(),
}));

vi.mock('@line-crm/db', () => ({
  getBroadcasts: vi.fn(),
  getBroadcastById: mocks.getBroadcastById,
  createBroadcast: mocks.createBroadcast,
  updateBroadcast: mocks.updateBroadcast,
  deleteBroadcast: mocks.deleteBroadcast,
  getVersionedAccountSetting: vi.fn(),
  saveVersionedAccountSetting: vi.fn(),
  requestBroadcastStop: vi.fn(),
  resumeBroadcastSending: vi.fn(),
  beginBroadcastRetryAttempt: vi.fn(),
  beginScopedBroadcastRetryAttempt: vi.fn(),
  beginUnscopedBroadcastRetryAttempt: vi.fn(),
  getBroadcastRetryScopes: vi.fn(),
  closeClaimsForStop: vi.fn(),
  reopenFailedClaims: vi.fn(),
  getRetryableRecipientIds: vi.fn(),
  RETRYABLE_UNSENT_CLAIM_SQL: '1=0',
  countBroadcastLedger: mocks.countBroadcastLedger,
  countRetryableRecipients: vi.fn(async () => 0),
  recordAuditEvent: vi.fn(),
  maskAuditIp: (value: string) => value,
  auditDeviceFamily: vi.fn(),
  getLineAccountById: vi.fn(async () => null),
  isOperationCapabilityStopped: vi.fn(async () => false),
  INSIGHT_MIN_AUDIENCE: 20,
}));
vi.mock('../services/account-access.js', () => ({
  getVisibleLineAccountScope: vi.fn(),
  canAccessAllLineAccounts: vi.fn(async () => true),
}));
vi.mock('@line-crm/line-sdk', () => ({ LineClient: vi.fn() }));
vi.mock('../features/broadcasts/broadcast-preflight.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../features/broadcasts/broadcast-preflight.js')>()),
  previewAudience: mocks.previewAudience,
  hasRecentSimilarBroadcast: mocks.hasRecentSimilar,
}));
vi.mock('../services/request-boundary.js', () => ({
  resolveRequestBoundaries: mocks.resolveBoundaries,
}));

vi.mock('../features/broadcasts/broadcast-approval/index.js', () => ({
  evaluateApprovalGate: vi.fn(async () => ({ required: false, singleOperator: false, recipientCount: 1 })),
}));

const { broadcasts } = await import('./broadcasts.js');

const owner: AuthenticatedStaff = {
  id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1',
};

function staffWith(...keys: string[]): AuthenticatedStaff {
  return {
    id: 'staff-1', name: '担当者', role: 'staff', readOnly: false, tenantId: 'tenant-1',
    permissionKeys: keys,
  };
}

function app(actor: AuthenticatedStaff) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = {
      DB: {
        prepare: () => ({
          bind: () => ({
            run: async () => ({ success: true, meta: { changes: 1 } }),
            first: async () => null,
            all: async () => ({ results: [] }),
          }),
        }),
      } as unknown as D1Database,
    } as unknown as Env['Bindings'];
    c.set('staff', actor);
    await next();
  });
  instance.route('/', broadcasts);
  return instance;
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'broadcast-1', title: 'お知らせ', message_type: 'text', message_content: '本文',
    message_bubbles_json: null, target_type: 'tag', target_tag_id: null, status: 'draft',
    scheduled_at: null, sent_at: null, total_count: 0, success_count: 0,
    created_at: '2026-09-25T00:00:00+09:00', account_ids: null, dedup_priority: null,
    failed_account_ids: null, track_links: 1, line_account_id: 'account-1',
    folder_id: null, measure_opens: 0, stopped_at: null, lock_version: 1,
    ...overrides,
  };
}

function json(method: string, body: unknown) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.countBroadcastLedger.mockResolvedValue({ sent: 0, failed: 0, unknown: 0, claimed: 0 });
  mocks.previewAudience.mockResolvedValue({
    matched: 1, sendable: 1, evaluatedAt: '2026-09-25T00:00:00+09:00',
    representatives: [], exclusions: { hidden: 0 },
  });
  mocks.hasRecentSimilar.mockResolvedValue(false);
  mocks.resolveBoundaries.mockResolvedValue({ allowed: true });
  mocks.updateBroadcast.mockImplementation(async (_db, _id, updates) => row(updates));
  mocks.createBroadcast.mockImplementation(async (_db: unknown, input: { title: string }) =>
    row({ title: input.title }));
});

describe('一斉配信の staff 個別権限キー', () => {
  const schedule = { title: '予約', messageType: 'text', messageContent: '本文',
    targetType: 'all', scheduledAt: '2099-01-01T00:00:00Z' };

  it('下書きの鍵だけではPOSTで予約を作れない', async () => {
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts', json('POST', schedule));
    expect(denied.status).toBe(403);
    expect(mocks.createBroadcast).not.toHaveBeenCalled();
  });

  it('下書きの鍵だけではPUTで下書きを予約にできない', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ target_type: 'all' }));
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', json('PUT', { scheduledAt: schedule.scheduledAt, expectedVersion: 1 }));
    expect(denied.status).toBe(403);
    expect(mocks.updateBroadcast).not.toHaveBeenCalled();
  });

  it.each([{ saveAsDraft: false }, { saveAsDraft: true }, { scheduledAt: null }])(
    '下書きの鍵だけでは既存の予約を書き換えたり下書きへ戻せない: %j', async (body) => {
      mocks.getBroadcastById.mockResolvedValue(row({ status: 'scheduled', scheduled_at: schedule.scheduledAt }));
      const denied = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
        .request('/api/broadcasts/broadcast-1', json('PUT', { ...body, expectedVersion: 1 }));
      expect(denied.status).toBe(403);
      expect(mocks.updateBroadcast).not.toHaveBeenCalled();
    },
  );

  it('作成と送る鍵を持つstaffはPUTで下書きを予約にできる', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ target_type: 'all' }));
    const saved = await app(staffWith('/broadcasts', 'broadcast.definition.edit', 'broadcast.definition.publish'))
      .request('/api/broadcasts/broadcast-1', json('PUT', { scheduledAt: schedule.scheduledAt, expectedVersion: 1 }));
    expect({ status: saved.status, body: await saved.json() }).toMatchObject({ status: 200, body: { success: true } });
    expect(mocks.updateBroadcast).toHaveBeenCalledWith(expect.anything(), 'broadcast-1',
      expect.objectContaining({ status: 'scheduled', scheduled_at: schedule.scheduledAt }), 1);
  });

  it('送る鍵だけでは下書きの作成権限を飛ばせない', async () => {
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.publish'))
      .request('/api/broadcasts', json('POST', schedule));
    expect(denied.status).toBe(403);
    expect(mocks.createBroadcast).not.toHaveBeenCalled();
  });

  it.each(['draft', 'scheduled'])('送る鍵だけではPUTできず本人確認も消費しない: %s', async (status) => {
    mocks.getBroadcastById.mockResolvedValue(row({ status, scheduled_at: status === 'scheduled' ? schedule.scheduledAt : null }));
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.publish'))
      .request('/api/broadcasts/broadcast-1', json('PUT', { title: '変更', expectedVersion: 1 }));
    expect(denied.status).toBe(403);
    expect(mocks.updateBroadcast).not.toHaveBeenCalled();
  });

  it('下書きの鍵だけではDELETEで予約を取り消せない', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'scheduled', scheduled_at: schedule.scheduledAt }));
    mocks.deleteBroadcast.mockResolvedValue(true);
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(denied.status).toBe(403);
    expect(mocks.deleteBroadcast).not.toHaveBeenCalled();
  });

  it('予約の編集権限があっても本人確認なしは401', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'scheduled', scheduled_at: schedule.scheduledAt }));
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.edit', 'broadcast.definition.publish'))
      .request('/api/broadcasts/broadcast-1', json('PUT', { title: '変更', expectedVersion: 1 }));
    expect(denied.status).toBe(401);
    expect(mocks.updateBroadcast).not.toHaveBeenCalled();
  });

  it('PUTの日時つき途中保存も下書きのまま許可する', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ target_type: 'all' }));
    const saved = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', json('PUT', { saveAsDraft: true, scheduledAt: schedule.scheduledAt, expectedVersion: 1 }));
    expect(saved.status).toBe(200);
    expect(mocks.updateBroadcast).toHaveBeenCalledWith(expect.anything(), 'broadcast-1', expect.objectContaining({ status: 'draft' }), 1);
  });

  it('削除中に予約へ変わったら予約取消の権限エラーで残す', async () => {
    mocks.getBroadcastById.mockResolvedValueOnce(row()).mockResolvedValueOnce(row({ status: 'scheduled' }));
    mocks.deleteBroadcast.mockResolvedValue(false);
    const denied = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(denied.status).toBe(403);
    expect(mocks.deleteBroadcast).toHaveBeenCalledWith(expect.anything(), 'broadcast-1', { draftOnly: true });
  });

  it('予約日時を途中保存するだけなら下書きの鍵で保存できる', async () => {
    const saved = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts', json('POST', { ...schedule, saveAsDraft: true }));
    expect(saved.status).toBe(201);
    expect(mocks.createBroadcast).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ saveAsDraft: true }));
  });

  it.each([
    staffWith('/broadcasts', 'broadcast.definition.edit', 'broadcast.definition.publish'),
    owner,
    { ...owner, role: 'admin' as const },
  ])('送る鍵を持つ人と管理者は予約を作れる: $role', async (actor) => {
    const saved = await app(actor).request('/api/broadcasts', json('POST', schedule));
    expect(saved.status).toBe(201);
    expect(mocks.createBroadcast).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ scheduledAt: schedule.scheduledAt }));
  });

  it('緊急停止の鍵を持つ staff は止められる（鍵なし staff は403）', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'sending', stopped_at: '2026-09-25T01:00:00+09:00' }));

    const allowed = await app(staffWith('/broadcasts', 'broadcast.job.stop'))
      .request('/api/broadcasts/broadcast-1/stop', json('POST', { expectedVersion: 1 }));
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ success: true, alreadyStopped: true });

    const denied = await app(staffWith('/broadcasts'))
      .request('/api/broadcasts/broadcast-1/stop', json('POST', { expectedVersion: 1 }));
    expect(denied.status).toBe(403);
  });

  it('版が古くても配信取消の権限を先に確認する', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'scheduled', scheduled_at: '2099-01-01T00:00:00Z', lock_version: 3 }));
    const denied = await app(staffWith('/broadcasts')).request('/api/broadcasts/broadcast-1/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'expectedVersion=2',
    });
    expect(denied.status).toBe(403);
    expect(mocks.getBroadcastById).not.toHaveBeenCalled();
  });

  it('送信の鍵を持つ staff は予約を取り消せる（鍵なし staff は403）', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'scheduled', scheduled_at: '2026-09-26T10:00:00+09:00' }));

    const allowed = await app(staffWith('/broadcasts', 'broadcast.definition.publish'))
      .request('/api/broadcasts/broadcast-1/cancel', json('POST', {}));
    expect(allowed.status).toBe(200);

    const denied = await app(staffWith('/broadcasts'))
      .request('/api/broadcasts/broadcast-1/cancel', json('POST', {}));
    expect(denied.status).toBe(403);
  });

  it('送信の鍵を持つ staff は送信前確認ができる（鍵なし staff は403）', async () => {
    const allowed = await app(staffWith('/broadcasts', 'broadcast.definition.publish'))
      .request('/api/broadcasts/preflight', json('POST', { targetType: 'all' }));
    expect(allowed.status).toBe(200);

    const denied = await app(staffWith('/broadcasts'))
      .request('/api/broadcasts/preflight', json('POST', { targetType: 'all' }));
    expect(denied.status).toBe(403);
  });

  it('作成の鍵を持つ staff は下書きを作れる（鍵なし staff は403）', async () => {
    const draft = { saveAsDraft: true, title: '下書き', messageType: 'text', messageContent: '', targetType: 'all' };
    const allowed = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts', json('POST', draft));
    expect(allowed.status).toBe(201);

    const denied = await app(staffWith('/broadcasts'))
      .request('/api/broadcasts', json('POST', draft));
    expect(denied.status).toBe(403);
  });

  it('作成の鍵を持つ staff は下書きを消せる（鍵なし staff は403）', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'draft' }));
    mocks.deleteBroadcast.mockResolvedValue(true);

    const allowed = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(allowed.status).toBe(200);
    expect(mocks.deleteBroadcast).toHaveBeenCalled();

    mocks.deleteBroadcast.mockClear();
    const denied = await app(staffWith('/broadcasts'))
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(denied.status).toBe(403);
    expect(mocks.deleteBroadcast).not.toHaveBeenCalled();
  });

  it('D026: 送信中・送信済みは鍵があっても409で消さない', async () => {
    mocks.deleteBroadcast.mockResolvedValue(false);

    mocks.getBroadcastById.mockResolvedValue(row({ status: 'sending' }));
    const sending = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(sending.status).toBe(409);
    expect(await sending.json()).toMatchObject({ success: false });

    mocks.getBroadcastById.mockResolvedValue(row({ status: 'sent' }));
    const sent = await app(staffWith('/broadcasts', 'broadcast.definition.edit'))
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(sent.status).toBe(409);
    expect(await sent.json()).toMatchObject({ success: false });

    expect(mocks.deleteBroadcast).not.toHaveBeenCalled();
  });

  it('owner は鍵なしで従来どおり通る', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'sending', stopped_at: '2026-09-25T01:00:00+09:00' }));
    const stopped = await app(owner)
      .request('/api/broadcasts/broadcast-1/stop', json('POST', { expectedVersion: 1 }));
    expect(stopped.status).toBe(200);

    mocks.getBroadcastById.mockResolvedValue(row({ status: 'draft' }));
    mocks.deleteBroadcast.mockResolvedValue(true);
    const deleted = await app(owner)
      .request('/api/broadcasts/broadcast-1', { method: 'DELETE' });
    expect(deleted.status).toBe(200);
  });

  it('再送範囲の取得口も失敗再送の鍵を持つ担当者だけ通す', async () => {
    mocks.getBroadcastById.mockResolvedValue(row({ status: 'sent' }));
    const denied = await app(staffWith('/broadcasts'))
      .request('/api/broadcasts/broadcast-1/retry-scope');
    expect(denied.status).toBe(403);

    const allowed = await app(staffWith('/broadcasts', 'broadcast.job.retry'))
      .request('/api/broadcasts/broadcast-1/retry-scope');
    expect(allowed.status).toBe(200);
  });
});
