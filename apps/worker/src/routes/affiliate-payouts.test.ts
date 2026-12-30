import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';

const dbMocks = {
  previewAffiliateAccountSettlement: vi.fn(),
  countApprovalNotices: vi.fn().mockResolvedValue({ refused: 0, unknown: 0 }),
  getClosedAccountSettlement: vi.fn(),
  listUnpaidAccountSettlements: vi.fn(),
  closeAffiliateAccountSettlement: vi.fn(),
  createAffiliatePayoutBatch: vi.fn(),
  getAffiliatePayoutBatchExport: vi.fn(),
  markAffiliatePayoutExported: vi.fn(),
  getAffiliatePayoutDownload: vi.fn(),
  prepareAffiliateStatement: vi.fn(),
  getAffiliateStatementReplay: vi.fn(),
  claimOrGetAffiliateStatement: vi.fn(),
  confirmAffiliateStatementFile: vi.fn(),
  rollbackUnstoredAffiliateStatement: vi.fn(),
  createAffiliateStatement: vi.fn(),
  consumeStepUpGrant: vi.fn(),
  decryptCredential: vi.fn(),
  getStatementNoticeState: vi.fn(async () => ({ status: 'sent', retryable: false, recorded: true, pending: false })),
  statementFileState: vi.fn(() => 'ready'),
};
const accountAccess = { getVisibleLineAccountScope: vi.fn() };
const notifier = {
  notifyAffiliate: vi.fn(),
  buildAffiliateStatementOutboundMeta: vi.fn(),
  affiliateStatementNoticeKey: vi.fn(async () => 'notice-key'),
  currentStatementNotice: vi.fn(async () => ({ key: 'notice-key', extendedUntil: null })),
  statementNoticeFor: vi.fn(async () => ({ key: 'notice-key', extendedUntil: null })),
  deliverAffiliateStatementNotice: vi.fn(),
};

vi.mock('@line-crm/db', async (original) => { const actual=await original<typeof import('@line-crm/db')>(); return { ...dbMocks, tenantDueForPurgeCondition:actual.tenantDueForPurgeCondition, tenantDueForPurgeParams:actual.tenantDueForPurgeParams }; });
vi.mock('../services/account-access.js', () => accountAccess);
vi.mock('../services/affiliate-notifier.js', () => notifier);

const { affiliatePayouts } = await import('./affiliate-payouts.js');

const bucket = {
  list: vi.fn(async()=>({objects:[],truncated:false})),
  put: vi.fn(),
  head: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
};
const env = {
  DB: {prepare:()=>({bind:()=>({first:async()=>null})})} as unknown as D1Database,
  IMAGES: bucket,
  LINE_CREDENTIAL_ENCRYPTION_KEY: 'test-key',
  LINE_CHANNEL_ACCESS_TOKEN: 'line-token',
} as unknown as Env['Bindings'];

function app(role: 'owner' | 'admin' | 'staff' = 'owner', permissionKeys: string[] = [], staffId = 'staff-1') {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', {
      id: staffId, name: '担当', role, readOnly: false,
      tenantId: 'tenant-1', permissionKeys,
    });
    await next();
  });
  instance.route('/', affiliatePayouts);
  return instance;
}

function request(
  path: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; role?: 'owner' | 'admin' | 'staff'; permissions?: string[]; staffId?: string } = {},
) {
  return app(options.role, options.permissions, options.staffId).fetch(new Request(`https://example.com${path}`, {
    method: options.method,
    headers: { 'content-type': 'application/json', ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }), env);
}

const preview = {
  lineAccountId: 'account-1', periodFrom: '2026-08-01T00:00:00.000Z',
  periodTo: '2026-08-31T23:59:59.000Z', currency: 'JPY', totalAmount: 5000,
  conversionCount: 1, affiliates: [{ affiliateId: 'affiliate-1', amount: 5000 }],
  previewVersion: 'a'.repeat(64),
};

beforeEach(() => {
  vi.clearAllMocks();
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({
    allowedAccountIds: ['account-1'], canSeeUnassigned: false,
  });
  dbMocks.previewAffiliateAccountSettlement.mockResolvedValue(preview);
  dbMocks.closeAffiliateAccountSettlement.mockResolvedValue({
    kind: 'created', settlementId: 'settlement-1', totalAmount: 5000,
    conversionCount: 1, version: 1, closedAt: '2026-09-07T00:00:00.000Z',
  });
  dbMocks.createAffiliatePayoutBatch.mockResolvedValue({
    kind: 'created', batch: { id: 'batch-1', version: 1, state: 'created' },
  });
  dbMocks.consumeStepUpGrant.mockResolvedValue(true);
  dbMocks.getAffiliatePayoutBatchExport.mockResolvedValue({
    batch: { id: 'batch-1', version: 1, state: 'created', total_amount_minor: 5000 }, amountsAgree: true,
    lines: [{
      affiliateId: 'affiliate-1', amount: 5000, bankCode: '0001', bankName: '銀行',
      branchCode: '001', branchName: '本店', accountType: 'ordinary',
      encryptedAccountNumber: 'encrypted', accountLast4: '4567', accountHolderName: 'ﾀﾅｶ',
    }],
  });
  dbMocks.decryptCredential.mockResolvedValue('1234567');
  dbMocks.markAffiliatePayoutExported.mockResolvedValue({
    kind: 'exported', batch: { id: 'batch-1', version: 2, state: 'exported' }, objectKey: 'payout.csv',
  });
  bucket.put.mockResolvedValue(undefined);
  bucket.head.mockResolvedValue({ customMetadata: { exportedByStaffId: 'staff-1' } });
  bucket.get.mockResolvedValue({ body: 'csv' });
  bucket.delete.mockResolvedValue(undefined);
  dbMocks.getAffiliateStatementReplay.mockResolvedValue(null);
  dbMocks.prepareAffiliateStatement.mockResolvedValue({
    settlementId: 'settlement-1', settlementVersion: 1, affiliateId: 'affiliate-1',
    affiliateName: '田中', affiliateCode: 'tanaka', periodFrom: preview.periodFrom,
    periodTo: preview.periodTo, totalAmount: 5000, currency: 'JPY', lineCount: 1,
  });
  dbMocks.claimOrGetAffiliateStatement.mockImplementation(async (_db: unknown, input: { objectKey: string; requestFingerprint: string }) => ({
    kind: 'created',
    statement: { id: 'statement-1', affiliateId: 'affiliate-1', settlementId: 'settlement-1', totalAmount: 5000, version: 1, createdAt: '2026-09-07T00:00:00.000Z' },
    requestFingerprint: input.requestFingerprint,
    objectKey: input.objectKey,
    fileChecksum: null,
    generatedBy: 'staff-1',
    snapshotJson: '{}',
  }));
  dbMocks.confirmAffiliateStatementFile.mockResolvedValue('stored');
  dbMocks.rollbackUnstoredAffiliateStatement.mockResolvedValue(true);
  dbMocks.createAffiliateStatement.mockResolvedValue({
    id: 'statement-1', affiliateId: 'affiliate-1', settlementId: 'settlement-1', version: 1,
  });
  notifier.notifyAffiliate.mockResolvedValue(undefined);
  notifier.buildAffiliateStatementOutboundMeta.mockImplementation(async (id: string) => ({
    idempotencyKey: `outbound-${id}`,
    resourceId: `affiliate-statement:${id}`,
    payloadHash: 'payload-hash',
  }));
  notifier.deliverAffiliateStatementNotice.mockImplementation(async (input: { mode: 'initial' | 'retry_failed_only' }) => ({
    attempted: input.mode === 'initial',
    status: 'sent',
    retryable: false,
    retried: false,
  }));
});

describe('affiliate settlement API', () => {
  it('実データのプレビューと空状態を200で返す', async () => {
    const path = '/api/affiliate-settlements/preview?lineAccountId=account-1&periodFrom=2026-08-01T00:00:00.000Z&periodTo=2026-08-31T23:59:59.000Z';
    dbMocks.countApprovalNotices.mockResolvedValueOnce({ refused: 2, unknown: 1 });
    const normal = await request(path);
    expect(normal.status).toBe(200);
    expect(await normal.json()).toMatchObject({ success: true, data: { totalAmount: 5000, conversionCount: 1, approvalNoticesLeft: 2, approvalNoticesUnknown: 1 } });

    dbMocks.previewAffiliateAccountSettlement.mockResolvedValueOnce({ ...preview, totalAmount: 0, conversionCount: 0, affiliates: [] });
    const empty = await request(path);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({ data: { totalAmount: 0, affiliates: [] } });
  });

  it('スタッフ権限とaccount範囲をサーバで検査する', async () => {
    const path = '/api/affiliate-settlements/preview?lineAccountId=account-1&periodFrom=2026-08-01T00:00:00.000Z&periodTo=2026-08-31T23:59:59.000Z';
    expect((await request(path, { role: 'staff' })).status).toBe(403);
    expect((await request(path, { role: 'staff', permissions: ['affiliate.report.view'] })).status).toBe(200);
    accountAccess.getVisibleLineAccountScope.mockResolvedValueOnce({ allowedAccountIds: [] });
    expect((await request(path)).status).toBe(404);
  });

  it('確定は再実行キーと版を必須にし、競合を409にする', async () => {
    const body = {
      lineAccountId: 'account-1', periodFrom: preview.periodFrom, periodTo: preview.periodTo,
      expectedPreviewVersion: preview.previewVersion,
    };
    expect((await request('/api/affiliate-settlements', { method: 'POST', body })).status).toBe(400);
    const created = await request('/api/affiliate-settlements', {
      method: 'POST', body, headers: { 'Idempotency-Key': 'settlement-request-1' },
    });
    expect(created.status).toBe(201);
    dbMocks.closeAffiliateAccountSettlement.mockResolvedValueOnce({ kind: 'changed' });
    const changed = await request('/api/affiliate-settlements', {
      method: 'POST', body, headers: { 'Idempotency-Key': 'settlement-request-2' },
    });
    expect(changed.status).toBe(409);
  });

  it('同じキーなら版が違っても同じ締めの送り直しとして渡し、期間が違えば別の入力として渡す', async () => {
    const send = (over: Record<string, unknown>) => request('/api/affiliate-settlements', {
      method: 'POST', headers: { 'Idempotency-Key': 'settlement-request-1' },
      body: { lineAccountId: 'account-1', periodFrom: preview.periodFrom, periodTo: preview.periodTo, expectedPreviewVersion: 'a'.repeat(64), ...over },
    });
    await send({});
    await send({ expectedPreviewVersion: 'b'.repeat(64) });
    await send({ periodFrom: '2026-07-01T00:00:00.000Z' });
    const [first, newer, other] = dbMocks.closeAffiliateAccountSettlement.mock.calls.slice(-3).map((call) => call[1]);
    expect(newer.requestFingerprint).toBe(first.requestFingerprint);
    expect(newer.expectedPreviewVersion).toBe('b'.repeat(64));
    expect(other.requestFingerprint).not.toBe(first.requestFingerprint);
  });

  it.each([['changed', 'VERSION_CONFLICT'], ['empty', 'NOTHING_TO_CLOSE'], ['idempotency_conflict', 'IDEMPOTENCY_CONFLICT'], ['too_many', 'TOO_MANY_TO_CLOSE']])('締めなかった理由（%s）を番号で返す', async (kind, code) => {
    dbMocks.closeAffiliateAccountSettlement.mockResolvedValueOnce({ kind });
    const response = await request('/api/affiliate-settlements', {
      method: 'POST', headers: { 'Idempotency-Key': 'settlement-request-1' },
      body: { lineAccountId: 'account-1', periodFrom: preview.periodFrom, periodTo: preview.periodTo, expectedPreviewVersion: preview.previewVersion },
    });
    expect([response.status, (await response.json() as { code: string }).code]).toEqual([409, code]);
  });

  it('差し引きの残りで締められない時は、専用の番号と、人数・残りの額を返す', async () => {
    dbMocks.closeAffiliateAccountSettlement.mockResolvedValueOnce({ kind: 'debit_left', affiliateCount: 2, amount: 1100 });
    const response = await request('/api/affiliate-settlements', {
      method: 'POST', headers: { 'Idempotency-Key': 'settlement-request-1' },
      body: { lineAccountId: 'account-1', periodFrom: preview.periodFrom, periodTo: preview.periodTo, expectedPreviewVersion: preview.previewVersion },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'DEDUCTION_LEFT', data: { affiliateCount: 2, amount: 1100 } });
  });

  it('反映が終わっていない成果で締められない時は、専用の番号と、件数・友だちの名前を返す', async () => {
    dbMocks.closeAffiliateAccountSettlement.mockResolvedValueOnce({ kind: 'unsynced_rewards', count: 4, unfixableCount: 1, friendNames: ['田中', '佐藤'] });
    const response = await request('/api/affiliate-settlements', {
      method: 'POST', headers: { 'Idempotency-Key': 'settlement-request-1' },
      body: { lineAccountId: 'account-1', periodFrom: preview.periodFrom, periodTo: preview.periodTo, expectedPreviewVersion: preview.previewVersion },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: 'REWARD_SYNC_LEFT', data: { count: 4, unfixableCount: 1, friendNames: ['田中', '佐藤'] } });
  });

  it('DB異常を空扱いにせず500にする', async () => {
    dbMocks.previewAffiliateAccountSettlement.mockRejectedValueOnce(new Error('db down'));
    const response = await request('/api/affiliate-settlements/preview?lineAccountId=account-1&periodFrom=2026-08-01&periodTo=2026-08-31');
    expect(response.status).toBe(500);
  });
});

describe('affiliate payout and statement API', () => {
  it('振込先未登録を409で返す', async () => {
    dbMocks.createAffiliatePayoutBatch.mockResolvedValueOnce({
      kind: 'bank_missing', missingAffiliateIds: ['affiliate-1'],
    });
    const response = await request('/api/affiliate-payout-batches', {
      method: 'POST', headers: { 'Idempotency-Key': 'payout-batch-request-1' },
      body: { lineAccountId: 'account-1', settlementId: 'settlement-1', expectedVersion: 1, bankFormat: 'zengin_csv' },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ missingAffiliateIds: ['affiliate-1'] });
  });

  it('全員が0円なら、振込データを作らない理由を409で返す', async () => {
    dbMocks.createAffiliatePayoutBatch.mockResolvedValueOnce({ kind: 'nothing_to_transfer' });
    const response = await request('/api/affiliate-payout-batches', {
      method: 'POST', headers: { 'Idempotency-Key': 'payout-batch-request-1' },
      body: { lineAccountId: 'account-1', settlementId: 'settlement-1', expectedVersion: 1, bankFormat: 'zengin_csv' },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'NOTHING_TO_TRANSFER', error: expect.stringContaining('振り込む相手がいません') });
  });

  it('金額が合わない締めは、振込データを作らない理由を409で返す', async () => {
    dbMocks.createAffiliatePayoutBatch.mockResolvedValueOnce({ kind: 'amount_mismatch' });
    const response = await request('/api/affiliate-payout-batches', {
      method: 'POST', headers: { 'Idempotency-Key': 'payout-batch-request-1' },
      body: { lineAccountId: 'account-1', settlementId: 'settlement-1', expectedVersion: 1, bankFormat: 'zengin_csv' },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ success: false, code: 'PAYOUT_AMOUNT_MISMATCH', error: '金額が合いません。運営へお問い合わせください' });
  });

  it('CSV出力にMFAを要求し、成功時だけ暗号口座を復号してR2へ保存する', async () => {
    dbMocks.consumeStepUpGrant.mockResolvedValueOnce(false);
    const missingMfa = await request('/api/affiliate-payout-batches/batch-1/export', {
      method: 'POST', headers: { 'Idempotency-Key': 'payout-export-request-1', 'X-Step-Up-Token': 'expired' },
      body: { lineAccountId: 'account-1', expectedVersion: 1 },
    });
    expect(missingMfa.status).toBe(428);

    const exported = await request('/api/affiliate-payout-batches/batch-1/export', {
      method: 'POST', headers: { 'Idempotency-Key': 'payout-export-request-2', 'X-Step-Up-Token': 'fresh-token' },
      body: { lineAccountId: 'account-1', expectedVersion: 1 },
    });
    expect(exported.status).toBe(200);
    expect(dbMocks.decryptCredential).toHaveBeenCalledWith('encrypted', 'test-key');
    expect(bucket.put).toHaveBeenCalledOnce();
    expect(JSON.stringify(await exported.json())).not.toContain('1234567');
  });

  it('明細をsnapshotから生成し、新規時だけ紹介者へLINE通知する', async () => {
    const response = await request('/api/affiliate-statements', {
      method: 'POST', headers: { 'Idempotency-Key': 'statement-request-1' },
      body: { lineAccountId: 'account-1', settlementId: 'settlement-1', affiliateId: 'affiliate-1', expectedVersion: 1 },
    });
    expect(response.status).toBe(201);
    expect(bucket.put).toHaveBeenCalledWith(expect.stringContaining('affiliate-statements/'), expect.any(Uint8Array), expect.anything());
    expect(notifier.deliverAffiliateStatementNotice).toHaveBeenCalledWith(expect.objectContaining({
      db: env.DB,
      env,
      affiliateId: 'affiliate-1',
      mode: 'initial',
      text: expect.any(Function),
    }));
    // 知らせの文は、延ばした期限から作る関数で渡る。作った時（期限を延ばしていない時）の文を確かめる。
    const notice = (notifier.deliverAffiliateStatementNotice.mock.calls[0][0].text as (until: string | null) => string)(null);
    expect(notice).toContain('支払明細を発行しました。');
    expect(notice).toContain('¥5,000');
    expect(notice).not.toContain('開けるようにしました');
    expect(notice).toContain('/liff/statements/statement-1');
    expect(notice).not.toMatch(/signature=|lineAccessToken=/);

    dbMocks.getAffiliateStatementReplay.mockResolvedValueOnce({
      statement: { id: 'statement-1', totalAmount: 5000, version: 1, createdAt: '2026-09-07T00:00:00.000Z' },
      requestFingerprint: await import('../middleware/auth.js').then(({ sha256Hex }) => sha256Hex(JSON.stringify({
        lineAccountId: 'account-1', settlementId: 'settlement-1', affiliateId: 'affiliate-1', expectedVersion: 1,
      }))),
      objectKey: 'statement.pdf',
      fileChecksum: 'pdf-checksum',
      generatedBy: 'staff-1',
      snapshotJson: '{}',
    });
    const replay = await request('/api/affiliate-statements', {
      method: 'POST', headers: { 'Idempotency-Key': 'statement-request-1' },
      body: { lineAccountId: 'account-1', settlementId: 'settlement-1', affiliateId: 'affiliate-1', expectedVersion: 1 },
    });
    expect(replay.status).toBe(200);
    expect(notifier.deliverAffiliateStatementNotice).toHaveBeenNthCalledWith(2, expect.objectContaining({
      mode: 'retry_failed_only',
    }));
  });
});


describe('prelaunch CSV safety and retry checks', () => {
  const body = { lineAccountId: 'account-1', expectedVersion: 1 };
  const path = '/api/affiliate-payout-batches/batch-1/export';
  const headers = { 'Idempotency-Key': 'payout-export-request-1', 'X-Step-Up-Token': 'fresh-token' };
  it.each(['=formula', '+formula', '-formula', '@formula', '\tformula', '\rformula', '\nformula', '=comma,"quoted"'])('escapes spreadsheet text %j', async value => {
    const original = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ ...original, lines: [{ ...original.lines[0], bankName: value, branchName: value, accountHolderName: value }] });
    expect((await request(path, { method: 'POST', body, headers })).status).toBe(200);
    const csv = new TextDecoder().decode(bucket.put.mock.calls[0][1]);
    const escaped = "'" + value;
    const cell = /[",\r\n]/.test(escaped) ? '"' + escaped.replace(/"/g, '""') + '"' : escaped;
    expect(csv).toContain(['0001', cell, '001', cell, '1', '1234567', cell, '5000'].join(','));
  });
  it('keeps ordinary bank details and numeric amounts unchanged', async () => {
    expect((await request(path, { method: 'POST', body, headers })).status).toBe(200);
    expect(new TextDecoder().decode(bucket.put.mock.calls[0][1])).toContain('0001,銀行,001,本店,1,1234567,ﾀﾅｶ,5000');
  });
  it.each([null, { batch: { version: 2, state: 'created' }, lines: [] }])('does not consume reauthentication for missing or stale batches', async data => {
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce(data);
    expect((await request(path, { method: 'POST', body, headers })).status).toBe(data ? 409 : 404);
    expect(dbMocks.consumeStepUpGrant).not.toHaveBeenCalled();
    expect(bucket.put).not.toHaveBeenCalled();
  });
  it('振り込む行が無いバッチは、本人確認を使わずに断り、空のCSVを作らない', async () => {
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ batch: { id: 'batch-1', version: 1, state: 'created', total_amount_minor: 5000 }, amountsAgree: true, lines: [] });
    const response = await request(path, { method: 'POST', body, headers });
    expect([response.status, (await response.json() as { code: string }).code]).toEqual([409, 'NOTHING_TO_TRANSFER']);
    expect(dbMocks.consumeStepUpGrant).not.toHaveBeenCalled();
    expect(bucket.put).not.toHaveBeenCalled();
  });
  it('金額が合わないバッチは、本人確認を使わずに断り、CSVを作らない', async () => {
    const original = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ ...original, amountsAgree: false });
    const response = await request(path, { method: 'POST', body, headers });
    expect([response.status, (await response.json() as { code: string }).code]).toEqual([409, 'PAYOUT_AMOUNT_MISMATCH']);
    expect(dbMocks.consumeStepUpGrant).not.toHaveBeenCalled();
    expect(bucket.put).not.toHaveBeenCalled();
    expect(dbMocks.markAffiliatePayoutExported).not.toHaveBeenCalled();
  });
  it.each([null, { id: 'older-batch', state: 'exported' }])('allows an identical retry without consuming another one-time grant (%j)', async otherExportedBatch => {
    const { sha256Hex } = await import('../middleware/auth.js');
    const original = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ ...original, otherExportedBatch, batch: { ...original.batch, state: 'exported', version: 2, exported_at: new Date().toISOString(), export_object_key: 'payout.csv', file_checksum: 'checksum', export_idempotency_key: headers['Idempotency-Key'], export_request_fingerprint: await sha256Hex(JSON.stringify(body)) } });
    dbMocks.consumeStepUpGrant.mockResolvedValue(false);
    expect((await request(path, { method: 'POST', body, headers })).status).toBe(200);
    expect(dbMocks.consumeStepUpGrant).not.toHaveBeenCalled();
  });
  it('rejects a conflicting retry before consuming the grant', async () => {
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ batch: { version: 2, state: 'exported', export_idempotency_key: 'other' }, lines: [] });
    expect((await request(path, { method: 'POST', body, headers })).status).toBe(409);
    expect(dbMocks.consumeStepUpGrant).not.toHaveBeenCalled();
  });
});


describe('bounded payout export retries', () => {
  const body = { lineAccountId: 'account-1', expectedVersion: 1 };
  const headers = { 'Idempotency-Key': 'payout-export-request-1' };
  async function prepareRetry(minutes: number) {
    const { sha256Hex } = await import('../middleware/auth.js');
    const original = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValue({ ...original, batch: {
      ...original.batch, state: 'exported', version: 2, exported_at: new Date(Date.now() - minutes * 60_000).toISOString(),
      export_object_key: 'payout.csv', file_checksum: 'checksum',
      export_idempotency_key: headers['Idempotency-Key'], export_request_fingerprint: await sha256Hex(JSON.stringify(body)),
    } });
  }
  it.each([
    ['staff-2', 1], ['staff-1', 16],
  ])('requires a token for staff %s after %s minutes', async (staffId, minutes) => {
    await prepareRetry(Number(minutes));
    const options = { method: 'POST', body, headers, staffId: String(staffId) };
    expect((await request('/api/affiliate-payout-batches/batch-1/export', options)).status).toBe(428);
    expect((await request('/api/affiliate-payout-batches/batch-1/export', { ...options, headers: { ...headers, 'X-Step-Up-Token': 'fresh' } })).status).toBe(200);
    expect(dbMocks.consumeStepUpGrant).toHaveBeenCalledOnce();
  });
  it('全員が0円の書き出し済みデータの取り直しは、ファイルを渡さず、記録も本人確認も動かさない', async () => {
    await prepareRetry(1);
    const old = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValue({ ...old, lines: [] });
    const response = await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body, headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { id: 'batch-1', state: 'exported', version: 2, totalAmount: 0, payeeCount: 0, downloadUrl: null } });
    expect([dbMocks.markAffiliatePayoutExported, dbMocks.consumeStepUpGrant, dbMocks.decryptCredential, bucket.put].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });
  it('振込行があっても金額の照合が合わない書き出し済みデータは渡さない', async () => {
    await prepareRetry(1);
    const old = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValue({ ...old, amountsAgree: false });
    const response=await request('/api/affiliate-payout-batches/batch-1/export',{method:'POST',body,headers});
    expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'PAYOUT_AMOUNT_MISMATCH'});
    expect(dbMocks.markAffiliatePayoutExported).not.toHaveBeenCalled();
    expect(bucket.put).not.toHaveBeenCalled();
  });
  it('送金の行が無くても、金額が合わない書き出し済みデータは「振り込む人がいない」と言わない', async () => {
    await prepareRetry(1);
    const old = await dbMocks.getAffiliatePayoutBatchExport();
    dbMocks.getAffiliatePayoutBatchExport.mockResolvedValue({ ...old, amountsAgree: false, lines: [] });
    const response = await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body, headers });
    expect([response.status, (await response.json() as { code: string }).code]).toEqual([409, 'PAYOUT_AMOUNT_MISMATCH']);
  });
  it('lets the original staff retry within fifteen minutes without another grant or CSV write', async () => {
    await prepareRetry(14);
    expect((await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body, headers })).status).toBe(200);
    expect(dbMocks.consumeStepUpGrant).not.toHaveBeenCalled();
    expect(bucket.put).not.toHaveBeenCalled();
    expect(dbMocks.decryptCredential).not.toHaveBeenCalled();
  });
  it('requires reauthentication for legacy exports without original staff metadata', async () => {
    await prepareRetry(1);
    bucket.head.mockResolvedValue(null);
    expect((await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body, headers })).status).toBe(428);
  });
  it('stores the original exporter with the first CSV', async () => {
    expect((await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body, headers: { ...headers, 'X-Step-Up-Token': 'fresh' } })).status).toBe(200);
    expect(bucket.put.mock.calls[0][2].customMetadata).toEqual({ exportedByStaffId: 'staff-1', recipientFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  });
});


it('keeps finite numeric payout amounts numeric, including negative adjustments', async () => {
  const original = await dbMocks.getAffiliatePayoutBatchExport();
  dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ ...original, lines: [{ ...original.lines[0], amount: -500 }] });
  expect((await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body: { lineAccountId: 'account-1', expectedVersion: 1 }, headers: { 'Idempotency-Key': 'negative-amount-test', 'X-Step-Up-Token': 'fresh' } })).status).toBe(200);
  expect(new TextDecoder().decode(bucket.put.mock.calls[0][1])).toContain('ﾀﾅｶ,-500\r\n');
});
it('準備の再開はowner/adminだけが読め、他社・対象外の店は404',async()=>{
 const path='/api/affiliate-settlements/current?lineAccountId=account-1&periodFrom=2026-12-01&periodTo=2026-12-31'
 dbMocks.getClosedAccountSettlement.mockResolvedValue({settlementId:'s1',batch:{id:'b1',version:1,totalAmount:5000,lineCount:1,state:'created'}})
 for(const role of ['owner','admin'] as const)expect((await request(path,{role})).status).toBe(200)
 expect((await request(path,{role:'staff',permissions:['affiliate.report.view']})).status).toBe(403)
 dbMocks.getClosedAccountSettlement.mockClear()
 accountAccess.getVisibleLineAccountScope.mockResolvedValueOnce({allowedAccountIds:['other-shop']})
 expect((await request(path)).status).toBe(404)
 expect(dbMocks.getClosedAccountSettlement).not.toHaveBeenCalled()
})
it('他社の準備を出力しようとしても404で銀行情報を読まない',async()=>{
 dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce(null)
 const result=await request('/api/affiliate-payout-batches/other-tenant-batch/export',{method:'POST',body:{lineAccountId:'account-1',expectedVersion:1},headers:{'Idempotency-Key':'foreign-payout-1','X-Step-Up-Token':'fresh-token'}})
 expect(result.status).toBe(404)
 expect(dbMocks.getAffiliatePayoutBatchExport).toHaveBeenCalledWith(env.DB,{tenantId:'tenant-1',lineAccountId:'account-1',batchId:'other-tenant-batch'})
 expect(dbMocks.decryptCredential).not.toHaveBeenCalled()
})

describe('同じ締めの振込データを二重に作成・出力しない契約', () => {
  const createBody = { lineAccountId: 'account-1', settlementId: 'settlement-1', expectedVersion: 1, bankFormat: 'zengin_csv' };
  const exportBody = { lineAccountId: 'account-1', expectedVersion: 1 };
  const existing = { id: 'batch-existing', version: 1, state: 'created', lineCount: 1, totalAmount: 5000 };
  const exported = { ...existing, version: 2, state: 'exported' };
  const headers = { 'Idempotency-Key': 'another-key', 'X-Step-Up-Token': 'fresh-token' };

  it('別鍵の作成は既存の公開バッチと理由を409で返す', async () => {
    dbMocks.createAffiliatePayoutBatch.mockResolvedValueOnce({ kind: 'already_exists', batch: existing });
    const response = await request('/api/affiliate-payout-batches', { method: 'POST', body: createBody, headers });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      success: false, error: 'この締めの振込データはすでにあります', code: 'PAYOUT_BATCH_ALREADY_EXISTS',
      data: { batch: existing },
    });
  });

  it('同じ鍵の再送は従来どおり200で返す', async () => {
    dbMocks.createAffiliatePayoutBatch.mockResolvedValueOnce({ kind: 'duplicate', batch: existing });
    const response = await request('/api/affiliate-payout-batches', {
      method: 'POST', body: createBody, headers: { 'Idempotency-Key': 'same-key' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: existing });
  });

  it.each(['before', 'during'])('別バッチの書き出し済みを409で返しダウンロードURLは発行しない（%s）', async when => {
    if (when === 'before') {
      const data = await dbMocks.getAffiliatePayoutBatchExport();
      dbMocks.getAffiliatePayoutBatchExport.mockResolvedValueOnce({ ...data, otherExportedBatch: exported });
    } else {
      dbMocks.markAffiliatePayoutExported.mockResolvedValueOnce({ kind: 'settlement_already_exported', batch: exported });
    }
    const response = await request('/api/affiliate-payout-batches/batch-1/export', { method: 'POST', body: exportBody, headers });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      success: false, error: 'この締めの別の振込データはすでに書き出されています', code: 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED',
      data: { batch: exported },
    });
    if (when === 'before') {
      expect(bucket.put).not.toHaveBeenCalled();
      expect(dbMocks.decryptCredential).not.toHaveBeenCalled();
    }
  });
});

it('未払いの締めも権限なし・見えない店から読めない', async () => {
  expect((await app('staff').request('/api/affiliate-settlements/unpaid?lineAccountId=shop', {}, env)).status).toBe(403);
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({ allowedAccountIds: [], canSeeUnassigned: false });
  expect((await app().request('/api/affiliate-settlements/unpaid?lineAccountId=shop', {}, env)).status).toBe(404);
});
