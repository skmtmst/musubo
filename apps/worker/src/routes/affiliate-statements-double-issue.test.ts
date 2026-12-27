import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LineApiError, LineClient } from '@line-crm/line-sdk';
import {
  closeAffiliateAccountSettlement,
  createAffiliatePayoutBatch,
  encryptCredential,
  ensureConversionRewardSnapshot,
  getAffiliatePaymentSummaries,
  getAffiliatePayoutBatchExport,
  getClosedAccountSettlement,
  listAffiliateStatementsForSelf,
  previewAffiliateAccountSettlement,
  saveAffiliateBankProfile,
} from '@line-crm/db';
import { asD1 } from '@line-crm/db/test/d1-test-helper.js';
import type { Env } from '../worker-env.js';

const authMock = vi.hoisted(() => ({
  resolveFriendFromLineToken: vi.fn(),
}));

vi.mock('../services/affiliate-self-auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/affiliate-self-auth.js')>();
  return {
    ...actual,
    resolveFriendFromLineToken: (...args: unknown[]) => authMock.resolveFriendFromLineToken(...args),
  };
});

import { affiliatePayouts } from './affiliate-payouts.js';
import { affiliateSelfRoutes } from './affiliate-self.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const BOOTSTRAP_SQL = readFileSync(
  join(import.meta.dirname, '../../../../packages/db/bootstrap.sql'),
  'utf8',
);
const TEST_ENC_KEY = Buffer.alloc(32, 7).toString('base64');

interface PushRecord {
  to: string;
  messages: unknown[];
  retryKey?: string;
}

describe('POST /api/affiliate-statements 二重発行防止・R2整合性・通知再送（実SQLite）', () => {
  const originalPushMessage = LineClient.prototype.pushMessage;
  let sqlite: Database.Database;
  let db: D1Database;
  let settlementId: string;
  let settlementVersion: number;
  let pushes: PushRecord[];
  let pushHandler: ((to: string, messages: unknown[], retryKey?: string) => Promise<void>) | null;
  let r2Objects: Map<string, { body: Uint8Array; options: unknown }>;
  let putInterceptor: ((key: string, body: Uint8Array) => Promise<void>) | null;

  const period = {
    tenantId: TENANT_ID,
    lineAccountId: 'account-1',
    periodFrom: '2026-08-01T00:00:00.000Z',
    periodTo: '2026-08-31T23:59:59.000Z',
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    sqlite = new Database(':memory:');
    sqlite.exec(BOOTSTRAP_SQL);
    sqlite
      .prepare(
        `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES ('account-1', 'channel-1', '本店', 'account-line-token', 'secret', ?, 1)`,
      )
      .run(TENANT_ID);
    sqlite.exec(`
      UPDATE line_accounts SET liff_id = '1234567890-abcdefgh', login_channel_id = '1234567890' WHERE id = 'account-1';
      INSERT INTO friends (id, line_user_id, user_id, display_name, line_account_id)
      VALUES ('friend-1', 'U_TANAKA_001', 'U_TANAKA_001', '田中 太郎', 'account-1'),
             ('friend-buyer-1', 'U_BUYER_001', 'U_BUYER_001', '購入者A', 'account-1');
      INSERT INTO affiliates
        (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days, is_active)
      VALUES
        ('affiliate-1', '田中 太郎', 'tanaka', 0, 'friend-1', '${TENANT_ID}', 'account-1', 0, 1);
      INSERT INTO conversion_points (id, name, event_type, value, line_account_id)
      VALUES ('point-1', '定期便購入', 'purchase', 10000, 'account-1');
      INSERT INTO mileage_programs (id, code, name, created_at, updated_at)
      VALUES ('default', 'default', 'Harnessマイル', '2026-08-01', '2026-08-01');
      INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at)
      VALUES ('offer-1', '定期便', 5000, 'account-1', '2026-08-01');
      INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at)
      VALUES ('link-1', 'affiliate-1', 'ref-tanaka', 'account-1', 'offer-1', '2026-08-01');
      INSERT INTO conversion_events
        (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code,
         approval_status, approved_at, value_snapshot)
      VALUES
        ('conversion-1', 'point-1', 'friend-buyer-1', 'affiliate-1', 'ref-tanaka',
         'approved', '2026-08-10T00:00:00.000Z', 10000);
    `);

    db = asD1(sqlite);
    await ensureConversionRewardSnapshot(db, 'conversion-1', '2026-08-10T00:00:00.000Z');
    await saveAffiliateBankProfile(db, {
      tenantId: TENANT_ID,
      lineAccountId: 'account-1',
      affiliateId: 'affiliate-1',
      bankCode: '0001',
      bankName: 'みずほ銀行',
      branchCode: '001',
      branchName: '本店',
      accountType: 'ordinary',
      encryptedAccountNumber: await encryptCredential('1234567', TEST_ENC_KEY),
      accountLast4: '4567',
      accountHolderName: 'ﾀﾅｶ ﾀﾛｳ',
      accountFingerprint: 'fp-bank-1',
      expectedVersion: 0,
      idempotencyKey: 'bank-init-1',
      requestFingerprint: 'bank-fp-1',
      now: '2026-09-01T00:00:00.000Z',
    });

    const preview = await previewAffiliateAccountSettlement(db, period);
    const closed = await closeAffiliateAccountSettlement(db, {
      ...period,
      actorId: 'staff-1',
      expectedPreviewVersion: preview.previewVersion,
      idempotencyKey: 'close-2026-08',
      requestFingerprint: 'close-fp-2026-08',
      now: '2026-09-01T00:00:00.000Z',
    });
    if (closed.kind !== 'created') throw new Error('settlement creation failed');
    settlementId = closed.settlementId;
    settlementVersion = closed.version;

    pushes = [];
    pushHandler = null;
    LineClient.prototype.pushMessage = async function (
      to: string,
      messages: unknown[],
      retryKey?: string,
    ): Promise<unknown> {
      if (pushHandler) {
        await pushHandler(to, messages, retryKey);
      }
      pushes.push({ to, messages, retryKey });
      return {};
    };

    r2Objects = new Map();
    putInterceptor = null;
    authMock.resolveFriendFromLineToken.mockResolvedValue({
      status: 'ok',
      tenantId: TENANT_ID,
      lineAccountId: 'account-1',
      friend: {
        id: 'friend-1',
        line_user_id: 'U_TANAKA_001',
        user_id: 'U_TANAKA_001',
        line_account_id: 'account-1',
      },
    });
  });

  afterEach(() => {
    LineClient.prototype.pushMessage = originalPushMessage;
    sqlite.close();
  });

  function makeEnv(): Env['Bindings'] {
    const bucket = {
      async put(key: string, body: Uint8Array, options?: unknown) {
        if (putInterceptor) await putInterceptor(key, body);
        r2Objects.set(key, { body, options });
      },
      async head(key: string) {
        const found = r2Objects.get(key);
        return found ? { key, size: found.body.byteLength, customMetadata: {} } : null;
      },
      async get(key: string) {
        const found = r2Objects.get(key);
        return found ? { body: found.body } : null;
      },
      async delete(key: string) {
        r2Objects.delete(key);
      },
    };
    return {
      DB: db,
      IMAGES: bucket,
      API_KEY: 'test-download-signing-key',
      LINE_CREDENTIAL_ENCRYPTION_KEY: TEST_ENC_KEY,
      LINE_CHANNEL_ACCESS_TOKEN: 'fallback-line-token',
      WORKER_PUBLIC_URL: 'https://worker.example.com',
    } as unknown as Env['Bindings'];
  }

  function postStatement(opts: {
    idempotencyKey: string;
    staffId?: string;
    targetSettlementId?: string;
    affiliateId?: string;
    expectedVersion?: number;
  }) {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', {
        id: opts.staffId ?? 'staff-1',
        name: '担当者',
        role: 'owner',
        readOnly: false,
        tenantId: TENANT_ID,
        permissionKeys: [],
      });
      await next();
    });
    app.route('/', affiliatePayouts);
    return app.fetch(
      new Request('https://worker.example.com/api/affiliate-statements', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Idempotency-Key': opts.idempotencyKey,
        },
        body: JSON.stringify({
          lineAccountId: 'account-1',
          settlementId: opts.targetSettlementId ?? settlementId,
          affiliateId: opts.affiliateId ?? 'affiliate-1',
          expectedVersion: opts.expectedVersion ?? settlementVersion,
        }),
      }),
      makeEnv(),
    );
  }

  /** 発行の処理が、作成中とみる時間（10分）を過ぎても終わらない状態にする。 */
  const passPreparingLimit = () => sqlite.exec("UPDATE affiliate_statements SET created_at = '2026-09-05T00:00:00.000Z'");

  it('別タブ・別担当者からの同時押し（別キー）では1枚だけ作成・1通だけLINE送信し、負けた側は作成中と返し、済んだ後は既存明細を返す', async () => {
    const [r1, r2] = await Promise.all([
      postStatement({ idempotencyKey: 'concurrent-tab-a-0001', staffId: 'staff-1' }),
      postStatement({ idempotencyKey: 'concurrent-tab-b-0002', staffId: 'staff-2' }),
    ]);
    const b1 = (await r1.json()) as Record<string, unknown>;
    const b2 = (await r2.json()) as Record<string, unknown>;

    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const createdResp = r1.status === 201 ? b1 : b2;
    expect(r1.status === 409 ? b1 : b2).toMatchObject({ success: false, code: 'STATEMENT_PREPARING' });
    const again = await postStatement({ idempotencyKey: r1.status === 409 ? 'concurrent-tab-a-0001' : 'concurrent-tab-b-0002' });
    expect(again.status).toBe(200);
    const existingResp = (await again.json()) as Record<string, unknown>;

    expect(createdResp).toMatchObject({
      success: true,
      created: true,
      alreadyIssued: false,
      notificationStatus: 'sent',
    });
    expect(existingResp).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      data: { id: (createdResp.data as { id: string }).id },
    });

    const dbCount = sqlite
      .prepare(`SELECT COUNT(*) AS c FROM affiliate_statements WHERE status = 'generated'`)
      .get() as { c: number };
    expect(dbCount.c).toBe(1);
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);

    const liffList = await listAffiliateStatementsForSelf(db, {
      tenantId: TENANT_ID,
      lineAccountId: 'account-1',
      affiliateId: 'affiliate-1',
    });
    expect(liffList).toHaveLength(1);

    const summaries = await getAffiliatePaymentSummaries(db, 'account-1', TENANT_ID);
    expect(summaries[0]?.settledReward).toBe(5000);
    const batch = await createAffiliatePayoutBatch(db, {
      tenantId: TENANT_ID,
      lineAccountId: 'account-1',
      settlementId,
      expectedVersion: settlementVersion,
      bankFormat: 'zengin_csv',
      actorId: 'staff-1',
      idempotencyKey: 'batch-1',
      requestFingerprint: 'batch-fp-1',
    });
    expect(batch.kind).toBe('created');
    if (batch.kind === 'created') {
      const exp = await getAffiliatePayoutBatchExport(db, {
        tenantId: TENANT_ID,
        lineAccountId: 'account-1',
        batchId: batch.batch.id,
      });
      expect(exp?.lines).toHaveLength(1);
      expect(exp?.lines[0]?.amount).toBe(5000);
    }
  });

  it('同じ再実行キーが同時に届いても500にならず、1枚・R2ファイル1個・LINE通知1通に収まる', async () => {
    let releasePut!: () => void;
    const putGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    let firstPutBlocked = false;
    putInterceptor = async () => {
      if (!firstPutBlocked) {
        firstPutBlocked = true;
        await putGate;
      }
    };

    const p1 = postStatement({ idempotencyKey: 'same-concurrent-key-0001' });
    const p2 = postStatement({ idempotencyKey: 'same-concurrent-key-0001' });
    releasePut();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const dbCount = sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_statements`).get() as { c: number };
    expect(dbCount.c).toBe(1);
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);
  });

  it('別タブからの後押しや応答切れ後の再送（同一キー・別キーとも）では新規作成せず既存明細を返し、R2も増やさない', async () => {
    let putCalls = 0;
    putInterceptor = async () => {
      putCalls += 1;
    };

    const first = await postStatement({ idempotencyKey: 'first-issue-key-0001' });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { data: { id: string } };

    // 応答切れ後の同一キー再送
    const sameKeyRetry = await postStatement({ idempotencyKey: 'first-issue-key-0001' });
    expect(sameKeyRetry.status).toBe(200);
    expect(await sameKeyRetry.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      data: { id: firstBody.data.id },
    });

    // 別タブ・再読込後の別キー再押下
    const otherTab = await postStatement({ idempotencyKey: 'other-tab-key-0002', staffId: 'staff-2' });
    expect(otherTab.status).toBe(200);
    expect(await otherTab.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      data: { id: firstBody.data.id },
    });

    // 同じキーを別入力に使い回した場合は409
    const conflict = await postStatement({
      idempotencyKey: 'first-issue-key-0001',
      affiliateId: 'other-affiliate',
    });
    expect(conflict.status).toBe(409);

    expect(putCalls).toBe(1);
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);
  });

  it('R2保存失敗時は「明細はあるがPDFが無い」で詰まらず再試行でき、万一PDF欠損行が残っても再送・本人DLで自己修復する', async () => {
    let failNextPut = true;
    putInterceptor = async () => {
      if (failNextPut) {
        failNextPut = false;
        throw new Error('R2 temporary write failure');
      }
    };

    const failed = await postStatement({ idempotencyKey: 'r2-fail-key-0001' });
    expect(failed.status).toBe(502);
    expect(pushes).toHaveLength(0);

    // 巻き戻されているため締め再開で「発行済み」扱いになって詰まらない
    const resumeAfterFail = await getClosedAccountSettlement(db, period);
    expect(resumeAfterFail?.affiliates[0]?.statementIssued).toBe(false);

    // 同じキーでも別キーでも再試行で正常に発行・通知できる
    const retried = await postStatement({ idempotencyKey: 'r2-fail-key-0001' });
    expect(retried.status).toBe(201);
    const retriedBody = (await retried.json()) as { data: { id: string } };
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);

    // 万一プロセス断等でDB行だけありR2上のPDFが欠損していた場合でも、再発行要求でsnapshotからR2を自己修復し本人DLも通る
    r2Objects.clear();
    sqlite
      .prepare(`UPDATE affiliate_statements SET file_checksum = NULL WHERE id = ?`)
      .run(retriedBody.data.id);
    passPreparingLimit();

    const repaired = await postStatement({ idempotencyKey: 'r2-repair-key-0002' });
    expect(repaired.status).toBe(200);
    expect(await repaired.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      data: { id: retriedBody.data.id },
    });
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);

    const selfApp = new Hono<Env>();
    selfApp.route('/', affiliateSelfRoutes);
    const issueRes = await selfApp.fetch(
      new Request(
        `https://worker.example.com/api/liff/affiliate/statements/${retriedBody.data.id}/download?issue=1`,
        { headers: { Authorization: 'Bearer valid-line-token' } },
      ),
      makeEnv(),
    );
    expect(issueRes.status).toBe(200);
    const issuedUrl = ((await issueRes.json()) as { data: { url: string } }).data.url;

    const pdfRes = await selfApp.fetch(
      new Request(issuedUrl, { headers: { Authorization: 'Bearer valid-line-token' } }),
      makeEnv(),
    );
    expect(pdfRes.status).toBe(200);
    expect(await pdfRes.text()).toContain('%PDF-1.4');
  });

  it('LINE通知の一時失敗（503）時は明細を保ったまま未達を返し、再呼び出しで明細を増やさず知らせだけ1通送り直す', async () => {
    let failLineOnce = true;
    pushHandler = async () => {
      if (failLineOnce) {
        failLineOnce = false;
        throw new LineApiError(503, null);
      }
    };

    const created = await postStatement({ idempotencyKey: 'line-503-key-0001' });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as Record<string, unknown>;
    expect(createdBody).toMatchObject({
      success: true,
      created: true,
      alreadyIssued: false,
      notificationStatus: 'failed',
      notificationRetryable: true,
    });
    expect(pushes).toHaveLength(0);

    // 画面を再読込しても settlementCurrent から「明細は発行済みだがLINE通知が未達・再送可」が分かる
    const resumeBeforeRetry = await getClosedAccountSettlement(db, period);
    expect(resumeBeforeRetry?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'failed',
      statementNotificationRetryable: true,
    });

    // 同時に2回「送り直す」が走っても明細は1枚のまま、LINE通知は1通だけ送られる
    const [resendA, resendB] = await Promise.all([
      postStatement({ idempotencyKey: 'line-resend-key-0002' }),
      postStatement({ idempotencyKey: 'line-resend-key-0003' }),
    ]);
    expect([resendA.status, resendB.status]).toEqual([200, 200]);

    const dbCount = sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_statements`).get() as { c: number };
    expect(dbCount.c).toBe(1);
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);

    const resumeAfterRetry = await getClosedAccountSettlement(db, period);
    expect(resumeAfterRetry?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'sent',
      statementNotificationRetryable: false,
    });
  });

  it('LINE通信切断など送達結果が不明な失敗では unknown として記録し、再実行しても勝手に2通目を送らない', async () => {
    let networkDrop = true;
    pushHandler = async () => {
      if (networkDrop) {
        networkDrop = false;
        throw new Error('LINE API network error');
      }
    };

    const created = await postStatement({ idempotencyKey: 'line-unknown-key-0001' });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      success: true,
      created: true,
      notificationStatus: 'unknown',
      notificationRetryable: false,
    });
    expect(pushes).toHaveLength(0);

    const resume = await getClosedAccountSettlement(db, period);
    expect(resume?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'unknown',
      statementNotificationRetryable: false,
    });

    // 再実行しても勝手に2通目を送らない
    const retrySame = await postStatement({ idempotencyKey: 'line-unknown-key-0001' });
    expect(retrySame.status).toBe(200);
    expect(await retrySame.json()).toMatchObject({
      created: false,
      alreadyIssued: true,
      notificationStatus: 'unknown',
      notificationRetryable: false,
    });

    const retryNew = await postStatement({ idempotencyKey: 'line-unknown-key-0002' });
    expect(retryNew.status).toBe(200);
    expect(pushes).toHaveLength(0);
  });

  it('同じ月の追加分（別の締め）は従来どおり発行でき、すでに重なっている既存明細は書き換えない', async () => {
    // すでに重複していた過去データ2枚をそのまま投入
    sqlite
      .prepare(
        `INSERT INTO affiliate_statements
          (id, organization_id, line_account_id, affiliate_id, affiliate_id_history, settlement_id,
           total_amount_minor, status, version, pdf_object_key, generated_by,
           expires_at, created_at, idempotency_key, request_fingerprint, snapshot_json, file_checksum)
         VALUES
          ('legacy-dup-1', ?, 'account-1', 'affiliate-1', 'affiliate-1', ?, 5000, 'generated', 1, 'legacy-1.pdf', 'staff-1', '2027-01-01T00:00:00.000Z', '2026-09-01T00:00:01.000Z', 'leg-k1', 'fp1', '{}', 'chk1'),
          ('legacy-dup-2', ?, 'account-1', 'affiliate-1', 'affiliate-1', ?, 5000, 'generated', 1, 'legacy-2.pdf', 'staff-1', '2027-01-01T00:00:00.000Z', '2026-09-01T00:00:02.000Z', 'leg-k2', 'fp2', '{}', 'chk2')`,
      )
      .run(TENANT_ID, settlementId, TENANT_ID, settlementId);
    r2Objects.set('legacy-2.pdf', { body: new TextEncoder().encode('%PDF-1.4\n'), options: {} });

    const existingCall = await postStatement({ idempotencyKey: 'after-legacy-dup-0001' });
    expect(existingCall.status).toBe(200);
    expect(await existingCall.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      data: { id: 'legacy-dup-2' },
    });

    // すでに重なっている2行は一切書き換えない
    const legacyRows = sqlite
      .prepare(
        `SELECT id, status FROM affiliate_statements WHERE settlement_id = ? ORDER BY id`,
      )
      .all(settlementId);
    expect(legacyRows).toEqual([
      { id: 'legacy-dup-1', status: 'generated' },
      { id: 'legacy-dup-2', status: 'generated' },
    ]);
    expect(pushes).toHaveLength(0);

    // 同じ2026年8月内の追加成果を別の締めで確定した場合は、新しく明細を発行できる
    sqlite.exec(`
      INSERT INTO conversion_events
        (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code,
         approval_status, approved_at, value_snapshot)
      VALUES
        ('conversion-2', 'point-1', 'friend-buyer-1', 'affiliate-1', 'ref-tanaka',
         'approved', '2026-08-25T00:00:00.000Z', 10000);
    `);
    await ensureConversionRewardSnapshot(db, 'conversion-2', '2026-08-25T00:00:00.000Z');
    const preview2 = await previewAffiliateAccountSettlement(db, period);
    const closed2 = await closeAffiliateAccountSettlement(db, {
      ...period,
      actorId: 'staff-1',
      expectedPreviewVersion: preview2.previewVersion,
      idempotencyKey: 'close-2026-08-additional',
      requestFingerprint: 'close-fp-2026-08-additional',
      now: '2026-09-05T00:00:00.000Z',
    });
    expect(closed2.kind).toBe('created');
    if (closed2.kind === 'created') {
      const addRes = await postStatement({
        idempotencyKey: 'additional-settlement-stmt-0001',
        targetSettlementId: closed2.settlementId,
        expectedVersion: closed2.version,
      });
      expect(addRes.status).toBe(201);
      expect(await addRes.json()).toMatchObject({
        success: true,
        created: true,
        alreadyIssued: false,
      });
      expect(pushes).toHaveLength(1);
    }
  });

  it('明細行の作成直後に送信記録を作る前で処理が落ちても sent 扱いにならず、再実行で1通だけLINE送信する', async () => {
    sqlite.exec(
      "CREATE TRIGGER abort_checksum BEFORE UPDATE OF file_checksum ON affiliate_statements BEGIN SELECT RAISE(ABORT, 'd1 write interrupted'); END",
    );
    const crashed = await postStatement({ idempotencyKey: 'crash-after-claim-0001' });
    expect(crashed.status).toBe(500);
    sqlite.exec('DROP TRIGGER abort_checksum');

    expect(pushes).toHaveLength(0);
    const afterCrash = await getClosedAccountSettlement(db, period);
    /* ファイルが無い間は、作成済みとも、知らせだけ送り直せるとも言わない。 */
    expect(afterCrash?.affiliates[0]).toMatchObject({ statementIssued: false, statementPreparing: true });
    expect(afterCrash?.affiliates[0]).not.toHaveProperty('statementNotificationStatus');

    /* 落ちたのか処理中なのかは外から分からないので、10分は作成中として扱い、保存も知らせも重ねない。 */
    expect((await postStatement({ idempotencyKey: 'crash-after-claim-0001' })).status).toBe(409);
    expect(pushes).toHaveLength(0);
    passPreparingLimit();
    const retriedSameKey = await postStatement({ idempotencyKey: 'crash-after-claim-0001' });
    expect(retriedSameKey.status).toBe(200);
    expect(await retriedSameKey.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      notificationAttempted: true,
      notificationStatus: 'sent',
      notificationRetryable: false,
    });
    expect(pushes).toHaveLength(1);

    const retriedOtherKey = await postStatement({ idempotencyKey: 'crash-after-claim-0002' });
    expect(retriedOtherKey.status).toBe(200);
    expect(await retriedOtherKey.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      notificationStatus: 'sent',
    });
    expect(pushes).toHaveLength(1);

    const afterSend = await getClosedAccountSettlement(db, period);
    expect(afterSend?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'sent',
      statementNotificationRetryable: false,
    });
  });

  it('先発の保存が10分を超えて続き、後発がPDF補完を完了したあと先発の保存が失敗しても、明細1枚とLINE通知1通が保たれる', async () => {
    let markFirstPutEntered!: () => void;
    const enteredFirstPut = new Promise<void>((resolve) => {
      markFirstPutEntered = resolve;
    });
    let rejectFirstPut!: (err: Error) => void;
    const firstPutGate = new Promise<void>((_, reject) => {
      rejectFirstPut = reject;
    });
    let putCount = 0;
    putInterceptor = async () => {
      putCount += 1;
      if (putCount === 1) {
        markFirstPutEntered();
        await firstPutGate;
      }
    };

    const firstReq = postStatement({ idempotencyKey: 'race-put-fail-a-0001' });
    await enteredFirstPut;
    passPreparingLimit();

    const secondRes = await postStatement({ idempotencyKey: 'race-put-ok-b-0002' });
    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      notificationStatus: 'sent',
    });

    rejectFirstPut(new Error('R2 first put failed'));
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(502);

    const thirdRes = await postStatement({ idempotencyKey: 'race-put-check-c-0003' });
    expect(thirdRes.status).toBe(200);
    expect(await thirdRes.json()).toMatchObject({
      success: true,
      alreadyIssued: true,
      notificationStatus: 'sent',
    });

    const dbCount = sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_statements`).get() as { c: number };
    expect(dbCount.c).toBe(1);
    expect(pushes).toHaveLength(1);
    const current = await getClosedAccountSettlement(db, period);
    expect(current?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'sent',
      statementNotificationRetryable: false,
    });
  });

  it('先発の保存が10分を超えて続き、後発が引き継いだあとに先発がPDF保存に失敗しても、引き継がれた明細は消さず、後発が1枚・1通で仕上げる', async () => {
    let markFirstPutEntered!: () => void;
    const enteredFirstPut = new Promise<void>((resolve) => {
      markFirstPutEntered = resolve;
    });
    let markSecondPutEntered!: () => void;
    const enteredSecondPut = new Promise<void>((resolve) => {
      markSecondPutEntered = resolve;
    });
    let rejectFirstPut!: (err: Error) => void;
    const firstPutGate = new Promise<void>((_, reject) => {
      rejectFirstPut = reject;
    });
    let resolveSecondPut!: () => void;
    const secondPutGate = new Promise<void>((resolve) => {
      resolveSecondPut = resolve;
    });
    let putCount = 0;
    putInterceptor = async () => {
      putCount += 1;
      if (putCount === 1) {
        markFirstPutEntered();
        await firstPutGate;
      } else if (putCount === 2) {
        markSecondPutEntered();
        await secondPutGate;
      }
    };

    const firstReq = postStatement({ idempotencyKey: 'vanished-row-a-0001' });
    await enteredFirstPut;
    passPreparingLimit();
    const secondReq = postStatement({ idempotencyKey: 'vanished-row-b-0002' });
    await enteredSecondPut;

    rejectFirstPut(new Error('R2 first put failed'));
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(502);

    resolveSecondPut();
    const secondRes = await secondReq;
    expect(secondRes.status).toBe(200);
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM affiliate_statements').get()).toEqual({ c: 1 });
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);
    expect((await getClosedAccountSettlement(db, period))?.affiliates[0]?.statementIssued).toBe(true);
  });

  it('先発の保存が10分を超えて続き、後発の保存の途中で明細の行が無くなったときは成功を返さず、孤児PDFを片づけて再発行できる状態にする', async () => {
    let markFirstPutEntered!: () => void;
    const enteredFirstPut = new Promise<void>((resolve) => {
      markFirstPutEntered = resolve;
    });
    let markSecondPutEntered!: () => void;
    const enteredSecondPut = new Promise<void>((resolve) => {
      markSecondPutEntered = resolve;
    });
    let rejectFirstPut!: (err: Error) => void;
    const firstPutGate = new Promise<void>((_, reject) => {
      rejectFirstPut = reject;
    });
    let resolveSecondPut!: () => void;
    const secondPutGate = new Promise<void>((resolve) => {
      resolveSecondPut = resolve;
    });
    let putCount = 0;
    putInterceptor = async () => {
      putCount += 1;
      if (putCount === 1) {
        markFirstPutEntered();
        await firstPutGate;
      } else if (putCount === 2) {
        markSecondPutEntered();
        await secondPutGate;
      }
    };

    const firstReq = postStatement({ idempotencyKey: 'vanished-row-a-0001' });
    await enteredFirstPut;
    passPreparingLimit();
    const secondReq = postStatement({ idempotencyKey: 'vanished-row-b-0002' });
    await enteredSecondPut;

    rejectFirstPut(new Error('R2 first put failed'));
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(502);

    sqlite.exec('DELETE FROM affiliate_statements; DELETE FROM outbound_send_requests');
    resolveSecondPut();
    const secondRes = await secondReq;
    expect(secondRes.status).toBe(502);
    expect(await secondRes.json()).toMatchObject({
      success: false,
      code: 'STATEMENT_STORAGE_FAILED',
    });

    const dbCount = sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_statements`).get() as { c: number };
    expect(dbCount.c).toBe(0);
    expect(r2Objects.size).toBe(0);
    expect(pushes).toHaveLength(0);
    const current = await getClosedAccountSettlement(db, period);
    expect(current?.affiliates[0]?.statementIssued).toBe(false);

    // 続けて押し直せば正常に1枚作成・1通送信できる
    putInterceptor = null;
    const retryRes = await postStatement({ idempotencyKey: 'vanished-row-c-0003' });
    expect(retryRes.status).toBe(201);
    expect(r2Objects.size).toBe(1);
    expect(pushes).toHaveLength(1);
  });

  it('先発の保存が10分を超えて続き、後発が押して両方とも保存に成功したときも、明細は1枚・LINE通知は1通のまま保つ', async () => {
    let markFirstPutEntered!: () => void;
    const enteredFirstPut = new Promise<void>((resolve) => {
      markFirstPutEntered = resolve;
    });
    let resolveFirstPut!: () => void;
    const firstPutGate = new Promise<void>((resolve) => {
      resolveFirstPut = resolve;
    });
    let putCount = 0;
    putInterceptor = async () => {
      putCount += 1;
      if (putCount === 1) {
        markFirstPutEntered();
        await firstPutGate;
      }
    };

    const firstReq = postStatement({ idempotencyKey: 'overlap-ok-a-0001' });
    await enteredFirstPut;
    passPreparingLimit();

    const secondRes = await postStatement({ idempotencyKey: 'overlap-ok-b-0002' });
    expect(secondRes.status).toBe(200);
    const mid = await getClosedAccountSettlement(db, period);
    expect(mid?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'sent',
      statementNotificationRetryable: false,
    });

    resolveFirstPut();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(201);

    const dbCount = sqlite.prepare(`SELECT COUNT(*) AS c FROM affiliate_statements`).get() as { c: number };
    expect(dbCount.c).toBe(1);
    expect(pushes).toHaveLength(1);
  });

  it('送信記録が in_progress のまま残っているときは締めの読み直しでも POST と同じく unknown を返す', async () => {
    const created = await postStatement({ idempotencyKey: 'in-progress-key-0001' });
    expect(created.status).toBe(201);
    sqlite.exec(
      "UPDATE outbound_send_requests SET status = 'in_progress', response_id = NULL, completed_at = NULL, lease_token = 'stuck-lease', lease_expires_at = '2020-01-01T00:00:00.000Z'",
    );

    const current = await getClosedAccountSettlement(db, period);
    expect(current?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'unknown',
      statementNotificationRetryable: false,
    });

    const retry = await postStatement({ idempotencyKey: 'in-progress-key-0002' });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      alreadyIssued: true,
      notificationStatus: 'unknown',
      notificationRetryable: false,
    });
    expect(pushes).toHaveLength(1);
  });

  it('LINEにつながっていない紹介者は発行時・再送時・締めの読み直しすべてで skipped を返し sent に変えない', async () => {
    sqlite.exec('UPDATE affiliates SET friend_id = NULL');

    const first = await postStatement({ idempotencyKey: 'unlinked-line-0001' });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      success: true,
      created: true,
      alreadyIssued: false,
      notificationAttempted: false,
      notificationStatus: 'skipped',
      notificationRetryable: false,
    });

    const second = await postStatement({ idempotencyKey: 'unlinked-line-0002' });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      success: true,
      created: false,
      alreadyIssued: true,
      notificationStatus: 'skipped',
      notificationRetryable: false,
    });

    const current = await getClosedAccountSettlement(db, period);
    expect(current?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'skipped',
      statementNotificationRetryable: false,
    });
    expect(pushes).toHaveLength(0);
  });

  it('5xx・408 のあと24時間を過ぎた場合は LINE_RETRY_KEY_EXPIRED として unknown に移して再送せず、429 は24時間経過後も再送できる', async () => {
    let fail500Once = true;
    pushHandler = async () => {
      if (fail500Once) {
        fail500Once = false;
        throw new LineApiError(500, null);
      }
    };

    const first500 = await postStatement({ idempotencyKey: 'expired-500-key-0001' });
    expect(first500.status).toBe(201);
    expect(await first500.json()).toMatchObject({
      notificationStatus: 'failed',
      notificationRetryable: true,
    });

    sqlite.exec(
      "UPDATE outbound_send_requests SET created_at = '2026-01-01T00:00:00.000Z', updated_at = '2026-01-01T00:00:00.000Z', next_retry_at = '2026-01-01T00:01:00.000Z'",
    );

    const currentAfter24h = await getClosedAccountSettlement(db, period);
    expect(currentAfter24h?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'unknown',
      statementNotificationRetryable: false,
    });

    const retryAfter24h = await postStatement({ idempotencyKey: 'expired-500-key-0002' });
    expect(retryAfter24h.status).toBe(200);
    expect(await retryAfter24h.json()).toMatchObject({
      alreadyIssued: true,
      notificationStatus: 'unknown',
      notificationRetryable: false,
    });
    expect(pushes).toHaveLength(0);
    const savedRow = sqlite
      .prepare('SELECT status, failure_code, retryable FROM outbound_send_requests')
      .get() as { status: string; failure_code: string; retryable: number };
    expect(savedRow).toEqual({
      status: 'unknown',
      failure_code: 'LINE_RETRY_KEY_EXPIRED',
      retryable: 0,
    });

    // 一方、429（レート制限）はLINE側での受理前エラーなので24時間経過後も再送できる
    sqlite.exec('DELETE FROM affiliate_statements; DELETE FROM outbound_send_requests;');
    let fail429Once = true;
    pushHandler = async () => {
      if (fail429Once) {
        fail429Once = false;
        throw new LineApiError(429, null);
      }
    };

    const first429 = await postStatement({ idempotencyKey: 'rate-limit-429-key-0001' });
    expect(first429.status).toBe(201);
    sqlite.exec(
      "UPDATE outbound_send_requests SET created_at = '2026-01-01T00:00:00.000Z', updated_at = '2026-01-01T00:00:00.000Z', next_retry_at = '2026-01-01T00:01:00.000Z'",
    );

    const current429After24h = await getClosedAccountSettlement(db, period);
    expect(current429After24h?.affiliates[0]).toMatchObject({
      statementIssued: true,
      statementNotificationStatus: 'failed',
      statementNotificationRetryable: true,
    });

    const retry429 = await postStatement({ idempotencyKey: 'rate-limit-429-key-0002' });
    expect(retry429.status).toBe(200);
    expect(await retry429.json()).toMatchObject({
      alreadyIssued: true,
      notificationAttempted: true,
      notificationStatus: 'sent',
      notificationRetryable: false,
    });
    expect(pushes).toHaveLength(1);
  });
});
